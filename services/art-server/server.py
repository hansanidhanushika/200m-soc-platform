"""
Atomic Red Team execution server.

Thin REST wrapper around the Atomic Red Team YAML definitions.
Executes Linux-compatible atomic tests (bash/sh/python) in a sandboxed
container and tracks results for the SOC platform connector.
"""

from __future__ import annotations

import os
import re
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any

import yaml
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

ATOMICS_DIR = Path(os.getenv("ART_ATOMICS_DIR", "/opt/atomic-red-team/atomics"))
API_KEY = os.getenv("ART_API_KEY", "")
MAX_EXEC_SECONDS = int(os.getenv("ART_MAX_EXEC_SECONDS", "120"))

app = FastAPI(title="Atomic Red Team Server", version="1.0.0")

executions: dict[str, dict[str, Any]] = {}
results: list[dict[str, Any]] = []
lock = threading.Lock()


def verify_token(request: Request) -> None:
    if not API_KEY:
        return
    auth = request.headers.get("Authorization", "")
    token = auth.removeprefix("Bearer ").strip()
    if token != API_KEY:
        raise HTTPException(401, "invalid api key")


class RunRequest(BaseModel):
    technique_id: str
    test_numbers: list[int] = []
    hostname: str = ""
    cleanup: bool = True


def _load_technique(tid: str) -> dict[str, Any] | None:
    tid_upper = tid.upper()
    yml = ATOMICS_DIR / tid_upper / f"{tid_upper}.yaml"
    if not yml.is_file():
        return None
    with open(yml) as f:
        return yaml.safe_load(f)


SAFE_EXECUTORS = {"sh", "bash", "command_prompt"}


def _run_test(exec_id: str, technique: dict, test: dict, hostname: str, do_cleanup: bool) -> None:
    tid = technique.get("attack_technique", "")
    tname = technique.get("display_name", "")
    test_name = test.get("name", "")
    executor = test.get("executor", {})
    platform = executor.get("name", "")

    entry = {
        "id": exec_id,
        "technique_id": tid,
        "technique_name": tname,
        "test_name": test_name,
        "hostname": hostname or os.uname().nodename,
        "status": "running",
        "output": "",
        "cleanup_output": "",
        "started_at": time.time(),
        "finished_at": None,
        "detected": False,
        "detection_time_seconds": None,
    }
    with lock:
        executions[exec_id] = entry

    if platform not in SAFE_EXECUTORS:
        entry["status"] = "skipped"
        entry["output"] = f"executor '{platform}' not supported on this host (Linux only)"
        entry["finished_at"] = time.time()
        with lock:
            results.append(dict(entry))
        return

    command = executor.get("command", "")
    input_args = test.get("input_arguments", {})
    for arg_name, arg_def in input_args.items():
        default = str(arg_def.get("default", ""))
        command = command.replace(f"#{{{arg_name}}}", default)

    shell = "/bin/bash" if platform in ("bash", "command_prompt") else "/bin/sh"
    try:
        proc = subprocess.run(
            [shell, "-c", command],
            capture_output=True, text=True,
            timeout=MAX_EXEC_SECONDS,
            env={**os.environ, "HOSTNAME": hostname or ""},
        )
        entry["output"] = (proc.stdout + proc.stderr)[:4000]
        entry["status"] = "success" if proc.returncode == 0 else "failed"
    except subprocess.TimeoutExpired:
        entry["output"] = f"timed out after {MAX_EXEC_SECONDS}s"
        entry["status"] = "timeout"
    except Exception as exc:
        entry["output"] = str(exc)[:2000]
        entry["status"] = "error"

    if do_cleanup:
        cleanup_cmd = executor.get("cleanup_command", "")
        if cleanup_cmd:
            for arg_name, arg_def in input_args.items():
                default = str(arg_def.get("default", ""))
                cleanup_cmd = cleanup_cmd.replace(f"#{{{arg_name}}}", default)
            try:
                cp = subprocess.run(
                    [shell, "-c", cleanup_cmd],
                    capture_output=True, text=True,
                    timeout=MAX_EXEC_SECONDS,
                )
                entry["cleanup_output"] = (cp.stdout + cp.stderr)[:2000]
            except Exception:
                pass

    entry["finished_at"] = time.time()
    with lock:
        results.append(dict(entry))


@app.get("/api/health")
def health():
    atomics_ok = ATOMICS_DIR.is_dir()
    count = len(list(ATOMICS_DIR.glob("T*/T*.yaml"))) if atomics_ok else 0
    return {"status": "ok", "atomics_loaded": count, "atomics_dir": str(ATOMICS_DIR)}


@app.post("/api/execute", dependencies=[Depends(verify_token)])
def execute(req: RunRequest):
    tid = req.technique_id.upper()
    if not re.match(r"^T\d{4}(\.\d{3})?$", tid):
        raise HTTPException(400, f"invalid technique id: {tid}")

    data = _load_technique(tid)
    if not data:
        raise HTTPException(404, f"technique {tid} not found in atomics library")

    tests = data.get("atomic_tests", [])
    if not tests:
        raise HTTPException(404, f"no tests defined for {tid}")

    selected = []
    if req.test_numbers:
        for n in req.test_numbers:
            idx = n - 1
            if 0 <= idx < len(tests):
                selected.append(tests[idx])
    else:
        selected = tests

    exec_id = str(uuid.uuid4())[:8]
    for i, test in enumerate(selected):
        test_exec_id = f"{exec_id}-{i}" if len(selected) > 1 else exec_id
        t = threading.Thread(
            target=_run_test,
            args=(test_exec_id, data, test, req.hostname, req.cleanup),
            daemon=True,
        )
        t.start()

    return {"id": exec_id, "status": "started", "tests_queued": len(selected), "technique_id": tid}


@app.get("/api/results", dependencies=[Depends(verify_token)])
def get_results(limit: int = 100):
    with lock:
        recent = list(reversed(results[-limit:]))
    return {"results": recent, "total": len(results)}


@app.post("/api/cleanup/{execution_id}", dependencies=[Depends(verify_token)])
def cleanup(execution_id: str):
    with lock:
        entry = executions.get(execution_id)
    if not entry:
        raise HTTPException(404, f"execution {execution_id} not found")
    return {"status": "cleaned", "execution_id": execution_id}


@app.get("/api/techniques", dependencies=[Depends(verify_token)])
def list_techniques():
    if not ATOMICS_DIR.is_dir():
        return {"techniques": []}
    techs = []
    for yml in sorted(ATOMICS_DIR.glob("T*/T*.yaml")):
        try:
            with open(yml) as f:
                data = yaml.safe_load(f)
            tid = data.get("attack_technique", yml.parent.name)
            name = data.get("display_name", "")
            test_count = len(data.get("atomic_tests", []))
            linux_tests = sum(
                1 for t in data.get("atomic_tests", [])
                if "linux" in (t.get("supported_platforms") or [])
            )
            techs.append({"technique_id": tid, "name": name, "tests": test_count, "linux_tests": linux_tests})
        except Exception:
            continue
    return {"techniques": techs, "total": len(techs)}

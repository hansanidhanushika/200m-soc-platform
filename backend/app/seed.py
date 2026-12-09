"""Default data (SLA, templates, retention, runbook guides) and an optional demo dataset (non-production only)."""
from __future__ import annotations

import random
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .config import get_settings
from .models import (
    Alert,
    Asset,
    BackupJob,
    CaseTemplate,
    Client,
    ClientMembership,
    ConnectorState,
    ControlResult,
    DdosProvider,
    DdosTrafficSample,
    Finding,
    InvestigationTemplate,
    RetentionPolicy,
    Runbook,
    Server,
    Tool,
    User,
    utcnow,
)
from .security import hash_password, new_totp_secret
from .sla import active_policy

TEMPLATES = [
    ("Malware / EDR detection", "high", ["Isolate host (request approval)", "Collect triage artifacts", "Identify patient zero and spread", "Eradicate and verify clean", "Restore and monitor 72h", "Lessons learned"]),
    ("Phishing", "medium", ["Retrieve and analyse message", "Search mailboxes for same sender/URL", "Block sender/URL/domain", "Reset affected credentials", "User notification"]),
    ("Brute force / account compromise", "high", ["Confirm source and success of logins", "Block source IP (request approval)", "Force password reset and revoke sessions", "Review account activity", "Close and document"]),
    ("Vulnerability exploitation", "high", ["Confirm affected assets", "Apply mitigation or patch (request approval)", "Rescan to verify", "Document exception if not patched"]),
    ("Server outage", "critical", ["Confirm outage cause", "Notify stakeholders", "Restore service", "Verify monitoring recovered", "Post-incident review"]),
]
GUIDES = ["alert-triage", "false-positive-tuning", "malware-response", "phishing-response", "account-compromise", "vulnerability-management", "server-down", "backup-restore-test", "onboarding-a-server"]

INVESTIGATION_TEMPLATES = [
    {"name": "Malware Incident", "category": "malware", "severity_default": "high",
     "mitre_techniques": ["T1059", "T1071", "T1486"],
     "phases": {
         "detection": {"checklist": [
             {"title": "Verify alert fidelity and confirm malicious activity", "required": True},
             {"title": "Identify affected hosts and users", "required": True},
             {"title": "Classify malware type (ransomware, trojan, worm, etc.)", "required": True},
             {"title": "Collect initial IOCs (hashes, IPs, domains)", "required": True},
             {"title": "Determine initial infection vector", "required": False},
         ]},
         "containment": {"checklist": [
             {"title": "Isolate affected hosts from network", "required": True},
             {"title": "Block C2 domains/IPs at firewall and proxy", "required": True},
             {"title": "Disable compromised accounts", "required": True},
             {"title": "Preserve forensic evidence (memory dump, disk image)", "required": False},
             {"title": "Notify stakeholders and management", "required": True},
         ]},
         "eradication": {"checklist": [
             {"title": "Remove malware from all affected systems", "required": True},
             {"title": "Patch exploited vulnerability", "required": True},
             {"title": "Reset credentials for compromised accounts", "required": True},
             {"title": "Scan environment for lateral movement indicators", "required": True},
             {"title": "Update detection rules with new IOCs", "required": False},
         ]},
         "recovery": {"checklist": [
             {"title": "Restore systems from clean backups", "required": True},
             {"title": "Re-enable network connectivity gradually", "required": True},
             {"title": "Verify systems are clean with EDR scan", "required": True},
             {"title": "Monitor for reinfection (72-hour watch)", "required": True},
         ]},
         "lessons_learned": {"checklist": [
             {"title": "Document full incident timeline", "required": True},
             {"title": "Identify detection gaps and improve rules", "required": True},
             {"title": "Update response playbooks", "required": False},
             {"title": "Conduct team debrief", "required": True},
         ]},
     }},
    {"name": "Phishing Campaign", "category": "phishing", "severity_default": "medium",
     "mitre_techniques": ["T1566", "T1534", "T1598"],
     "phases": {
         "detection": {"checklist": [
             {"title": "Analyze suspicious email headers and content", "required": True},
             {"title": "Extract and detonate URLs/attachments in sandbox", "required": True},
             {"title": "Identify all recipients of the phishing email", "required": True},
             {"title": "Determine if any users clicked or submitted credentials", "required": True},
         ]},
         "containment": {"checklist": [
             {"title": "Block sender domain/IP at mail gateway", "required": True},
             {"title": "Purge phishing emails from all mailboxes", "required": True},
             {"title": "Block malicious URLs at proxy/DNS", "required": True},
             {"title": "Force password reset for users who clicked", "required": True},
             {"title": "Revoke active sessions for compromised accounts", "required": True},
         ]},
         "eradication": {"checklist": [
             {"title": "Scan endpoints of users who clicked for malware", "required": True},
             {"title": "Review OAuth app grants for compromised accounts", "required": True},
             {"title": "Check for mail forwarding rules added by attacker", "required": True},
             {"title": "Verify no data exfiltration occurred", "required": False},
         ]},
         "recovery": {"checklist": [
             {"title": "Restore normal email flow", "required": True},
             {"title": "Re-enable affected user accounts", "required": True},
             {"title": "Confirm MFA is enabled for all affected users", "required": True},
         ]},
         "lessons_learned": {"checklist": [
             {"title": "Update email filtering rules", "required": True},
             {"title": "Send targeted security awareness to affected users", "required": True},
             {"title": "Document campaign TTPs for threat intel", "required": False},
             {"title": "Review phishing simulation program effectiveness", "required": False},
         ]},
     }},
    {"name": "Brute Force / Credential Attack", "category": "brute_force", "severity_default": "high",
     "mitre_techniques": ["T1110", "T1078", "T1021"],
     "phases": {
         "detection": {"checklist": [
             {"title": "Confirm brute force pattern (failed login volume, timing)", "required": True},
             {"title": "Identify source IPs and targeted accounts", "required": True},
             {"title": "Determine if any accounts were successfully compromised", "required": True},
             {"title": "Check for credential stuffing (known breached credentials)", "required": False},
         ]},
         "containment": {"checklist": [
             {"title": "Block attacking source IPs", "required": True},
             {"title": "Lock compromised accounts", "required": True},
             {"title": "Enable enhanced monitoring on targeted accounts", "required": True},
             {"title": "Implement temporary rate limiting if not present", "required": False},
         ]},
         "eradication": {"checklist": [
             {"title": "Force password reset for compromised accounts", "required": True},
             {"title": "Revoke all active sessions and tokens", "required": True},
             {"title": "Review account activity for unauthorized actions", "required": True},
             {"title": "Check for persistence mechanisms (SSH keys, API tokens)", "required": True},
         ]},
         "recovery": {"checklist": [
             {"title": "Re-enable accounts with new credentials", "required": True},
             {"title": "Verify MFA enrollment", "required": True},
             {"title": "Monitor for continued attack attempts", "required": True},
         ]},
         "lessons_learned": {"checklist": [
             {"title": "Review password policy and account lockout settings", "required": True},
             {"title": "Evaluate need for additional authentication controls", "required": True},
             {"title": "Update detection thresholds for brute force alerts", "required": False},
         ]},
     }},
    {"name": "Data Exfiltration", "category": "data_exfil", "severity_default": "critical",
     "mitre_techniques": ["T1041", "T1048", "T1567"],
     "phases": {
         "detection": {"checklist": [
             {"title": "Identify data exfiltration method (network, cloud, USB)", "required": True},
             {"title": "Determine scope of data accessed or transferred", "required": True},
             {"title": "Identify the user/account involved", "required": True},
             {"title": "Classify sensitivity of exfiltrated data", "required": True},
         ]},
         "containment": {"checklist": [
             {"title": "Block exfiltration channel (IP, domain, cloud service)", "required": True},
             {"title": "Disable involved user accounts", "required": True},
             {"title": "Isolate affected endpoints", "required": True},
             {"title": "Notify legal and compliance teams", "required": True},
             {"title": "Preserve evidence for potential legal action", "required": True},
         ]},
         "eradication": {"checklist": [
             {"title": "Remove attacker access and persistence", "required": True},
             {"title": "Revoke all credentials for involved accounts", "required": True},
             {"title": "Audit data access logs comprehensively", "required": True},
             {"title": "Identify and close the initial access vector", "required": True},
         ]},
         "recovery": {"checklist": [
             {"title": "Restore normal access controls", "required": True},
             {"title": "Implement enhanced DLP monitoring", "required": True},
             {"title": "Verify no ongoing data leakage", "required": True},
         ]},
         "lessons_learned": {"checklist": [
             {"title": "Assess regulatory notification requirements (GDPR, etc.)", "required": True},
             {"title": "Review and enhance DLP policies", "required": True},
             {"title": "Document data classification gaps", "required": True},
             {"title": "Prepare breach notification if required", "required": False},
         ]},
     }},
    {"name": "Insider Threat", "category": "insider_threat", "severity_default": "high",
     "mitre_techniques": ["T1078", "T1530", "T1213"],
     "phases": {
         "detection": {"checklist": [
             {"title": "Analyze anomalous user behavior indicators", "required": True},
             {"title": "Review access patterns and data downloads", "required": True},
             {"title": "Correlate with HR indicators (resignation, PIP, etc.)", "required": False},
             {"title": "Determine scope of unauthorized access", "required": True},
         ]},
         "containment": {"checklist": [
             {"title": "Coordinate with HR and legal before account changes", "required": True},
             {"title": "Restrict access to sensitive systems", "required": True},
             {"title": "Enable enhanced monitoring on the user", "required": True},
             {"title": "Preserve forensic evidence (email, files, logs)", "required": True},
         ]},
         "eradication": {"checklist": [
             {"title": "Revoke all access and credentials", "required": True},
             {"title": "Audit all data the user accessed in past 90 days", "required": True},
             {"title": "Check for data staging or exfiltration", "required": True},
             {"title": "Review shared access and delegated permissions", "required": True},
         ]},
         "recovery": {"checklist": [
             {"title": "Reassign responsibilities and access", "required": True},
             {"title": "Rotate shared secrets the user had access to", "required": True},
             {"title": "Verify no backdoors or persistence left", "required": True},
         ]},
         "lessons_learned": {"checklist": [
             {"title": "Review access control policies (least privilege)", "required": True},
             {"title": "Enhance UEBA rules and thresholds", "required": True},
             {"title": "Update offboarding/role-change procedures", "required": False},
         ]},
     }},
    {"name": "Vulnerability Exploitation", "category": "vulnerability", "severity_default": "high",
     "mitre_techniques": ["T1190", "T1210", "T1068"],
     "phases": {
         "detection": {"checklist": [
             {"title": "Confirm vulnerability being exploited (CVE, details)", "required": True},
             {"title": "Identify all affected assets", "required": True},
             {"title": "Determine if exploitation was successful", "required": True},
             {"title": "Check for post-exploitation activity", "required": True},
         ]},
         "containment": {"checklist": [
             {"title": "Apply virtual patching or WAF rules", "required": True},
             {"title": "Isolate vulnerable systems if actively exploited", "required": True},
             {"title": "Block known exploit source IPs", "required": True},
             {"title": "Notify asset owners", "required": True},
         ]},
         "eradication": {"checklist": [
             {"title": "Apply official vendor patch", "required": True},
             {"title": "Remove any webshells or backdoors deployed", "required": True},
             {"title": "Scan for lateral movement from exploited hosts", "required": True},
             {"title": "Verify patch across all instances", "required": True},
         ]},
         "recovery": {"checklist": [
             {"title": "Restore affected services", "required": True},
             {"title": "Validate application functionality post-patch", "required": True},
             {"title": "Re-enable normal traffic flow", "required": True},
         ]},
         "lessons_learned": {"checklist": [
             {"title": "Review patch management SLAs and compliance", "required": True},
             {"title": "Add vulnerability to scanning profiles", "required": True},
             {"title": "Update asset inventory if gaps found", "required": False},
         ]},
     }},
    {"name": "Generic Investigation", "category": "generic", "severity_default": "medium",
     "mitre_techniques": [],
     "phases": {
         "detection": {"checklist": [
             {"title": "Validate and confirm the alert or report", "required": True},
             {"title": "Gather initial evidence and IOCs", "required": True},
             {"title": "Determine scope and affected assets", "required": True},
             {"title": "Assign severity and priority", "required": True},
         ]},
         "containment": {"checklist": [
             {"title": "Implement short-term containment measures", "required": True},
             {"title": "Notify relevant stakeholders", "required": True},
             {"title": "Preserve evidence for analysis", "required": False},
         ]},
         "eradication": {"checklist": [
             {"title": "Remove threat artifacts", "required": True},
             {"title": "Close attack vector", "required": True},
             {"title": "Verify remediation across environment", "required": True},
         ]},
         "recovery": {"checklist": [
             {"title": "Restore affected systems to normal operation", "required": True},
             {"title": "Verify service health", "required": True},
             {"title": "Monitor for recurrence", "required": True},
         ]},
         "lessons_learned": {"checklist": [
             {"title": "Document incident timeline and findings", "required": True},
             {"title": "Identify process improvements", "required": True},
             {"title": "Update detection and response procedures", "required": False},
         ]},
     }},
]


def _seed_ddos_traffic(db: Session) -> None:
    providers = db.execute(select(DdosProvider)).scalars().all()
    for prov in providers:
        latest = db.execute(
            select(DdosTrafficSample.sampled_at)
            .where(DdosTrafficSample.provider_id == prov.id)
            .order_by(DdosTrafficSample.sampled_at.desc())
            .limit(1)
        ).scalar_one_or_none()
        if latest and (utcnow() - latest).total_seconds() < 6 * 3600:
            continue
        db.execute(DdosTrafficSample.__table__.delete().where(DdosTrafficSample.provider_id == prov.id))
        rnd = random.Random(42)
        now = utcnow()
        base_bps = 500_000_000
        for i in range(72):
            t = now - timedelta(minutes=(71 - i) * 5)
            noise = rnd.gauss(0, 0.15)
            multiplier = 1 + noise
            if rnd.random() > 0.92:
                multiplier += rnd.uniform(1.5, 4.0)
            db.add(DdosTrafficSample(
                provider_id=prov.id, sampled_at=t,
                bps_in=max(0, base_bps * multiplier),
                bps_out=max(0, base_bps * 0.3 * (1 + rnd.gauss(0, 0.1))),
            ))
    db.flush()


def seed_defaults(db: Session) -> None:
    active_policy(db)
    for name, sev, tasks in TEMPLATES:
        if db.execute(select(CaseTemplate.id).where(CaseTemplate.name == name)).first() is None:
            db.add(CaseTemplate(name=name, severity=sev, description=name, tasks=[{"title": t, "required": True} for t in tasks]))
    for ds, days in (("alerts", 90), ("cases", 365), ("audit", 365), ("raw_events", 90), ("reports", 90)):
        if db.execute(select(RetentionPolicy.id).where(RetentionPolicy.dataset == ds)).first() is None:
            db.add(RetentionPolicy(dataset=ds, days=days))
    for slug in GUIDES:
        if db.execute(select(Runbook.id).where(Runbook.slug == slug)).first() is None:
            title = slug.replace("-", " ").title()
            db.add(Runbook(slug=slug, title=title, kind="guide", status="published", body=f"# {title}\n\nOperator guide. Edit this runbook to match your procedure.", created_by="system"))
    for t in INVESTIGATION_TEMPLATES:
        if db.execute(select(InvestigationTemplate.id).where(InvestigationTemplate.name == t["name"])).first() is None:
            db.add(InvestigationTemplate(
                name=t["name"], category=t["category"], description=t["name"],
                severity_default=t["severity_default"], mitre_techniques=t["mitre_techniques"],
                phases=t["phases"], created_by="system",
            ))
    _seed_ddos_traffic(db)
    db.flush()


def seed_demo(db: Session) -> dict[str, str]:
    """Populate demo data and dev users. Returns TOTP secrets for the dev logins."""
    s = get_settings()
    if s.environment == "production":
        raise RuntimeError("demo seed is disabled in production")
    seed_defaults(db)
    secrets: dict[str, str] = {}
    if db.execute(select(func.count()).select_from(User)).scalar_one() == 0 and s.auth_mode == "dev":
        for email, role, allc in (("admin@demo.local", "admin", True), ("admin2@demo.local", "admin", True), ("l2@demo.local", "l2", True), ("l1@demo.local", "l1", False), ("viewer@demo.local", "viewer", False)):
            sec = new_totp_secret()
            db.add(User(subject=f"dev:{email}", email=email, name=email.split("@")[0].upper(), role=role, all_clients=allc, password_hash=hash_password("Demo-Passw0rd!"), totp_secret=sec))
            secrets[email] = sec
        db.flush()
    if db.execute(select(func.count()).select_from(Client)).scalar_one() == 0:
        c1, c2 = Client(name="Contoso BPO", code="CONTOSO"), Client(name="Fabrikam Support", code="FABRIKAM")
        db.add_all([c1, c2])
        db.flush()
        l1 = db.execute(select(User).where(User.email == "l1@demo.local")).scalar_one_or_none()
        if l1:
            db.add(ClientMembership(user_id=l1.id, client_id=c1.id))
        srvs = [Server(name="Server 1 (Detection)", host="10.0.0.11", role="soc_core", criticality="critical", os="Ubuntu 24.04", status="up", coverage={"wazuh_agent": True, "uptime_kuma": True, "prometheus_exporter": True}),
                Server(name="Server 2 (Response)", host="10.0.0.12", role="soc_core", criticality="critical", os="Ubuntu 24.04", status="up", coverage={"wazuh_agent": True, "uptime_kuma": True}),
                Server(name="PM-Tool", host="10.0.1.21", role="monitored", criticality="high", os="Ubuntu 22.04", status="up", client_id=c1.id, coverage={"wazuh_agent": True, "uptime_kuma": True, "bareos_job": True}),
                Server(name="Sys200", host="10.0.1.22", role="monitored", criticality="medium", os="Windows Server 2022", status="degraded", client_id=c2.id, coverage={"wazuh_agent": True})]
        db.add_all(srvs)
        rnd = random.Random(7)
        assets = []
        for i in range(24):
            cl = c1 if i % 2 == 0 else c2
            assets.append(Asset(name=f"ws-{i:03d}", hostname=f"ws-{i:03d}", ips=[f"10.20.{i // 8}.{10 + i}"], os="Windows 11", kind="workstation", agent_id=f"{i + 1:03d}", agent_status="active" if i % 7 else "disconnected", client_id=cl.id, department=["Support", "Billing", "IT"][i % 3], last_seen=utcnow() - timedelta(minutes=rnd.randint(1, 90)), sca_score=rnd.uniform(55, 95)))
        db.add_all(assets)
        db.flush()
        titles = [("Multiple authentication failures", "5710", "medium"), ("Possible ransomware activity", "92200", "critical"), ("Rootkit detection", "510", "high"), ("Suspicious process spawned", "100210", "high"), ("File integrity change", "550", "low"), ("Port scan detected", "40101", "medium")]
        sla = active_policy(db)
        for i in range(60):
            t, rid, sev = titles[i % len(titles)]
            a = assets[i % len(assets)]
            now = utcnow() - timedelta(minutes=rnd.randint(1, 60 * 48))
            al = Alert(source="wazuh_indexer", source_id=f"demo-{i}", time=now, first_seen=now, last_seen=now, severity=sev, title=t, rule_id=rid, host=a.name, src_ip=f"203.0.113.{rnd.randint(2, 250)}", mitre=["T1110"] if rid == "5710" else [], client_id=a.client_id, asset_id=a.id, status=rnd.choice(["new", "new", "acknowledged", "investigating", "resolved"]), dedup_key=f"demo-{i}", sla_policy_version=sla.version)
            from .sla import due_dates

            al.ack_due, al.resolve_due = due_dates(sla, sev, now)
            db.add(al)
        for i, a in enumerate(assets[:10]):
            db.add(Finding(asset_id=a.id, vuln_id=f"CVE-2024-{1000 + i}", title="Outdated component", severity=["critical", "high", "medium"][i % 3], cvss=9.8 - i * 0.7, component="openssl", client_id=a.client_id, sources=["openvas"]))
        for fw in ("pci_dss", "iso27001", "cis"):
            for j in range(8):
                db.add(ControlResult(framework=fw, control_id=f"{fw}-{j + 1}", title=f"Control {j + 1}", status="pass" if j % 4 else "fail", client_id=c1.id))
        for name, comp in (("PostgreSQL nightly", "postgres"), ("Vault snapshot", "vault"), ("Config", "config")):
            db.add(BackupJob(name=name, component=comp, last_status="success", last_success_at=utcnow() - timedelta(hours=6)))
    db.flush()
    return secrets


def seed_bundled_tools(db: Session) -> None:
    """Auto-register bundled simulation tools when their Docker service is reachable."""
    s = get_settings()
    if s.art_api_key and not db.execute(select(Tool.id).where(Tool.type == "atomic_red_team")).first():
        from .vault import get_secret_store
        t = Tool(
            type="atomic_red_team",
            name="Atomic Red Team",
            config={"url": s.art_internal_url},
            status="tested",
            enabled=True,
            poll_interval=60,
        )
        db.add(t)
        db.flush()
        ref = f"tools/{t.id}/api_key"
        get_secret_store().put(db, ref, s.art_api_key)
        t.secret_refs = {"api_key": ref}
        db.add(ConnectorState(tool_id=t.id))
        db.flush()

    if s.openbas_api_key and not db.execute(select(Tool.id).where(Tool.type == "openbas")).first():
        from .vault import get_secret_store
        t = Tool(
            type="openbas",
            name="OpenBAS",
            config={"url": s.openbas_internal_url},
            status="tested",
            enabled=True,
            poll_interval=300,
        )
        db.add(t)
        db.flush()
        ref = f"tools/{t.id}/api_key"
        get_secret_store().put(db, ref, s.openbas_api_key)
        t.secret_refs = {"api_key": ref}
        db.add(ConnectorState(tool_id=t.id))
        db.flush()

FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        git curl ca-certificates && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Clone Atomic Red Team atomics library (YAML test definitions only, no payloads)
RUN git clone --depth 1 --filter=blob:limit=50k \
    https://github.com/redcanaryco/atomic-red-team.git /opt/atomic-red-team

COPY server.py .

ENV ART_ATOMICS_DIR=/opt/atomic-red-team/atomics
EXPOSE 9080

CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "9080"]

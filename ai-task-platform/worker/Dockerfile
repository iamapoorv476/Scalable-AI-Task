# ─── Stage 1: Build/deps ─────────────────────────────────────────────────────
FROM python:3.12-slim AS builder
WORKDIR /app

# Install build deps
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir --user -r requirements.txt

# ─── Stage 2: Production ─────────────────────────────────────────────────────
FROM python:3.12-slim AS production
WORKDIR /app

# Create non-root user
RUN groupadd -g 1001 worker && \
    useradd -u 1001 -g worker -s /bin/sh -m worker

# Copy installed packages from builder
COPY --from=builder --chown=worker:worker /root/.local /home/worker/.local

# Copy app
COPY --chown=worker:worker worker.py .

USER worker

ENV PATH=/home/worker/.local/bin:$PATH
ENV PYTHONUNBUFFERED=1
ENV PYTHONDONTWRITEBYTECODE=1

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD python -c "import redis; r = redis.from_url('${REDIS_URL:-redis://localhost:6379}'); r.ping()" || exit 1

CMD ["python", "worker.py"]

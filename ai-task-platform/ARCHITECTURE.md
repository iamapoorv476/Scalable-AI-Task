# AI Task Platform — Architecture Document

## Table of Contents
1. [System Overview](#1-system-overview)
2. [Component Architecture](#2-component-architecture)
3. [Worker Scaling Strategy](#3-worker-scaling-strategy)
4. [High Task Volume Handling (100k Tasks/Day)](#4-high-task-volume-handling)
5. [Database Indexing Strategy](#5-database-indexing-strategy)
6. [Redis Failure Handling](#6-redis-failure-handling)
7. [Staging and Production Environments](#7-staging-and-production-environments)
8. [Security Architecture](#8-security-architecture)
9. [GitOps Flow with Argo CD](#9-gitops-flow-with-argo-cd)
10. [CI/CD Pipeline](#10-cicd-pipeline)

---

## 1. System Overview

The AI Task Platform is a cloud-native, microservices-based application that allows users to submit text processing tasks that are executed asynchronously by background workers. Tasks are queued in Redis, processed by Python workers, and results stored in MongoDB.

```
User Browser
    │
    ▼
[Frontend: React/Nginx]
    │  HTTPS
    ▼
[Ingress Controller (nginx)]
    ├─── /api/* ──► [Backend API: Node.js/Express]
    │                    │               │
    │               [MongoDB]        [Redis Queue]
    │                                    │
    │                            [Worker: Python] ×N
    │                                    │
    │                               [MongoDB]
    │
    └─── /* ──────► [Frontend Service]
```

### Data Flow
1. User submits a task via the React frontend.
2. Backend API validates the request, creates a `pending` task record in MongoDB, and pushes a job payload `{ taskId }` to Redis using `LPUSH`.
3. A Python worker picks up the job using `BLPOP` (blocking left-pop), updates status to `running`, executes the operation, and writes the result and logs back to MongoDB.
4. The frontend polls `GET /api/tasks/:id` every 2 seconds to display live status updates.

---

## 2. Component Architecture

### Frontend (React + Nginx)
- Single-page application built with React 18.
- Uses React Router v6 for client-side routing.
- JWT stored in `localStorage`; attached as `Authorization: Bearer <token>` header on every API call.
- Polls task status every 2–3 seconds for live feedback.
- Served by Nginx in a multi-stage Docker build. Nginx runs on port 8080 under a non-root user.
- Static assets are cached with 1-year `Cache-Control: immutable`.

### Backend API (Node.js + Express)
- RESTful API with JWT authentication.
- Helmet for security headers, express-rate-limit for DDoS protection.
- bcryptjs (cost factor 12) for password hashing.
- Mongoose ODM for MongoDB interactions.
- ioredis client for pushing jobs to Redis with retry/reconnect logic.
- Winston for structured JSON logging.

### Worker Service (Python)
- Stateless process that loops on `BLPOP` (blocking pop, 5s timeout).
- Handles `SIGTERM` gracefully — finishes current task before exiting.
- Exponential backoff on Redis/MongoDB reconnect (up to 30s).
- Dead-letter queue (`task_queue:dead`) for failed jobs — preserves the raw payload for inspection/reprocessing.
- Each worker identifies itself via `HOSTNAME` env var (Kubernetes pod name), written into task logs.

### MongoDB
- Deployed as a StatefulSet with a PersistentVolumeClaim (10Gi).
- Collections: `users`, `tasks`.
- All sensitive data (passwords) hashed before storage.
- `toJSON()` method strips passwords from serialized user objects.

### Redis
- In-memory queue and pub/sub broker.
- `maxmemory-policy: allkeys-lru` to prevent OOM.
- Append-only persistence (`appendonly yes`) for durability across restarts.
- `BLPOP` used by workers for efficient, blocking queue consumption with no busy-waiting.

---

## 3. Worker Scaling Strategy

### Horizontal Scaling
Workers are stateless and designed for horizontal scale. Each worker independently:
- Connects to Redis and MongoDB.
- Blocks on `BLPOP task_queue` — Redis distributes jobs to exactly one worker (atomic pop).
- Processes one job at a time per process.

No coordination overhead exists between workers. Redis acts as the central coordinator — only one worker receives each job due to the atomic nature of `BLPOP`.

### Kubernetes HPA (Horizontal Pod Autoscaler)
The worker Deployment is configured with an HPA:

```yaml
minReplicas: 2
maxReplicas: 20
metrics:
  - CPU utilization target: 70%
  - Memory utilization target: 80%
scaleUp:   +3 pods per 60s, stabilization 30s
scaleDown: -1 pod per 60s, stabilization 120s
```

Conservative scale-down (120s window) prevents premature pod termination while a task is running.

### Custom Metric Scaling (Advanced)
For production at scale, replace CPU-based HPA with Redis queue depth as the custom metric:

1. Deploy `kube-prometheus-stack` and a Redis exporter.
2. Expose `redis_list_length{key="task_queue"}` as a custom metric via `prometheus-adapter`.
3. Configure HPA to target 5 tasks per worker replica:
   ```
   desiredReplicas = ceil(queueDepth / 5)
   ```
4. At 100 queued tasks → 20 replicas spin up in ~30 seconds.

### Graceful Shutdown
`terminationGracePeriodSeconds: 60` on the worker pod ensures:
- Kubernetes sends `SIGTERM`.
- Worker finishes the current task (typically <5s).
- Worker exits cleanly — no orphaned `running` tasks.

---

## 4. High Task Volume Handling

### Capacity Analysis: 100,000 tasks/day
```
100,000 tasks/day
÷ 86,400 seconds/day
≈ 1.16 tasks/second (average)

Peak load (assume 3× average):
≈ 3.5 tasks/second

With 1 worker processing ~2 tasks/second:
→ 2 workers handle average load comfortably
→ 6–8 workers handle peak load
→ HPA max=20 handles 10× bursts
```

### Queue Depth Management
- At 100k tasks/day, queue depth stays near zero during normal operation.
- If a spike hits (e.g., batch import), queue depth grows and HPA adds workers within 30–60 seconds.
- The Redis queue acts as a buffer — it can hold millions of job payloads (`{ taskId }` JSON strings are ~50 bytes each).

### API Throughput
- The backend is stateless and scaled via HPA (min 2, max 8 replicas).
- Each Express instance handles ~500 concurrent connections.
- 2 replicas → 1,000 concurrent API connections, more than sufficient for 1–4 req/s.

### Database Write Throughput
- At 100k tasks/day each task triggers ~4 MongoDB writes (create, set running, push logs ×N, set success).
- ~400k writes/day ≈ 4.6 writes/second — easily within MongoDB's single-node capacity (~10k+ writes/second).
- For higher throughput: enable MongoDB replica set for read scaling; use write concern `w:1` for worker updates.

### Batching and Bulk Operations
- For bulk task submission, the API can be extended to accept arrays and use `insertMany()`.
- Worker logs can be batched with `$push: { $each: [...] }` to reduce write round-trips.

---

## 5. Database Indexing Strategy

### Users Collection
```javascript
{ email: 1 }          // unique — login lookup
{ username: 1 }       // unique — registration check
```

### Tasks Collection
```javascript
// Primary access patterns:
{ userId: 1, createdAt: -1 }  // Dashboard: "my tasks, newest first"
{ userId: 1, status: 1 }      // Filtered view: "my pending tasks"

// Worker fallback (orphan recovery):
{ status: 1, createdAt: 1 }   // Find oldest pending tasks if Redis fails

// Single-task lookup (by route /:id):
{ _id: 1 }                    // Default ObjectId index
```

### Index Design Rationale
- **Compound index `(userId, createdAt)`**: The most common query is a user viewing their own tasks sorted by date. This index covers it entirely — MongoDB never hits the collection documents.
- **Compound index `(userId, status)`**: Supports filtered dashboards without full scans.
- **Index `(status, createdAt)`**: Used by a periodic reconciliation job that detects tasks stuck in `running` state (worker crash before updating status).

### Index Maintenance
- `createdAt` index enables TTL-based archiving: add `expireAfterSeconds` to auto-delete tasks older than 90 days.
- All indexes are created on application startup via Mongoose schema definitions (idempotent).

---

## 6. Redis Failure Handling

### Failure Modes and Mitigations

| Scenario | Impact | Mitigation |
|---|---|---|
| Redis momentary blip | Worker `BLPOP` times out, loops | Automatic retry via `blpop` timeout + loop |
| Redis restart | Workers reconnect via ioredis retry | `retryStrategy` with exponential backoff |
| Redis crash (data loss) | Queued pending jobs lost | Reconciliation job (see below) |
| Redis OOM | New jobs rejected | `maxmemory-policy: allkeys-lru` + alerts |

### ioredis Reconnect Strategy (Backend)
```javascript
retryStrategy(times) {
  return Math.min(times * 200, 3000); // Max 3s between retries
}
reconnectOnError: true
```

### Worker Reconnect Strategy (Python)
Workers use exponential backoff up to 30 seconds:
```python
wait = min(2 ** attempt, 30)
time.sleep(wait)
```

### Orphan Task Reconciliation
If Redis loses jobs (crash without AOF, or network partition), tasks remain in `pending` status indefinitely. A periodic reconciliation job (cron, every 5 minutes) can detect and re-queue them:

```javascript
// Pseudo-code for reconciliation job
const stale = await Task.find({
  status: 'pending',
  createdAt: { $lt: new Date(Date.now() - 5 * 60 * 1000) } // >5 min old
});
for (const task of stale) {
  await redis.rpush(QUEUE_NAME, JSON.stringify({ taskId: task._id }));
}
```

### Dead Letter Queue
Failed jobs are moved to `task_queue:dead` in Redis. A separate admin endpoint or cron can inspect and retry them:
```bash
redis-cli LRANGE task_queue:dead 0 -1
redis-cli RPOPLPUSH task_queue:dead task_queue  # Retry one
```

### Redis High Availability (Production Recommendation)
For production workloads:
- Deploy **Redis Sentinel** (3 nodes) for automatic failover.
- Or use **Redis Cluster** for sharding at very high throughput.
- On managed cloud: AWS ElastiCache (Multi-AZ), GCP Memorystore, or Azure Cache for Redis.
- Update `REDIS_URL` to Sentinel URL; ioredis and redis-py both support Sentinel natively.

---

## 7. Staging and Production Environments

### Strategy: Namespace-per-Environment
Both environments run on the same Kubernetes cluster (or separate clusters for strict isolation) using different namespaces:

```
Cluster
├── namespace: ai-task-platform-staging
│   ├── ConfigMap: MONGODB_URI → mongo-staging, LOG_LEVEL: debug
│   └── All deployments (reduced replicas: 1 each)
│
└── namespace: ai-task-platform-production
    ├── ConfigMap: MONGODB_URI → mongo-prod, LOG_LEVEL: info
    └── All deployments (full replicas + HPA)
```

### Separate Argo CD Applications
```yaml
# staging-app.yaml
spec:
  source:
    path: k8s/overlays/staging   # Kustomize overlay
  destination:
    namespace: ai-task-platform-staging

# production-app.yaml
spec:
  source:
    path: k8s/overlays/production
  destination:
    namespace: ai-task-platform-production
```

### Kustomize Overlay Structure (Infra Repo)
```
infra-repo/
└── k8s/
    ├── base/                    # Shared manifests
    │   ├── deployments.yaml
    │   ├── services.yaml
    │   └── configmap.yaml
    ├── overlays/
    │   ├── staging/
    │   │   ├── kustomization.yaml
    │   │   └── patches/
    │   │       └── replicas-staging.yaml  # replicas: 1
    │   └── production/
    │       ├── kustomization.yaml
    │       └── patches/
    │           └── replicas-prod.yaml     # replicas: 2-3
```

### Promotion Flow
```
Developer pushes to 'develop' branch
        │
        ▼
CI builds image with tag: sha-<short-commit>
        │
        ▼
CI updates infra/overlays/staging/image-tag.yaml
        │
        ▼
Argo CD auto-syncs → staging deploys
        │
    QA passes
        │
        ▼
PR merged to 'main'
        │
        ▼
CI updates infra/overlays/production/image-tag.yaml
        │
        ▼
Argo CD auto-syncs → production deploys
```

### Environment Differences

| Setting | Staging | Production |
|---|---|---|
| Replicas (backend) | 1 | 2–8 (HPA) |
| Replicas (worker) | 1 | 2–20 (HPA) |
| Log level | debug | info |
| Rate limits | relaxed | enforced |
| TLS | staging cert | Let's Encrypt prod |
| MongoDB | staging DB | production DB |
| Redis | shared or isolated | isolated |
| Resource limits | lower | production-grade |

---

## 8. Security Architecture

### Authentication
- **JWT** (HS256) with 7-day expiry. Tokens are stateless — no server-side sessions.
- Tokens sent as `Authorization: Bearer <token>` — never in query params or cookies (no CSRF risk).
- `authMiddleware` validates token signature, expiry, and user existence on every protected route.

### Password Security
- bcryptjs with cost factor 12 (~250ms per hash — resistant to brute force).
- Passwords never logged, never returned in API responses (`toJSON()` deletes the field).
- No plaintext passwords anywhere in the codebase.

### Transport Security
- HTTPS enforced at Ingress level with `ssl-redirect: true`.
- TLS certificates managed by cert-manager + Let's Encrypt.
- HSTS headers set by Nginx.

### API Security
- **Helmet**: Sets 11 security headers (X-Frame-Options, CSP, HSTS, etc.).
- **Rate limiting**: 100 requests/15 min globally; 20 requests/15 min on auth endpoints.
- **Input validation**: All inputs sanitized and length-capped (title: 200 chars, inputText: 10,000 chars).
- **Parameterized queries**: Mongoose uses parameterized queries — no NoSQL injection risk.

### Kubernetes Security
- All containers run as **non-root users** (UID 1001).
- No hardcoded secrets — all sensitive values in Kubernetes Secrets.
- Secrets mounted as environment variables, never in ConfigMaps.
- In production: use **Sealed Secrets** or **External Secrets Operator** (AWS Secrets Manager, Vault) to encrypt Secrets at rest in Git.

### No Secrets in Repository
- `.env` files listed in `.gitignore`.
- `.env.example` files contain only placeholder values.
- CI/CD secrets stored in GitHub Actions Secrets.
- Kubernetes Secrets YAML in Git contains only base64 placeholders — real values injected by Sealed Secrets in production.

---

## 9. GitOps Flow with Argo CD

```
Developer
    │ git push
    ▼
GitHub (app repo)
    │ triggers
    ▼
GitHub Actions CI/CD
    ├── Lint all services
    ├── Build Docker images
    ├── Push to Docker Hub with SHA tag
    └── Update image tag in infra repo
           │ git push
           ▼
        GitHub (infra repo)
           │ Argo CD polls every 3 min
           ▼
        Argo CD detects drift
           │
           ▼
        kubectl apply (auto-sync)
           │
           ▼
        Kubernetes cluster updated
```

### Argo CD Features Used
- **Auto-sync**: Argo CD syncs within 3 minutes of an infra repo push.
- **Self-heal**: Any manual `kubectl` changes are reverted to match Git.
- **Prune**: Resources deleted from Git are removed from the cluster.
- **Health checks**: Argo CD monitors Deployment rollout health and marks the sync failed if pods crash.
- **Rollback**: Any bad deploy is rolled back by reverting the image tag commit in the infra repo — Argo CD will re-sync the old state.

---

## 10. CI/CD Pipeline

### Pipeline Stages

```
┌─────────────────────────────────────────────────┐
│  Trigger: push to main / PR                      │
│                                                   │
│  1. LINT (parallel)                              │
│     ├── ESLint on backend                        │
│     ├── ESLint on frontend                       │
│     └── flake8 on worker                         │
│                                                   │
│  2. BUILD & PUSH (only on main push)             │
│     ├── Backend image → DockerHub:sha-xxxxxxxx   │
│     ├── Worker image  → DockerHub:sha-xxxxxxxx   │
│     └── Frontend image → DockerHub:sha-xxxxxxxx  │
│         (with REACT_APP_API_URL build arg)       │
│                                                   │
│  3. UPDATE INFRA REPO                            │
│     └── Patch deployments.yaml image tags        │
│         git commit + push → triggers Argo CD     │
└─────────────────────────────────────────────────┘
```

### Docker Build Optimization
- **Multi-stage builds** reduce final image size by 60–80%.
- **BuildKit layer caching** (`cache-from: type=gha`) cuts rebuild time by reusing unchanged layers.
- Backend: ~180MB final image (node:20-alpine + prod deps only).
- Worker: ~120MB final image (python:3.12-slim + site-packages).
- Frontend: ~25MB final image (nginx:alpine + static files only).

### Image Tagging Strategy
- **`sha-<8char>`**: Immutable, tied to exact commit. Used in production deployments.
- **`latest`**: Floating tag, also pushed — useful for local development pulls.
- Never deploy `latest` to production — always use the immutable SHA tag.

### Required GitHub Secrets
| Secret | Description |
|---|---|
| `DOCKERHUB_USERNAME` | Docker Hub account username |
| `DOCKERHUB_TOKEN` | Docker Hub access token (not password) |
| `INFRA_REPO_TOKEN` | GitHub PAT with write access to infra repo |

---

## Appendix: Local Development Quick Start

```bash
# 1. Clone the repo
git clone https://github.com/your-org/ai-task-platform
cd ai-task-platform

# 2. Set environment variable
export JWT_SECRET=my-local-dev-secret

# 3. Start all services
docker-compose up --build

# 4. Access the app
open http://localhost:3000

# 5. Scale workers locally
docker-compose up --scale worker=4
```

## Appendix: Argo CD Dashboard Access

```bash
# Port-forward Argo CD UI locally
kubectl port-forward svc/argocd-server -n argocd 8080:443

# Get admin password
kubectl -n argocd get secret argocd-initial-admin-secret \
  -o jsonpath="{.data.password}" | base64 -d

# Open: https://localhost:8080
# Login: admin / <password above>
```

The Argo CD dashboard shows:
- Application sync status (Synced / OutOfSync)
- Health status per resource (Deployment, Service, etc.)
- Live diff between Git state and cluster state
- Sync history and rollback capability
- Real-time pod logs

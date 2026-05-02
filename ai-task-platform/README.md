# AI Task Platform

A full-stack, cloud-native application for asynchronous AI text processing tasks. Built with React, Node.js, Python, MongoDB, Redis, and deployed to Kubernetes via Argo CD.

## Architecture

```
[React Frontend] → [Node.js API] → [MongoDB]
                         ↓
                    [Redis Queue]
                         ↓
                  [Python Worker ×N]
                         ↓
                    [MongoDB]
```

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18, React Router v6, Nginx |
| Backend API | Node.js 20, Express, JWT, Helmet |
| Worker | Python 3.12 |
| Database | MongoDB 7 |
| Queue | Redis 7 |
| Container | Docker (multi-stage, non-root) |
| Orchestration | Kubernetes |
| GitOps | Argo CD |
| CI/CD | GitHub Actions |

## Supported Task Operations

| Operation | Description |
|-----------|-------------|
| `uppercase` | Convert text to UPPERCASE |
| `lowercase` | Convert text to lowercase |
| `reverse` | Reverse the string character by character |
| `word_count` | Count words, chars, sentences, unique words |

## Project Structure

```
ai-task-platform/
├── frontend/              # React app + Nginx
│   ├── src/
│   │   ├── api/           # Axios API client
│   │   ├── context/       # Auth context (JWT)
│   │   ├── pages/         # Login, Register, Dashboard, TaskDetail
│   │   └── App.js
│   ├── nginx.conf
│   └── Dockerfile
├── backend/               # Node.js + Express API
│   ├── src/
│   │   ├── models/        # User, Task (Mongoose)
│   │   ├── routes/        # /auth, /tasks
│   │   ├── middleware/    # JWT auth
│   │   └── utils/         # Redis client, Winston logger
│   └── Dockerfile
├── worker/                # Python background processor
│   ├── worker.py
│   ├── requirements.txt
│   └── Dockerfile
├── k8s/                   # Kubernetes manifests
│   ├── namespace/
│   ├── configmaps/
│   ├── secrets/
│   ├── deployments/       # All Deployments + HPA
│   ├── services/
│   └── ingress/
├── infra-repo/            # Argo CD configs (separate repo in prod)
│   ├── argocd-app.yaml
│   └── install-argocd.sh
├── .github/
│   └── workflows/
│       └── ci-cd.yml      # GitHub Actions pipeline
├── docker-compose.yml     # Local development
└── ARCHITECTURE.md        # Detailed architecture doc
```

## Quick Start (Local Development)

### Prerequisites
- Docker & Docker Compose
- Node.js 20+ (for local backend dev)
- Python 3.12+ (for local worker dev)

### 1. Clone and configure

```bash
git clone https://github.com/your-org/ai-task-platform
cd ai-task-platform

# Copy and edit environment variables
cp backend/.env.example backend/.env
# Edit JWT_SECRET in backend/.env
```

### 2. Start with Docker Compose

```bash
docker-compose up --build
```

Services start in order:
1. MongoDB → Redis (infrastructure)
2. Backend API (waits for healthy MongoDB + Redis)
3. Worker (waits for healthy MongoDB + Redis)
4. Frontend

### 3. Access the app

| Service | URL |
|---------|-----|
| Frontend | http://localhost:3000 |
| Backend API | http://localhost:5000 |
| MongoDB | localhost:27017 |
| Redis | localhost:6379 |

### 4. Scale workers locally

```bash
docker-compose up --scale worker=4
```

## Kubernetes Deployment

### Prerequisites
- kubectl configured for your cluster
- Argo CD installed (see below)
- Docker Hub account

### 1. Update configuration

Edit `k8s/configmaps/configmap.yaml`:
```yaml
FRONTEND_URL: "https://your-actual-domain.com"
```

Edit `k8s/ingress/ingress.yaml`:
```yaml
host: your-actual-domain.com
```

Edit `k8s/deployments/deployments.yaml` — replace `your-dockerhub/` with your Docker Hub username.

### 2. Apply Kubernetes manifests

```bash
# Apply in order
kubectl apply -f k8s/namespace/
kubectl apply -f k8s/configmaps/
kubectl apply -f k8s/secrets/        # Edit secrets first!
kubectl apply -f k8s/deployments/
kubectl apply -f k8s/services/
kubectl apply -f k8s/ingress/
```

### 3. Install Argo CD

```bash
chmod +x infra-repo/install-argocd.sh
./infra-repo/install-argocd.sh
```

Then apply the Argo CD Application:
```bash
kubectl apply -f infra-repo/argocd-app.yaml
```

## CI/CD Setup (GitHub Actions)

Add these secrets to your GitHub repository (`Settings → Secrets → Actions`):

| Secret | Value |
|--------|-------|
| `DOCKERHUB_USERNAME` | Your Docker Hub username |
| `DOCKERHUB_TOKEN` | Docker Hub access token |
| `INFRA_REPO_TOKEN` | GitHub PAT with write access to infra repo |

Update the image references and domain in `.github/workflows/ci-cd.yml`.

On every push to `main`:
1. Lint all three services in parallel
2. Build and push Docker images (tagged with git SHA)
3. Update image tags in infra repo → Argo CD auto-deploys

## Security Notes

- **Never commit `.env` files** — they are in `.gitignore`
- **Never commit real secrets** to `k8s/secrets/secrets.yaml` — use Sealed Secrets or External Secrets Operator in production
- Rotate `JWT_SECRET` immediately after initial setup
- Change all default passwords before any public deployment

## API Reference

### Auth

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/auth/register` | — | Register new user |
| POST | `/api/auth/login` | — | Login, receive JWT |
| GET | `/api/auth/me` | ✓ | Get current user |

### Tasks

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/tasks` | ✓ | Create & queue task |
| GET | `/api/tasks` | ✓ | List tasks (paginated) |
| GET | `/api/tasks/:id` | ✓ | Get task with full logs |
| DELETE | `/api/tasks/:id` | ✓ | Delete a task |

### Task Status Flow

```
pending → running → success
                 ↘ failed
```

## License

MIT

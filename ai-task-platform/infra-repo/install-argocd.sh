#!/bin/bash
# install-argocd.sh - Install and configure Argo CD
set -euo pipefail

echo "=== Installing Argo CD ==="

# Create namespace
kubectl create namespace argocd --dry-run=client -o yaml | kubectl apply -f -

# Install Argo CD
kubectl apply -n argocd -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml

echo "Waiting for Argo CD pods to be ready..."
kubectl wait --for=condition=ready pod -l app.kubernetes.io/name=argocd-server -n argocd --timeout=120s

# Expose Argo CD server (LoadBalancer or port-forward)
kubectl patch svc argocd-server -n argocd -p '{"spec": {"type": "LoadBalancer"}}'

# Get initial admin password
echo ""
echo "=== Argo CD Initial Admin Password ==="
kubectl -n argocd get secret argocd-initial-admin-secret \
  -o jsonpath="{.data.password}" | base64 -d
echo ""

# Apply the Application manifest
echo "=== Applying AI Task Platform Application ==="
kubectl apply -f argocd-app.yaml

echo ""
echo "=== Done! Access Argo CD at the LoadBalancer IP ==="
kubectl get svc argocd-server -n argocd

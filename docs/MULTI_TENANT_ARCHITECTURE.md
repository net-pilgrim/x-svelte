# Multi-Tenant Architecture: Dedicated Container Per User for X-Svelte

This document outlines the architectural design, trade-offs, and implementation plan for dynamically provisioning **one isolated container per user** in X-Svelte.

---

## 1. Problem Statement & Challenges

X-Svelte is an **interactive, stateful GUI desktop session**:
- Each session runs an independent X11 display server (`DISPLAY=:10`), a WebSocket multiplexer (`/ws`), an optional dedicated real-time PulseAudio stream (`/ws/audio`), child processes (`xterm`, `wine winemine`, `onlyoffice-desktopeditors`), and an in-memory window tree.
- Unlike stateless web applications, **User A cannot round-robin requests to User B's container**.
- Connections require **sticky session routing** (for both `/ws`, `/ws/audio`, and `/api/*`) and **dynamic container lifecycle management** (create on login, resume on refresh, suspend/terminate when idle).

---

## 2. Role of KEDA (What it Can & Cannot Do)

### What KEDA Does:
- **Event-Driven Pool Scaling**: Scales Kubernetes Deployments/StatefulSets from 0 to N based on external triggers (e.g. HTTP queue depth via KEDA HTTP Add-on, Redis queues, Prometheus metrics).
- **Scale-to-Zero**: Eliminates idle compute cost when no traffic is present.

### What KEDA Cannot Do on Its Own:
- **User Identity Mapping**: KEDA scales an anonymous pool of identical replicas. It does not map `user_alice` to `pod-alice` or configure sticky WebSocket routing.

### Where KEDA Fits in Multi-Tenancy:
- **Pre-warmed Pool Autoscaling**: Use KEDA to maintain a small pool of warm, unassigned "standby" containers (e.g. 2–3 idle pods). When a user logs in, the orchestrator claims a pre-warmed pod instantly (<100ms) rather than waiting for cold container pull and initialization.

---

## 3. High-Level Architecture

```mermaid
flowchart TD
    User["User Browser (Alice)"] -->|https://desktop.example.com/@alice| Proxy["Edge Proxy / Ingress<br/>(Traefik / Envoy / Nginx)"]
    
    Proxy -->|Unauthenticated / New Session| Gateway["Session Manager / Gateway<br/>(Auth + Dynamic K8s Spawner)"]
    
    subgraph K8s["Kubernetes Cluster"]
        Gateway -->|1. Authenticate & Resolve User| DB[("Session DB / Redis")]
        Gateway -->|2. Check / Create Pod & PVC| K8sAPI["Kubernetes API Server"]
        K8sAPI -->|Spawn on Demand| PodA["Pod: x-svelte-alice<br/>DISPLAY=:10 | Port: 6080"]
        K8sAPI -->|Mount Home Volume| PVCA[("PVC: data-alice<br/>/home/appuser")]
        PVCA --> PodA
        
        Gateway -->|3. Register Dynamic Route| Proxy
        
        KEDA["KEDA Autoscaler"] -.->|Optional Warm Pool| WarmPool["Standby Warm Pods"]
    end
    
    Proxy -->|Connected: Sticky WS Stream| PodA
```

---

## 4. Key Architectural Building Blocks

### A. Dynamic Session Gateway (Orchestrator)
A lightweight Go or Node.js service exposing `/login` and dynamic routing:
1. **Authentication**: Validates OAuth2 / OIDC / Session Token to extract `userID` / `username`.
2. **Pod Lookup**: Queries K8s API for pod with label `x-svelte.io/user: <username>`.
3. **Pod Spawning**: If not running:
   - Creates a dedicated `Pod` and `Service` (`x-svelte-<username>`).
   - Attaches a persistent PVC for `/home/appuser` (preserving wine prefixes, configurations, and downloaded files).
   - Injects user-specific `config.json` via ConfigMap or volume mount.
4. **Proxy Handoff**: Once the pod reaches `Ready` status (typically 1–2 seconds), directs the browser WebSocket and HTTP traffic to that pod.

### B. Ingress, Dynamic Routing & Portal Integration
- **Subdomain-based**: `https://<username>.desktop.example.com`
- **Path-based**: `https://desktop.example.com/user/<username>/` (works cleanly with `<x-svelte-display api-base="/user/<username>">` or `<x-svelte-shell api-base="/user/<username>">`; see [WEB_COMPONENTS.md](WEB_COMPONENTS.md))
- Implemented with **Traefik IngressRoute**, **Caddy dynamic upstream**, or **Envoy dynamic cluster configuration**.
- Ensure the proxy forwards **both** `/ws` (X11 binary stream + `Sec-WebSocket-Protocol: x-svelte-sid.<hex>` subprotocol for cross-host session restore) and `/ws/audio` (real-time PCM audio) to the same user pod, and passes `X-Forwarded-Proto: https` so session cookies are marked `Secure`.

### C. Idle Timeout & Auto-Reclaim
To avoid paying for idle containers when users close their browser tabs:
1. **Heartbeat / Connection Tracking**:
   - `server/go/main.go` already tracks active WebSocket browser sessions in `hub.browserConns`.
   - If `len(hub.browserConns) == 0` continuously for 15 minutes, the bridge triggers an idle shutdown hook (`POST /api/internal/idle-notify` or container self-exit).
2. **Gateway Garbage Collector**:
   - Gateway queries pod status periodically; if marked idle, deletes the Pod while preserving the PVC.

---

## 5. Kubernetes Resource Manifest Blueprint

### Per-User Pod & Storage Template

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data-alice
  namespace: x-svelte-users
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 5Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: x-svelte-alice
  namespace: x-svelte-users
  labels:
    app: x-svelte-user
    x-svelte.io/user: alice
spec:
  restartPolicy: Never
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: desktop
      image: ghcr.io/net-pilgrim/x-svelte:latest
      imagePullPolicy: IfNotPresent
      securityContext:
        allowPrivilegeEscalation: false
        privileged: false
        capabilities:
          drop:
            - ALL
      ports:
        - containerPort: 6080
          name: http-ws
      resources:
        requests:
          cpu: 250m
          memory: 256Mi
        limits:
          cpu: "2"
          memory: 2Gi
      volumeMounts:
        - name: user-home
          mountPath: /home/appuser
        - name: user-config
          mountPath: /app/client/dist/config.json
          subPath: config.json
        - name: dshm
          mountPath: /dev/shm
  volumes:
    - name: user-home
      persistentVolumeClaim:
        claimName: data-alice
    - name: user-config
      configMap:
        name: config-alice
    - name: dshm
      emptyDir:
        medium: Memory
        sizeLimit: 512Mi
```

> **Note on `/dev/shm`:** Mounting a `512Mi` memory-backed `/dev/shm` volume is recommended when running Chromium/CEF/Qt workloads such as ONLYOFFICE Desktop Editors inside Kubernetes pods.

---

## 6. Implementation Roadmap

| Phase | Milestone | Description |
| :--- | :--- | :--- |
| **Phase 1** | **Idle Detection Hook** | Add idle timer in `server/go/main.go` that emits an exit/callback when `browserConns == 0` for `N` minutes. |
| **Phase 2** | **Session Spawner CLI / API** | Write a lightweight Go/Node gateway using `client-go` to spawn/delete per-user pods and PVCs. |
| **Phase 3** | **Ingress & Proxy Integration** | Configure Traefik / Nginx reverse proxy with dynamic WebSocket forwarding (`/ws` & `/ws/audio`) to the per-user pod. |
| **Phase 4** | **Warm Pool with KEDA (Optional)** | Configure a standby pool of warm pods to achieve sub-second session startup times for new users. |
| **Phase 5** | **User Quotas & Resource Governance** | Apply Kubernetes ResourceQuotas and LimitRanges per user namespace. |

---

## 7. Commercial Licensing & Deployment Support

Deploying X-Svelte across a multi-tenant Kubernetes cluster for commercial use? See [PRICING.md](../PRICING.md) for **per-cluster / org-wide perpetual commercial licenses** (unlimited pods and users per cluster) and optional pay-as-you-go hourly engineering support for Ingress, SSO/OIDC, PVC, and KEDA setup.

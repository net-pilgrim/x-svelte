# Multi-stage Dockerfile for X-Svelte: In-Browser X11 Display Server
# Integrates:
#  - WebSocket Server (binary X11 protocol multiplexer)
#  - X11 Runtime Environment (x11-apps, xterm, x11-utils, oneko, xosview, etc.)
#  - Wine (32-bit & 64-bit Windows compatibility layer)
#  - Embedded Web Server (exports & serves the Svelte 5 desktop UI)

# ==============================================================================
# Stage 1: Build Svelte 5 In-Browser X11 UI
# ==============================================================================
FROM node:22-slim AS frontend-builder
WORKDIR /app/client
COPY client/package*.json ./
RUN npm install
COPY client/ ./
RUN npm run build

# ==============================================================================
# Stage 2: Build Concurrent Socket Multiplexer & Bridge Daemon
# ==============================================================================
FROM golang:1.23-bookworm AS server-builder
WORKDIR /app/server/go
COPY server/go/ ./
RUN CGO_ENABLED=0 go build -ldflags="-s -w" -o /app/x11-bridge main.go

# ==============================================================================
# Stage 3: Runtime Container with X11, Wine, Web & WebSocket Bridge
# ==============================================================================
FROM debian:bookworm-slim AS runtime

ENV DEBIAN_FRONTEND=noninteractive
ENV DISPLAY=:10
ENV WINEPREFIX=/root/.wine
ENV WINEDEBUG=-all

# Install:
# 1. Multiarch Wine (wine, wine32, wine64, libwine, fonts-wine)
# 2. X11 applications & diagnostic utilities
# 3. Tcl/Tk scripting toolkits (wish)
# 4. Standard X11 fonts
# 5. Core operational tools (curl, procps, ca-certificates)
RUN dpkg --add-architecture i386 && \
    apt-get update && apt-get install -y --no-install-recommends \
        wine \
        wine32 \
        wine64 \
        libwine \
        fonts-wine \
        x11-apps \
        xterm \
        x11-utils \
        oneko \
        xosview \
        tcl \
        tk \
        fonts-dejavu-core \
        xfonts-base \
        xfonts-100dpi \
        xfonts-75dpi \
        procps \
        ca-certificates \
        curl \
    && rm -rf /var/lib/apt/lists/*

# Pre-initialize Wine prefix so first launch is instant and prompt-free
# Wait for wineserver to flush system.reg/user.reg before Docker ends the RUN layer
RUN DISPLAY= WINEDLLOVERRIDES="mscoree,mshtml=" wineboot --init && \
    DISPLAY= wineserver -w

WORKDIR /app

# Copy built frontend assets (exported by embedded web server)
COPY --from=frontend-builder /app/client/dist /app/client/dist

# Copy compiled bridge binary (WebSocket + Web Server + X11 multiplexer)
COPY --from=server-builder /app/x11-bridge /app/x11-bridge

# Copy helper scripts & entrypoint
COPY scripts/ /app/scripts/
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh /app/scripts/*.sh /app/scripts/*.tcl 2>/dev/null || true

# Prepare X11 UNIX socket directory
RUN mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix

# Expose network ports:
#   6080: Web UI & WebSocket endpoint (http://<host>:6080 and ws://<host>:6080/ws)
#   6010: X11 Display :10 (tcp://<host>:6010 for external DISPLAY=host:10 clients)
EXPOSE 6080 6010

ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["/app/x11-bridge", "-ws-port", "6080", "-display", "10", "-static", "/app/client/dist"]

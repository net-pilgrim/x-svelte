# Multi-stage Dockerfile for X-Svelte: In-Browser X11 Display Server
# Order of stages and layers maximizes BuildKit caching from least-frequently changed to most-frequently changed:
#  1. Builder stages & Base Wine image (heavy, rarely changed)
#  2. Server bridge binary (applied next)
#  3. Svelte 5 frontend dist (applied last to maximize cache hits on UI changes)

# ==============================================================================
# Stage 1: Build Concurrent Socket Multiplexer & Bridge Daemon (Go Builder)
# ==============================================================================
FROM golang:1.23-bookworm AS server-builder
WORKDIR /app/server/go
# Leverage Go module caching
COPY server/go/go.mod server/go/go.sum* ./
RUN go mod download || true
COPY server/go/ ./
RUN CGO_ENABLED=0 go build -ldflags="-s -w" -o /app/x11-bridge .

# ==============================================================================
# Stage 2: Build Svelte 5 In-Browser X11 UI (Node 24 Builder)
# ==============================================================================
FROM node:24-slim AS frontend-builder
WORKDIR /app/client
# Leverage npm package caching
COPY client/package*.json ./
RUN npm install
COPY client/ ./
RUN npm run build

# ==============================================================================
# Stage 3: Base Wine & System Image (Heavy runtime environment, rarely changed)
# ==============================================================================
FROM debian:bookworm-slim AS base-wine

ENV DEBIAN_FRONTEND=noninteractive
ENV DISPLAY=:10
ENV CUPS_SERVER=127.0.0.1:6631
ENV WINEDEBUG=-all

# Install:
# 1. 64-bit Wine 11 from WineHQ (pure 64-bit, without 32-bit architecture)
# 2. X11 applications & diagnostic utilities
# 3. Tcl/Tk scripting toolkits (wish)
# 4. Standard X11 fonts
# 5. Core operational tools (curl, procps, ca-certificates)
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        gnupg && \
    mkdir -pm755 /etc/apt/keyrings && \
    curl -fsSL https://dl.winehq.org/wine-builds/winehq.key -o /etc/apt/keyrings/winehq-archive.key && \
    curl -fsSL -o /etc/apt/sources.list.d/winehq-bookworm.sources https://dl.winehq.org/wine-builds/debian/dists/bookworm/winehq-bookworm.sources && \
    apt-get update && apt-get install -y --no-install-recommends \
        wine-devel-amd64 \
        x11-apps \
        xterm \
        x11-utils \
        mesa-utils \
        libgl1-mesa-dri \
        oneko \
        xosview \
        tcl \
        tk \
        fonts-dejavu-core \
        xfonts-base \
        xfonts-100dpi \
        xfonts-75dpi \
        procps \
    && curl -fsSL https://dl.winehq.org/wine-builds/debian/pool/main/w/wine/wine-devel_11.11~bookworm-1_amd64.deb -o /tmp/wine-devel.deb \
    && dpkg-deb -x /tmp/wine-devel.deb / \
    && rm -f /tmp/wine-devel.deb \
    && ln -s /opt/wine-devel/bin/* /usr/local/bin/ 2>/dev/null || true \
    && rm -rf /var/lib/apt/lists/*

# Create unprivileged application user and socket directory
RUN groupadd -g 1000 appuser && \
    useradd -u 1000 -g appuser -m -s /bin/bash appuser && \
    mkdir -p /tmp/.X11-unix && \
    chmod 1777 /tmp/.X11-unix

ENV HOME=/home/appuser
ENV WINEPREFIX=/home/appuser/.wine
ENV PATH="/opt/wine-devel/bin:/usr/games:${PATH}"

# Pre-initialize Wine prefix as appuser so first launch is instant and prompt-free
# Wait for wineserver to flush system.reg/user.reg before Docker ends the RUN layer
USER appuser
RUN DISPLAY= WINEDLLOVERRIDES="mscoree,mshtml=" wineboot --init && \
    DISPLAY= wineserver -w

USER root
WORKDIR /app

# Install CUPS client library (for Wine winspool.drv) and Ghostscript (PostScript -> PDF)
RUN apt-get update && apt-get install -y --no-install-recommends \
        libcups2 \
        ghostscript && \
    mkdir -p /etc/cups && \
    printf 'ServerName 127.0.0.1:6631\n' > /etc/cups/client.conf && \
    rm -rf /var/lib/apt/lists/*

# Install ONLYOFFICE Desktop Editors (native Linux Qt/CEF office suite)
RUN apt-get update && \
    curl -fsSL -o /tmp/onlyoffice-desktopeditors_amd64.deb \
        https://download.onlyoffice.com/install/desktop/editors/linux/onlyoffice-desktopeditors_amd64.deb && \
    apt-get install -y --no-install-recommends \
        /tmp/onlyoffice-desktopeditors_amd64.deb \
        fonts-liberation \
        fonts-crosextra-carlito \
        fonts-crosextra-caladea \
        dbus-x11 && \
    rm -f /tmp/onlyoffice-desktopeditors_amd64.deb && \
    rm -rf /var/lib/apt/lists/*

# Install PulseAudio daemon + ALSA-to-Pulse bridge for browser sound forwarding
RUN apt-get update && apt-get install -y --no-install-recommends \
        pulseaudio \
        pulseaudio-utils \
        libasound2-plugins && \
    printf 'pcm.!default { type pulse }\nctl.!default { type pulse }\n' > /etc/asound.conf && \
    rm -rf /var/lib/apt/lists/*
ENV PULSE_SERVER=unix:/tmp/pulse-native

# Copy helper scripts & entrypoint into base image (stable, rarely change)
COPY --chown=appuser:appuser scripts/ /app/scripts/
COPY --chown=appuser:appuser entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh /app/scripts/*.sh /app/scripts/*.tcl 2>/dev/null || true && \
    chown -R appuser:appuser /app /home/appuser

# ==============================================================================
# Stage 4: Final Runtime Assembly
# ==============================================================================
FROM base-wine AS runtime

WORKDIR /app

# 1. Apply compiled bridge binary (changes less frequently than frontend)
COPY --from=server-builder --chown=appuser:appuser /app/x11-bridge /app/x11-bridge

# 2. Finally apply Svelte 5 frontend assets (changes most frequently, maximizing cache hits)
COPY --from=frontend-builder --chown=appuser:appuser /app/client/dist /app/client/dist

USER appuser

# Expose network ports:
#   6080: Web UI & WebSocket endpoint (http://<host>:6080 and ws://<host>:6080/ws)
#   6010: X11 Display :10 (tcp://<host>:6010 for external DISPLAY=host:10 clients)
#   6631: Virtual IPP PDF printer (CUPS_SERVER=127.0.0.1:6631)
EXPOSE 6080 6010 6631

ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["/app/x11-bridge", "-bind", "0.0.0.0", "-ws-port", "6080", "-display", "10", "-static", "/app/client/dist"]

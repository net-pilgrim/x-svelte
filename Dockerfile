# Multi-stage layered Dockerfile for X-Svelte: In-Browser X11 Display Server
#
# Selectable runnable target layers (--target <layer>):
#   1. base       : Debian Bookworm + X11 apps + PulseAudio + IPP PDF + X-Svelte (lightweight, no Wine)
#   2. egl        : base + EGL 1.5 / OpenGL ES 3.0 -> Browser WebGL2 GPU offload shim (/opt/x-svelte/gl)
#   3. wine       : egl  + 64-bit Wine 11 (pre-initialized prefix)
#   4. onlyoffice : wine + ONLYOFFICE Desktop Editors (default final image)
#
# Heavy OS layers (os-base, os-wine, os-onlyoffice) stay below code COPYs so Go/C/Svelte
# rebuilds hit cache and never re-download Wine or ONLYOFFICE.

# ==============================================================================
# Builder 1: Go X11/WebSocket/Audio/IPP/GL Multiplexer Bridge
# ==============================================================================
FROM golang:1.23-bookworm AS server-builder
WORKDIR /app/server/go
COPY server/go/go.mod server/go/go.sum* ./
RUN go mod download || true
COPY server/go/ ./
RUN CGO_ENABLED=0 go build -ldflags="-s -w" -o /app/x11-bridge .

# ==============================================================================
# Builder 2: C EGL 1.5 / OpenGL ES 3.0 -> Browser WebGL2 Wire Shim
# ==============================================================================
FROM golang:1.23-bookworm AS glshim-builder
WORKDIR /app/server/glshim
COPY server/glshim/ ./
RUN make clean all && mkdir -p /opt/x-svelte/gl && cp -a libEGL.so* libGLESv2.so* libwayland-egl.so* /opt/x-svelte/gl/

# ==============================================================================
# Builder 3: Svelte 5 In-Browser X11 UI & Web Components
# ==============================================================================
FROM node:24-slim AS frontend-builder
WORKDIR /app/client
COPY client/package*.json ./
RUN npm install
COPY client/ ./
RUN npm run build

# ==============================================================================
# Cached OS Layer 1: Lightweight Linux + X11 + CUPS/GS + PulseAudio
# ==============================================================================
FROM debian:bookworm-slim AS os-base

ENV DEBIAN_FRONTEND=noninteractive
ENV DISPLAY=:10
ENV CUPS_SERVER=127.0.0.1:6631

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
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
        libcups2 \
        ghostscript \
        pulseaudio \
        pulseaudio-utils \
        libasound2-plugins && \
    mkdir -p /etc/cups && \
    printf 'ServerName 127.0.0.1:6631\n' > /etc/cups/client.conf && \
    printf 'pcm.!default { type pulse }\nctl.!default { type pulse }\n' > /etc/asound.conf && \
    rm -rf /var/lib/apt/lists/*

ENV PULSE_SERVER=unix:/tmp/pulse-native

# Unprivileged application user and X11 UNIX socket directory
RUN groupadd -g 1000 appuser && \
    useradd -u 1000 -g appuser -m -s /bin/bash appuser && \
    mkdir -p /tmp/.X11-unix && \
    chmod 1777 /tmp/.X11-unix

ENV HOME=/home/appuser
ENV PATH="/usr/games:${PATH}"

WORKDIR /app
COPY --chown=appuser:appuser scripts/ /app/scripts/
COPY --chown=appuser:appuser entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh /app/scripts/*.sh /app/scripts/*.tcl 2>/dev/null || true && \
    chown -R appuser:appuser /app /home/appuser

# ==============================================================================
# Cached OS Layer 2: 64-bit Wine 11 (pre-initialized prefix)
# ==============================================================================
FROM os-base AS os-wine

ENV WINEDEBUG=-all
ENV WINEPREFIX=/home/appuser/.wine
ENV PATH="/opt/wine-devel/bin:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends gnupg && \
    mkdir -pm755 /etc/apt/keyrings && \
    curl -fsSL https://dl.winehq.org/wine-builds/winehq.key -o /etc/apt/keyrings/winehq-archive.key && \
    curl -fsSL -o /etc/apt/sources.list.d/winehq-bookworm.sources https://dl.winehq.org/wine-builds/debian/dists/bookworm/winehq-bookworm.sources && \
    apt-get update && apt-get install -y --no-install-recommends wine-devel-amd64 && \
    curl -fsSL https://dl.winehq.org/wine-builds/debian/pool/main/w/wine/wine-devel_11.11~bookworm-1_amd64.deb -o /tmp/wine-devel.deb && \
    dpkg-deb -x /tmp/wine-devel.deb / && \
    rm -f /tmp/wine-devel.deb && \
    ln -s /opt/wine-devel/bin/* /usr/local/bin/ 2>/dev/null || true && \
    rm -rf /var/lib/apt/lists/*

USER appuser
RUN DISPLAY= WINEDLLOVERRIDES="mscoree,mshtml=" wineboot --init && \
    DISPLAY= wineserver -w
USER root

# ==============================================================================
# Cached OS Layer 3: ONLYOFFICE Desktop Editors
# ==============================================================================
FROM os-wine AS os-onlyoffice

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

# ==============================================================================
# Layer 1 (Runnable): base — Lightweight Linux + X11 + Audio + IPP + X-Svelte
# ==============================================================================
FROM os-base AS base

WORKDIR /app
COPY --from=server-builder --chown=appuser:appuser /app/x11-bridge /app/x11-bridge
COPY --from=frontend-builder --chown=appuser:appuser /app/client/dist /app/client/dist

USER appuser
EXPOSE 6080 6010 6631
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["/app/x11-bridge", "-bind", "0.0.0.0", "-ws-port", "6080", "-display", "10", "-static", "/app/client/dist"]

# ==============================================================================
# Layer 2 (Runnable): egl — base + EGL 1.5 / GLES 3.0 -> Browser WebGL2 Shim
# ==============================================================================
FROM base AS egl

COPY --from=glshim-builder --chown=appuser:appuser /opt/x-svelte/gl /opt/x-svelte/gl
ENV X_SVELTE_GL_SOCKET=/tmp/x-svelte-gl.sock

# ==============================================================================
# Layer 3 (Runnable): wine — egl + Wine 11
# ==============================================================================
FROM os-wine AS wine

WORKDIR /app
COPY --from=server-builder --chown=appuser:appuser /app/x11-bridge /app/x11-bridge
COPY --from=glshim-builder --chown=appuser:appuser /opt/x-svelte/gl /opt/x-svelte/gl
COPY --from=frontend-builder --chown=appuser:appuser /app/client/dist /app/client/dist
ENV X_SVELTE_GL_SOCKET=/tmp/x-svelte-gl.sock

USER appuser
EXPOSE 6080 6010 6631
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["/app/x11-bridge", "-bind", "0.0.0.0", "-ws-port", "6080", "-display", "10", "-static", "/app/client/dist"]

# ==============================================================================
# Layer 4 (Runnable, default): onlyoffice — wine + ONLYOFFICE Desktop Editors
# ==============================================================================
FROM os-onlyoffice AS onlyoffice

WORKDIR /app
COPY --from=server-builder --chown=appuser:appuser /app/x11-bridge /app/x11-bridge
COPY --from=glshim-builder --chown=appuser:appuser /opt/x-svelte/gl /opt/x-svelte/gl
COPY --from=frontend-builder --chown=appuser:appuser /app/client/dist /app/client/dist
ENV X_SVELTE_GL_SOCKET=/tmp/x-svelte-gl.sock

USER appuser
EXPOSE 6080 6010 6631
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["/app/x11-bridge", "-bind", "0.0.0.0", "-ws-port", "6080", "-display", "10", "-static", "/app/client/dist"]

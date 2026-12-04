# Multi-stage Dockerfile for X-Svelte using the Zig Server Bridge
# Stage 1: Build Svelte 5 frontend
FROM node:22-slim AS frontend-builder
WORKDIR /app/client
COPY client/package*.json ./
RUN npm install
COPY client/ ./
RUN npm run build

# Stage 2: Build Zig Server Bridge
FROM debian:bookworm-slim AS zig-builder
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates xz-utils && rm -rf /var/lib/apt/lists/*
WORKDIR /tmp
RUN curl -fsSL https://ziglang.org/download/0.13.0/zig-linux-x86_64-0.13.0.tar.xz | tar -xJ \
    && mv zig-linux-x86_64-0.13.0 /usr/local/zig \
    && ln -s /usr/local/zig/zig /usr/local/bin/zig
WORKDIR /app/server/zig
COPY server/zig/ ./
RUN zig build -Doptimize=ReleaseFast

# Stage 3: Runtime container with X11, Wine, Web & WebSocket Bridge
FROM debian:bookworm-slim AS runtime

ENV DEBIAN_FRONTEND=noninteractive
ENV DISPLAY=:10
ENV WINEPREFIX=/root/.wine
ENV WINEDEBUG=-all
ENV X_SVELTE_BIND=0.0.0.0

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

RUN WINEDLLOVERRIDES="mscoree,mshtml=" wineboot --init || true

WORKDIR /app
COPY --from=frontend-builder /app/client/dist /app/client/dist
COPY --from=zig-builder /app/server/zig/zig-out/bin/x11-bridge-zig /app/x11-bridge
COPY scripts/ /app/scripts/
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh /app/scripts/*.sh /app/scripts/*.tcl 2>/dev/null || true

RUN mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix

EXPOSE 6080 6010

ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["/app/x11-bridge"]

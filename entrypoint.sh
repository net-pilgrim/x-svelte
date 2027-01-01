#!/usr/bin/env bash
set -e

# Ensure X11 socket directory exists with proper permissions
mkdir -p /tmp/.X11-unix 2>/dev/null || true
chmod 1777 /tmp/.X11-unix 2>/dev/null || true
rm -f /tmp/.X11-unix/X10 /tmp/x-svelte-gl.sock 2>/dev/null || true

# Start headless PulseAudio with a pipe-sink FIFO for browser audio forwarding
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/xdg-runtime-$(id -u)}"
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}"
mkdir -p "$XDG_RUNTIME_DIR" 2>/dev/null || true
chmod 700 "$XDG_RUNTIME_DIR" 2>/dev/null || true
rm -f "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" 2>/dev/null || true
AUDIO_FIFO="${X_SVELTE_AUDIO_FIFO:-/tmp/x-svelte-audio.pcm}"
export PULSE_SERVER="${PULSE_SERVER:-unix:/tmp/pulse-native}"
rm -f /tmp/pulse-native "$AUDIO_FIFO" 2>/dev/null || true
if command -v pulseaudio >/dev/null 2>&1; then
  pulseaudio \
    --daemonize=yes \
    --disallow-exit \
    --exit-idle-time=-1 \
    --disallow-module-loading=no \
    --load="module-native-protocol-unix socket=/tmp/pulse-native auth-anonymous=1" \
    --load="module-pipe-sink sink_name=x_svelte_sink file=$AUDIO_FIFO format=s16le rate=48000 channels=2 use_system_clock_for_timing=yes" \
    -n >/dev/null 2>&1 || true
fi

# Ensure Wine environment is ready if Wine is installed and prefix is not pre-initialized
if command -v wineboot >/dev/null 2>&1 && [ ! -d "${WINEPREFIX:-$HOME/.wine}" ]; then
  echo "[entrypoint] Initializing Wine prefix in ${WINEPREFIX:-$HOME/.wine}..."
  DISPLAY= WINEDLLOVERRIDES="mscoree,mshtml=" wineboot --init >/dev/null 2>&1 || true
  DISPLAY= wineserver -w >/dev/null 2>&1 || true
fi

# Ensure shared transfer directory exists and map Wine's Documents folder to it when empty
FILES_DIR="${X_SVELTE_FILES_DIR:-$HOME/files}"
mkdir -p "$FILES_DIR" 2>/dev/null || true
WINE_DOCS="${WINEPREFIX:-$HOME/.wine}/drive_c/users/$(id -u -n 2>/dev/null || echo appuser)/Documents"
if [ -d "$WINE_DOCS" ] && [ ! -L "$WINE_DOCS" ] && [ -z "$(ls -A "$WINE_DOCS" 2>/dev/null)" ]; then
  rmdir "$WINE_DOCS" 2>/dev/null && ln -s "$FILES_DIR" "$WINE_DOCS" 2>/dev/null || true
fi

echo "=========================================================="
echo "   X-Svelte In-Browser X11 Display Server Container"
echo "=========================================================="
echo "  * Web UI & WebSocket endpoint : http://0.0.0.0:6080"
echo "  * X11 Display Socket          : DISPLAY=:10 (TCP 6010)"
echo "  * Wayland Display Socket      : ${XDG_RUNTIME_DIR}/${WAYLAND_DISPLAY} -> /ws/wayland"
echo "  * WebGL2 GPU Offload (GLES3)  : ${X_SVELTE_GL_SOCKET:-/tmp/x-svelte-gl.sock} -> /ws/gl"
echo "  * Wine & X11 Runtimes         : Ready"
echo "  * User                        : $(id -u -n 2>/dev/null || echo user) (UID $(id -u))"
echo "=========================================================="

exec "$@"

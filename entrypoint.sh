#!/usr/bin/env bash
set -e

# Ensure X11 socket directory exists with proper permissions
mkdir -p /tmp/.X11-unix 2>/dev/null || true
chmod 1777 /tmp/.X11-unix 2>/dev/null || true
rm -f /tmp/.X11-unix/X10 2>/dev/null || true

# Ensure Wine environment is ready if not pre-initialized
if [ ! -d "${WINEPREFIX:-$HOME/.wine}" ]; then
  echo "[entrypoint] Initializing Wine prefix in ${WINEPREFIX:-$HOME/.wine}..."
  WINEDLLOVERRIDES="mscoree,mshtml=" wineboot -i >/dev/null 2>&1 || true
fi

echo "=========================================================="
echo "   X-Svelte In-Browser X11 Display Server Container"
echo "=========================================================="
echo "  * Web UI & WebSocket endpoint : http://0.0.0.0:6080"
echo "  * X11 Display Socket          : DISPLAY=:10 (TCP 6010)"
echo "  * Wine & X11 Runtimes         : Ready"
echo "  * User                        : $(id -u -n 2>/dev/null || echo user) (UID $(id -u))"
echo "=========================================================="

exec "$@"

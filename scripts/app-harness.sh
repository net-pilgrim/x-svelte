#!/usr/bin/env bash
set -eo pipefail

DISPLAY_NUM="${DISPLAY_NUM:-10}"
export DISPLAY=":${DISPLAY_NUM}"
export PATH="/home/dsv/.local/bin:$PATH"
export LD_LIBRARY_PATH="/home/dsv/.local/lib:$LD_LIBRARY_PATH"
export XFILESEARCHPATH="/home/dsv/.local/share/X11/app-defaults/%N:/etc/X11/app-defaults/%N:/usr/share/X11/app-defaults/%N"
export XUSERFILESEARCHPATH="/home/dsv/.local/share/X11/app-defaults/%N"
export XAPPLRESDIR="/home/dsv/.local/share/X11/app-defaults"

HARNESS_PID_FILE="/tmp/x11_harness_pids.txt"

print_header() {
  echo "=========================================================="
  echo "         X-Svelte X11 App Test Harness (DISPLAY=:$DISPLAY_NUM)"
  echo "=========================================================="
}

cmd_list() {
  print_header
  echo "Available harness apps:"
  echo "  - xterm         : VT100 terminal emulator (Shell, PTY, Subwindow input)"
  echo "  - top           : htop/top terminal monitor inside xterm"
  echo "  - mc            : Midnight Commander full-screen terminal TUI"
  echo "  - xeyes         : Mouse tracking cursor follower (SHAPE extension)"
  echo "  - xcalc         : Athena widget calculator with subwindow button matrix"
  echo "  - xclock        : Analog clock with periodic Expose repainting"
  echo "  - xclock-dig    : Digital clock (-digital -update 1)"
  echo "  - xlogo         : Vector polygon & line rendering test"
  echo "  - xload         : Real-time system load graph monitor"
  echo "  - xedit         : Athena widget multiline text editor"
  echo "  - xgc           : Official X11 Graphics Capabilities test workbench"
  echo "  - oneko         : Interactive pointer-chasing cat animation"
  echo "  - xosview       : Multimeter system load & memory graph"
  echo "  - xev           : Event snooper & wire packet monitor"
  echo "  - xmessage      : Modal dialog window with Athena label & buttons"
  echo "  - tk_demo       : Interactive Tcl/Tk 8.6 Studio with buttons, entry, canvas"
  echo "  - wish          : Tcl/Tk windowing interactive shell"
  echo "  - winemine      : Windows Minesweeper running under Wine"
  echo "  - notepad       : Windows Notepad text editor under Wine"
  echo "  - winecfg       : Wine graphical configuration control panel"
  echo "  - winefile      : Windows File Manager under Wine"
}

cmd_launch() {
  local app="$1"
  echo -n "[Harness] Starting '$app'... "

  # Try bridge HTTP API first if reachable
  if curl -s -f "http://localhost:6080/api/status" >/dev/null 2>&1; then
    local res
    res=$(curl -s "http://localhost:6080/api/launch?app=${app}")
    if [[ "$res" == *"launched"* ]]; then
      echo "OK (via bridge daemon)"
      return 0
    fi
  fi

  case "$app" in
    xterm)
      nohup xterm </dev/null &>/dev/null &
      ;;
    top)
      nohup xterm -title "xterm (top)" -e top </dev/null &>/dev/null &
      ;;
    mc)
      nohup xterm -title "xterm (Midnight Commander)" -e mc </dev/null &>/dev/null &
      ;;
    xeyes)
      nohup xeyes </dev/null &>/dev/null &
      ;;
    xcalc)
      nohup xcalc </dev/null &>/dev/null &
      ;;
    xclock)
      nohup xclock </dev/null &>/dev/null &
      ;;
    xclock-dig)
      nohup xclock -digital -update 1 </dev/null &>/dev/null &
      ;;
    xlogo)
      nohup xlogo </dev/null &>/dev/null &
      ;;
    xload)
      nohup xload </dev/null &>/dev/null &
      ;;
    xedit)
      nohup xedit -xrm "*geometry: 500x400" </dev/null &>/dev/null &
      ;;
    xgc)
      nohup xgc </dev/null &>/dev/null &
      ;;
    oneko)
      nohup oneko </dev/null &>/dev/null &
      ;;
    xosview)
      nohup xosview </dev/null &>/dev/null &
      ;;
    xev)
      nohup xev </dev/null &>/dev/null &
      ;;
    xmessage)
      nohup xmessage -center "Hello from X-Svelte App Harness!" </dev/null &>/dev/null &
      ;;
    tk_demo)
      nohup wish /home/dsv/work/x-svelte/scripts/tk_demo.tcl </dev/null &>/dev/null &
      ;;
    wish)
      nohup wish </dev/null &>/dev/null &
      ;;
    winemine)
      nohup wine winemine.exe </dev/null &>/dev/null &
      ;;
    notepad)
      nohup wine notepad.exe </dev/null &>/dev/null &
      ;;
    winecfg)
      nohup wine winecfg.exe </dev/null &>/dev/null &
      ;;
    winefile)
      nohup wine winefile.exe </dev/null &>/dev/null &
      ;;
    *)
      echo "Unknown app: $app"
      return 1
      ;;
  esac

  local pid=$!
  disown "$pid" 2>/dev/null || true
  echo "$pid" >> "$HARNESS_PID_FILE"
  sleep 0.4

  if kill -0 "$pid" 2>/dev/null; then
    echo "OK (PID: $pid)"
  else
    echo "FAILED"
    return 1
  fi
}

cmd_suite() {
  print_header
  echo "[Harness] Launching curated multi-app test suite..."
  cmd_launch xlogo
  cmd_launch xclock
  cmd_launch xeyes
  cmd_launch xcalc
  cmd_launch xterm
  echo ""
  echo "Suite launched! Check browser at http://localhost:6080"
}

cmd_kill() {
  print_header
  echo "[Harness] Cleaning up launched test apps..."

  # Try bridge kill-all endpoint first
  if curl -s -f "http://localhost:6080/api/status" >/dev/null 2>&1; then
    curl -s "http://localhost:6080/api/kill-all" >/dev/null 2>&1 || true
  fi

  if [ -f "$HARNESS_PID_FILE" ]; then
    while read -r pid; do
      if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
        echo "Terminating PID $pid..."
        kill -15 "$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
      fi
    done < "$HARNESS_PID_FILE"
    rm -f "$HARNESS_PID_FILE"
  fi
  # Also terminate known harness process names associated with :10
  pkill -f "xeyes" || true
  pkill -f "xcalc" || true
  pkill -f "xclock" || true
  pkill -f "xlogo" || true
  pkill -f "xload" || true
  pkill -f "xedit" || true
  pkill -f "xgc" || true
  pkill -f "oneko" || true
  pkill -f "xosview" || true
  pkill -f "xev" || true
  echo "All test apps stopped."
}

cmd_status() {
  print_header
  echo "Checking running apps on DISPLAY=:$DISPLAY_NUM:"
  ps aux | grep -E "xterm|xeyes|xcalc|xclock|xlogo|xload|xedit|xgc|oneko|xosview|xev" | grep -v grep || echo "No harness apps running."
}

case "${1:-suite}" in
  list)
    cmd_list
    ;;
  run|launch)
    shift
    cmd_launch "$@"
    ;;
  suite)
    cmd_suite
    ;;
  kill|clean)
    cmd_kill
    ;;
  status)
    cmd_status
    ;;
  *)
    echo "Usage: $0 {suite|launch <app>|list|kill|status}"
    exit 1
    ;;
esac

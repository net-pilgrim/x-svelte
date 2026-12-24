#!/bin/sh
set -e

if ! grep -q '^x-svelte:' /etc/group 2>/dev/null; then
  if command -v groupadd >/dev/null 2>&1; then
    groupadd --system x-svelte
  elif command -v addgroup >/dev/null 2>&1; then
    addgroup -S x-svelte
  fi
fi

if ! id x-svelte >/dev/null 2>&1; then
  # /bin/sh shell keeps GUI terminals (e.g. xterm) working while account stays password-locked
  if command -v useradd >/dev/null 2>&1; then
    useradd -r -g x-svelte -d /var/lib/x-svelte -M -s /bin/sh x-svelte
  elif command -v adduser >/dev/null 2>&1; then
    adduser -S -D -H -h /var/lib/x-svelte -s /bin/sh -G x-svelte x-svelte
  fi
fi

mkdir -p /var/lib/x-svelte/files
chown x-svelte:x-svelte /var/lib/x-svelte /var/lib/x-svelte/files

if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  systemctl daemon-reload >/dev/null 2>&1 || true
fi

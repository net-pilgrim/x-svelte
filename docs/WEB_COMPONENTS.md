# X-Svelte Web Components & White-Label Embedding

X-Svelte ships two native Web Components compiled directly from Svelte 5 into a single self-contained ES module: **`/x-svelte-elements.js`** (built into `client/dist/x-svelte-elements.js` alongside the standalone PWA).

| Element | Purpose |
| :--- | :--- |
| **`<x-svelte-display>`** | Headless embeddable X11 display host (windows, canvas/WebGL rendering, pointer/keyboard/IME, clipboard, print). No dock or taskbar — build your own host chrome around it. |
| **`<x-svelte-shell>`** | Full white-label desktop wrapping `<x-svelte-display>` with dock, taskbar, app drawer, file transfer, clipboard, and logs. Customizable via CSS variables, slots, and `config-url` / `config`. |

Both elements use open Shadow DOM, create their own isolated `X11Server` instance, size automatically to their host container via `ResizeObserver`, and clean up WebSockets/timers on disconnect.

---

## Quick Start

Import the bundle served by `x11-bridge` (or your reverse proxy) and drop either tag into any HTML, React, Vue, or Angular app:

```html
<script type="module" src="/x-svelte-elements.js"></script>

<!-- Option A: White-labeled desktop shell -->
<x-svelte-shell
  brand-title="Acme Workspace"
  config-url="/acme-config.json"
  style="height: 100vh; --xs-accent: #38bdf8;"
></x-svelte-shell>

<!-- Option B: Embedded display inside your own app layout -->
<x-svelte-display
  id="x11"
  api-base="/x11"
  style="width: 100%; height: 600px;"
></x-svelte-display>
```

Build the bundle locally:

```bash
cd client
npm run build           # builds standalone PWA + dist/x-svelte-elements.js
npm run build:elements  # builds only dist/x-svelte-elements.js
```

---

## `<x-svelte-display>` Reference

### Attributes & Properties

| Attribute | Property | Default | Description |
| :--- | :--- | :--- | :--- |
| `ws-url` | `wsUrl` | derived | Explicit WebSocket endpoint (e.g. `wss://app.example.com/x11/ws`). **Reactive**: changing `ws-url` (or `api-base`) flushes the previous session, clears local X11 state, and reconnects to the new host. If omitted, derived from `api-base` or current origin. |
| `api-base` | `apiBase` | `""` | Base path/URL prefix for `/api/*` and default `/ws` (e.g. `/x11` when mounted behind a subpath reverse proxy). **Reactive** — changing it switches both API calls and the WebSocket connection to the new host. |
| `auto-connect` | `autoConnect` | `"true"` | Automatically fetch `/api/session` and open the WebSocket on mount. Set `"false"` to call `connect()` manually. |
| `capture-global-keys` | `captureGlobalKeys` | `"false"` | When `"false"`, keyboard and paste events are only captured while `<x-svelte-display>` has focus, leaving host app inputs and shortcuts untouched. Set `"true"` for full-page apps. |
| `auto-print` | `autoPrint` | `"true"` | Automatically open the browser print dialog when a virtual IPP PDF job arrives. Set `"false"` and listen to `x11-print` to handle printing yourself. |
| `audio` | `audio` | `"true"` | Connect to the dedicated `/ws/audio` PulseAudio PCM stream (and play X11 Bell via Web Audio). Auto-unlocks on the first user click/keypress; set `"false"` to disable audio. |

### Methods

- `connect(wsUrl?: string): Promise<void>` — Establish session cookie and connect WebSocket.
- `disconnect(): void` — Close WebSocket and pause auto-reconnect.
- `launch(app: string): Promise<object>` — Call `/api/launch?app=<app>`.
- `killAll(): Promise<object>` — Call `/api/kill-all`.
- `focusWindow(id: number): void` — Restore (if minimized) and focus an X11 window.
- `focusInput(): void` — Focus the hidden IME/keyboard capture input.
- `getWindows(): X11WindowSummary[]` — Snapshot of current mapped windows (`id`, `title`, `x`, `y`, `width`, `height`, `minimized`, `maximized`, `active`).
- `getSessionInfo(): StoredHostSession | null` — Lightweight process/session metadata persisted in `sessionStorage` for the current `ws-url` (`sessionId`, `clientIds`, `launchedApps`, `windows` — no rendered pixels).
- `setAudioMuted(muted: boolean)` / `isAudioMuted(): boolean` — Mute or unmute remote PulseAudio & X11 Bell output.
- `getServer(): X11Server` — Access the underlying `X11Server` instance.

### Events

All events bubble and cross Shadow DOM (`bubbles: true, composed: true`):

| Event | `event.detail` | When |
| :--- | :--- | :--- |
| `x11-connect` | `undefined` | WebSocket bridge connected. |
| `x11-disconnect` | `undefined` | WebSocket bridge disconnected. |
| `x11-windows` | `{ windows: X11WindowSummary[] }` | Mapped window list, titles, or active/minimized state changed. |
| `x11-print` | `{ job: { id, title, url, bytes } }` | New PDF print job received from virtual IPP printer. |
| `x11-superseded` | `undefined` | Another tab took over this X11 session. |
| `x11-toast` | `{ message: string }` | Status notification (e.g. clipboard sync). |

### Slot

- Default `<slot>` renders inside the workspace area behind/with X11 windows (useful for a custom empty state or HUD).

---

## `<x-svelte-shell>` Reference

`<x-svelte-shell>` wraps `<x-svelte-display>` and supports all of its attributes (`ws-url`, `api-base`, `auto-connect`, `capture-global-keys`, `auto-print`, `audio`), events (`x11-connect`, `x11-disconnect`, `x11-windows`, `x11-print`, `x11-superseded`), and core methods (`connect`, `disconnect`, `launch`, `killAll`, `focusWindow`, `getWindows`, `getSessionInfo`, `setAudioMuted`, `isAudioMuted`, `getServer`), plus:

### Additional Attributes & Properties

| Attribute | Property | Default | Description |
| :--- | :--- | :--- | :--- |
| `config-url` | `configUrl` | `""` | URL to a custom `config.json` (defaults to `<api-base>/config.json`). |
| `config` | `config` | `null` | Inline `WMConfig` object (JS property) or JSON string overriding `config-url`. |
| `brand-title` | `brandTitle` | `"X11 Applications"` | Title shown in the application drawer header. |
| `brand-icon` | `brandIcon` | Svelte icon | Image URL or data URI used for the dock launcher button and drawer header. |
| `show-dock` | `showDock` | `"true"` | Show or hide the left dock (`"false"` collapses dock width to `0`). |
| `show-taskbar` | `showTaskbar` | `"true"` | Show or hide the bottom taskbar (`"false"` collapses taskbar height to `0`). |

### Additional Methods

- `toggleAppDrawer(open?: boolean)`
- `toggleFilesDrawer(open?: boolean)`
- `toggleClipboardDrawer(open?: boolean)`
- `toggleLogsDrawer(open?: boolean)`

### Slots

`<x-svelte-shell>` uses a CSS Grid layout so any slotted chrome automatically resizes the X11 display workspace (and triggers X11 RandR resize) without overlapping windows or drawers:

| Slot | Behavior |
| :--- | :--- |
| `slot="header"` | Optional top bar spanning the full width (collapses to `0px` when unused). |
| `slot="dock"` | Replaces the default left dock with your own sidebar/launcher of any width. |
| `slot="sidebar"` | Optional right sidebar beside the X11 workspace (collapses to `0px` when unused). |
| `slot="taskbar"` | Replaces the default bottom taskbar with your own taskbar of any height. |
| `slot="empty-state"` | Replaces the default welcome card shown when no X11 windows are open. |
| `slot="dock-extra"` | Appends items into the default left dock (when not replacing `slot="dock"`). |
| `slot="taskbar-extra"` | Appends items into the default bottom taskbar (when not replacing `slot="taskbar"`). |

```html
<x-svelte-shell id="shell">
  <header slot="header">My Top Bar</header>
  <nav slot="dock">My Left Sidebar</nav>
  <aside slot="sidebar">My Right Inspector</aside>
  <footer slot="taskbar">My Custom Taskbar</footer>
</x-svelte-shell>
```

### CSS Custom Properties & Parts

Theme either element from the host page without touching internal code:

```css
x-svelte-shell {
  --xs-bg: radial-gradient(circle at 30% 20%, #102a43 0%, #0b1220 100%);
  --xs-display-bg: transparent;
  --xs-dock-bg: rgba(11, 18, 32, 0.85);
  --xs-taskbar-bg: rgba(11, 18, 32, 0.88);
  --xs-drawer-bg: rgba(16, 42, 67, 0.9);
  --xs-window-bg: rgba(15, 23, 42, 0.9);
  --xs-window-radius: 8px;
  --xs-titlebar-bg: rgba(15, 23, 42, 0.85);
  --xs-titlebar-active-bg: rgba(30, 58, 95, 0.92);
  --xs-accent: #38bdf8;
  --xs-text: #e2e8f0;
  --xs-danger: #fb7185;
  --xs-font-family: system-ui, sans-serif;
  --wm-dock-width: 58px;
  --wm-titlebar-height: 34px;
}
```

Exposed CSS shadow parts on `<x-svelte-shell>`: `::part(dock)`, `::part(workspace)`, `::part(taskbar)`, `::part(drawer)`.

---

## Auth, Host Switching & Session Persistence

- **Same-origin deployment (recommended):** Serve your host portal and X-Svelte behind the same Ingress/reverse proxy (e.g. `https://portal.corp.internal/` and `https://portal.corp.internal/x11/` with `api-base="/x11"`). SSO/OIDC cookies and X-Svelte's `HttpOnly` session cookie (`x_svelte_sid`) flow automatically with zero CORS or token-passing glue.
- **Per-host `sessionStorage` persistence (no rendered pixels):** Each host's lightweight session & process info (`sessionId`, `clientIds`, `launchedApps`, and mapped window metadata) is stored in `sessionStorage` keyed on the normalized `ws-url` (`x_svelte_session:<wsUrl>`). On WebSocket connect, `sessionId` is also sent via `Sec-WebSocket-Protocol: x-svelte-sid.<id>` so `x11-bridge` restores running X11 processes even across hostnames/ports without shared cookies. Window canvas PNGs are omitted from checkpoints — reconnected windows repaint live via X11 `Expose`. Use `listStoredHostSessions()` from `/x-svelte-elements.js` to inspect cached host sessions in a multi-host sidebar.
- **Keyboard focus safety:** Keep `capture-global-keys="false"` (the default) when embedding `<x-svelte-display>` or `<x-svelte-shell>` inside a larger app so host inputs and shortcuts keep working. Only set `capture-global-keys="true"` when X-Svelte owns the full viewport.

---

## Integrating with React & Vue

X-Svelte’s custom elements are designed around standard DOM primitives so they drop directly into **React**, **Vue**, **Angular**, or plain HTML apps without a framework-specific wrapper:

- **Zero framework or bundler lock-in:** `/x-svelte-elements.js` is a single self-contained ES module—the host React or Vue app does not install Svelte or add Svelte bundler plugins.
- **Zero host re-render overhead:** High-frequency X11 wire traffic, Canvas 2D draws, WebGL2 frames, and `/ws/audio` PCM streaming stay inside the element’s own `X11Server` instance. React/Vue only see coarse lifecycle events (`x11-connect`, `x11-windows`, `x11-print`), so 60 FPS rendering never triggers host reconciler churn.
- **Style isolation + native theming:** Open Shadow DOM prevents host CSS frameworks (**Tailwind, MUI, Bootstrap, Ant Design, Vuetify**) from breaking X11 window frames or dock layout, while CSS custom properties (`--xs-*`) and `::part(...)` still let you theme from the host page.
- **Host components work natively inside `<slot>`s:** Slotted chrome (`slot="header"`, `slot="dock"`, `slot="sidebar"`, `slot="taskbar"`, `slot="empty-state"`) remains in the **Light DOM**, keeping full access to React Context/Redux/Zustand, Vue Pinia/Router, and host styles while `<x-svelte-shell>` positions it in CSS Grid and resizes X11 RandR around it via `ResizeObserver`.
- **Safe focus & clean lifecycle:** `capture-global-keys="false"` leaves host inputs and shortcuts untouched until focused, unmounting automatically tears down `/ws` and `/ws/audio`, and string-typed attributes + `{ bubbles: true, composed: true }` custom events work across React 18/19 and Vue 3.

### Vue 3 Example

Configure Vite’s Vue plugin so `<x-svelte-*>` tags are treated as native custom elements:

```ts
// vite.config.ts
vue({
  template: {
    compilerOptions: {
      isCustomElement: (tag) => tag.startsWith('x-svelte-'),
    },
  },
})
```

```vue
<script setup lang="ts">
import { ref } from 'vue';
import '/x-svelte-elements.js';

const display = ref<any>(null);
const windows = ref<any[]>([]);
</script>

<template>
  <x-svelte-display
    ref="display"
    api-base="/x11"
    capture-global-keys="false"
    @x11-windows="windows = $event.detail.windows"
  />
  <button @click="display?.launch('onlyoffice')">Launch Office</button>
</template>
```

### React Example (React 18 & 19)

React 19 supports custom event listeners directly; for React 18 compatibility, bind custom events on a `ref` in `useEffect`:

```tsx
import { useEffect, useRef, useState } from 'react';
import '/x-svelte-elements.js';

export function RemoteAppPane() {
  const ref = useRef<any>(null);
  const [windows, setWindows] = useState<any[]>([]);

  useEffect(() => {
    const el = ref.current;
    const onWindows = (e: Event) => {
      setWindows((e as CustomEvent).detail.windows);
    };
    el?.addEventListener('x11-windows', onWindows);
    return () => el?.removeEventListener('x11-windows', onWindows);
  }, []);

  return (
    <x-svelte-shell ref={ref} api-base="/x11" brand-title="Acme Portal">
      {/* Normal React component in Light DOM with full Context, Router & Tailwind access */}
      <MyReactHeader
        slot="header"
        windows={windows}
        onLaunch={(id: string) => ref.current?.launch(id)}
      />
    </x-svelte-shell>
  );
}
```

---

## Runnable Examples

See the ready-to-use demos in [`examples/`](../examples/):

- [`examples/whitelabel-shell.html`](../examples/whitelabel-shell.html) — Full white-labeled `<x-svelte-shell>` with custom CSS variables, programmatic `config`, and custom `empty-state` / `taskbar-extra` slots.
- [`examples/custom-chrome-shell.html`](../examples/custom-chrome-shell.html) — `<x-svelte-shell>` with completely replaced `slot="header"`, `slot="dock"`, `slot="sidebar"`, and `slot="taskbar"` injected from host HTML.
- [`examples/embedded-display.html`](../examples/embedded-display.html) — Headless `<x-svelte-display>` embedded inside a host dashboard with a live window switcher and host search input.

To try them locally with `docker compose up -d --build`, `docker-compose.yml` mounts `examples/` read-only at `/examples/`, so you can open:

- `http://localhost:6080/examples/whitelabel-shell.html`
- `http://localhost:6080/examples/custom-chrome-shell.html`
- `http://localhost:6080/examples/embedded-display.html`

---

## Commercial & OEM Embedding

`/x-svelte-elements.js` is available under **AGPL-3.0** for open-source and internal evaluation use. If you white-label `<x-svelte-shell>` for proprietary internal portals or embed `<x-svelte-display>` inside a commercial SaaS product or appliance, see [PRICING.md](../PRICING.md) for perpetual cluster/org-wide licenses and OEM/ISV agreements.

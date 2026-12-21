# X-Svelte Client (In-Browser X11 Display Server & Web Components)

This package contains the **Svelte 5 + TypeScript** browser runtime for X-Svelte, built with Vite into two outputs under `client/dist/`:

1. **Standalone PWA Desktop (`index.html`, `manifest.webmanifest`, `sw.js`)** — Full rootless X11 desktop environment with dock, taskbar, app drawer, file transfer, clipboard manager, print toasts, PulseAudio player, and protocol wire inspector.
2. **Embeddable Web Components (`x-svelte-elements.js`)** — Self-contained ES module registering `<x-svelte-display>` and `<x-svelte-shell>` custom elements for white-labeling and embedding into React, Vue, Angular, or plain HTML portals.

---

## Scripts

```bash
npm install

# Start Vite dev server (proxies /ws and /api to x11-bridge)
npm run dev

# Build both the standalone PWA and dist/x-svelte-elements.js
npm run build

# Build only the standalone PWA or only the Web Components bundle
npm run build:app
npm run build:elements

# Run Svelte 5 & TypeScript type checks
npm run check
```

---

## Key Directories

- `src/x11/` — Core X11 R6/R7 display server state machine (`server.svelte.ts`), typed request decoders (`requests.ts`), modular opcode handlers (`handlers/`), Canvas 2D & RENDER rasterizer (`render.ts`), Indirect GLX → WebGL2 engine (`webgl_glx.ts`), `/ws/audio` AudioWorklet player & X11 Bell synth (`audio.ts`), and international keyboard/XKB maps (`keysyms.ts`).
- `src/components/` — Reusable Svelte 5 UI (`Display.svelte`, `Desktop.svelte`, `Window.svelte`).
- `src/elements/` — Custom element wrappers (`XDisplay.ce.svelte`, `XShell.ce.svelte`, `index.ts`) compiled via `vite.elements.config.ts`.
- `src/config/wm-config.ts` & `public/config.json` — Declarative dock, context menu, welcome card, and categorized app catalog configuration.

---

## Further Reading

- [Root README & Architecture](../README.md)
- [Web Components & White-Label Embedding Guide](../docs/WEB_COMPONENTS.md)
- [Platform Comparison (`VS.md`)](../VS.md)
- [Commercial Licensing & Pricing (`PRICING.md`)](../PRICING.md)

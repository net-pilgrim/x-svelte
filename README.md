# X-Svelte: In-Browser X11 & Wayland Display Server via WebSocket

An in-browser **X11 Release 6/7 display server and Wayland compositor** written in **TypeScript** and **Svelte 5**, paired with a thin **Go** WebSocket multiplexing bridge daemon and a C **EGL/GLES3/Wayland-EGL → WebGL2** offload shim.

![Demo](https://github.com/user-attachments/assets/2caf1203-5a70-4de3-8b37-9baa0a54c450)

X-Svelte runs standard Linux X11 apps (`xterm`, `xeyes`, `xcalc`, `xgc`, `oneko`, Tcl/Tk `wish`), native **Wayland** apps (`foot`, `weston-simple-shm`, `weston-simple-egl`, GTK/Qt/Wine-Wayland), heavier Qt/CEF desktop apps such as **ONLYOFFICE Desktop Editors**, OpenGL 1.x/2.1 (`glxgears` via Indirect GLX → WebGL2) and OpenGL ES 3.0 (`es2gears_x11`, `weston-simple-egl` via `glshim` → WebGL2), and Windows Win32 apps through **Wine 11** (`notepad.exe`, `winemine.exe`, `wordpad.exe`, `winecfg.exe`, `winefile.exe`, `regedit.exe`)—all directly inside a web browser without `Xorg`, `Xvfb`, `Weston`, or server-side video encoding.

> **Note on performance & scope:** X-Svelte has not been formally benchmarked at scale. Because the X11 wire protocol is round-trip sensitive, responsiveness is best on local or low-latency networks and varies depending on the application toolkit.

> **Guides & Documentation:** [Platform Comparison (`VS.md`)](VS.md) · [Web Components & White-Label Embedding](docs/WEB_COMPONENTS.md) · [Multi-Tenant Kubernetes Architecture](docs/MULTI_TENANT_ARCHITECTURE.md) · [Client Package Guide](client/README.md)

---

## Features

### Graphics, 2D Compositing & WebGL2 3D Rendering
- **Native X11 Drawing (No Video Stream)**: Instead of capturing a server framebuffer like VNC or RDP, remote applications send X11 drawing commands (`PolyPoint`, `PolyLine`, `PolySegment`, `PolyRectangle`, `PolyArc`, `FillPoly`, `PolyFillArc`, `ImageText8/16`, `PutImage`, `CopyArea`), and the browser draws them on HTML5 **Canvas 2D** with `devicePixelRatio` awareness.
- **X11 RENDER v0.10 Extension**: Implements RENDER operations used by Xft, Cairo, GTK, and Qt, including Porter-Duff `PictOp` compositing operators, solid fills, linear and radial gradients, 2D affine transforms, nearest/bilinear filters, trapezoid rasterization, clip rectangles, and client-side anti-aliased glyph sets (`CompositeGlyphs8/16/32`).
- **Legacy 3D OpenGL & Modern EGL/GLES3 → WebGL2**: Translates OpenGL 1.x / 2.1 indirect GLX streams (`webgl_glx.ts`) and container EGL 1.5 / OpenGL ES 3.0 / `libwayland-egl` streams (`server/glshim` → `/ws/gl?compress=zstd` → `gl_remote.ts`) directly onto the user's browser **WebGL2** GPU with zero server pixel copies and 60 Hz swap pacing.
- **In-Browser Wayland Compositor (`/ws/wayland`)**: Implements core Wayland (`wl_shm`, `wl_surface`, `wl_subcompositor`, `wl_seat`, `wl_output`, `wl_data_device_manager`), `xdg-shell` (`xdg_toplevel`, `xdg_popup`), server-side decorations (`zxdg_decoration_manager_v1`), and HiDPI fractional scaling (`wp_fractional_scale_manager_v1`) directly in the browser alongside X11 windows. The thin Go bridge unwraps `SCM_RIGHTS` FDs, `mmap`s `wl_shm_pool`s read-only, slices damaged rects with lightweight 8-byte/row vertical scroll-shift detection (`wlMsgScrollCopy`), and bridges XKB keymap & clipboard FDs.
- **Non-Rectangular Shaped Windows (`SHAPE` v1.1)**: Supports window cutout shape masks for irregular windows such as `xeyes` and `oneko`.

### Transport Compression & Adaptive Encoding
- **Zstandard (`zstd`) WebSocket Framing**: Compresses binary WebSocket frames (≥128 bytes) end-to-end using `klauspost/compress/zstd` on the Go bridge and `fzstd` in the browser (`?compress=zstd`), falling back to per-message deflate when not enabled.
- **Adaptive JPEG `PutImage` Encoding**: The Go bridge inspects large (≥128×128 px) 24/32-bit `ZPixmap` `PutImage` requests with a 16×16 entropy and alpha scan:
  - High-entropy opaque regions (photos, media, scrolling content) are JPEG-encoded (`MsgImageBlit`) at Q85 (dropping to Q75 during burst updates) when at least 4× smaller than raw pixels.
  - Low-entropy UI/text and translucent 32-bit ARGB regions (such as GTK CSD shadows) stay lossless via `zstd`.
- **Bandwidth Widget & Wire Protocol Inspector**: Taskbar widget showing live RX/TX throughput (`↓ / ↑` bytes/sec) and session totals, alongside a toggleable **X11 Protocol Wire Activity** log drawer.

### Session Persistence, Checkpointing & Reload Recovery
- **Survives Page Refreshes & Network Drops**: Disconnecting or refreshing the browser tab does not kill running X11 or Wine applications. The Go bridge keeps open X11 client sockets until reconnect.
- **Checkpointing + Write-Ahead Log (WAL)**: The browser periodically snapshots X11 protocol/window state to the bridge (`MsgCheckpoint`). On reconnect, the bridge replays the latest checkpoint followed by subsequent WAL frames (`MsgRestore` → `MsgWalFrame` → `MsgRestoreDone`) and re-exposes mapped windows.
- **TCP Backpressure**: Caps the in-memory WAL at 32 MB and enforces an 8 MB in-flight unacknowledged frame window (`MsgAck`), applying TCP backpressure to X11 clients when a browser is slow or temporarily disconnected.
- **Single-Owner Session Enforcement & Cross-Host Restore**: Uses an `HttpOnly`, `SameSite=Lax` cookie (`x_svelte_sid`) plus `Sec-WebSocket-Protocol: x-svelte-sid.<hex>` subprotocol restore (backed by per-host `sessionStorage` metadata) so reconnects and multi-host switches preserve running X11 processes across hostnames/ports. Opening a second tab supersedes the older tab (WebSocket close code `4001`, showing a **"Take Over Session"** banner), while other browsers are blocked from taking over an active session (`4003`).

### Rootless Window Management & Desktop Environment
- **Svelte 5 Window Compositor**: Each top-level X11 window maps to a Svelte 5 component with frosted-glass (`backdrop-filter: blur`) titlebars, focus management, dragging, 8-way edge/corner resizing, maximize/restore, minimize, and ICCCM `WM_DELETE_WINDOW` close handling.
- **WindowMaker-Style Left Dock**: 48px translucent left-edge dock with rounded tiles, running-app green LED indicators (click to focus an existing window or launch a new instance), and an **Apps** launcher.
- **Desktop Right-Click Root Menu & Taskbar**: Context menu for app launching, running-state indicators, sanity suite execution, and process termination; bottom taskbar with active window buttons (honoring `_NET_WM_STATE_SKIP_TASKBAR`), keyboard/IME controls, live bandwidth, client/window counts, and clock.
- **Categorized Application Drawer & Sanity Suite**: Launch pre-configured Linux, Tcl/Tk, OpenGL, and Wine apps, run custom allowlisted commands, launch the 5-app Sanity Suite (`xlogo`, `xclock`, `xeyes`, `xcalc`, `xterm`), or terminate all running apps at once.
- **JSON-Driven Customization (`config.json`)**: Declaratively configure pinned dock icons, context menus, categorized app catalogs, and whether to display the initial welcome popup (`"enabled": false`).
- **Embeddable Web Components & White-Labeling**: Ships native `<x-svelte-display>` (headless embeddable display) and `<x-svelte-shell>` (customizable desktop shell) custom elements in `/x-svelte-elements.js`, themed with CSS custom properties and slots. See [docs/WEB_COMPONENTS.md](docs/WEB_COMPONENTS.md).
- **Progressive Web App (PWA)**: Includes `manifest.webmanifest` and a Service Worker (`sw.js`) so X-Svelte can be installed as a standalone web app with cached static assets and network-first HTML/config loading.

### Input, International Keyboards, IME & Scrolling
- **XInput2 (XI2) & XKB Support**: Implements XI2 device enumeration, event selection, pointer queries/warping, focus, and device grabs alongside XKB keymap (`GetMap`), state, and controls.
- **Multi-Layout Keyboard Switcher + Dynamic Unicode Keycodes**: Taskbar dropdown supporting 8 keyboard presets — **Auto (Host OS)**, **English (US)**, **English (UK)**, **German (QWERTZ)**, **French (AZERTY)**, **Spanish (QWERTY)**, **Hebrew (SI-1452)**, and **Russian (ЙЦУКЕН)** — plus dynamic keycode slot binding (`200..250`) with live `MappingNotify` & `XkbMapNotify` broadcasts for arbitrary Unicode characters.
- **IME & Mobile Keyboard Support**: Dedicated composition textarea and taskbar **IME focus button** enabling CJK/dead-key IME text composition and mobile virtual keyboards.
- **Vertical & Horizontal Wheel / Trackpad Scrolling**: Accumulates pixel/line/page wheel deltas into X11 scroll button presses (`4`/`5` vertical, `6`/`7` horizontal), including delivery to active pointer grabs.
- **Active Pointer & Keyboard Grabs**: Handles `GrabPointer`, `UngrabPointer`, `GrabKeyboard`, and `UngrabKeyboard` for dropdown menus, tooltips, and modal dialogs (including Wine menu tracking loops).

### Bidirectional Clipboard (Text, PNG Images & Large INCR)
- **Host ↔ X11/Wine Sync**: Transfers **UTF-8 text** and **PNG images (`image/png`)** between the browser clipboard and remote X11/Wine apps via `SetSelectionOwner`, `GetSelectionOwner`, `ConvertSelection`, and `SelectionNotify` (including `Ctrl+V` host paste interception).
- **Large `INCR` Transfers**: Supports X11 incremental (`INCR`) clipboard transfers up to 16 MB for large documents and screenshots.
- **Clipboard Manager Drawer**: View and edit synced text, preview synced PNG images, and trigger **Paste from Host**, **Copy to Host**, or **Clear**.

### Drag-and-Drop File Transfer Manager
- **Desktop Drag-and-Drop Upload**: Drop files onto the desktop workspace (or use the **Files** dock drawer) to upload files (up to 100 MB per request) into the shared transfer directory (`~/files` by default, configurable via `-files-dir` / `X_SVELTE_FILES_DIR`).
- **Browse, Download & Delete**: Navigate subdirectories, download saved outputs, and remove files through `/api/files`, `/api/files/upload`, and `/api/files/download`.
- **Wine `My Documents` Integration**: In the Docker container, Wine's `My Documents` folder is symlinked to `~/files`, making uploaded files accessible inside Windows apps like Notepad and Wordpad.

### Virtual IPP PDF Printer (Print to Browser)
- **Built-In IPP 1.1/2.0 & CUPS-Compatible Server**: Listens on port `6631` (`CUPS_SERVER=127.0.0.1:6631`) and serves a virtual printer named `X-Svelte` along with a PPD file for GTK3, LibreOffice, CUPS clients, and Wine (`winspool.drv`).
- **Multi-Format PDF Normalization**: Accepts **PDF**, **PostScript** (converted via Ghostscript `gs`), and **plain text** (wrapped into a multi-page PDF).
- **Browser Print Dialog**: Pushes a `MsgPrintJob` event over WebSocket, displays a print toast in the UI, and serves the PDF via session-authenticated `/api/print/<id>` to open the browser's print dialog or PDF viewer.

### Sound Forwarding (PulseAudio + Dedicated `/ws/audio`)
- **Headless PulseAudio + ALSA Bridge**: Runs `pulseaudio` with `module-pipe-sink` (48 kHz stereo `s16le` FIFO) and `/etc/asound.conf` ALSA-to-Pulse routing, capturing audio from Linux apps, ONLYOFFICE, and Wine 11 (`winepulse.drv`).
- **Dedicated Audio WebSocket (`/ws/audio`)**: Streams 20 ms silence-gated uncompressed PCM frames over a separate WebSocket (isolated from the X11 WAL/backpressure channel) with non-blocking frame drops to avoid latency buildup.
- **`AudioWorklet` Player + X11 Bell**: Plays PCM via an inline `AudioWorklet` ring buffer with autoplay unlock on first user interaction, a taskbar mute toggle, and Web Audio X11/XKB Bell synthesis.

### Wine 11 & ONLYOFFICE Desktop Support
- Pre-initialized **Wine 11** (`wine-devel` 64-bit in `Dockerfile`; multiarch 32/64-bit in `Dockerfile.go`) runtime for faster startup without first-run prompts—handling multi-threaded X11 client connections, per-client event masks, synthetic `ConfigureNotify` framing offsets (ICCCM §4.1.5), modal menu grabs, clipboard sync, shared `My Documents`, PulseAudio sound, and CUPS/IPP printing.
- Pre-installed **ONLYOFFICE Desktop Editors** (native Linux Qt/CEF office suite) running over X-Svelte's X11 + RENDER + adaptive JPEG pipeline without an Xorg server.

### Security Measures
- **Loopback Default Bind**: `x11-bridge` binds to `127.0.0.1` by default (override with `-bind` or `X_SVELTE_BIND`).
- **Origin & CSRF Checks**: Validates `Origin` and `Sec-Fetch-Site` on WebSocket upgrades and HTTP API endpoints (`-allowed-origins` / `X_SVELTE_ALLOWED_ORIGINS` for reverse proxies or cross-origin setups).
- **Restricted Operations**: Allowlisted `/api/launch` commands, symlink-escape and path-traversal checks on the file transfer root, session-cookie-scoped print PDF endpoints, unprivileged non-root container execution (`appuser`, UID 1000), and zombie child reaping (`PR_SET_CHILD_SUBREAPER`).

---

## Supported X11 Extensions & Protocols

| Extension / Protocol | Version / Scope | Highlights |
| :--- | :--- | :--- |
| **Core X11 Protocol** | R6 / R7 (120 opcodes) | Windows, Pixmaps, GCs, Colormaps, Fonts, Atoms, Properties, Selections, Grabs, 32-byte Events |
| **RENDER** | `0.10` | Porter-Duff `Composite`, `FillRectangles`, `Trapezoids`, Solid/Linear/Radial Gradients, Transforms, Filters, `GlyphSets` |
| **GLX** | Indirect GLX (`1.4`) | WebGL2 fixed-function executor, display lists → VBOs, FBConfigs, VisualConfigs, 60Hz `SwapBuffers` pacing |
| **RANDR** | `1.4` | Dynamic screen resizing synced to browser viewport, `GetScreenResources(Current)`, CRTC/Output/Monitor queries, HiDPI mm sizing |
| **XInputExtension (XI2)** | `2.x` | Master/slave pointer & keyboard devices, `XISelectEvents`, `XIQueryPointer`, `XIWarpPointer`, `XIGrabDevice`, focus |
| **XKEYBOARD (XKB)** | `1.0` | `UseExtension`, `GetMap`, `GetState`, `GetControls`, `GetDeviceInfo`, `PerClientFlags`, live `XkbMapNotify` |
| **SHAPE** | `1.1` | Non-rectangular bounding/clip cutout masks (`ShapeRectangles`, `ShapeMask`, `ShapeCombine`) |
| **XFIXES** | `5.0` | Selection notifications, cursor/region helpers |
| **SYNC** | `3.1` | Frame synchronization counters & alarms |
| **BIG-REQUESTS** | `1.0` | Extended >256 KB X11 requests (large `PutImage`, `RenderLarge`, etc.) |
| **Generic Event Extension** | `1.0` | `XGenericEvent` framing for XI2 and modern extensions |
| **ICCCM & EWMH** | Standard WM | `WM_PROTOCOLS`, `WM_DELETE_WINDOW`, synthetic `ConfigureNotify`, `_NET_WM_NAME`, `_NET_WM_STATE_SKIP_TASKBAR`, `INCR` selections |
| **Wayland Core + `xdg-shell`** | `wl_compositor` v5 / `xdg_wm_base` v5 | `wl_shm` (read-only `mmap` + damage slicing + row-hash scroll copy), `wl_subcompositor`, `wl_seat` (XKB v1 keymap FD), `wl_output`, `wl_data_device` clipboard, `xdg_toplevel`, `xdg_popup` |
| **Wayland Extensions & EGL** | SSD v1 / Fractional Scale v1 / EGL 1.5 | `zxdg_decoration_manager_v1` (server-side titlebars), `wp_fractional_scale_manager_v1` (HiDPI), `libwayland-egl.so.1` + `libEGL.so.1` + `libGLESv2.so.2` → WebGL2 offload on `/ws/gl` |

---

## System Architecture

```mermaid
flowchart TD
    subgraph Host["Remote Host or Container"]
        App1["Linux X11 & Office Apps<br/>(xterm, xeyes, wish, glxgears, ONLYOFFICE)"]
        App2["Wine 11 Windows Apps<br/>(notepad, winemine, wordpad, winecfg)"]

        Socket["X11 Display Socket (:10)<br/>UNIX: /tmp/.X11-unix/X10<br/>TCP: 6010"]
        Pulse["PulseAudio Pipe Sink<br/>/tmp/x-svelte-audio.pcm"]
        IPP["Virtual IPP Printer<br/>CUPS_SERVER=127.0.0.1:6631"]
        Files["Shared Files Dir<br/>~/files & Wine My Documents"]

        App1 -->|X11 Wire Packets| Socket
        App2 -->|Multi-threaded X11| Socket
        App1 & App2 -->|Audio PCM| Pulse
        App1 & App2 -->|Print Jobs PDF/PS/Text| IPP
        App1 & App2 <-->|Read/Write| Files

        subgraph Bridge["x11-bridge (Go Daemon)"]
            Mux["Socket Multiplexer & Hub<br/>Session Cookie/Subprotocol, 32MB WAL, Backpressure"]
            Proc["Stream Processor<br/>Adaptive JPEG PutImage + 60Hz GLX Pacing"]
            Comp["Zstd Frame Codec<br/>(or Deflate Fallback)"]
            AudioHub["Audio Streamer (/ws/audio)<br/>20ms Silence-Gated PCM"]
            API["HTTP Server (:6080)<br/>Static UI/PWA/WC, /api/launch, /api/files, /api/print"]
            IPPServer["IPP 1.1/2.0 Server<br/>Ghostscript PS→PDF"]

            Socket --> Proc --> Mux --> Comp
            Pulse --> AudioHub
            IPP --> IPPServer --> Mux
            Files <--> API
        end
    end

    subgraph Browser["Browser Engine (X-Svelte PWA & Web Components)"]
        WS["WebSocket Client (/ws?compress=zstd)<br/>Binary Framed Stream (Types 1–11)"]
        AudioWS["Audio WebSocket (/ws/audio)<br/>AudioWorklet Ring Buffer + X11 Bell"]
        Comp <-->|Binary Frames + Zstd| WS
        AudioHub -->|Binary PCM Frames| AudioWS
        API <-->|HTTPS/HTTP REST| UI

        subgraph Core["X11 Display Server Core (server.svelte.ts)"]
            Decoder["Protocol Decoder<br/>BinaryReader / fzstd / Checkpoint Restore"]
            Dispatcher["Modular Opcode Registry<br/>Core + RENDER/GLX/XI2/XKB/RANDR/SHAPE/XFIXES/SYNC"]
            Serializer["Event Serializer<br/>Key/Pointer/Wheel/IME/Clipboard/ConfigureNotify"]

            WS -->|Wire Frames| Decoder --> Dispatcher --> Serializer --> WS
        end

        subgraph State["Reactive State & Resources"]
            WinTree["Window Hierarchy & Shape Masks"]
            ResDB["XIDs, Pixmaps, GCs, Pictures, GlyphSets"]
            AtomTable["Atom Registry & INCR Clipboard"]
            GrabEngine["Pointer/Keyboard Grabs & XKB Layout"]
        end

        Dispatcher <--> State

        subgraph Rendering["Rendering Pipelines"]
            CanvasRenderer["HTML5 Canvas 2D<br/>Core X11 + RENDER v0.10 + ImageBlit"]
            WebGLRenderer["WebGL2 Engine (webgl_glx.ts)<br/>Indirect GLX OpenGL 1.x/2.1"]
        end

        State --> Rendering

        subgraph UI["Svelte 5 Desktop UI & Web Components"]
            Compositor["Desktop.svelte / <x-svelte-shell><br/>Dock, Taskbar, Files, Clipboard, Print, Audio & Logs"]
            DisplayComp["Display.svelte / <x-svelte-display><br/>Headless Embeddable X11 Host"]
            WindowComp["Window.svelte<br/>Frosted Glass Frame, Drag, 8-Way Resize"]
            Compositor --> DisplayComp --> WindowComp
        end

        Rendering --> WindowComp
    end
```

---

## Wire Protocol & Multiplexing Frames

Communication between `x11-bridge` and the browser over `/ws` uses compact binary frames (optionally wrapped in a `MsgZstd` envelope when `?compress=zstd` is active):

| Type | Name | Direction | Purpose |
| :--- | :--- | :--- | :--- |
| `1` | `MsgConnect` | Bridge → Browser | Registers a new X11 client connection (`uint32 clientID`). |
| `2` | `MsgData` | Bidirectional | Carries raw X11 protocol bytes for `clientID`. |
| `3` | `MsgDisconnect` | Bidirectional | Cleanly closes and reclaims resources for `clientID`. |
| `4` | `MsgAck` | Browser → Bridge | Acknowledges processed WAL sequence (`uint64 walSeq`) for backpressure. |
| `5` | `MsgCheckpoint` | Browser → Bridge | Stores a serialized server state snapshot at `walSeq` and truncates prior WAL entries. |
| `6` | `MsgRestore` | Bridge → Browser | Sends checkpoint bytes + sequence numbers when reconnecting to a live session. |
| `7` | `MsgWalFrame` | Bridge → Browser | Replays post-checkpoint WAL frames in sequence order. |
| `8` | `MsgRestoreDone` | Bridge → Browser | Marks end of replay; browser resumes outbound replies and exposes mapped windows. |
| `9` | `MsgZstd` | Bidirectional | Zstandard-compressed wrapper around any inner frame ≥128 bytes. |
| `10` | `MsgPrintJob` | Bridge → Browser | JSON metadata (`id`, `title`, `url`, `bytes`) for a newly queued IPP PDF print job. |
| `11` | `MsgImageBlit` | Bridge → Browser | Adaptive JPEG-encoded `PutImage` payload decoded via `createImageBitmap`. |

```mermaid
sequenceDiagram
    autonumber
    actor User as User Browser
    participant Comp as Svelte 5 Compositor
    participant Srv as X11 Server Core
    participant Bridge as x11-bridge (Go)
    participant Client as X11 Client / Wine

    Note over User,Bridge: Session Cookie & WebSocket Setup
    User->>Bridge: GET /api/session (sets HttpOnly x_svelte_sid)
    Srv->>Bridge: WS /ws?compress=zstd
    alt Reconnecting to Existing Session
        Bridge->>Srv: MsgRestore (Checkpoint) + MsgWalFrame[] + MsgRestoreDone
        Srv->>Comp: Restore windows, pixmaps & send Expose
    end

    Note over Client,Comp: Connection & Window Mapping
    Client->>Bridge: Connect to TCP :6010 or UNIX /tmp/.X11-unix/X10
    Bridge->>Srv: MsgConnect (ClientID)
    Client->>Bridge: X11 Handshake Request
    Bridge->>Srv: MsgData (Handshake)
    Srv->>Bridge: MsgData (Setup Reply: Visuals, Roots, Endianness)
    Bridge->>Client: Setup Reply
    Client->>Bridge: CreateWindow + MapWindow
    Bridge->>Srv: MsgData (Zstd compressed)
    Srv->>Client: Synthetic ConfigureNotify + MapNotify + Expose
    Srv->>Comp: Render Window.svelte

    Note over User,Client: Interaction, Printing & Checkpointing
    User->>Comp: Pointer / Wheel / Keyboard / IME Input
    Comp->>Srv: Dispatch Core + XI2 / XKB Events
    Srv->>Client: 32-byte Event / XGenericEvent Packets
    Client->>Bridge: Large PutImage (High-Entropy Photo)
    Bridge->>Srv: MsgImageBlit (Adaptive JPEG)
    Client->>Bridge: IPP Print-Job (PDF / PS / Text on :6631)
    Bridge->>Srv: MsgPrintJob -> Browser Print Dialog (/api/print/:id)
    Srv->>Bridge: Periodic MsgAck + MsgCheckpoint
```

---

## Window Lifecycle & Grab State Machine

```mermaid
stateDiagram-v2
    [*] --> Created: X_CreateWindow
    Created --> Unmapped: Initialized in Resource DB
    Unmapped --> Mapped: X_MapWindow
    Mapped --> ExposureSent: Synthetic ConfigureNotify + Expose
    ExposureSent --> ActiveInteracting: User Focus

    state ActiveInteracting {
        [*] --> NormalEvents
        NormalEvents --> PointerGrabbed: GrabPointer / XIGrabDevice
        PointerGrabbed --> KeyboardGrabbed: GrabKeyboard
        KeyboardGrabbed --> NormalEvents: UngrabPointer / UngrabKeyboard
    }

    ActiveInteracting --> Unmapped: X_UnmapWindow
    ActiveInteracting --> Destroyed: X_DestroyWindow / WM_DELETE_WINDOW
    Unmapped --> Destroyed: X_DestroyWindow
    Destroyed --> [*]: Reclaim XID & Resources
```

---

## Quick Start with Docker

Launch the stack (Go bridge daemon, Svelte 5 PWA & Web Components bundle, X11 runtime, Mesa GLX utilities, ONLYOFFICE Desktop Editors, Wine 11, PulseAudio sound forwarding, Ghostscript, and virtual IPP PDF printer):

```bash
docker compose up --build
```

Then open **[http://localhost:6080](http://localhost:6080)**.

### Exposed Ports (Loopback-Bound by Default in `docker-compose.yml`)
- **`127.0.0.1:6080`**: Web UI, PWA assets, REST APIs, and WebSocket endpoint (`ws://localhost:6080/ws`).
- **`127.0.0.1:6010`**: X11 Display `:10` — forward any host X11 app into the browser with `DISPLAY=localhost:10 <app>`.
- **`127.0.0.1:6631`**: Virtual IPP PDF Printer — print from external apps with `CUPS_SERVER=127.0.0.1:6631`.

> **Multiarch 32/64-bit Wine Variant**: `Dockerfile` ships pure 64-bit Wine 11 (`wine-devel`) with CUPS/Ghostscript and non-root execution (`appuser`). If you need legacy 32-bit Windows binaries (`wine32`), see [`Dockerfile.go`](Dockerfile.go).

---

## Local Development & CLI Reference

### 1. Prerequisites
- **Node.js**: v20+ (v24 used in Docker build) and `npm`
- **Go**: 1.23+
- **Optional Runtime Tools**: `x11-apps`, `xterm`, `mesa-utils`, `oneko`, `tk`, `wine`, `ghostscript`

### 2. Build & Run

```bash
# Build both the Svelte 5 client and the Go bridge
make build

# Build and start x11-bridge serving client/dist on http://127.0.0.1:6080
make run-go
```

Or run components manually:

```bash
# Frontend
cd client && npm install && npm run build && cd ..

# Go bridge
cd server/go && go build -o x11-bridge . && cd ../..
./server/go/x11-bridge -bind 127.0.0.1 -ws-port 6080 -display 10 -ipp-port 6631 -static client/dist
```

### 3. Running External Apps Against the Local Display

Open **`http://localhost:6080`** in your browser, then launch apps targeting `DISPLAY=:10`:

```bash
export DISPLAY=:10
export CUPS_SERVER=127.0.0.1:6631

# Classic X11 & shaped apps
xeyes &
xcalc &
xterm &
oneko &

# 3D OpenGL offloaded to browser WebGL2
LIBGL_ALWAYS_INDIRECT=1 glxgears &

# Native Wayland apps (SHM & EGL/GLES3 -> WebGL2)
export XDG_RUNTIME_DIR="/tmp/xdg-runtime-$(id -u)"
export WAYLAND_DISPLAY=wayland-0
foot &
LD_LIBRARY_PATH=/opt/x-svelte/gl weston-simple-egl &

# Native Windows apps via Wine
wine notepad &
wine winemine &
winecfg &
```

### 4. `x11-bridge` CLI Flags & Environment Variables

| Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `-bind` | `X_SVELTE_BIND` | `127.0.0.1` | Bind address for HTTP/WS, X11 TCP, and IPP servers (`0.0.0.0` in Docker). |
| `-ws-port` | — | `6080` | HTTP static server, REST API, and WebSocket port. |
| `-display` | — | `10` | X11 display number (listens on TCP `6000 + display` and `/tmp/.X11-unix/X<display>`). |
| `-ipp-port` | — | `6631` | Virtual IPP PDF printer port (`0` to disable). |
| `-static` | — | `../../client/dist` | Path to built Svelte 5 frontend assets. |
| `-files-dir` | `X_SVELTE_FILES_DIR` | `~/files` | Root directory for browser file uploads/downloads. |
| `-allowed-origins` | `X_SVELTE_ALLOWED_ORIGINS` | *(same-origin + loopback)* | Comma-separated extra allowed `Origin` values for WebSocket/API calls. |
| `-audio-fifo` | `X_SVELTE_AUDIO_FIFO` | `/tmp/x-svelte-audio.pcm` | PulseAudio `module-pipe-sink` PCM FIFO path (set empty to disable audio forwarding). |
| `-audio-rate` | — | `48000` | PCM audio sample rate in Hz streamed on `/ws/audio`. |
| `-audio-channels` | — | `2` | PCM audio channel count (`1` mono, `2` stereo). |
| `-gl-socket` | `X_SVELTE_GL_SOCKET` | `/tmp/x-svelte-gl.sock` | UNIX socket path for EGL/GLES3/Wayland-EGL browser WebGL2 offload (empty to disable). |
| `-wayland-socket` | `X_SVELTE_WAYLAND_SOCKET` | `$XDG_RUNTIME_DIR/wayland-0` | UNIX socket path for Wayland compositor bridge (empty to disable). |

### 5. HTTP & WebSocket Endpoints

| Endpoint | Method(s) | Description |
| :--- | :--- | :--- |
| `/ws` | `GET` (WS) | Binary X11 multiplexer WebSocket (`?compress=zstd` enables Zstandard framing; supports `x-svelte-sid.<hex>` subprotocol session restore). |
| `/ws/wayland` | `GET` (WS) | Binary Wayland FD/SHM proxy WebSocket (`?compress=zstd`, `SCM_RIGHTS` SHM blits, scroll-copy, XKB keymap & clipboard FD bridging). |
| `/ws/gl` | `GET` (WS) | Binary EGL/GLES3 & Wayland-EGL WebGL2 offload WebSocket (`?compress=zstd` for batches ≥1 KB, 60 Hz swap pacing). |
| `/ws/audio` | `GET` (WS) | Dedicated real-time binary PCM audio stream (`[0x01][rate u16 BE][ch u8][s16le...]`, 20 ms silence-gated frames). |
| `/api/session` | `GET` | Issues/validates `x_svelte_sid` cookie and reports active session, checkpoint, and WAL status. |
| `/api/status` | `GET` | Returns display number, connected browser count, X11 client count, checkpoint seq, and WAL size. |
| `/api/launch?app=<id>` | `GET` | Launches an allowlisted X11, OpenGL, Tcl/Tk, or Wine application on `DISPLAY=:<N>`. |
| `/api/kill-all` | `GET` | Terminates launched apps, `wineserver`, and resets X11 client connections. |
| `/api/files?path=<rel>` | `GET`, `DELETE` | Lists directory entries or deletes a file within the sandboxed files root. |
| `/api/files/upload?path=<rel>` | `POST` | Multipart file upload (up to 100 MB per request) into the shared files directory. |
| `/api/files/download?path=<rel>` | `GET` | Downloads a file from the shared files directory. |
| `/api/print/<id>` | `GET`, `HEAD` | Serves a session-scoped PDF generated by the virtual IPP printer. |

---

## Kubernetes & Multi-Tenant Deployment

Sample Kubernetes manifests (non-root `UID 1000`, `seccompProfile: RuntimeDefault`, all capabilities dropped) are provided in [`k8s/deployment.yaml`](k8s/deployment.yaml) and [`k8s/pod.yaml`](k8s/pod.yaml).

For designing a dedicated container-per-user setup with sticky WebSocket routing, persistent home PVCs, idle reclamation, and optional KEDA warm pools, see [`docs/MULTI_TENANT_ARCHITECTURE.md`](docs/MULTI_TENANT_ARCHITECTURE.md).

---

## Testing

Run the full build and test suite (Go race detector tests, TypeScript X11 protocol unit tests, and Go bridge E2E tests):

```bash
make test
```

Run individual test suites:

```bash
# Go bridge unit tests (WAL, session ownership, Zstd, adaptive JPEG, IPP, audio, file security)
cd server/go && go test -race ./...

# Svelte 5 & TypeScript type checking
cd client && npm run check

# X11 protocol unit tests
npm run test:unit

# End-to-end tests (Node bridge E2E, GLX test, Playwright browser E2E, and Web Components E2E)
node test/e2e.test.mjs
node test/glx.test.mjs
npm run test:playwright
npm run test:wc
```

---

## Desktop Configuration (`config.json`)

X-Svelte supports declarative customization of its desktop UI via `config.json`, controlling the initial welcome popup, pinned dock launcher icons, right-click desktop root menus, and the categorized application drawer.

### File Location
- **Source / Dev**: `client/public/config.json` (served at `/config.json`)
- **Built Output**: `client/dist/config.json` (bundled automatically on build)
- **TypeScript Fallback**: `client/src/config/wm-config.ts`

### Configuration Schema

```json
{
  "initialPopup": {
    "enabled": true,
    "icon": "🧪",
    "title": "X11 Test Harness & Application Suite",
    "description": "X11 display server listening on DISPLAY=:10. Choose an application or launch the full sanity suite.",
    "hint": "./scripts/app-harness.sh suite",
    "suggestedApps": [
      { "id": "suite", "name": "🚀 Run Sanity Suite (5 Apps)", "isSuite": true, "primary": true },
      { "id": "xterm", "name": "📟 xterm" },
      { "id": "xgc", "name": "🎨 xgc" }
    ]
  },
  "menu": [
    { "id": "xterm", "name": "term", "desc": "Terminal Emulator", "icon": "📟", "titlePattern": "xterm" },
    { "id": "wine_mine", "name": "mine", "desc": "Minesweeper", "icon": "💣", "titlePattern": "mine" },
    { "id": "glxgears", "name": "gears", "desc": "3D OpenGL Gears", "icon": "⚙️", "titlePattern": "glxgears" }
  ],
  "allApplications": [
    {
      "name": "Terminal & CLI",
      "icon": "📟",
      "apps": [
        { "id": "xterm", "name": "xterm", "desc": "VT100 terminal with subwindow keyboard routing", "icon": "📟" },
        { "id": "top", "name": "top (xterm)", "desc": "Real-time terminal process monitor", "icon": "📊" }
      ]
    }
  ]
}
```

### Configuration Options

| Section | Field | Type | Description |
| :--- | :--- | :--- | :--- |
| `initialPopup` | `enabled` | `boolean` | Set to `false` to disable the welcome card when no windows are open. Defaults to `true`. |
| `initialPopup` | `title`, `description`, `icon`, `hint` | `string` | Custom heading, description, emoji/icon, and CLI hint displayed in the empty-state card. |
| `initialPopup` | `suggestedApps` | `array` | Quick-launch buttons shown on the card (`id`, `name`, `primary`, `isSuite`). |
| `menu` | `id` | `string` | App identifier sent to `/api/launch?app=<id>` when clicked. |
| `menu` | `name`, `desc`, `icon` | `string` | Label, tooltip description, and emoji or image URL (`/icon.svg`, `.png`) for dock & context menu tiles. |
| `menu` | `titlePattern` | `string` (regex) | Regex matched against active X11 window titles; shows a green running LED and focuses the existing window on click. |
| `allApplications` | `name`, `icon` | `string` | Category section header in the "All Applications" drawer. |
| `allApplications` | `apps` | `array` | List of application tiles (`id`, `name`, `desc`, `icon`) inside this category. |

### Customizing at Runtime (Docker)

Mount a custom `config.json` directly into the container without rebuilding:

```bash
docker run -p 127.0.0.1:6080:6080 -p 127.0.0.1:6010:6010 -p 127.0.0.1:6631:6631 \
  -v $(pwd)/my-config.json:/app/client/dist/config.json:ro \
  ghcr.io/net-pilgrim/x-svelte:latest
```

---

## Web Components & White-Label Embedding

`npm run build` outputs a self-contained Web Components bundle at `client/dist/x-svelte-elements.js` (served at `/x-svelte-elements.js`) registering two Shadow DOM custom elements:

- **`<x-svelte-display>`** — Headless embeddable X11 display host for integrating Linux/Wine apps inside your own React, Vue, Angular, or plain HTML app.
- **`<x-svelte-shell>`** — Customizable desktop shell wrapping `<x-svelte-display>`, themed with CSS variables (`--xs-accent`, `--xs-bg`, `--xs-dock-bg`, ...), replaceable chrome slots (`header`, `dock`, `sidebar`, `taskbar`, `empty-state`), and `config-url` / `config`.

```html
<script type="module" src="/x-svelte-elements.js"></script>
<x-svelte-shell brand-title="Acme Apps" config-url="/acme-config.json"></x-svelte-shell>
```

See [docs/WEB_COMPONENTS.md](docs/WEB_COMPONENTS.md) for the full attribute/event/method/CSS API, **React & Vue integration examples** (Shadow DOM isolation, Light DOM slots preserving React Context/Vue Pinia, zero host re-render overhead), and runnable demos in [examples/whitelabel-shell.html](examples/whitelabel-shell.html) and [examples/embedded-display.html](examples/embedded-display.html).

---

## Repository Structure

```
x-svelte/
├── client/                         # Svelte 5 In-Browser X11 Display Server & PWA
│   ├── public/
│   │   ├── config.json             # Declarative dock, root menu & app catalog config
│   │   ├── manifest.webmanifest    # PWA standalone install manifest
│   │   ├── sw.js                   # Service worker (offline shell & asset caching)
│   │   └── icon-{192,512}.png      # PWA icons
│   └── src/
│       ├── config/wm-config.ts     # WM configuration loader & bundled defaults
│       ├── lib/
│       │   ├── ui.ts               # Shared URL, byte-formatting & attribute helpers
│       │   └── files-api.ts        # Shared file transfer HTTP helpers
│       ├── components/
│       │   ├── Desktop.svelte      # Workspace shell: dock, taskbar, toasts & slot layout
│       │   ├── Display.svelte      # Reusable X11 display engine (ResizeObserver, focus-scoped input)
│       │   ├── Window.svelte       # Rootless frosted-glass window frame, drag & 8-way resize
│       │   ├── AppDrawer.svelte    # Categorized app launcher & custom command runner
│       │   ├── FilesDrawer.svelte  # File transfer manager drawer
│       │   ├── ClipboardDrawer.svelte # Bidirectional text/PNG clipboard drawer
│       │   ├── LogsDrawer.svelte   # X11 protocol wire activity log drawer
│       │   └── ContextMenu.svelte  # WindowMaker right-click desktop menu
│       ├── elements/
│       │   ├── XDisplay.ce.svelte  # <x-svelte-display> native Web Component
│       │   ├── XShell.ce.svelte    # <x-svelte-shell> customizable Web Component
│       │   └── index.ts            # Elements library entry -> dist/x-svelte-elements.js
│       ├── wayland/
│       │   ├── compositor.ts       # Browser Wayland compositor (wl_shm, xdg-shell, SSD, HiDPI, clipboard)
│       │   ├── keymap.ts           # Dynamic XKB v1 keymap generator synced to active keyboard layout
│       │   └── protocol.ts         # Wayland binary wire reader/writer & /ws/wayland framing constants
│       └── x11/
│           ├── server.svelte.ts    # Core X11 state machine, WS transport, WAL/checkpointing & WM
│           ├── gl_remote.ts        # Remote EGL/GLES3 & Wayland-EGL -> Browser WebGL2 executor (/ws/gl)
│           ├── geometry.ts         # Window-tree coordinates, hit-testing, occlusion & clipping
│           ├── snapshot.ts         # Checkpoint snapshot export/import serialization
│           ├── clipboard.ts        # Bidirectional clipboard & INCR selection manager
│           ├── input-dispatch.ts   # Pointer, wheel, keyboard, IME & grab event router
│           ├── session-store.ts    # Per-host sessionStorage persistence
│           ├── audio.ts            # Dedicated /ws/audio PCM AudioWorklet player & X11 Bell synth
│           ├── buffer.ts           # Endian-aware BinaryReader & BinaryWriter
│           ├── protocol.ts         # Opcodes, event codes, 32-byte & generic event serializers
│           ├── requests.ts         # Typed polymorphic X11 request decoders
│           ├── render.ts           # Canvas 2D rasterizer (Arcs, Polygons, Text, PutImage)
│           ├── webgl_glx.ts        # WebGL2 fixed-function executor for Indirect GLX (OpenGL 1.x/2.1)
│           ├── keysyms.ts          # 8 keyboard layouts, XKB modifiers & dynamic Unicode keycodes
│           ├── atoms.ts            # Atom registry (predefined + dynamic interning)
│           ├── colors.ts           # Color/colormap conversion utilities
│           ├── resources.ts        # XID resource management
│           ├── constants.ts        # WM & protocol constants
│           ├── types.ts            # X11 types (Window, Pixmap, GC, Grabs, Client)
│           └── handlers/           # Modular X11 opcode handlers
│               ├── window.ts       # Window lifecycle, geometry, stacking, exposure
│               ├── graphics.ts     # Core 2D drawing primitives, GC, pixmaps, PutImage
│               ├── render.ts       # X11 RENDER v0.10 compositing, gradients & glyph sets
│               ├── glx.ts          # Indirect GLX protocol & WebGL2 context bridging
│               ├── extension.ts    # SHAPE, RANDR, XI2, XKB, XFIXES, SYNC, BIG-REQUESTS, GE
│               ├── input.ts        # Pointer/keyboard grabs, focus, keymap & modifier queries
│               ├── property.ts     # Window properties, atoms & selection/clipboard ownership
│               ├── font.ts         # X11 core font loading, metrics & queries
│               ├── colormap.ts     # Colormap allocation & RGB lookups
│               └── system.ts       # Screen saver, bell, access control & misc requests
├── server/
│   ├── glshim/                     # C EGL 1.5 / OpenGL ES 3.0 / Wayland-EGL -> WebGL2 Shim
│   │   ├── egl_shim.c              # libEGL.so.1 (X11 & Wayland platform display/surfaces)
│   │   ├── gles_shim.c             # libGLESv2.so.2 (OpenGL ES 3.0 command serializer)
│   │   ├── wayland_egl_shim.c      # libwayland-egl.so.1 (wl_egl_window -> WebGL2 surface binding)
│   │   ├── protocol.h              # Shared binary GL wire opcodes & structs
│   │   └── Makefile                # Builds libEGL.so.1, libGLESv2.so.2, libwayland-egl.so.1
│   └── go/                         # Go Multiplexing Bridge Daemon
│       ├── main.go                 # BridgeApp, X11 TCP/UNIX <-> WS hub, WAL/checkpoint, zstd & APIs
│       ├── wayland.go              # Thin Wayland SCM_RIGHTS FD/SHM proxy, row-hash scroll detector & /ws/wayland
│       ├── wayland_test.go         # Wayland SHM, scroll-copy, keymap FD & clipboard pipe tests
│       ├── glhub.go                # EGL/GLES3 UNIX socket <-> /ws/gl multiplexer with zstd & 60 Hz swap pacing
│       ├── glhub_test.go           # GLHub round-trip, zstd & session-ownership unit tests
│       ├── audio.go                # PulseAudio pipe-sink FIFO reader & silence-gated /ws/audio streamer
│       ├── audio_test.go           # PulseAudio /ws/audio framing & session-ownership unit tests
│       ├── putimage.go             # Adaptive JPEG PutImage encoder & GLX SwapBuffers detector
│       ├── ipp.go                  # Built-in RFC 8010/8011 Virtual IPP PDF printer (port 6631)
│       └── main_test.go            # Go bridge test suite
├── docs/
│   ├── MULTI_TENANT_ARCHITECTURE.md # Per-user Kubernetes multi-tenancy design guide
│   └── WEB_COMPONENTS.md           # <x-svelte-display> & <x-svelte-shell> API & theming guide
├── examples/
│   ├── custom-chrome-shell.html    # <x-svelte-shell> with custom slotted header, dock, sidebar & taskbar
│   ├── embedded-display.html       # Headless <x-svelte-display> inside a host dashboard
│   └── whitelabel-shell.html       # White-labeled <x-svelte-shell> with custom theme & slots
├── k8s/
│   ├── deployment.yaml             # Sample Kubernetes Deployment & Service
│   └── pod.yaml                    # Standalone Kubernetes Pod manifest
├── scripts/
│   ├── app-harness.sh              # CLI test harness for launching X11/Wine suites
│   └── tk_demo.tcl                 # Interactive Tcl/Tk 8.6 studio demo
├── test/                           # Protocol unit tests, GLX, Playwright E2E & Web Components tests
├── Dockerfile                      # Multi-stage container image (Wine 11, ONLYOFFICE, PulseAudio, CUPS/GS, Go, Svelte)
├── Dockerfile.go                   # Alternative multiarch 32/64-bit Wine image
├── docker-compose.yml              # Local Docker Compose setup (ports 6080, 6010, 6631)
├── entrypoint.sh                   # Container entrypoint (X11 socket, PulseAudio, Wine prefix & My Documents link)
├── VS.md                           # Comparison vs. Xpra, Cameyo, AppStream 2.0, Guacamole & Kasm
└── Makefile                        # Build, run, test & Docker targets
```

---

## License

GNU Affero General Public License v3.0 (AGPL-3.0). See [LICENSE](LICENSE) for details.

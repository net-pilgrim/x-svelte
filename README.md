# X-Svelte: In-Browser X11 Display Server via WebSocket

An in-browser, network-transparent **X11 Release 6/7 Display Server** written in **TypeScript** and **Svelte 5**, powered by a high-performance multiplexing bridge daemon implemented in **Go** and **Zig**.

X-Svelte turns any modern web browser into a full-featured X11 server capable of running standard Linux graphical applications (`xeyes`, `xcalc`, `xterm`, `oneko`) as well as native Windows applications through **Wine 10.0** (`wine notepad`, `winecfg`).

---

## 🚀 Key Highlights

- **Zero Video Streaming / Re-encoding**: Unlike VNC or RDP, there is no video compression, no H.264/WebRTC artifacts, and no high bandwidth consumption. Remote applications send native X11 drawing commands (`PolyPoint`, `PolyLine`, `PolySegment`, `PolyRectangle`, `PolyArc`, `FillPoly`, `PolyFillArc`, `ImageText8`, `PutImage`), and the browser renders them locally at native display resolution.
- **Dual Rendering Pipelines**:
  - **Canvas 2D Pipeline**: Pixel-exact rasterization for standard X11 drawing requests and pixmap compositing.
  - **SVG Scenegraph Pipeline**: Hardware-accelerated, declarative SVG rendering preserving crisp vector sharpness at any scale or zoom level.
- **Rootless Window Management & Modern Aesthetics**:
  - Every remote top-level X11 window maps 1:1 to a reactive Svelte 5 component with native window decorations, active focus management, smooth dragging, 8-way edge/corner resizing, maximize/restore, minimization, and clean closure.
  - **Translucent Frosted Glass UI**: Windows, titlebars, docks, taskbars, and drawers feature modern `backdrop-filter: blur(...)` translucency.
  - **WindowMaker-Style Dock**: Left-edge launcher dock with 5px-spaced rounded icon tiles (`border-radius: 8px`), running process LED indicators, and official Svelte logo Apps launcher.
  - **Desktop Right-Click Root Menu**: Interactive context menu for quick application launching, running state indicators, sanity suite execution, and process termination.
- **JSON-Driven Configuration (`config.json`)**:
  - Complete declarative configuration of pinned dock apps, right-click desktop root menus, and the categorized "All Applications" drawer.
  - **Optional Welcome / Test Harness Popup**: Easily enable or disable (`"enabled": false`) the initial empty-state card directly in JSON.
- **Standards-Compliant ICCCM & EWMH Protocols**:
  - Full support for `WM_PROTOCOLS` and `WM_DELETE_WINDOW` client messages.
  - Synthetic `ConfigureNotify` events on mapping and repositioning per ICCCM §4.1.5.
  - Active pointer and keyboard grabs (`GrabPointer`, `UngrabPointer`, `GrabKeyboard`, `UngrabKeyboard`) ensuring seamless modal dialogs and dropdown menus.
  - Per-client event masks (`clientEventMasks`) preventing sequence corruption across multi-threaded X11 clients.
  - Inter-client clipboard and selection transfer (`SetSelectionOwner`, `GetSelectionOwner`, `ConvertSelection`, `SelectionNotify`).
  - Window shaping support (`SHAPE` extension cutout regions for irregular windows like `oneko` and `xeyes`).
- **Wine 10.0 Compatibility**: Runs Windows GUI applications seamlessly in the browser. Wine's multi-threaded client model and modal menu tracking loops (such as Notepad's `File`, `Edit`, `Search`, and `Help` menus) are fully supported.
- **Live Wire Activity Inspector & Bandwidth Widget**: Built-in developer drawer showing real-time X11 protocol wire packets, and live taskbar WebSocket bandwidth widget (`↓ / ↑` bytes/sec + session totals).

---

## 🏗️ System Architecture

```mermaid
flowchart TD
    subgraph Host["Remote Host or Container"]
        App1["X11 Client (xeyes, xcalc, xterm)"]
        App2["Wine Application (wine notepad, winecfg)"]
        
        Socket["Display Socket (:10)<br/>UNIX: /tmp/.X11-unix/X10<br/>TCP: 0.0.0.0:6010"]
        
        App1 -->|X11 Wire Packets| Socket
        App2 -->|Multi-threaded Sockets| Socket
        
        Bridge["x11-bridge (Go / Zig)<br/>Concurrent Socket Multiplexer"]
        Socket -->|Raw TCP Stream| Bridge
    end

    subgraph Browser["Browser Engine (X-Svelte)"]
        WS["WebSocket Client (/ws)<br/>Binary Framed Stream"]
        Bridge <-->|Binary Protocol: Type, ClientID, Payload| WS

        subgraph Core["X11 Display Server Core (server.svelte.ts)"]
            Decoder["Protocol Decoder<br/>BinaryReader / Endian Handling"]
            Dispatcher["Opcode Dispatcher<br/>Core 120 Opcodes + SHAPE/RENDER/RANDR/XInput/XKB/GLX"]
            Serializer["32-Byte Event Serializer<br/>MotionNotify, KeyPress, ConfigureNotify"]
            
            WS -->|Incoming Wire Frames| Decoder
            Decoder --> Dispatcher
            Dispatcher --> Serializer
            Serializer -->|Outgoing Events| WS
        end

        subgraph State["Reactive State & Resources"]
            WinTree["Window Hierarchy<br/>Root, Top-Level, Children"]
            ResDB["Resource DB<br/>XIDs, Pixmaps, GCs, Colormaps"]
            AtomTable["Atom Registry<br/>WM_NAME, WM_PROTOCOLS, Cut Buffers"]
            GrabEngine["Grab Engine<br/>PointerGrab & KeyboardGrab State"]
        end

        Dispatcher <--> State

        subgraph Rendering["Dual Rendering Subsystems"]
            CanvasRenderer["HTML5 Canvas 2D<br/>Rasterization & Pixmap Compositor"]
            SVGRenderer["Declarative SVG Scenegraph<br/>Hardware-Accelerated Vectors"]
        end

        State --> Rendering

        subgraph UI["Svelte 5 Desktop UI"]
            Compositor["Window Compositor<br/>Desktop.svelte"]
            WindowComp["Window Manager<br/>Window.svelte"]
            WireInspector["Wire Protocol Inspector<br/>Realtime Event Drawer"]
            
            Compositor --> WindowComp
            Compositor --> WireInspector
        end

        Rendering --> WindowComp
    end
```

---

## 🔄 Protocol & Wire Communication Flow

```mermaid
sequenceDiagram
    autonumber
    actor User as User Browser
    participant Comp as Svelte 5 Compositor
    participant Srv as X11 Server Core
    participant Bridge as x11-bridge (Go/Zig)
    participant Client as X11 Client / Wine

    Note over Client,Bridge: Connection Setup Negotiation
    Client->>Bridge: Connect to TCP :6010 (or UNIX socket)
    Bridge->>Srv: MSG_CONNECT (ClientID)
    Client->>Bridge: Client Handshake Request (Byte Order, Major/Minor, Auth)
    Bridge->>Srv: MSG_DATA (Handshake Bytes)
    Srv->>Bridge: MSG_DATA (168-byte Setup Reply: Visuals, Roots, Endianness)
    Bridge->>Client: Send Setup Reply
    Note over Client,Srv: Connection Established

    Note over Client,Comp: Window Creation & Mapping
    Client->>Bridge: X_CreateWindow (XID, parent=Root, rect, CWEventMask)
    Bridge->>Srv: Process CreateWindow
    Srv->>Comp: Register new reactive X11Window ($state)
    Client->>Bridge: X_MapWindow (XID)
    Bridge->>Srv: Process MapWindow
    Srv->>Client: Synthetic ConfigureNotify (Root coordinates + Frame offset)
    Srv->>Client: MapNotify + Expose (0, 0, width, height)
    Srv->>Comp: win.mapped = true -> Renders Window.svelte frame

    Note over User,Client: User Interaction & Modal Grabs
    User->>Comp: Mouse Click on Window Canvas (e.g. File Menu)
    Comp->>Srv: handleButtonEvent(windowId, MouseEvent)
    Srv->>Client: ButtonPress wire packet (32 bytes)
    Client->>Bridge: X_CreateWindow (Popup menu, override_redirect=True)
    Client->>Bridge: X_MapWindow (Popup window)
    Client->>Bridge: X_GrabPointer & X_GrabKeyboard
    Srv-->>Comp: Set active pointerGrab & keyboardGrab
    
    User->>Comp: Click Outside Menu (Desktop or Window frame)
    Comp->>Srv: handleButtonEvent redirected to Grab Window
    Srv->>Client: ButtonPress delivered to Grabbed Window
    Client->>Bridge: Dismiss Menu -> X_UngrabPointer & X_DestroyWindow
    Srv->>Comp: win.mapped = false, ungrab complete
```

---

## 🪟 Window Lifecycle & Grab State Machine

```mermaid
stateDiagram-v2
    [*] --> Created: X_CreateWindow
    Created --> Unmapped: Initialized in Resource DB
    Unmapped --> Mapped: X_MapWindow
    Mapped --> ExposureSent: Synthetic ConfigureNotify + Expose
    ExposureSent --> ActiveInteracting: User Focus
    
    state ActiveInteracting {
        [*] --> NormalEvents
        NormalEvents --> PointerGrabbed: X_GrabPointer
        PointerGrabbed --> KeyboardGrabbed: X_GrabKeyboard
        KeyboardGrabbed --> NormalEvents: X_UngrabPointer / X_UngrabKeyboard
    }

    ActiveInteracting --> Unmapped: X_UnmapWindow
    ActiveInteracting --> Destroyed: X_DestroyWindow / WM_DELETE_WINDOW
    Unmapped --> Destroyed: X_DestroyWindow
    Destroyed --> [*]: Reclaim XID & Resources
```

---

## ⚡ Quick Start with Docker

The easiest way to launch the complete environment (bridge WebSocket server, X11 runtime, Wine Windows emulation layer, and embedded HTTP web server exporting the Svelte 5 desktop UI):

```bash
docker compose up --build
```

Then navigate to:
👉 **[http://localhost:6080](http://localhost:6080)**

- **Web UI & WebSocket**: Accessible on `http://localhost:6080` and `ws://localhost:6080/ws`.
- **Wine Applications**: Launch Notepad, Minesweeper, Wine File, or Winecfg directly from the UI or via Wine CLI.
- **X11 Display Socket**: Forward any external host GUI application into the browser display with `DISPLAY=localhost:10 <app>`.

Inside the web desktop, launch any demo application from the launcher dock (`xeyes`, `xcalc`, `xterm`, `oneko`) or launch Windows apps using Wine!

---

## 🛠️ Local Development & Manual Setup

### 1. Prerequisites

- **Node.js**: v20+ and `npm`
- **Go**: 1.22+ (or **Zig** 0.13+)
- **X11 Tools** (optional, for local testing): `x11-apps`, `xterm`, `wine`

### 2. Build the Project

```bash
# Compile Svelte 5 frontend, Go bridge, and Zig bridge
make build
```

Alternatively, build each component manually:

```bash
# Build Svelte 5 frontend
cd client && npm install && npm run build && cd ..

# Build Go bridge daemon
cd server/go && go build -o x11-bridge main.go && cd ../..

# Or build Zig bridge daemon
cd server/zig && zig build -Doptimize=ReleaseFast && cd ../..
```

### 3. Run the Server Bridge

Start the daemon (serving the static frontend on `:6080` and listening for X11 clients on `:10`):

```bash
# Using the Go bridge
./server/go/x11-bridge -ws-port 6080 -display 10 -static client/dist

# Or using the Zig bridge
./server/zig/zig-out/bin/x11-bridge-zig --ws-port 6080 --display 10 --static client/dist
```

### 4. Run X11 & Wine Applications

Open **`http://localhost:6080`** in your browser, then run any app targeted at `DISPLAY=:10`:

```bash
export DISPLAY=:10

# Classic X11 apps
xeyes
xcalc
xterm

# Animated shaped window (cat chases cursor across screen)
oneko

# Native Windows applications via Wine
wine notepad
winecfg
```

---

## 🧪 Testing

The test suite validates wire buffer framing, 32-byte event packet serializers, keysym translation, and live end-to-end client handshakes:

```bash
make test
```

Or run individual tests:

```bash
cd client
npm run check    # Svelte 5 type checking
npm run test     # Unit tests via Vitest
```

---

## ⚙️ Desktop Configuration (`config.json`)

X-Svelte supports full declarative customization of its desktop environment via `config.json`. The configuration controls the initial welcome popup, pinned dock launcher icons, right-click desktop root menus, and the categorized application drawer.

### 📍 File Location
- **Source / Dev**: `client/public/config.json` (served directly at `/config.json`)
- **Built Output**: `client/dist/config.json` (automatically bundled during build)
- **TypeScript Fallback**: `client/src/config/wm-config.ts`

### 📝 Configuration Schema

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
    { "id": "xclock", "name": "clock", "desc": "Analog Clock", "icon": "🕒", "titlePattern": "xclock" },
    { "id": "wine_mine", "name": "mine", "desc": "Minesweeper", "icon": "💣", "titlePattern": "mine" }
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

### 🛠️ Configuration Options

| Section | Field | Type | Description |
| :--- | :--- | :--- | :--- |
| `initialPopup` | `enabled` | `boolean` | Set to `false` to completely disable the welcome card on screen when no windows are open. Defaults to `true`. |
| `initialPopup` | `title`, `description`, `icon`, `hint` | `string` | Custom heading, description, emoji icon, and CLI hint displayed in the empty-state card. |
| `initialPopup` | `suggestedApps` | `array` | Quick-launch buttons shown on the card (`id`, `name`, `primary`, `isSuite`). |
| `menu` | `id` | `string` | App identifier sent to `/api/launch?app=<id>` when clicked. |
| `menu` | `name` | `string` | Label displayed on dock tiles and right-click context menu. |
| `menu` | `icon` | `string` | Emoji or unicode icon character displayed on dock tiles. |
| `menu` | `titlePattern` | `string` (regex) | Regex pattern matched against active X11 window titles. When running, shows a green status LED and focuses the existing window on click. |
| `allApplications` | `name`, `icon` | `string` | Category section header in the "All Applications" drawer. |
| `allApplications` | `apps` | `array` | List of application tiles (`id`, `name`, `desc`, `icon`) inside this category. |

### ✏️ How to Edit

1. **Local Development**:
   Edit `client/public/config.json`. Changes take effect upon refreshing the browser (served live by Vite or the Go bridge).

2. **Docker / Container Runtime (No Rebuild Needed)**:
   Mount your custom configuration directly over the container's static distribution:
   ```bash
   docker run -p 6080:6080 -p 6010:6010 \
     -v $(pwd)/my-config.json:/app/client/dist/config.json:ro \
     ghcr.io/net-pilgrim/x-svelte:latest
   ```

3. **Disabling the Initial Popup**:
   To launch straight into a clean, empty workspace without the welcome card, set `"enabled": false` under `"initialPopup"`:
   ```json
   {
     "initialPopup": {
       "enabled": false
     },
     "menu": [ ... ],
     "allApplications": [ ... ]
   }
   ```

---

## 📁 Repository Structure

```
x-svelte/
├── client/                     # Svelte 5 In-Browser X11 Display Server
│   ├── public/
│   │   ├── config.json         # Desktop, dock & application catalog JSON configuration
│   │   └── svelte.svg          # Svelte vector icon for Apps launcher
│   ├── src/
│   │   ├── config/
│   │   │   └── wm-config.ts    # WM configuration loader, schemas, and bundled fallbacks
│   │   ├── x11/
│   │   │   ├── buffer.ts       # Endian-aware BinaryReader and BinaryWriter
│   │   │   ├── types.ts        # X11 protocol types, XID, Window, GC, Grabs
│   │   │   ├── protocol.ts     # Request opcodes, event codes, 32-byte serializers
│   │   │   ├── atoms.ts        # Atom registry (predefined atoms + dynamic interning)
│   │   │   ├── keysyms.ts      # Keyboard mapping and DOM key translation
│   │   │   ├── render.ts       # Canvas 2D rasterizer (Arcs, Polygons, Text, Images)
│   │   │   ├── svg.ts          # Declarative SVG scenegraph generator
│   │   │   └── server.svelte.ts# Core X11 server engine & Svelte 5 state machine
│   │   ├── components/
│   │   │   ├── Window.svelte   # Window component (decorations, drag, resize, canvas)
│   │   │   └── Desktop.svelte  # Desktop environment, quick launch, event inspector
│   │   ├── App.svelte
│   │   └── main.ts
│   ├── package.json
│   └── vite.config.ts
├── server/
│   ├── go/                     # Go Bridge Multiplexer
│   │   ├── main.go             # TCP :6010 <-> WebSocket :6080 bridge + static HTTP server
│   │   └── go.mod
│   └── zig/                    # Native Zig Bridge Multiplexer (High-performance)
│       ├── src/main.zig        # Zero-dependency WebSocket RFC 6455 & socket server
│       └── build.zig
├── test/
│   ├── protocol.test.ts        # Wire packet unit tests
│   ├── e2e.test.mjs            # End-to-end test with Go bridge
│   └── zig.test.mjs            # End-to-end test with Zig bridge
├── Dockerfile                  # Unified production multi-stage container (WS server, X11, Wine, Web UI)
├── Dockerfile.zig              # Alternative Zig-based container definition
├── docker-compose.yml          # Docker Compose service definition
├── entrypoint.sh               # Container entrypoint with socket & Wine prefix initialization
├── Makefile                    # Build, run, and test automation
└── README.md                   # Project documentation & architecture guide
```

---

## 📜 License

GNU Affero General Public License v3.0 (AGPL-3.0). See [LICENSE](LICENSE) for details.

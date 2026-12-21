# X-Svelte vs. Remote Display & App Streaming Platforms

This document compares **X-Svelte** against five widely used remote application and desktop delivery solutions:

- **[Xpra](https://xpra.org/)** — Rootless X11 application forwarding ("screen for X")
- **[Google Cameyo](https://cameyo.google/)** — Virtual App Delivery (VAD) platform by Google
- **[Amazon AppStream 2.0](https://aws.amazon.com/appstream2/)** — Managed AWS application streaming (part of Amazon WorkSpaces Applications, powered by Amazon DCV)
- **[Apache Guacamole](https://guacamole.apache.org/)** — Clientless HTML5 remote desktop gateway (`RDP` / `VNC` / `SSH`)
- **[Kasm Workspaces](https://www.kasmweb.com/)** — Containerized desktop & browser streaming platform (powered by KasmVNC)

---

## 1. The Core Architectural Divide

Most browser-based remote desktop and application streaming tools share the same fundamental pipeline: **render pixels on the server, encode them into images or video, and stream those pixels to the browser**.

**X-Svelte takes the opposite approach.** There is no server-side X server (`Xorg`, `Xvfb`, `Xdummy`), no server framebuffer, and no video encoder. Instead, the Go bridge (`x11-bridge`) multiplexes raw X11 R6/R7 wire protocol bytes over a Zstandard-compressed WebSocket directly into the browser, where **the browser itself acts as the X11 display server**—rasterizing 2D/RENDER primitives onto HTML5 Canvas 2D and offloading Indirect GLX (OpenGL 1.x/2.1) 3D commands to **WebGL2**.

```mermaid
flowchart LR
    subgraph XSvelte["X-Svelte (Client-Side X11 Server)"]
        direction LR
        XA["Linux / Wine App"] -->|Raw X11 Wire Protocol| XB["Go Bridge (x11-bridge)<br/>Mux + Zstd + Adaptive JPEG PutImage"]
        XB -->|WebSocket Binary Frames| XC["Browser IS the X11 Server<br/>Canvas 2D + RENDER + WebGL2 + Svelte 5 WM"]
    end

    subgraph PixelStream["Xpra / Kasm / AppStream / Cameyo (Server-Side Rendering)"]
        direction LR
        PA["Linux / Windows App"] -->|Local Draw Calls| PB["Server Display Stack<br/>Xorg/Xdummy/KasmVNC or Windows GDI/DX"]
        PB -->|Framebuffer Capture + Encode| PC["Video / Image Stream<br/>H.264 / VP9 / WebP / PNG"]
        PC -->|WebSocket / WebRTC / DCV| PD["Browser Decoder<br/>Video / Canvas Blitter"]
    end

    subgraph Gateway["Apache Guacamole (Protocol Translation Gateway)"]
        direction LR
        GA["Existing Host<br/>RDP / VNC / SSH"] -->|Native Protocol| GB["guacd (C) + Tomcat (Java)<br/>Protocol Translator & Auth"]
        GB -->|Guacamole Instruction Stream| GC["Browser Canvas Client"]
    end
```

### What this trade-off means in practice
- **Where X-Svelte shines:** Minimal server CPU/RAM overhead (zero server-side rasterization or video transcoding), crisp native-DPI vector/text rendering, client-side GPU acceleration for legacy OpenGL without needing server GPUs, lightweight single-binary Go bridge + static frontend, rootless Svelte 5 window compositing, **drop-in embeddable Web Components** (`<x-svelte-display>` / `<x-svelte-shell>`) for white-label SaaS/portal integration, native Linux office suites (**ONLYOFFICE**), and Wine 11 Windows apps with zero Windows Server/RDS licensing.
- **Where server-side pixel streamers shine:** High-latency WAN links (X11 wire protocols are chatty with synchronous round-trips, whereas local `Xvfb`/Windows keeps X11/GDI round-trips on loopback), modern 3D/GPU workloads (DirectX 11/12, Vulkan, OpenGL 3+/4+, DRI3), microphone/webcam/USB redirection & compressed WAN audio/video streaming, 100% native Windows compatibility, and turnkey enterprise multi-tenancy/SSO/DLP.

---

## 2. Side-by-Side Comparison Matrix

| Dimension | **X-Svelte** | **Xpra** | **Google Cameyo** | **Amazon AppStream 2.0** | **Apache Guacamole** | **Kasm Workspaces (KasmVNC)** |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Primary Category** | In-browser X11 Display Server | Rootless X11 / Shadow Remote App Server | Managed Virtual App Delivery (VAD) | Managed Cloud App Streaming (DaaS) | Clientless Remote Access Gateway | Containerized Desktop & App Streaming |
| **Where Rendering Happens** | **Browser** (Canvas 2D + WebGL2) | **Server** (`Xdummy`/`Xvfb` + compositor) | **Server** (Windows / Linux host) | **Server** (AWS EC2 / GPU fleets) | **Target Host** (translated by `guacd`) | **Server** (KasmVNC X11 server in container) |
| **Display Protocol** | Native X11 R6/R7 wire protocol + Zstd + adaptive JPEG `PutImage` over WS | Custom adaptive packet protocol (PNG, WebP, JPEG, H.264/VP8/VP9) over SSH/TCP/WS | Proprietary HTML5 streaming over HTTPS/WS | Amazon DCV (formerly NICE DCV; H.264 / QUIC / WS) | Guacamole instruction protocol over WS (proxies RDP, VNC, SSH, Telnet) | Modified KasmVNC protocol (WebP / adaptive image encoding) over HTTPS/WS |
| **Server X11 / Framebuffer Needed?** | **No** (Go multiplexer only) | Yes (`Xdummy` / `Xvfb` + Python/C server) | Yes (Windows RDS / Linux display server) | Yes (Windows / Linux EC2 display stack) | Yes (target machine runs RDP/VNC/SSH) | Yes (KasmVNC modified Xorg inside container) |
| **Windowing Model** | **Rootless** (Svelte 5 compositor, PWA, & embeddable `<x-svelte-display>` / `<x-svelte-shell>` Web Components) | **Rootless** (native OS windows or HTML5 browser WM) | **Seamless / App-only** (browser tab or ChromeOS/OS PWA per app) | **Seamless app view or full desktop** in browser / native DCV client | **Full desktop** (or RDP RemoteApp where configured) | **Full desktop** or single-app container in browser |
| **Linux App Support** | Native X11 (Core, RENDER v0.10, XI2, XKB, SHAPE, RANDR), including Qt/CEF apps like **ONLYOFFICE** | Full X11 (+ experimental Wayland) | Supported (Linux VAD servers) | Supported (Amazon Linux, RHEL, Ubuntu fleets) | Any Linux host running VNC/XRDP/SSH | Full Linux X11 desktop & apps via Docker images |
| **Windows App Support** | Via **Wine 11** (no Windows license needed; Wine compatibility applies) | Shadow mode on Windows, or Wine on Linux | **Native Windows Server** (high fidelity, legacy Win32/ERP/CAD) | **Native Windows Server** (single & multi-session; RDS SAL included in fee) | **Native Windows** via RDP (FreeRDP) | Via Wine containers or RDP/VNC bridge to Windows hosts |
| **3D / GPU Support** | **Client GPU** via Indirect GLX (OpenGL 1.x/2.1) → **WebGL2**; no server GPU needed | Server-side VirtualGL / DRI3 + video encode | Server-side GPU VMs (GCP/cloud/on-prem) | Server-side **NVIDIA GPU** fleets (G4dn/G5; DirectX, OpenGL, Vulkan, CUDA) | Target-host GPU (rendered over RDP/VNC) | Server-side GPU passthrough (DRI3 / NVIDIA / VA-API) |
| **Audio / Webcam / USB** | **One-way audio output** (PulseAudio → `/ws/audio` PCM + X11 Bell); no mic/webcam/USB | Bidirectional audio, webcam, printer | Audio, local file/drive integration, printing | Bidirectional audio, webcam, USB redirection (native client) | Audio (RDP), no native webcam/USB | Bidirectional audio, microphone, webcam, gamepad |
| **Clipboard** | Bidirectional UTF-8 text, **PNG images**, & large `INCR` (up to 16 MB) | Bidirectional text & images | Bidirectional (policy-controlled) | Bidirectional (policy-controlled) | Bidirectional text (and images depending on protocol/browser) | Bidirectional (with DLP controls) |
| **File Transfer** | Built-in drag-and-drop & manager (`/api/files`, Wine `My Documents` symlink) | Built-in file upload/download | Cloud storage sync (Google Drive, OneDrive, SessionSync) | S3 home folders, OneDrive/Google Drive, browser upload/download | SFTP & RDP virtual drive redirection | Built-in upload/download & cloud storage mapping |
| **Printing** | Built-in **Virtual IPP PDF Printer** (`:6631`) → browser print dialog | Virtual PDF / CUPS printer forwarding | Virtual PDF / browser printing | Virtual printer → browser PDF print | RDP virtual PDF printer (via Ghostscript) | PDF / browser printing (configurable) |
| **Session Reload / Disconnect Recovery** | Built-in **Checkpoint + 32 MB WAL** replay + cross-host `x-svelte-sid` WS subprotocol restore | Native detach/reattach ("screen for X") | Managed session persistence & SessionSync | Reconnect within disconnect timeout | Reconnect to persistent backend RDP/VNC session | Persistent container sessions (pause/resume) |
| **Built-in Multi-Tenancy, SSO & RBAC** | Single-tenant per container (K8s per-user blueprint in `docs/`) | Proxy/auth modules; manual fleet orchestration | **Turnkey** (OIDC, Google Workspace, Okta, Azure AD, Admin Console) | **Turnkey** (SAML 2.0, IAM, Active Directory, AWS Stacks) | **Turnkey** (LDAP, OIDC, SAML, TOTP/MFA, DB RBAC, session recording) | **Turnkey** (OIDC, SAML, LDAP, RBAC, DLP, watermarking, auto-scaling) |
| **Server Resource Footprint** | **Very Low** (static Go binary; no Xorg/video encoder) | Moderate–High (X server + video encoders) | Medium–High (Windows/Linux VMs + SaaS control plane) | High (dedicated/pooled EC2 VMs) | Low–Medium for gateway (`guacd` + Tomcat) + target hosts | Medium–High (per-user container with Xorg/KasmVNC + control plane) |
| **Hosting & Lock-in** | Self-hosted anywhere (Docker, K8s, bare metal) | Self-hosted anywhere | SaaS-managed (GCP or self-hosted servers) | **AWS-only** managed service | Self-hosted anywhere | Self-hosted (Docker/K8s) or Kasm Cloud |
| **License & Pricing** | **AGPL-3.0** (Community, free) + **Commercial Perpetual / OEM** ([PRICING.md](PRICING.md)) | **GPLv2+** (server) / **MPL-2.0** (HTML5 client), free | **Commercial / Proprietary** (per-user subscription) | **Commercial / Pay-as-you-go** (instance hours + monthly user/RDS fee) | **Apache-2.0** (100% open source, free) | **KasmVNC: GPLv2**; **Workspaces: Proprietary** (Community free ≤5 sessions, paid Enterprise) |

---

## 3. Detailed Head-to-Head Comparisons

### X-Svelte vs. Xpra

Xpra is X-Svelte's closest architectural cousin in the open-source Linux world: both deliver **rootless X11 applications** to a browser and support disconnect/reconnect persistence, clipboard sync, file transfer, and virtual PDF printing.

#### How Xpra differs
Xpra runs a real X11 server (`Xdummy` or `Xvfb`) on the remote host alongside a Python/C compositing window manager. Xpra captures window pixmaps on the server, decides per-window and per-region how to encode them (PNG, WebP, JPEG, H.264, VP8/VP9, AV1), and sends those encoded images to either a **native desktop client** (interleaving remote windows directly alongside local OS windows) or its bundled **HTML5 client** (`xpra-html5`).

#### Where X-Svelte wins
- **Zero server-side X11 or video encoding overhead:** `x11-bridge` is a tiny static Go binary (`CGO_ENABLED=0`) that simply forwards X11 wire packets with Zstd framing and selective JPEG `PutImage` acceleration. You do not need `Xorg`, `Xvfb`, Python, FFmpeg, or x264/x265 on the server.
- **Native-resolution vector & text rendering:** Because X11 drawing ops and RENDER glyph sets are rasterized directly on the browser's HiDPI Canvas 2D, UI text and vectors stay razor-sharp without lossy video compression artifacts.
- **Client-side GPU 3D offload:** X-Svelte executes Indirect GLX OpenGL 1.x/2.1 directly on the user's browser GPU via **WebGL2**, whereas Xpra relies on server-side software rendering (`llvmpipe`) or server GPUs (VirtualGL).
- **Modern web-first UX & Web Components:** Built from the ground up with Svelte 5, frosted-glass rootless window management, declarative `config.json` dock/menus, built-in wire protocol inspector, live bandwidth widget, PWA support, and drop-in `<x-svelte-display>` / `<x-svelte-shell>` Web Components for embedding inside host web apps.
- **Simpler containerization:** Easier to embed in minimal containers or Kubernetes pods without maintaining a complex Xorg/Python/codec stack.

#### Where Xpra wins
- **High-latency WAN performance:** X11 is notoriously round-trip heavy. Xpra absorbs all X11 protocol chattiness locally on the server (`Xdummy`) and sends asynchronous, bandwidth-adaptive frames over the network. On high-RTT links (e.g., 100–300 ms), Xpra generally feels snappier for chatty toolkits.
- **Full modern X11 & toolkit compatibility:** Because Xpra uses a real Xorg server, virtually every X11 extension (`DRI3`, `MIT-SHM`, `Composite`, `GLX` modern profiles, complex GTK4/Qt6/Electron/Firefox/Chrome apps) works out of the box. X-Svelte implements a focused subset (10 extensions, Indirect GLX 1.x/2.1).
- **Native desktop client & OS window interleaving:** Xpra's native client lets remote Linux windows sit directly on your local macOS/Windows/Linux desktop alongside local apps.
- **Bidirectional multimedia & hardware forwarding:** Supports compressed bidirectional audio/microphone (PulseAudio/PipeWire), webcam forwarding, system tray forwarding, SSH tunneling, and native shadow mode on Windows/macOS. (X-Svelte supports one-way PulseAudio PCM audio output and X11 Bell, but not mic/webcam/USB.)

**Bottom line:** Choose **X-Svelte** for lightweight, browser-first, embeddable, zero-Xorg container deployments of classic/modern X11, ONLYOFFICE, Indirect GLX, and Wine apps where server efficiency and clean web UX matter. Choose **Xpra** if you need full Xorg compatibility (browsers, Electron, modern OpenGL), bidirectional audio/webcam forwarding, native desktop window interleaving, or high-latency WAN resilience.

---

### X-Svelte vs. Google Cameyo

Both X-Svelte and Google Cameyo reject the "stream a bloated full Windows desktop" model in favor of **browser-native, PWA-installable application delivery**—including Windows applications.

#### How Google Cameyo differs
Acquired by Google in 2024, **Cameyo by Google** is a commercial Virtual App Delivery (VAD) platform tightly integrated with ChromeOS and the Google Admin Console. It hosts real **Windows Server** (or Linux) execution instances in Google Cloud or on-premises, runs unmodified desktop software on the server, and streams each app's UI over HTML5—often installed as individual **Progressive Web Apps (PWAs)** pushed to enterprise fleets.

#### Where X-Svelte wins
- **Open source, self-hosted, & no per-user seat fees:** Free under AGPL-3.0 with optional flat perpetual per-cluster/org-wide or OEM commercial licenses ([PRICING.md](PRICING.md))—no per-user SaaS subscriptions, no cloud control plane dependency, and full code visibility.
- **No Windows Server or RDS CAL/SAL licensing:** X-Svelte runs Windows apps through **Wine 11** inside a standard Debian Linux container, dramatically lowering licensing and VM infrastructure costs for compatible Win32 apps.
- **Lightweight container footprint:** A single Linux container with Go + Wine requires a fraction of the RAM, disk, and boot time of Windows Server VMs.
- **Full customization, white-labeling & Web Component embedding:** Direct access to `config.json`, `<x-svelte-display>` / `<x-svelte-shell>` custom elements, Svelte 5 UI source, Go bridge APIs, and X11 wire inspection.

#### Where Google Cameyo wins
- **Native Windows fidelity:** Runs real Windows Server, so complex enterprise software (Microsoft Office, AutoCAD, QuickBooks, legacy .NET/COM/ERP apps, Windows drivers) runs without Wine compatibility gaps.
- **Enterprise fleet & ChromeOS integration:** Turnkey OIDC SSO (Google Workspace, Okta, Entra ID), Google Admin Console policy push, per-app PWA packaging, SessionSync user profiles, elastic GCP autoscaling, and Google Drive/OneDrive integration.
- **Zero infrastructure ops:** Managed control plane, load balancing, patching workflows, and commercial SLA/support.

**Bottom line:** Choose **Google Cameyo** for enterprise fleets (especially ChromeOS organizations) that must deliver mission-critical native Windows software with SSO and zero operational maintenance. Choose **X-Svelte** when you want an open-source, license-free, self-hosted container stack for Linux X11 and Wine-compatible Windows apps.

---

### X-Svelte vs. Amazon AppStream 2.0 (WorkSpaces Applications)

Amazon AppStream 2.0 (now part of the Amazon WorkSpaces Applications family) is AWS's fully managed, enterprise-scale application streaming service built on **Amazon DCV** (formerly NICE DCV).

#### How Amazon AppStream 2.0 differs
AppStream 2.0 provisions managed AWS EC2 fleets (Always-On, On-Demand, or Elastic) running Windows Server or Linux. Applications render on the EC2 instance—optionally backed by dedicated NVIDIA GPUs—and **Amazon DCV** streams adaptive H.264 video to a web browser or native DCV client. Storage persists via S3 home folders, and AWS handles IAM/SAML authentication, scaling, and network isolation.

#### Where X-Svelte wins
- **Zero cloud lock-in & predictable cost:** Runs on any laptop, homelab, bare-metal server, or Kubernetes cluster. No AWS instance-hour billing, no buffer/stopped-fleet charges, and no monthly per-user / Microsoft RDS SAL fees.
- **Instant cold start for containers:** Containerized X-Svelte pods spin up in seconds (or sub-second with a KEDA warm pool), compared to AppStream On-Demand EC2 startup times (often 1–2 minutes).
- **No server GPU required for basic 3D:** Offloads OpenGL 1.x/2.1 via Indirect GLX to the user's browser WebGL2 GPU, avoiding expensive GPU cloud instances for lightweight 3D visualization.
- **Open protocol & inspectable internals:** Full control over the Go bridge, X11 server, and frontend.

#### Where Amazon AppStream 2.0 wins
- **Heavy 3D, CAD, EDA & DirectX workloads:** Backed by NVIDIA G4dn/G5 GPU instances and Amazon DCV's hardware-accelerated H.264 streaming—capable of running SolidWorks, Maya, Blender, Unreal Engine, or heavy Windows engineering suites smoothly over WAN links.
- **True native Windows & Linux enterprise scale:** Managed autoscaling to thousands of concurrent users, Active Directory / SAML 2.0 integration, multi-session Windows Server fleets, clipboard/file/watermark DLP policies, and SOC/HIPAA/FedRAMP compliance inherited from AWS.
- **Rich peripheral support:** Bidirectional audio, webcam, multi-monitor, and USB device redirection (with the native DCV client).

**Bottom line:** Choose **Amazon AppStream 2.0** for AWS-centric organizations needing heavy server-side GPU compute, full native Windows compatibility, or managed enterprise scale. Choose **X-Svelte** for vendor-neutral, low-cost, container-native delivery of Linux and Wine apps.

---

### X-Svelte vs. Apache Guacamole

Apache Guacamole is the gold-standard open-source **remote access gateway**, designed to put existing remote machines behind a single browser portal.

#### How Apache Guacamole differs
Guacamole does **not** host applications or replace a display server itself. Instead, `guacd` (a C daemon) connects to **pre-existing** RDP, VNC, SSH, or Telnet servers, translates their output into the text-framed Guacamole display protocol, and streams updates to an HTML5 Canvas client served by a Java/Tomcat web app.

#### Where X-Svelte wins
- **All-in-one display server + app host:** X-Svelte needs no separate VNC server (`TigerVNC`), `xrdp`, or `Xorg` daemon on the target. Point `DISPLAY=:10` directly at `x11-bridge` and apps render straight in the browser.
- **Rootless multi-window UX:** Each application gets its own reactive Svelte 5 window frame, taskbar entry, dock indicator, and shaped cutout (`SHAPE`), rather than being trapped inside a single fixed remote desktop box.
- **Sharper vector rendering & 3D WebGL2 offload:** Avoids the double-hop rasterization overhead of `App → Xorg/VNC → guacd → Browser Canvas`, plus supports native Indirect GLX → WebGL2.
- **Simpler modern stack:** Single static Go binary + Svelte 5 static bundle vs. Java/Tomcat + `guacd` + external database (PostgreSQL/MySQL) + target host VNC/RDP daemons.
- **Native X11 clipboard images (`image/png`) & `INCR`:** First-class support for syncing screenshots and large clipboard payloads alongside built-in drag-and-drop file uploads.

#### Where Apache Guacamole wins
- **Multi-protocol bastion / jump-host gateway:** Connects seamlessly to *existing* Windows machines (RDP), Linux/macOS desktops (VNC), and servers/network gear (SSH, Telnet) without installing anything on the endpoints.
- **Mature enterprise authentication & auditing:** Built-in support for LDAP/Active Directory, SAML, OIDC, CAS, RADIUS, TOTP/Duo MFA, granular RBAC connection groups, and graphical session recording/playback.
- **Permissive license:** Licensed under **Apache-2.0** (friendly for proprietary commercial embedding without an extra license), whereas X-Svelte uses **AGPL-3.0** for Community and offers paid commercial/OEM licenses ([PRICING.md](PRICING.md)) for proprietary embedding.
- **Full desktop compatibility:** Works with any existing OS/desktop environment that exposes RDP, VNC, or SSH.

**Bottom line:** Choose **Apache Guacamole** when you need a secure browser gateway/bastion to access *existing* Windows (RDP), Linux (VNC), and SSH infrastructure with enterprise auth and auditing. Choose **X-Svelte** when you want to serve *containerized or direct X11/Wine apps* with a rootless browser desktop and no intermediate Xorg/VNC/RDP layers.

---

### X-Svelte vs. Kasm Workspaces (KasmVNC)

Kasm Workspaces is one of the most popular platforms for **containerized desktop, application, and browser isolation** streamed to HTML5 browsers.

#### How Kasm Workspaces differs
Kasm runs each user session in an isolated Docker container containing a full desktop environment (or single app like Chrome/VS Code) backed by **KasmVNC**—an open-source (GPLv2) modified Xorg/VNC server that replaces legacy RFB with WebSocket transport and multi-threaded **WebP** frame encoding. Around KasmVNC, Kasm Workspaces provides a proprietary orchestration plane for user management, RBAC, persistent profiles, DLP, watermarking, auto-scaling, and a large registry of pre-built workspace images.

#### Where X-Svelte wins
- **No server-side Xorg or WebP frame encoding:** KasmVNC still runs a full X server and continuously compresses screen regions into WebP/JPEG tiles on the server CPU. X-Svelte eliminates server-side rendering/encoding altogether for core X11 and RENDER workloads, yielding significantly lower idle and active CPU/RAM overhead per container.
- **Fully open source (no session caps) + flat commercial option:** X-Svelte has no 5-concurrent-session Community Edition cap and no paywalled features—everything in the repo is AGPL-3.0, with flat one-time per-cluster/org-wide commercial licenses ([PRICING.md](PRICING.md)) instead of per-user monthly fees.
- **Rootless Svelte 5 compositor, PWA & embeddable Web Components:** Provides a lightweight, customizable web-native window manager and Shadow DOM custom elements (`<x-svelte-display>` / `<x-svelte-shell>`) rather than streaming a nested Linux WM (like XFCE/Openbox) inside a browser canvas.
- **Client-side WebGL2 3D offload:** Runs Indirect GLX OpenGL apps on the client browser GPU without passing a physical GPU into the server container.

#### Where Kasm Workspaces wins
- **Turnkey multi-tenant platform:** Out-of-the-box web portal, user authentication (OIDC/SAML/LDAP), RBAC, auto-scaling container pools, session pausing, persistent cloud profiles, and enterprise DLP (watermarking, clipboard/upload restrictions, URL filtering).
- **Browser isolation & heavy modern desktop apps:** Because KasmVNC is a real Xorg server with DRI3 GPU passthrough, it effortlessly runs Chromium, Firefox, VS Code, Blender, GIMP, LibreOffice, and Electron apps at full fidelity.
- **Multimedia & peripherals:** Native bidirectional audio, microphone, webcam, and gamepad passthrough.
- **Rich ecosystem of pre-built images:** Official catalog of dozens of ready-to-run security, OSINT, developer, and productivity workspace images.

**Bottom line:** Choose **Kasm Workspaces** if you need turnkey containerized VDI, remote browser isolation (RBI), audio/webcam support, or enterprise DLP/multi-tenancy out of the box (and are comfortable with its commercial tiers beyond 5 sessions). Choose **X-Svelte** if you want a 100% open-source, ultra-lean, protocol-native X11/Wine browser runtime with zero server-side rendering overhead.

---

## 4. When to Choose Which?

| If your primary goal is... | Best Fit | Why |
| :--- | :--- | :--- |
| **Ultra-lightweight self-hosted Linux X11, ONLYOFFICE, or Wine apps in a browser** without running Xorg, VNC, or video encoders on the server | **X-Svelte** | Browser is the X11 server; single static Go binary; native HiDPI Canvas 2D + WebGL2 offload; PulseAudio/IPP/clipboard/files built in; zero Windows licenses; AGPL-3.0 or flat commercial license ([PRICING.md](PRICING.md)). |
| **Embedding legacy Linux X11 or Wine desktop apps directly inside an existing SaaS or web portal** | **X-Svelte** | Drop-in `<x-svelte-display>` & `<x-svelte-shell>` Web Components with Shadow DOM, CSS theming, slots, focus-scoped input, and cross-host session restore ([docs/WEB_COMPONENTS.md](docs/WEB_COMPONENTS.md)). |
| **Rootless Linux apps over high-latency WAN**, with bidirectional audio/webcam, full Xorg/Electron support, or native OS window interleaving | **Xpra** | Server-local Xdummy eliminates WAN X11 round-trips; adaptive H.264/WebP codecs; bidirectional audio/webcam; native desktop client. |
| **Delivering native legacy Windows apps as PWAs** across ChromeOS / enterprise fleets with zero VDI management | **Google Cameyo** | Real Windows Server fidelity, Google Admin Console / OIDC SSO integration, per-app PWAs, managed VAD control plane. |
| **Heavy 3D CAD, DirectX, or large-scale Windows/Linux app streaming** inside AWS | **Amazon AppStream 2.0** | Managed EC2 + NVIDIA GPU fleets, Amazon DCV hardware H.264 streaming, native Windows multi-session, AWS compliance. |
| **A clientless HTML5 bastion/gateway** to existing RDP, VNC, and SSH servers with enterprise auth & recording | **Apache Guacamole** | Protocol-agnostic gateway (`guacd`), LDAP/SAML/OIDC/MFA, session recording, Apache-2.0 license. |
| **Turnkey containerized full desktops, browser isolation, & DLP** with mic/webcam and pre-built app images | **Kasm Workspaces** | Full Xorg/KasmVNC compatibility (Chrome, VS Code, DRI3 GPU), turnkey multi-tenant admin portal, bidirectional audio/webcam/DLP. |

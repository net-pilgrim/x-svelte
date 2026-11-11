# Memory & Future Architecture: Scenegraph & Vector Rendering (TODO)

## 📌 Context & Motivation
Initially, X-Svelte rasterizes all X11 drawing requests (`PolyFillRectangle`, `PolyArc`, `PolyFillArc`, `PolySegment`, `PolyLine`, `ImageText8`, `PolyText8`, `ClearArea`) into HTML5 Canvas 2D contexts (`CanvasRenderingContext2D`).

An exploratory effort was made to render vector SVG nodes directly into Svelte 5 templates (`<svg><rect/><ellipse/><text/>...</svg>`). However, direct mapping of immediate-mode X11 wire requests to reactive SVG DOM elements revealed fundamental impedance mismatches that require a proper **Retained Scene Graph** design rather than direct DOM node appending.

---

## 🔍 Key Findings & Challenges with Direct SVG Rendering

1. **Immediate-Mode Wire Protocol vs. Declarative DOM**:
   - X11 is an immediate-mode drawing model where requests destructively draw directly over pixel memory.
   - For example, `xeyes` moves pupils by drawing white circles/rectangles over the old pupil position and then drawing black circles at the new position. A naive SVG node collector accumulates thousands of overlapping `<ellipse>` elements over time unless an active occlusion/pruning engine is running.

2. **Subwindow Hierarchy & Athena (Xaw) Semantics**:
   - Applications like `xcalc` create deep window trees (e.g., 55 child windows for keypad buttons).
   - In X11, the display server is responsible for painting each window's `background_pixel` and `borderWidth` upon mapping and exposure. Child buttons often only emit `PolyText8` for their label text, relying on the server to maintain the window background and border geometry.
   - A declarative vector renderer needs a complete hierarchical scenegraph where each X11 window is a container node with its own transform, clipping rect, background, border, and child display lists.

3. **Reactivity & Frame Synchronization in Svelte 5**:
   - Direct array mutations (`win.svgNodes.push(...)`) bypass Svelte 5's fine-grained reactivity unless tracked through reactive runes (such as `$state(new Map<XID, Node[]>())` or reactive signals).
   - In bursts of high-frequency drawing (e.g., cursor tracking in `xeyes`), updating hundreds of DOM nodes per second creates layout/paint overhead compared to a single GPU-backed raster canvas or batched scenegraph compositor.

---

## 🛠️ Proposed Scenegraph Architecture (For Future Implementation)

When returning to vector / hardware-accelerated rendering, consider the following architecture:

```
+-------------------------------------------------------------+
|                     X11 Client Packets                      |
+-------------------------------------------------------------+
                              |
                              v
+-------------------------------------------------------------+
|              X11 Scenegraph Manager (Retained)              |
|                                                             |
|  - Window Node Hierarchy (Root -> TopLevel -> Subwindows)   |
|  - Per-Window Display List / Command Buffer                 |
|  - Layer Invalidation & Dirty-Rect Tracking                 |
|  - GC State Caching (Colors, Clip Masks, Raster Ops)        |
+-----------------------------+-------------------------------+
                              |
              +---------------+---------------+
              |                               |
              v                               v
+-----------------------------+ +-----------------------------+
|     Canvas2D / WebGL /      | |    Virtualized SVG / DOM    |
|      WebGPU Compositor      | |         Compositor          |
|  - Fast immediate raster    | |  - Retained vector tree     |
|  - OffscreenCanvas workers  | |  - Keyed by resource/layer  |
|  - Zero DOM node overhead   | |  - Bounded node pool        |
+-----------------------------+ +-----------------------------+
```

### Key Milestones:
1. **Window-as-Container Model**:
   - Model every X11 window (top-level and child) as a Scenegraph Container with bounds `(x, y, w, h)`, border, background fill, and scissor clipping rect.
2. **Display List / Virtual Canvas**:
   - Instead of unbounded node arrays, use a retained display list that invalidates overlapping draw commands or flushes into distinct render passes.
3. **Compositor Backend Abstraction**:
   - Keep Canvas2D as the battle-tested, standard renderer.
   - Allow plugging in alternative backends (SVG Scenegraph, WebGL, WebGPU) behind a unified `RenderBackend` interface.

---

*Status: Deferred for future scenegraph design. Canvas2D remains the active default engine.*

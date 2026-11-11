<script lang="ts">
  import type { X11Window } from '../x11/types';
  import { serverState } from '../x11/server.svelte';
  import { pixelToHex } from '../x11/render';
  import { TITLEBAR_HEIGHT } from '../x11/constants';

  interface Props {
    win: X11Window;
  }

  let { win }: Props = $props();

  let canvasContainer = $state<HTMLDivElement | null>(null);
  let isDragging = $state(false);
  let dragOffset = $state({ x: 0, y: 0 });
  let isResizing = $state(false);
  let resizeDir = $state('');
  let initialResize = $state({ x: 0, y: 0, width: 0, height: 0, mouseX: 0, mouseY: 0 });
  let capturedElement = $state<HTMLElement | null>(null);

  // Local reactive state for smooth, instant position and size updates in Svelte 5
  let posX = $state(0);
  let posY = $state(0);
  let winWidth = $state(100);
  let winHeight = $state(100);

  $effect.pre(() => {
    const _ = serverState.geomSeq;
    if (!isDragging) {
      posX = win.x;
      posY = (!win.overrideRedirect && win.y < TITLEBAR_HEIGHT) ? TITLEBAR_HEIGHT : win.y;
    }
  });

  $effect.pre(() => {
    const _ = serverState.geomSeq;
    if (!isResizing) {
      winWidth = win.width;
      winHeight = win.height;
    }
  });

  let isActive = $derived(serverState.activeWindowId === win.id);

  $effect(() => {
    const _ = serverState.geomSeq;
    if (canvasContainer && win.canvas) {
      if (!canvasContainer.contains(win.canvas)) {
        canvasContainer.replaceChildren(win.canvas);
        win.canvas.style.display = 'block';
        win.canvas.style.imageRendering = 'pixelated';
        win.canvas.tabIndex = 0;
        win.canvas.style.position = 'absolute';
        win.canvas.style.left = '0';
        win.canvas.style.top = '0';
      }
      // Keep canvas 1:1 at its buffer dimensions so it NEVER zooms or stretches
      win.canvas.style.width = `${win.width}px`;
      win.canvas.style.height = `${win.height}px`;
    }
  });

  function handleTitlePointerDown(e: PointerEvent) {
    if ((e.target as HTMLElement).closest('.btn-ctrl')) return;
    if (e.button !== 0) return; // Only primary button
    (document.activeElement as HTMLElement)?.blur?.();
    serverState.focusWindow(win.id);
    if (win.maximized) return;

    isDragging = true;
    dragOffset = {
      x: e.clientX - posX,
      y: e.clientY - posY,
    };
    try {
      capturedElement = e.currentTarget as HTMLElement;
      capturedElement.setPointerCapture(e.pointerId);
    } catch {}
  }

  function handleTitlePointerMove(e: PointerEvent) {
    if (!isDragging) return;
    posX = Math.max(0, e.clientX - dragOffset.x);
    posY = Math.max(TITLEBAR_HEIGHT, e.clientY - dragOffset.y);
    win.x = posX;
    win.y = posY;
  }

  function handleTitlePointerUp(e: PointerEvent) {
    if (isDragging) {
      isDragging = false;
      if (capturedElement) {
        try {
          capturedElement.releasePointerCapture(e.pointerId);
        } catch {}
        capturedElement = null;
      }
      win.x = posX;
      win.y = posY;
      serverState.moveWindow(win.id, posX, posY);
    }
  }

  function toggleMaximize() {
    serverState.focusWindow(win.id);
    if (win.maximized) {
      if (win.prevBounds) {
        posX = win.prevBounds.x;
        posY = win.prevBounds.y;
        winWidth = win.prevBounds.width;
        winHeight = win.prevBounds.height;
        serverState.resizeWindow(win.id, win.prevBounds.width, win.prevBounds.height, win.prevBounds.x, win.prevBounds.y);
      }
      win.maximized = false;
    } else {
      win.prevBounds = { x: posX, y: posY, width: winWidth, height: winHeight };
      posX = 10;
      posY = 44;
      const targetW = window.innerWidth - 20;
      const targetH = window.innerHeight - 100;
      winWidth = targetW;
      winHeight = targetH;
      serverState.resizeWindow(win.id, targetW, targetH, 10, 44);
      win.maximized = true;
    }
  }

  function toggleMinimize() {
    win.minimized = !win.minimized;
  }

  function handleResizePointerDown(e: PointerEvent, dir: string) {
    e.stopPropagation();
    if (e.button !== 0) return;
    serverState.focusWindow(win.id);
    if (win.maximized) return;

    isResizing = true;
    resizeDir = dir;
    initialResize = {
      x: posX,
      y: posY,
      width: winWidth,
      height: winHeight,
      mouseX: e.clientX,
      mouseY: e.clientY,
    };
    try {
      capturedElement = e.currentTarget as HTMLElement;
      capturedElement.setPointerCapture(e.pointerId);
    } catch {}
  }

  function handleResizePointerMove(e: PointerEvent) {
    if (!isResizing) return;
    const dx = e.clientX - initialResize.mouseX;
    const dy = e.clientY - initialResize.mouseY;

    let newW = initialResize.width;
    let newH = initialResize.height;
    let newX = initialResize.x;
    let newY = initialResize.y;

    if (resizeDir.includes('e')) newW = Math.max(80, initialResize.width + dx);
    if (resizeDir.includes('s')) newH = Math.max(60, initialResize.height + dy);
    if (resizeDir.includes('w')) {
      const candidateW = initialResize.width - dx;
      if (candidateW >= 80) {
        newW = candidateW;
        newX = initialResize.x + dx;
      }
    }
    if (resizeDir.includes('n')) {
      const candidateH = initialResize.height - dy;
      const candidateY = initialResize.y + dy;
      if (candidateH >= 60 && candidateY >= TITLEBAR_HEIGHT) {
        newH = candidateH;
        newY = candidateY;
      }
    }

    posX = newX;
    posY = newY;
    winWidth = newW;
    winHeight = newH;
  }

  function handleResizePointerUp(e: PointerEvent) {
    if (isResizing) {
      isResizing = false;
      if (capturedElement) {
        try {
          capturedElement.releasePointerCapture(e.pointerId);
        } catch {}
        capturedElement = null;
      }
      serverState.resizeWindow(win.id, winWidth, winHeight, posX, posY);
    }
  }
</script>

<svelte:window
  onpointermove={(e) => {
    if (isDragging) {
      handleTitlePointerMove(e);
    } else if (isResizing) {
      handleResizePointerMove(e);
    }
  }}
  onpointerup={(e) => {
    if (isDragging) {
      handleTitlePointerUp(e);
    } else if (isResizing) {
      handleResizePointerUp(e);
    }
  }}
  onpointercancel={(e) => {
    if (isDragging) {
      handleTitlePointerUp(e);
    } else if (isResizing) {
      handleResizePointerUp(e);
    }
  }}
/>

<div
  class="x11-window"
  class:active={isActive}
  class:dragging={isDragging}
  class:minimized={win.minimized}
  class:maximized={win.maximized}
  class:override-redirect={win.overrideRedirect}
  class:shaped={win.shaped}
  style:left="{posX}px"
  style:top="{win.overrideRedirect ? posY : Math.max(0, posY - TITLEBAR_HEIGHT)}px"
  style:width="{winWidth}px"
  style:height="{win.overrideRedirect ? winHeight : winHeight + TITLEBAR_HEIGHT}px"
  style:--wm-titlebar-height="{TITLEBAR_HEIGHT}px"
  style:z-index={win.overrideRedirect ? 9999 : (win.zIndex || 10)}
  onpointerdown={() => {
    (document.activeElement as HTMLElement)?.blur?.();
    serverState.focusWindow(win.id);
  }}
  oncontextmenu={(e) => e.preventDefault()}
  role="application"
  aria-label="X11 Window {win.title}"
  tabindex="-1"
>
  {#if !win.overrideRedirect}
    <!-- Window Titlebar -->
    <div
      class="x11-titlebar"
      class:dragging={isDragging}
      onpointerdown={handleTitlePointerDown}
      role="toolbar"
      tabindex="-1"
    >
      <div class="title-left">
        <span class="x11-icon">⬢</span>
        <span class="window-title" title={win.title}>{win.title}</span>
      </div>
      <div class="window-controls">
        <button class="btn-ctrl btn-min" onclick={toggleMinimize} title="Minimize" aria-label="Minimize">─</button>
        <button class="btn-ctrl btn-max" onclick={toggleMaximize} title="Maximize" aria-label="Maximize">
          {win.maximized ? '❐' : '□'}
        </button>
        <button
          class="btn-ctrl btn-close"
          onclick={() => serverState.sendDeleteWindow(win.id)}
          title="Close Window"
          aria-label="Close"
        >
          ✕
        </button>
      </div>
    </div>
  {/if}

  <!-- Backing Viewport (Hardware-Accelerated SVG or Canvas) -->
  <div
    class="x11-viewport"
    class:borderless={win.overrideRedirect}
    style:background={win.overrideRedirect || win.shaped ? 'transparent' : (win.backgroundPixel !== undefined ? pixelToHex(win.backgroundPixel) : '#000000')}
    onpointermove={(e) => serverState.handlePointerMotion(win.id, e)}
    onpointerdown={(e) => {
      (document.activeElement as HTMLElement)?.blur?.();
      serverState.handleButtonEvent(win.id, e, true);
    }}
    onpointerup={(e) => serverState.handleButtonEvent(win.id, e, false)}
    oncontextmenu={(e) => e.preventDefault()}
    role="presentation"
  >
    {#if serverState.rendererMode === 'svg'}
      <svg
        class="x11-svg-viewport"
        viewBox="0 0 {winWidth} {winHeight}"
        width="{winWidth}"
        height="{winHeight}"
      >
        {#each (win.svgNodes || []) as node (node.id)}
          {#if node.type === 'rect'}
            <rect
              x={node.x}
              y={node.y}
              width={node.width}
              height={node.height}
              fill={node.fill || 'none'}
              stroke={node.stroke || 'none'}
              stroke-width={node.strokeWidth || 0}
              rx={node.rx || 0}
              ry={node.ry || 0}
            />
          {:else if node.type === 'ellipse'}
            <ellipse
              cx={node.cx}
              cy={node.cy}
              rx={node.rx}
              ry={node.ry}
              fill={node.fill || 'none'}
              stroke={node.stroke || 'none'}
              stroke-width={node.strokeWidth || 0}
            />
          {:else if node.type === 'path'}
            <path
              d={node.d}
              fill={node.fill || 'none'}
              stroke={node.stroke || 'none'}
              stroke-width={node.strokeWidth || 0}
            />
          {:else if node.type === 'segment'}
            <line
              x1={node.x1}
              y1={node.y1}
              x2={node.x2}
              y2={node.y2}
              stroke={node.stroke}
              stroke-width={node.strokeWidth}
            />
          {:else if node.type === 'polyline'}
            <polyline
              points={node.points}
              fill={node.fill || 'none'}
              stroke={node.stroke}
              stroke-width={node.strokeWidth}
            />
          {:else if node.type === 'text'}
            {#if node.bgBox}
              <rect
                x={node.bgBox.x}
                y={node.bgBox.y}
                width={node.bgBox.width}
                height={node.bgBox.height}
                fill={node.bgBox.fill}
              />
            {/if}
            <text
              x={node.x}
              y={node.y}
              fill={node.fill}
              font-family={node.fontFamily}
              font-size={node.fontSize}
              dominant-baseline="alphabetic"
            >{node.text}</text>
          {/if}
        {/each}
      </svg>
    {/if}
    <div
      class="canvas-container"
      bind:this={canvasContainer}
      style:display={serverState.rendererMode === 'canvas' ? 'block' : 'none'}
    ></div>
  </div>

  <!-- 8-way Resize handles -->
  {#if !win.maximized && !win.overrideRedirect}
    <div class="resizer n" role="presentation" onpointerdown={(e) => handleResizePointerDown(e, 'n')}></div>
    <div class="resizer s" role="presentation" onpointerdown={(e) => handleResizePointerDown(e, 's')}></div>
    <div class="resizer e" role="presentation" onpointerdown={(e) => handleResizePointerDown(e, 'e')}></div>
    <div class="resizer w" role="presentation" onpointerdown={(e) => handleResizePointerDown(e, 'w')}></div>
    <div class="resizer nw" role="presentation" onpointerdown={(e) => handleResizePointerDown(e, 'nw')}></div>
    <div class="resizer ne" role="presentation" onpointerdown={(e) => handleResizePointerDown(e, 'ne')}></div>
    <div class="resizer sw" role="presentation" onpointerdown={(e) => handleResizePointerDown(e, 'sw')}></div>
    <div class="resizer se" role="presentation" onpointerdown={(e) => handleResizePointerDown(e, 'se')}></div>
  {/if}
</div>

<style>
  .x11-window {
    position: absolute;
    display: flex;
    flex-direction: column;
    background: rgba(24, 24, 37, 0.85);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-radius: 8px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.1);
    overflow: hidden;
    user-select: none;
    transition: box-shadow 0.15s ease;
  }

  .x11-window.override-redirect {
    border: none;
    box-shadow: none !important;
    background: transparent !important;
    border-radius: 0;
  }

  .x11-window.shaped {
    background: transparent !important;
    box-shadow: none !important;
  }

  .x11-viewport.borderless {
    background: transparent !important;
  }

  .x11-window.active {
    box-shadow: 0 14px 40px rgba(0, 0, 0, 0.7), 0 0 0 1px #89b4fa, 0 0 15px rgba(137, 180, 250, 0.25);
  }

  .x11-window.dragging {
    opacity: 0.95;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.8), 0 0 0 1px #89b4fa, 0 0 20px rgba(137, 180, 250, 0.35);
  }

  .x11-window.minimized {
    display: none;
  }

  .x11-titlebar {
    height: var(--wm-titlebar-height, 34px);
    background: rgba(30, 30, 46, 0.75);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 10px;
    cursor: grab;
    touch-action: none;
    user-select: none;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }

  .x11-titlebar.dragging {
    cursor: grabbing;
  }

  .x11-window.active .x11-titlebar {
    background: rgba(49, 50, 68, 0.85);
  }

  .title-left {
    display: flex;
    align-items: center;
    gap: 8px;
    overflow: hidden;
    color: #cdd6f4;
    font-size: 13px;
    font-weight: 500;
  }

  .x11-icon {
    color: #89b4fa;
    font-size: 14px;
  }

  .window-title {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .window-controls {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .btn-ctrl {
    width: 24px;
    height: 24px;
    border: none;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.08);
    color: #a6adc8;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    font-size: 11px;
    line-height: 1;
    transition: background 0.12s, color 0.12s;
  }

  .btn-ctrl:hover {
    background: rgba(255, 255, 255, 0.18);
    color: #fff;
  }

  .btn-close:hover {
    background: #f38ba8;
    color: #11111b;
  }

  .x11-viewport {
    flex: 1;
    position: relative;
    background: #ffffff;
    overflow: hidden;
    cursor: default;
    outline: none;
  }

  .x11-svg-viewport {
    display: block;
    width: 100%;
    height: 100%;
    user-select: none;
    shape-rendering: geometricPrecision;
    text-rendering: geometricPrecision;
  }

  .canvas-container {
    width: 100%;
    height: 100%;
  }

  :global(.x11-viewport canvas) {
    image-rendering: pixelated;
  }

  /* Resizers */
  .resizer {
    position: absolute;
    z-index: 10;
    touch-action: none;
  }
  .resizer.n { top: 0; left: 6px; right: 6px; height: 5px; cursor: n-resize; }
  .resizer.s { bottom: 0; left: 6px; right: 6px; height: 5px; cursor: s-resize; }
  .resizer.e { top: 6px; bottom: 6px; right: 0; width: 5px; cursor: e-resize; }
  .resizer.w { top: 6px; bottom: 6px; left: 0; width: 5px; cursor: w-resize; }
  .resizer.nw { top: 0; left: 0; width: 8px; height: 8px; cursor: nw-resize; }
  .resizer.ne { top: 0; right: 0; width: 8px; height: 8px; cursor: ne-resize; }
  .resizer.sw { bottom: 0; left: 0; width: 8px; height: 8px; cursor: sw-resize; }
  .resizer.se { bottom: 0; right: 0; width: 8px; height: 8px; cursor: se-resize; }
</style>

<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte';
  import { X11Server, type StoredHostSession } from '../x11/server.svelte';
  import { X11AudioClient, deriveAudioWsUrl } from '../x11/audio';
  import { RemoteGLClient, deriveGlWsUrl } from '../x11/gl_remote';
  import { WaylandClient, deriveWaylandWsUrl } from '../wayland/compositor';
  import type { X11Window } from '../x11/types';
  import { resolveApiUrl, formatBytes } from '../lib/ui';
import Window from './Window.svelte';

  export interface X11WindowSummary {
    id: number;
    title: string;
    x: number;
    y: number;
    width: number;
    height: number;
    minimized: boolean;
    maximized: boolean;
    active: boolean;
  }

  export interface PrintJobSummary {
    id: string;
    title: string;
    url: string;
    bytes: number;
  }

  interface Props {
    server?: X11Server;
    wsUrl?: string;
    apiBase?: string;
    autoConnect?: boolean;
    captureGlobalKeys?: boolean;
    autoPrint?: boolean;
    audio?: boolean;
    class?: string;
    children?: Snippet;
    onconnect?: () => void;
    ondisconnect?: () => void;
    onwindowschange?: (windows: X11WindowSummary[]) => void;
    onprint?: (job: PrintJobSummary) => void;
    onsuperseded?: () => void;
    ontoast?: (message: string) => void;
    onworkspacecontextmenu?: (e: MouseEvent) => void;
    onfilesdrop?: (files: FileList) => void;
    ondragstatechange?: (dragging: boolean) => void;
  }

  let {
    server: externalServer,
    wsUrl = '',
    apiBase = '',
    autoConnect = true,
    captureGlobalKeys = false,
    autoPrint = true,
    audio = true,
    class: className = '',
    children,
    onconnect,
    ondisconnect,
    onwindowschange,
    onprint,
    onsuperseded,
    ontoast,
    onworkspacecontextmenu,
    onfilesdrop,
    ondragstatechange,
  }: Props = $props();

  const initialServer = untrack(() => externalServer);
  const ownsServer = !initialServer;
  const server = initialServer ?? new X11Server();
  const audioClient = new X11AudioClient();
  const waylandClient = new WaylandClient(server);
  const glClient = new RemoteGLClient(
    (winId) => server.windows.get(winId),
    (pid, wlSurfaceId) => waylandClient.compositor.resolveSurfaceWindow(pid, wlSurfaceId),
    (rx, tx) => server.recordTraffic(rx, tx),
  );
  let audioMuted = $state(false);
  let audioUnlocked = $state(false);
  let audioConnected = $state(false);

  audioClient.onStateChange = () => {
    audioMuted = audioClient.muted;
    audioUnlocked = audioClient.unlocked;
    audioConnected = audioClient.connected;
  };

  let displayEl = $state<HTMLElement | null>(null);
  let imeInputEl = $state<HTMLTextAreaElement | null>(null);
  let isComposing = false;
  let lastKeydownHandled = false;
  let hasFocus = $state(false);
  let wasConnected = false;
  let wasSuperseded = false;
  let lastPrintJobId = '';
  let lastWindowsKey = '';
  let isMounted = false;
  let activeEndpointKey = '';
  let connectGeneration = 0;

  function apiUrl(path: string): string {
    return resolveApiUrl(apiBase, path);
  }

  function pathHasClass(e: Event, cls: string): boolean {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    for (const node of path) {
      if (node instanceof Element && node.classList.contains(cls)) return true;
    }
    const target = e.target as HTMLElement | null;
    return Boolean(target?.closest?.(`.${cls}`));
  }

  function isEditableTarget(e: Event): boolean {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const target = (path[0] ?? e.target) as HTMLElement | null;
    if (!target || !(target instanceof HTMLElement)) return false;
    return (
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable) &&
      !target.classList.contains('x11-dummy-input')
    );
  }

  function isFocusedWithinDisplay(): boolean {
    if (!displayEl) return false;
    const root = displayEl.getRootNode();
    const active = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    if (active && displayEl.contains(active)) return true;
    return hasFocus;
  }

  let topLevelWindows = $derived(
    Array.from(server.windows.values()).filter(
      (w) => w.isTopLevel && w.mapped && (w.overrideRedirect || (w.width > 1 && w.height > 1))
    )
  );

  function summarizeWindows(list: X11Window[]): X11WindowSummary[] {
    return list
      .filter((w) => !w.overrideRedirect)
      .map((w) => ({
        id: w.id,
        title: w.title,
        x: w.x,
        y: w.y,
        width: w.width,
        height: w.height,
        minimized: Boolean(w.minimized),
        maximized: Boolean(w.maximized),
        active: server.activeWindowId === w.id && !w.minimized,
      }));
  }

  export function syncMetrics() {
    if (displayEl) {
      const rect = displayEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        server.workspaceRect = {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        };
        server.updateScreenDimensions(Math.round(rect.width), Math.round(rect.height));
      }
    } else if (typeof window !== 'undefined') {
      server.updateScreenDimensions(window.innerWidth, window.innerHeight);
    }
  }

  export function focusInput() {
    hasFocus = true;
    imeInputEl?.focus({ preventScroll: true });
  }

  export async function connect(explicitWsUrl?: string) {
    const gen = ++connectGeneration;
    server.apiBase = apiBase;
    server.wsUrl = explicitWsUrl ?? wsUrl;
    server.autoPrint = autoPrint;
    try {
      await fetch(apiUrl('/api/session'), { credentials: 'same-origin' });
    } catch {}
    if (gen !== connectGeneration) return;
    server.connect(explicitWsUrl || wsUrl || undefined);
  }

  export function disconnect() {
    connectGeneration++;
    audioClient.disconnect();
    glClient.disconnect();
    waylandClient.disconnect();
    server.disconnect();
  }

  export async function launch(app: string) {
    const res = await fetch(apiUrl(`/api/launch?app=${encodeURIComponent(app)}`), {
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error(await res.text());
    server.recordLaunchedApp(app);
    return res.json();
  }

  export async function killAll() {
    const res = await fetch(apiUrl('/api/kill-all'), { credentials: 'same-origin' });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  export function focusWindow(id: number) {
    const win = server.windows.get(id);
    if (win && win.minimized) win.minimized = false;
    server.focusWindow(id);
    focusInput();
  }

  export function getServer(): X11Server {
    return server;
  }

  export function getWindows(): X11WindowSummary[] {
    return summarizeWindows(topLevelWindows);
  }

  export function getSessionInfo(): StoredHostSession | null {
    return server.getSessionInfo();
  }

  export function setAudioMuted(muted: boolean) {
    audioClient.setMuted(muted);
    if (!muted && audio && server.connected) {
      audioClient.connect(deriveAudioWsUrl(server.getResolvedWsUrl()), server.getSessionId());
    }
  }

  export function isAudioMuted(): boolean {
    return audioMuted;
  }

  export function isAudioUnlocked(): boolean {
    return audioUnlocked;
  }

  export function isAudioConnected(): boolean {
    return audioConnected;
  }

  export function unlockAudio() {
    if (audio && !audioMuted) {
      void audioClient.unlock();
    }
  }

  $effect(() => {
    const nextApiBase = apiBase;
    const nextWsUrl = wsUrl;
    const nextAutoConnect = autoConnect;
    server.apiBase = nextApiBase;
    server.wsUrl = nextWsUrl;
    server.autoPrint = autoPrint;

    const nextKey = `${nextApiBase}|${nextWsUrl}`;
    if (!isMounted || nextKey === activeEndpointKey) return;

    activeEndpointKey = nextKey;
    const wasConnectedNow = untrack(() => server.connected);
    if (wasConnectedNow) {
      server.flushSession();
    }
    audioClient.disconnect();
    glClient.disconnect();
    waylandClient.disconnect();
    server.disconnect();
    server.resetState();
    syncMetrics();
    if (nextAutoConnect || wasConnectedNow) {
      void connect();
    }
  });

  $effect(() => {
    if (audio && server.connected && !audioMuted) {
      audioClient.connect(deriveAudioWsUrl(server.getResolvedWsUrl()), server.getSessionId());
    } else {
      audioClient.disconnect();
    }
  });

  $effect(() => {
    if (server.connected) {
      waylandClient.connect(deriveWaylandWsUrl(server.getResolvedWsUrl()), server.getSessionId());
      glClient.connect(deriveGlWsUrl(server.getResolvedWsUrl()), server.getSessionId());
    } else {
      waylandClient.disconnect();
      glClient.disconnect();
    }
  });

  $effect(() => {
    if (server.connected && !wasConnected) {
      wasConnected = true;
      onconnect?.();
    } else if (!server.connected && wasConnected) {
      wasConnected = false;
      ondisconnect?.();
    }
  });

  $effect(() => {
    if (server.sessionSuperseded && !wasSuperseded) {
      wasSuperseded = true;
      onsuperseded?.();
    } else if (!server.sessionSuperseded) {
      wasSuperseded = false;
    }
  });

  $effect(() => {
    const jobs = server.pendingPrintJobs;
    if (jobs.length > 0 && jobs[0].id !== lastPrintJobId) {
      lastPrintJobId = jobs[0].id;
      onprint?.(jobs[0]);
    }
  });

  $effect(() => {
    void server.geomSeq;
    const summary = summarizeWindows(topLevelWindows);
    const key = summary.map((w) => `${w.id}:${w.title}:${w.minimized}:${w.maximized}:${w.active}`).join('|');
    if (key !== lastWindowsKey) {
      lastWindowsKey = key;
      if (untrack(() => server.connected)) {
        server.persistHostSession();
      }
      onwindowschange?.(summary);
    }
  });

  onMount(() => {
    server.initKeyboardLayout();
    server.waylandDelegate = waylandClient.compositor;
    server.apiBase = apiBase;
    server.wsUrl = wsUrl;
    server.autoPrint = autoPrint;
    server.onBell = (percent) => {
      if (audio) audioClient.playBell(percent);
    };
    activeEndpointKey = `${apiBase}|${wsUrl}`;
    isMounted = true;

    syncMetrics();

    let ro: ResizeObserver | null = null;
    if (displayEl && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => syncMetrics());
      ro.observe(displayEl);
    }

    if (autoConnect) {
      void connect();
    }

    const handlePaste = (e: ClipboardEvent) => {
      if (!captureGlobalKeys && !isFocusedWithinDisplay()) return;
      if (isEditableTarget(e)) return;
      const items = e.clipboardData?.items;
      if (items) {
        for (const item of items) {
          if (item.type === 'image/png') {
            const blob = item.getAsFile();
            if (blob) {
              blob.arrayBuffer().then((ab) => {
                const bytes = new Uint8Array(ab);
                server.setHostClipboardImage(bytes);
                ontoast?.(`Host PNG ready (${formatBytes(bytes.length)})`);
              });
              return;
            }
          }
        }
      }
      const text = e.clipboardData?.getData('text/plain');
      if (text) {
        server.setHostClipboardText(text);
        ontoast?.(`Host clipboard ready (${text.length} chars)`);
      }
    };
    window.addEventListener('paste', handlePaste);

    return () => {
      ro?.disconnect();
      window.removeEventListener('paste', handlePaste);
      server.onBell = undefined;
      if (server.waylandDelegate === waylandClient.compositor) {
        server.waylandDelegate = null;
      }
      audioClient.destroy();
      glClient.disconnect();
      waylandClient.disconnect();
      if (ownsServer) {
        server.destroy();
      }
    };
  });

  function handleKeyDown(e: KeyboardEvent) {
    if (!captureGlobalKeys && !isFocusedWithinDisplay()) return;
    if (audio && !audioMuted && !audioUnlocked) {
      void audioClient.unlock();
    }
    if (isEditableTarget(e)) return;
    if (isComposing || e.isComposing || e.key === 'Process' || e.key === 'Dead' || e.key === 'Unidentified' || e.keyCode === 229) {
      lastKeydownHandled = false;
      return;
    }
    const winId =
      server.keyboardGrab?.grabWindowId ||
      server.inputFocusWindowId ||
      server.activeWindowId ||
      (topLevelWindows.length > 0 ? topLevelWindows[topLevelWindows.length - 1].id : null);
    if (winId) {
      const isNavOrFn =
        ['Backspace', 'Tab', 'Enter', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Escape',
         'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete', 'ContextMenu',
         'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11'].includes(e.code) ||
        (!e.ctrlKey && !e.altKey && !e.metaKey && (e.code === 'Slash' || e.code === 'Quote'));
      const isAppCtrlShortcut =
        e.ctrlKey && !e.metaKey &&
        !(e.code === 'KeyV') &&
        !(e.shiftKey && ['KeyI', 'KeyJ'].includes(e.code)) &&
        ['KeyA', 'KeyB', 'KeyC', 'KeyD', 'KeyE', 'KeyF', 'KeyG', 'KeyH', 'KeyI', 'KeyK',
         'KeyL', 'KeyN', 'KeyO', 'KeyP', 'KeyS', 'KeyU', 'KeyW', 'KeyX', 'KeyY', 'KeyZ'].includes(e.code);
      if (isNavOrFn || e.altKey || isAppCtrlShortcut) {
        e.preventDefault();
      }
      lastKeydownHandled = true;
      server.handleKeyEvent(winId, e, true);
    }
  }

  function handleKeyUp(e: KeyboardEvent) {
    if (!captureGlobalKeys && !isFocusedWithinDisplay()) return;
    if (isEditableTarget(e)) return;
    lastKeydownHandled = false;
    if (isComposing || e.isComposing || e.key === 'Process' || e.key === 'Dead' || e.key === 'Unidentified' || e.keyCode === 229) {
      return;
    }
    const winId =
      server.keyboardGrab?.grabWindowId ||
      server.inputFocusWindowId ||
      server.activeWindowId ||
      (topLevelWindows.length > 0 ? topLevelWindows[topLevelWindows.length - 1].id : null);
    if (winId) {
      if (e.code === 'AltLeft' || e.code === 'AltRight') {
        e.preventDefault();
      }
      server.handleKeyEvent(winId, e, false);
    }
  }

  function handleDragOver(e: DragEvent) {
    if (!onfilesdrop || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    ondragstatechange?.(true);
  }

  function handleDragLeave(e: DragEvent) {
    if (e.currentTarget === e.target) {
      ondragstatechange?.(false);
    }
  }

  function handleDrop(e: DragEvent) {
    if (!onfilesdrop || !e.dataTransfer?.files?.length) return;
    e.preventDefault();
    ondragstatechange?.(false);
    onfilesdrop(e.dataTransfer.files);
  }
</script>

<svelte:window
  onresize={syncMetrics}
  onpointermove={(e) => {
    if (displayEl) {
      const rect = displayEl.getBoundingClientRect();
      server.workspaceRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }
    server.updateRootPointer(e.clientX, e.clientY, e.buttons);
    if (server.pointerGrab && !pathHasClass(e, 'x11-viewport')) {
      server.handlePointerMotion(server.pointerGrab.grabWindowId, e);
    }
  }}
  onpointerdown={(e) => {
    const insideDisplay = displayEl
      ? (typeof e.composedPath === 'function' ? e.composedPath().includes(displayEl) : displayEl.contains(e.target as Node))
      : false;
    hasFocus = insideDisplay;
    if (insideDisplay && audio && !audioMuted && !audioUnlocked) {
      void audioClient.unlock();
    }
    if (displayEl) {
      const rect = displayEl.getBoundingClientRect();
      server.workspaceRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }
    server.updateRootPointer(e.clientX, e.clientY, e.buttons);
    if (server.pointerGrab && !pathHasClass(e, 'x11-viewport')) {
      server.handleButtonEvent(server.pointerGrab.grabWindowId, e, true);
    }
  }}
  onpointerup={(e) => {
    if (displayEl) {
      const rect = displayEl.getBoundingClientRect();
      server.workspaceRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }
    server.updateRootPointer(e.clientX, e.clientY, e.buttons);
    if (server.pointerGrab && !pathHasClass(e, 'x11-viewport')) {
      server.handleButtonEvent(server.pointerGrab.grabWindowId, e, false);
    }
  }}
  onblur={() => {
    hasFocus = false;
    server.releaseAllKeys();
  }}
  onkeydown={handleKeyDown}
  onkeyup={handleKeyUp}
/>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="x11-display {className}"
  bind:this={displayEl}
  tabindex="0"
  role="region"
  aria-label="X11 Display"
  onfocusin={() => (hasFocus = true)}
  onfocusout={(e) => {
    const next = e.relatedTarget as Node | null;
    if (!next || !displayEl?.contains(next)) {
      hasFocus = false;
    }
  }}
  oncontextmenu={(e) => {
    if (onworkspacecontextmenu) {
      onworkspacecontextmenu(e);
    } else if (!isEditableTarget(e)) {
      e.preventDefault();
    }
  }}
  onwheel={(e) => {
    if (server.pointerGrab && !pathHasClass(e, 'x11-viewport')) {
      server.handleWheelEvent(server.pointerGrab.grabWindowId, e);
    }
  }}
  ondragover={handleDragOver}
  ondragleave={handleDragLeave}
  ondrop={handleDrop}
>
  <!-- Hidden IME / Mobile Keyboard Input Capture -->
  <textarea
    bind:this={imeInputEl}
    class="x11-dummy-input"
    aria-label="X11 keyboard and IME input"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    oncompositionstart={() => {
      isComposing = true;
    }}
    oncompositionend={(e) => {
      isComposing = false;
      const text = e.data || imeInputEl?.value || '';
      if (imeInputEl) imeInputEl.value = '';
      if (text) server.handleTextInput(text);
    }}
    oninput={(e) => {
      if (isComposing) return;
      const ie = e as unknown as InputEvent;
      if (!lastKeydownHandled) {
        if (ie.inputType === 'insertText' && ie.data) {
          server.handleTextInput(ie.data);
        } else if (ie.inputType === 'deleteContentBackward') {
          server.sendKeycodeTap(22);
        } else if (ie.inputType === 'insertLineBreak') {
          server.sendKeycodeTap(36);
        }
      }
      lastKeydownHandled = false;
      if (imeInputEl) imeInputEl.value = '';
    }}
  ></textarea>

  {#if children}
    {@render children()}
  {/if}

  <!-- Top Level Windows -->
  {#each topLevelWindows as win (win.id)}
    <Window {win} {server} onFocusIme={focusInput} />
  {/each}
</div>

<style>
  .x11-display {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    outline: none;
    background: var(--xs-display-bg, transparent);
    color: var(--xs-text, #cdd6f4);
    font-family: var(--xs-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif);
    box-sizing: border-box;
  }

  .x11-dummy-input {
    position: absolute;
    left: -9999px;
    top: 0;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
    border: 0;
    padding: 0;
    resize: none;
  }
</style>

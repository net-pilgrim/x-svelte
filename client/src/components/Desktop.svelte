<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { serverState, type StoredHostSession, type X11Server } from '../x11/server.svelte';
  import { KEYBOARD_LAYOUTS } from '../x11/keysyms';
  import type { X11Window } from '../x11/types';
  import Display, { type PrintJobSummary, type X11WindowSummary } from './Display.svelte';
  import { loadWMConfig, defaultWMConfig, type WMConfig } from '../config/wm-config';
  import svelteIcon from '../assets/svelte.svg';

  interface Props {
    server?: X11Server;
    wsUrl?: string;
    apiBase?: string;
    configUrl?: string;
    config?: WMConfig | null;
    brandTitle?: string;
    brandIcon?: string;
    showDock?: boolean;
    showTaskbar?: boolean;
    autoConnect?: boolean;
    captureGlobalKeys?: boolean;
    autoPrint?: boolean;
    audio?: boolean;
    customElementSlots?: boolean;
    dockExtra?: Snippet;
    taskbarExtra?: Snippet;
    emptyState?: Snippet;
    onconnect?: () => void;
    ondisconnect?: () => void;
    onwindowschange?: (windows: X11WindowSummary[]) => void;
    onprint?: (job: PrintJobSummary) => void;
    onsuperseded?: () => void;
  }

  let {
    server = serverState,
    wsUrl = '',
    apiBase = '',
    configUrl = '',
    config = null,
    brandTitle = 'X11 Applications',
    brandIcon = '',
    showDock = true,
    showTaskbar = true,
    autoConnect = true,
    captureGlobalKeys = true,
    autoPrint = true,
    audio = true,
    customElementSlots = false,
    dockExtra,
    taskbarExtra,
    emptyState,
    onconnect,
    ondisconnect,
    onwindowschange,
    onprint,
    onsuperseded,
  }: Props = $props();

  let wmConfig = $state<WMConfig>(defaultWMConfig);
  let showLogs = $state(false);
  let showHarness = $state(false);
  let showContextMenu = $state(false);
  let contextMenuPos = $state({ x: 0, y: 0 });
  let customCmd = $state('');
  let launchStatus = $state<string | null>(null);
  let desktopEl = $state<HTMLElement | null>(null);
  let displayRef = $state<ReturnType<typeof Display> | null>(null);
  let showClipboard = $state(false);
  let clipboardToast = $state<string | null>(null);
  let audioMuted = $state(false);

  interface SharedFileEntry {
    name: string;
    path: string;
    size: number;
    is_dir: boolean;
    mod_time: number;
  }

  let showFiles = $state(false);
  let filesPath = $state('');
  let fileEntries = $state<SharedFileEntry[]>([]);
  let filesLoading = $state(false);
  let uploadingFiles = $state(false);
  let isDragOverFiles = $state(false);
  let fileInputEl = $state<HTMLInputElement | null>(null);

  function apiUrl(path: string): string {
    const base = apiBase.replace(/\/+$/, '');
    return base ? `${base}${path}` : path;
  }

  function resolveBrandIcon(): string {
    return brandIcon || svelteIcon;
  }

  async function loadFiles(subPath = filesPath) {
    filesLoading = true;
    try {
      const q = subPath ? `?path=${encodeURIComponent(subPath)}` : '';
      const res = await fetch(apiUrl(`/api/files${q}`), { credentials: 'same-origin' });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      filesPath = data.path || '';
      fileEntries = data.entries || [];
    } catch (err) {
      showToast(`Could not load files: ${err}`);
    } finally {
      filesLoading = false;
    }
  }

  async function uploadFileList(list: FileList | File[]) {
    const items = Array.from(list);
    if (items.length === 0) return;
    uploadingFiles = true;
    try {
      const fd = new FormData();
      for (const f of items) fd.append('files', f, f.name);
      const q = filesPath ? `?path=${encodeURIComponent(filesPath)}` : '';
      const res = await fetch(apiUrl(`/api/files/upload${q}`), {
        method: 'POST',
        body: fd,
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      const names: string[] = data.uploaded || [];
      const targetLabel = filesPath ? `~/files/${filesPath}` : '~/files';
      showToast(
        names.length === 1
          ? `Uploaded ${names[0]} to ${targetLabel}`
          : `Uploaded ${names.length} files to ${targetLabel}`
      );
      if (showFiles) await loadFiles(filesPath);
    } catch (err) {
      showToast(`Upload failed: ${err}`);
    } finally {
      uploadingFiles = false;
    }
  }

  function downloadFile(entry: SharedFileEntry) {
    const a = document.createElement('a');
    a.href = apiUrl(`/api/files/download?path=${encodeURIComponent(entry.path)}`);
    a.download = entry.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function deleteFile(entry: SharedFileEntry) {
    try {
      const res = await fetch(apiUrl(`/api/files?path=${encodeURIComponent(entry.path)}`), {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error(await res.text());
      showToast(`Deleted ${entry.name}`);
      await loadFiles(filesPath);
    } catch (err) {
      showToast(`Delete failed: ${err}`);
    }
  }

  function goUpDirectory() {
    const parts = filesPath.split('/').filter(Boolean);
    parts.pop();
    loadFiles(parts.join('/'));
  }

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB'];
    let i = -1;
    do {
      bytes /= 1024;
      i++;
    } while (bytes >= 1024 && i < units.length - 1);
    return `${bytes.toFixed(1)} ${units[i]}`;
  }

  async function pasteFromHost() {
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          if (item.types.includes('image/png')) {
            const blob = await item.getType('image/png');
            const buf = new Uint8Array(await blob.arrayBuffer());
            server.setHostClipboardImage(buf);
            showToast(`Synced PNG image (${formatBytes(buf.length)}) from host`);
            return;
          }
          if (item.types.includes('text/plain')) {
            const blob = await item.getType('text/plain');
            const text = await blob.text();
            if (text) {
              server.setHostClipboardText(text);
              showToast(`Synced ${text.length} characters from host`);
              return;
            }
          }
        }
      }
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text) {
          server.setHostClipboardText(text);
          showToast(`Synced ${text.length} characters from host`);
        }
      }
    } catch {
      showToast('Clipboard read access blocked by browser');
    }
  }

  async function copyToHost() {
    try {
      if (server.clipboardText && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(server.clipboardText);
        showToast('Copied to host clipboard!');
      }
    } catch {
      showToast('Could not copy to host');
    }
  }

  function showToast(msg: string) {
    clipboardToast = msg;
    setTimeout(() => {
      if (clipboardToast === msg) clipboardToast = null;
    }, 3000);
  }

  interface DockApp {
    id: string;
    name: string;
    icon: string;
    desc?: string;
    titlePattern?: RegExp;
  }

  let menuApps = $derived<DockApp[]>(
    wmConfig.menu.map((item) => ({
      id: item.id,
      name: item.name,
      icon: item.icon,
      desc: item.desc,
      titlePattern: item.titlePattern ? new RegExp(item.titlePattern, 'i') : undefined,
    }))
  );

  function isAppRunning(app: DockApp): boolean {
    if (!app.titlePattern) return false;
    for (const win of server.windows.values()) {
      if (win.mapped && app.titlePattern.test(win.title)) {
        return true;
      }
    }
    return false;
  }

  function handleDockClick(app: DockApp) {
    if (app.titlePattern) {
      for (const win of server.windows.values()) {
        if (win.mapped && app.titlePattern.test(win.title)) {
          if (win.minimized) win.minimized = false;
          server.focusWindow(win.id);
          return;
        }
      }
    }
    launchApp(app.id);
  }

  function isTaskbarWindow(win: X11Window): boolean {
    if (!win.isTopLevel || !win.mapped || win.overrideRedirect) return false;
    // Exclude 1x1 dummy / helper windows (Wine message windows, clipboard helpers, etc.)
    if (win.width <= 1 && win.height <= 1) return false;

    // Check _NET_WM_STATE for _NET_WM_STATE_SKIP_TASKBAR
    const stateAtom = server.atoms.getId('_NET_WM_STATE');
    const skipAtom = server.atoms.getId('_NET_WM_STATE_SKIP_TASKBAR');
    if (stateAtom && skipAtom && win.properties.has(stateAtom)) {
      const prop = win.properties.get(stateAtom);
      if (prop && prop.data) {
        const dv = new DataView(prop.data.buffer, prop.data.byteOffset, prop.data.byteLength);
        for (let i = 0; i < prop.data.byteLength; i += 4) {
          if (dv.getUint32(i, true) === skipAtom) {
            return false;
          }
        }
      }
    }
    return true;
  }

  let topLevelWindows = $derived(
    Array.from(server.windows.values()).filter(
      (w) => w.isTopLevel && w.mapped && (w.overrideRedirect || (w.width > 1 && w.height > 1))
    )
  );

  let allWindows = $derived(
    Array.from(server.windows.values()).filter(isTaskbarWindow)
  );

  $effect(() => {
    if (config) {
      wmConfig = config;
    } else {
      const url = configUrl || undefined;
      const base = apiBase;
      void loadWMConfig(url, base)
        .then((loaded) => {
          wmConfig = loaded;
        })
        .catch(() => {});
    }
  });

  onMount(() => {
    // Config and connection are managed reactively above and inside <Display>
  });

  export async function launchApp(app: string) {
    showHarness = false;
    launchStatus = `Launching ${app}...`;
    try {
      const data = displayRef
        ? await displayRef.launch(app)
        : await (await fetch(apiUrl(`/api/launch?app=${encodeURIComponent(app)}`), { credentials: 'same-origin' })).json();
      launchStatus = `Started ${data.app} on ${data.display}`;
      setTimeout(() => (launchStatus = null), 4000);
      return data;
    } catch (err) {
      launchStatus = `Error: ${err}`;
      setTimeout(() => (launchStatus = null), 4000);
      throw err;
    }
  }

  export async function killAllApps() {
    launchStatus = 'Terminating all apps...';
    try {
      const data = displayRef
        ? await displayRef.killAll()
        : await (await fetch(apiUrl('/api/kill-all'), { credentials: 'same-origin' })).json();
      launchStatus = `Terminated ${data.count} apps`;
      setTimeout(() => (launchStatus = null), 4000);
      return data;
    } catch (err) {
      launchStatus = `Error: ${err}`;
      setTimeout(() => (launchStatus = null), 4000);
      throw err;
    }
  }

  export function connect(explicitWsUrl?: string) {
    return displayRef?.connect(explicitWsUrl);
  }

  export function disconnect() {
    displayRef?.disconnect();
  }

  export function focusWindow(id: number) {
    displayRef?.focusWindow(id);
  }

  export function getServer(): X11Server {
    return server;
  }

  export function getWindows(): X11WindowSummary[] {
    return displayRef?.getWindows() ?? [];
  }

  export function getSessionInfo(): StoredHostSession | null {
    return server.getSessionInfo();
  }

  export function setAudioMuted(muted: boolean) {
    audioMuted = muted;
    displayRef?.setAudioMuted(muted);
  }

  export function isAudioMuted(): boolean {
    return audioMuted;
  }

  function toggleAudioMute() {
    setAudioMuted(!audioMuted);
  }

  export function toggleAppDrawer(open?: boolean) {
    showHarness = open ?? !showHarness;
  }

  export function toggleFilesDrawer(open?: boolean) {
    showFiles = open ?? !showFiles;
    if (showFiles) {
      showClipboard = false;
      void loadFiles(filesPath);
    }
  }

  export function toggleClipboardDrawer(open?: boolean) {
    showClipboard = open ?? !showClipboard;
    if (showClipboard) showFiles = false;
  }

  export function toggleLogsDrawer(open?: boolean) {
    showLogs = open ?? !showLogs;
  }

  async function runSanitySuite() {
    launchStatus = 'Launching Sanity Suite...';
    const suite = ['xlogo', 'xclock', 'xeyes', 'xcalc', 'xterm'];
    for (const app of suite) {
      await launchApp(app).catch(() => {});
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  function handleCustomLaunch(e: SubmitEvent) {
    e.preventDefault();
    if (customCmd.trim()) {
      void launchApp(customCmd.trim()).catch(() => {});
      customCmd = '';
    }
  }

  function pathMatchesSelector(e: Event, selector: string): boolean {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    for (const node of path) {
      if (node instanceof Element && node.matches(selector)) return true;
    }
    const target = e.target as HTMLElement | null;
    return Boolean(target?.closest?.(selector));
  }

  function handleWorkspaceContextMenu(e: MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') && !target.classList.contains('x11-dummy-input')) {
      return;
    }
    e.preventDefault();
    if (pathMatchesSelector(e, '.x11-window, .wm-dock, .desktop-taskbar, .harness-drawer, .log-drawer, .files-drawer, .clipboard-drawer')) {
      return;
    }
    const rect = desktopEl?.getBoundingClientRect();
    contextMenuPos = {
      x: rect ? e.clientX - rect.left : e.clientX,
      y: rect ? e.clientY - rect.top : e.clientY,
    };
    showContextMenu = true;
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (showContextMenu && !pathMatchesSelector(e, '.wm-context-menu')) {
      showContextMenu = false;
    }
  }}
/>

{#snippet defaultDock()}
  <aside class="wm-dock" part="dock" aria-label="WindowMaker Dock">
    <div class="wm-dock-group">
      <!-- The Clip (Root Menu / Suite Launcher) -->
      <button
        class="wm-dock-tile clip"
        class:active={showHarness}
        onclick={() => (showHarness = !showHarness)}
        title="{brandTitle} Drawer"
      >
        <img src={resolveBrandIcon()} class="wm-dock-svg-icon" alt="Apps" />
        <span class="wm-dock-label">Apps</span>
      </button>

      <!-- Pinned Application Tiles -->
      {#each menuApps as app}
        {@const running = isAppRunning(app)}
        <button
          class="wm-dock-tile"
          class:running={running}
          onclick={() => handleDockClick(app)}
          title="{app.name} ({app.id})"
        >
          {#if app.icon && (app.icon.startsWith('/') || app.icon.startsWith('http') || app.icon.startsWith('data:') || app.icon.endsWith('.svg') || app.icon.endsWith('.png'))}
            <img src={app.icon} class="wm-dock-svg-icon" alt="" />
          {:else}
            <span class="wm-dock-icon">{app.icon}</span>
          {/if}
          <span class="wm-dock-label">{app.name}</span>
          {#if running}
            <span class="wm-dock-led" title="Application running"></span>
          {/if}
        </button>
      {/each}

      {#if dockExtra}
        {@render dockExtra()}
      {:else if customElementSlots}
        <svelte:element this={'slot'} name="dock-extra"></svelte:element>
      {/if}
    </div>

    <div class="wm-dock-group wm-dock-bottom">
      <!-- Terminate All Apps -->
      <button
        class="wm-dock-tile"
        onclick={() => void killAllApps().catch(() => {})}
        title="Terminate all running apps"
      >
        <span class="wm-dock-icon">🛑</span>
        <span class="wm-dock-label">Kill</span>
      </button>

      <!-- File Transfer Manager Toggle -->
      <button
        class="wm-dock-tile"
        class:active={showFiles}
        onclick={() => toggleFilesDrawer()}
        title="Upload & Download Files (~/files)"
      >
        <span class="wm-dock-icon">📁</span>
        <span class="wm-dock-label">Files</span>
        {#if fileEntries.length > 0}
          <span class="wm-dock-badge">{Math.min(fileEntries.length, 99)}</span>
        {/if}
      </button>

      <!-- Clipboard Manager Toggle -->
      <button
        class="wm-dock-tile"
        class:active={showClipboard}
        onclick={() => toggleClipboardDrawer()}
        title="Clipboard Manager & Sync ({server.clipboardText ? server.clipboardText.length + ' chars' : 'Empty'})"
      >
        <span class="wm-dock-icon">📋</span>
        <span class="wm-dock-label">Clip</span>
        {#if server.clipboardText}
          <span class="wm-dock-led" title="Clipboard has content"></span>
        {/if}
      </button>

      <!-- Protocol Logs Toggle -->
      <button
        class="wm-dock-tile"
        class:active={showLogs}
        onclick={() => (showLogs = !showLogs)}
        title="X11 Wire Protocol Logs ({server.logEntries.length})"
      >
        <span class="wm-dock-icon">📜</span>
        <span class="wm-dock-label">Logs</span>
        {#if server.logEntries.length > 0}
          <span class="wm-dock-badge">{Math.min(server.logEntries.length, 99)}</span>
        {/if}
      </button>

      <!-- Connection Status Tile -->
      <div
        class="wm-dock-tile status-tile"
        title={server.connected ? 'Bridge Connected (DISPLAY=:10)' : 'Connecting to X11 bridge...'}
      >
        <span class="wm-dock-icon">{server.connected ? '⚡' : '🔌'}</span>
        <span class="wm-dock-label">{server.connected ? ':10' : 'OFF'}</span>
        <span class="wm-status-pip" class:connected={server.connected}></span>
      </div>
    </div>
  </aside>
{/snippet}

{#snippet defaultTaskbar()}
  <footer class="desktop-taskbar" part="taskbar">
    <div class="taskbar-windows">
      {#each allWindows as win (win.id)}
        <button
          class="taskbar-item"
          class:active={server.activeWindowId === win.id && !win.minimized}
          onclick={() => {
            if (win.minimized) {
              win.minimized = false;
            }
            server.focusWindow(win.id);
          }}
        >
          <span class="taskbar-dot">●</span>
          <span class="taskbar-title">{win.title}</span>
        </button>
      {/each}
    </div>

    <div class="taskbar-stats">
      {#if taskbarExtra}
        {@render taskbarExtra()}
      {:else if customElementSlots}
        <svelte:element this={'slot'} name="taskbar-extra"></svelte:element>
      {/if}
      {#if audio}
        <button
          class="kbd-ime-btn taskbar-audio-btn"
          class:muted={audioMuted}
          onclick={toggleAudioMute}
          title={audioMuted ? 'Unmute remote audio' : 'Mute remote audio'}
          aria-label={audioMuted ? 'Unmute remote audio' : 'Mute remote audio'}
        >{audioMuted ? '🔇' : '🔊'}</button>
      {/if}
      <div class="taskbar-kbd" title="Keyboard Layout & IME Input">
        <button
          class="kbd-ime-btn"
          onclick={() => displayRef?.focusInput()}
          title="Focus IME / On-screen Keyboard"
          aria-label="Focus IME / On-screen Keyboard"
        >⌨️</button>
        <select
          class="kbd-layout-select"
          value={server.keyboardLayout}
          onchange={(e) => {
            server.setKeyboardLayout((e.currentTarget as HTMLSelectElement).value);
            displayRef?.focusInput();
          }}
          aria-label="Keyboard layout"
        >
          {#each KEYBOARD_LAYOUTS as layout}
            <option value={layout.id}>{layout.label}</option>
          {/each}
        </select>
      </div>
      <span class="taskbar-bw" title="Session total — RX: {formatBytes(server.bandwidth.rxTotal)} | TX: {formatBytes(server.bandwidth.txTotal)}">
        <span class="bw-rx">↓ {formatBytes(server.bandwidth.rxBps)}/s</span>
        <span class="bw-tx">↑ {formatBytes(server.bandwidth.txBps)}/s</span>
      </span>
      <span>Clients: {server.clients.size}</span>
      <span>Windows: {server.windows.size}</span>
      <span class="clock">{new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
    </div>
  </footer>
{/snippet}

<div
  class="x11-desktop"
  role="application"
  aria-label="X-Svelte Desktop"
  bind:this={desktopEl}
>
  <!-- Optional Top Header Slot -->
  {#if customElementSlots}
    <svelte:element this={'slot'} name="header" class="slot-header"></svelte:element>
  {/if}

  <!-- Left Dock (replaceable via slot="dock") -->
  {#if customElementSlots}
    <svelte:element this={'slot'} name="dock" class="slot-dock">
      {#if showDock}
        {@render defaultDock()}
      {/if}
    </svelte:element>
  {:else if showDock}
    {@render defaultDock()}
  {/if}

  <!-- Workspace Desktop (backed by reusable Display component) -->
  <main class="desktop-workspace" part="workspace">
    {#if launchStatus}
      <div class="launch-toast">{launchStatus}</div>
    {/if}

    {#if server.pendingPrintJobs.length > 0}
      <div class="print-toast-stack">
        {#each server.pendingPrintJobs as job (job.id)}
          <div class="print-toast">
            <span class="print-toast-title" title={job.title}>
              🖨️ {job.title} ({Math.max(1, Math.round(job.bytes / 1024))} KB)
            </span>
            <div class="print-toast-actions">
              <button class="print-toast-btn primary" onclick={() => server.triggerBrowserPrint(job)}>Print</button>
              <a class="print-toast-btn" href={job.url} target="_blank" rel="noopener">PDF</a>
              <button class="print-toast-btn" onclick={() => server.dismissPrintJob(job.id)} aria-label="Dismiss">✕</button>
            </div>
          </div>
        {/each}
      </div>
    {/if}

    {#if server.sessionSuperseded}
      <div class="session-superseded-banner">
        <div class="superseded-content">
          <span class="superseded-icon">⚠️</span>
          <div class="superseded-text">
            <div class="superseded-title">Session Active in Another Tab</div>
            <div class="superseded-desc">Another browser tab took over this X11 desktop session to avoid conflicts.</div>
          </div>
        </div>
        <button class="btn-takeover" onclick={() => { server.sessionSuperseded = false; void connect(); }}>
          Take Over Session
        </button>
      </div>
    {/if}

    <Display
      bind:this={displayRef}
      {server}
      {wsUrl}
      {apiBase}
      {autoConnect}
      {captureGlobalKeys}
      {autoPrint}
      {audio}
      {onconnect}
      {ondisconnect}
      {onwindowschange}
      {onprint}
      {onsuperseded}
      ontoast={showToast}
      onworkspacecontextmenu={handleWorkspaceContextMenu}
      onfilesdrop={(files) => void uploadFileList(files)}
      ondragstatechange={(dragging) => (isDragOverFiles = dragging)}
    >
      {#if isDragOverFiles}
        <div class="drop-overlay">
          <div class="drop-overlay-card">
            <span class="drop-overlay-icon">📤</span>
            <div class="drop-overlay-text">
              Drop files to upload to <code>~/files{filesPath ? '/' + filesPath : ''}</code>
            </div>
          </div>
        </div>
      {/if}
      {#if (wmConfig.initialPopup?.enabled ?? true) && topLevelWindows.length === 0}
        <div class="empty-state">
          {#if emptyState}
            {@render emptyState()}
          {:else if customElementSlots}
            <svelte:element this={'slot'} name="empty-state">
              <div class="empty-card">
                <div class="empty-icon">{wmConfig.initialPopup?.icon || '🧪'}</div>
                <h2>{wmConfig.initialPopup?.title || 'X11 Test Harness & Application Suite'}</h2>
                <p class="empty-desc">
                  {wmConfig.initialPopup?.description || 'X11 display server listening on DISPLAY=:10. Choose an application or launch the full sanity suite.'}
                </p>
                <div class="launch-suggestions">
                  <div class="suggested-buttons">
                    {#if wmConfig.initialPopup?.suggestedApps && wmConfig.initialPopup.suggestedApps.length > 0}
                      {#each wmConfig.initialPopup.suggestedApps as sugg}
                        <button
                          class="btn-hero"
                          class:primary={sugg.primary}
                          onclick={() => sugg.isSuite ? runSanitySuite() : void launchApp(sugg.id).catch(() => {})}
                        >
                          {sugg.name}
                        </button>
                      {/each}
                    {:else}
                      <button class="btn-hero primary" onclick={runSanitySuite}>
                        🚀 Run Sanity Suite (5 Apps)
                      </button>
                      <button class="btn-hero" onclick={() => void launchApp('xterm').catch(() => {})}>
                        📟 xterm
                      </button>
                      <button class="btn-hero" onclick={() => void launchApp('xgc').catch(() => {})}>
                        🎨 xgc
                      </button>
                    {/if}
                    <button class="btn-hero" onclick={() => (showHarness = true)}>
                      🧪 Browse All Apps
                    </button>
                  </div>
                </div>
                {#if wmConfig.initialPopup?.hint}
                  <div class="terminal-hint">
                    <span>CLI Test Harness Script:</span>
                    <code>{wmConfig.initialPopup.hint}</code>
                  </div>
                {/if}
              </div>
            </svelte:element>
          {:else}
            <div class="empty-card">
              <div class="empty-icon">{wmConfig.initialPopup?.icon || '🧪'}</div>
              <h2>{wmConfig.initialPopup?.title || 'X11 Test Harness & Application Suite'}</h2>
              <p class="empty-desc">
                {wmConfig.initialPopup?.description || 'X11 display server listening on DISPLAY=:10. Choose an application or launch the full sanity suite.'}
              </p>
              <div class="launch-suggestions">
                <div class="suggested-buttons">
                  {#if wmConfig.initialPopup?.suggestedApps && wmConfig.initialPopup.suggestedApps.length > 0}
                    {#each wmConfig.initialPopup.suggestedApps as sugg}
                      <button
                        class="btn-hero"
                        class:primary={sugg.primary}
                        onclick={() => sugg.isSuite ? runSanitySuite() : void launchApp(sugg.id).catch(() => {})}
                      >
                        {sugg.name}
                      </button>
                    {/each}
                  {:else}
                    <button class="btn-hero primary" onclick={runSanitySuite}>
                      🚀 Run Sanity Suite (5 Apps)
                    </button>
                    <button class="btn-hero" onclick={() => void launchApp('xterm').catch(() => {})}>
                      📟 xterm
                    </button>
                    <button class="btn-hero" onclick={() => void launchApp('xgc').catch(() => {})}>
                      🎨 xgc
                    </button>
                  {/if}
                  <button class="btn-hero" onclick={() => (showHarness = true)}>
                    🧪 Browse All Apps
                  </button>
                </div>
              </div>
              {#if wmConfig.initialPopup?.hint}
                <div class="terminal-hint">
                  <span>CLI Test Harness Script:</span>
                  <code>{wmConfig.initialPopup.hint}</code>
                </div>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </Display>

    <!-- App Test Harness Drawer -->
  {#if showHarness}
    <aside class="harness-drawer" part="drawer">
      <div class="harness-header">
        <div class="harness-title-group">
          <img src={resolveBrandIcon()} class="harness-title-icon" alt="" />
          <span class="harness-title">{brandTitle}</span>
          <span class="harness-badge">{wmConfig.allApplications.reduce((acc, c) => acc + c.apps.length, 0)} apps</span>
        </div>
        <div class="harness-header-actions">
          <button class="btn-action btn-suite" onclick={runSanitySuite} title="Launch xlogo, xclock, xeyes, xcalc, xterm simultaneously">
            🚀 Suite
          </button>
          <button class="btn-action btn-kill" onclick={() => void killAllApps().catch(() => {})} title="Kill all launched applications">
            🛑 Kill
          </button>
          <button class="btn-close-harness" onclick={() => (showHarness = false)}>✕</button>
        </div>
      </div>
      <form class="harness-custom-form" onsubmit={handleCustomLaunch}>
        <input
          type="text"
          placeholder="Run custom command (e.g. xcalc)"
          bind:value={customCmd}
          class="input-custom-harness"
        />
        <button type="submit" class="btn-custom-run">Run</button>
      </form>
      <div class="harness-body">
        {#each wmConfig.allApplications as cat}
          <div class="harness-category">
            <h4 class="category-title">{cat.icon} {cat.name}</h4>
            <div class="category-grid">
              {#each cat.apps as app}
                <button class="app-tile" onclick={() => void launchApp(app.id).catch(() => {})}>
                  {#if app.icon && (app.icon.startsWith('/') || app.icon.startsWith('http') || app.icon.startsWith('data:') || app.icon.endsWith('.svg') || app.icon.endsWith('.png'))}
                    <img src={app.icon} class="tile-svg-icon" alt="" />
                  {:else}
                    <span class="tile-icon">{app.icon}</span>
                  {/if}
                  <div class="tile-content">
                    <span class="tile-name">{app.name}</span>
                    <span class="tile-desc">{app.desc}</span>
                  </div>
                </button>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    </aside>
  {/if}

  <!-- Protocol Log Drawer -->
  {#if showLogs}
    <aside class="log-drawer">
      <div class="log-header">
        <span>X11 Protocol Wire Activity</span>
        <button class="btn-close-log" onclick={() => (showLogs = false)}>✕</button>
      </div>
      <div class="log-body">
        {#each server.logEntries.slice().reverse() as log (log.id)}
          <div class="log-row {log.type}">
            <span class="log-time">{log.time}</span>
            <span class="log-msg">{log.msg}</span>
          </div>
        {/each}
      </div>
    </aside>
  {/if}

  <!-- File Transfer Drawer -->
  {#if showFiles}
    <aside class="files-drawer">
      <div class="clipboard-header">
        <div class="clipboard-header-title">
          <span>📁 Shared Files</span>
          <span class="clipboard-len">~/files{filesPath ? '/' + filesPath : ''}</span>
        </div>
        <div class="files-header-actions">
          {#if filesPath}
            <button class="btn-icon-sm" onclick={goUpDirectory} title="Up one folder">↑</button>
          {/if}
          <button class="btn-icon-sm" onclick={() => loadFiles(filesPath)} title="Refresh">↻</button>
          <button class="btn-close-clipboard" onclick={() => (showFiles = false)}>✕</button>
        </div>
      </div>
      <div class="clipboard-body">
        <p class="clipboard-hint">
          Drop files anywhere on the desktop or upload below. Accessible to Linux apps at <code>~/files</code> and Wine apps in <code>My Documents</code>.
        </p>
        <input
          type="file"
          multiple
          class="hidden-file-input"
          bind:this={fileInputEl}
          onchange={(e) => {
            const input = e.currentTarget as HTMLInputElement;
            if (input.files) uploadFileList(input.files);
            input.value = '';
          }}
        />
        <div class="clipboard-actions">
          <button
            class="clip-action-btn primary"
            onclick={() => fileInputEl?.click()}
            disabled={uploadingFiles}
          >
            {uploadingFiles ? '⏳ Uploading...' : '📤 Upload Files'}
          </button>
        </div>
        <div class="files-list">
          {#if filesLoading}
            <div class="files-empty">Loading...</div>
          {:else if fileEntries.length === 0}
            <div class="files-empty">No files yet. Upload a file or save one from an app.</div>
          {:else}
            {#each fileEntries as entry (entry.path)}
              <div class="file-row">
                {#if entry.is_dir}
                  <button class="file-name-btn" onclick={() => loadFiles(entry.path)}>
                    <span>📂</span>
                    <span class="file-name">{entry.name}</span>
                  </button>
                  <span class="file-size">folder</span>
                {:else}
                  <span class="file-label">
                    <span>📄</span>
                    <span class="file-name" title={entry.name}>{entry.name}</span>
                  </span>
                  <span class="file-size">{formatBytes(entry.size)}</span>
                  <div class="file-row-actions">
                    <button class="btn-icon-sm" onclick={() => downloadFile(entry)} title="Download">⬇</button>
                    <button class="btn-icon-sm danger" onclick={() => deleteFile(entry)} title="Delete">🗑</button>
                  </div>
                {/if}
              </div>
            {/each}
          {/if}
        </div>
      </div>
    </aside>
  {/if}

  <!-- Clipboard Manager Drawer -->
  {#if showClipboard}
    <aside class="clipboard-drawer">
      <div class="clipboard-header">
        <div class="clipboard-header-title">
          <span>📋 Bidirectional Clipboard</span>
          <span class="clipboard-len">{server.clipboardText ? server.clipboardText.length + ' chars' : 'Empty'}</span>
        </div>
        <button class="btn-close-clipboard" onclick={() => (showClipboard = false)}>✕</button>
      </div>
      <div class="clipboard-body">
        <p class="clipboard-hint">
          Bidirectional text & PNG sync (supports large INCR payloads). Copy in X11/Wine apps or paste from host.
        </p>
        {#if server.clipboardImageUrl}
          <img src={server.clipboardImageUrl} alt="Clipboard PNG preview" class="clipboard-img-preview" />
        {/if}
        <textarea
          class="clipboard-textarea"
          bind:value={server.clipboardText}
          oninput={(e) => server.setHostClipboardText((e.target as HTMLTextAreaElement).value)}
          placeholder="Clipboard is empty. Copy text in any X11/Wine app or paste host text here..."
          rows="5"
        ></textarea>
        <div class="clipboard-actions">
          <button class="clip-action-btn primary" onclick={pasteFromHost}>
            📥 Paste from Host
          </button>
          <button class="clip-action-btn" onclick={copyToHost} disabled={!server.clipboardText}>
            📤 Copy to Host
          </button>
          <button class="clip-action-btn danger" onclick={() => server.setHostClipboardText('')} disabled={!server.clipboardText}>
            🧹 Clear
          </button>
        </div>
      </div>
    </aside>
  {/if}

    <!-- Toast Notification -->
    {#if clipboardToast}
      <div class="clipboard-toast">
        {clipboardToast}
      </div>
    {/if}
  </main>

  <!-- Optional Right Sidebar Slot -->
  {#if customElementSlots}
    <svelte:element this={'slot'} name="sidebar" class="slot-sidebar"></svelte:element>
  {/if}

  <!-- Bottom Taskbar (replaceable via slot="taskbar") -->
  {#if customElementSlots}
    <svelte:element this={'slot'} name="taskbar" class="slot-taskbar">
      {#if showTaskbar}
        {@render defaultTaskbar()}
      {/if}
    </svelte:element>
  {:else if showTaskbar}
    {@render defaultTaskbar()}
  {/if}

  <!-- Desktop Context Menu (WindowMaker Root Menu) -->
  {#if showContextMenu}
    <div
      class="wm-context-menu"
      style="left: {contextMenuPos.x}px; top: {contextMenuPos.y}px;"
    >
      <div class="wm-context-header">❖ Applications Menu</div>
      <div class="wm-context-items">
        {#each menuApps as item}
          <button
            class="wm-context-item"
            onclick={() => {
              showContextMenu = false;
              handleDockClick(item);
            }}
          >
            {#if item.icon && (item.icon.startsWith('/') || item.icon.startsWith('http') || item.icon.startsWith('data:') || item.icon.endsWith('.svg') || item.icon.endsWith('.png'))}
              <img src={item.icon} class="context-svg-icon" alt="" />
            {:else}
              <span class="context-icon">{item.icon}</span>
            {/if}
            <span class="context-label">{item.name}</span>
            {#if isAppRunning(item)}
              <span class="context-running-dot">●</span>
            {/if}
          </button>
        {/each}
        <div class="wm-context-divider"></div>
        <button
          class="wm-context-item"
          onclick={() => {
            showContextMenu = false;
            showHarness = true;
          }}
        >
          <img src={resolveBrandIcon()} class="context-svg-icon" alt="" />
          <span class="context-label">All Applications...</span>
        </button>
        <button
          class="wm-context-item"
          onclick={() => {
            showContextMenu = false;
            runSanitySuite();
          }}
        >
          <span class="context-icon">🚀</span>
          <span class="context-label">Run Sanity Suite</span>
        </button>
        <div class="wm-context-divider"></div>
        <button
          class="wm-context-item danger"
          onclick={() => {
            showContextMenu = false;
            void killAllApps().catch(() => {});
          }}
        >
          <span class="context-icon">🛑</span>
          <span class="context-label">Terminate All Apps</span>
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .x11-desktop {
    position: relative;
    width: 100%;
    height: 100%;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-rows: auto minmax(0, 1fr) auto;
    grid-template-areas:
      "header header header"
      "dock workspace sidebar"
      "dock taskbar taskbar";
    overflow: hidden;
    background: var(--xs-bg, radial-gradient(circle at 50% 30%, #1e1e2e 0%, #11111b 100%));
    color: var(--xs-text, #cdd6f4);
    font-family: var(--xs-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif);
    box-sizing: border-box;
  }

  .slot-header {
    grid-area: header;
    display: block;
    min-width: 0;
    z-index: 9100;
  }

  .slot-dock {
    grid-area: dock;
    display: flex;
    flex-direction: column;
    min-height: 0;
    z-index: 9000;
  }

  .slot-sidebar {
    grid-area: sidebar;
    display: flex;
    flex-direction: column;
    min-height: 0;
    z-index: 9000;
  }

  .slot-taskbar {
    grid-area: taskbar;
    display: block;
    min-width: 0;
    z-index: 9000;
  }

  .slot-dock::slotted(*),
  .slot-sidebar::slotted(*) {
    flex: 1;
    min-height: 0;
  }

  /* WindowMaker Left Dock with Translucent Background & 5px Spacing */
  .wm-dock {
    grid-area: dock;
    width: var(--wm-dock-width, 58px);
    height: 100%;
    padding: 5px;
    box-sizing: border-box;
    background: var(--xs-dock-bg, rgba(24, 25, 29, 0.75));
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-right: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    z-index: 9000;
    user-select: none;
    box-shadow: 3px 0 15px rgba(0, 0, 0, 0.45);
  }

  .wm-dock-group {
    display: flex;
    flex-direction: column;
    gap: 5px;
    width: 48px;
  }

  .wm-dock-tile {
    width: 48px;
    height: 48px;
    padding: 0;
    margin: 0;
    border-radius: 8px; /* round corners */
    background: linear-gradient(135deg, rgba(61, 63, 68, 0.7) 0%, rgba(42, 43, 47, 0.7) 100%);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.15), inset -1px -1px 0 rgba(0, 0, 0, 0.4), 0 2px 5px rgba(0, 0, 0, 0.25);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    position: relative;
    box-sizing: border-box;
    transition: all 0.15s ease;
    outline: none;
    color: #cdd6f4;
  }

  .wm-dock-tile:hover {
    background: linear-gradient(135deg, rgba(82, 85, 94, 0.8) 0%, rgba(53, 56, 62, 0.8) 100%);
    border-color: rgba(137, 180, 250, 0.4);
    transform: scale(1.02);
  }

  .wm-dock-tile:active,
  .wm-dock-tile.active {
    background: rgba(33, 34, 37, 0.85);
    box-shadow: inset 1px 1px 3px rgba(0, 0, 0, 0.6), inset -1px -1px 0 rgba(255, 255, 255, 0.05);
    border-color: rgba(255, 255, 255, 0.06);
  }

  /* The Clip (Top NeXT/WindowMaker icon tile) */
  .wm-dock-tile.clip {
    background: linear-gradient(135deg, rgba(44, 50, 61, 0.8) 0%, rgba(28, 31, 38, 0.8) 100%);
    border-color: rgba(137, 180, 250, 0.25);
  }

  .wm-dock-tile.clip:hover {
    background: linear-gradient(135deg, rgba(56, 64, 77, 0.9) 0%, rgba(36, 41, 51, 0.9) 100%);
    border-color: rgba(137, 180, 250, 0.5);
  }

  .wm-dock-icon {
    font-size: 19px;
    line-height: 1;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .wm-dock-svg-icon {
    width: 20px;
    height: 23px;
    display: block;
    object-fit: contain;
    filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.45));
  }

  .tile-svg-icon {
    width: 24px;
    height: 24px;
    display: block;
    object-fit: contain;
    flex-shrink: 0;
  }

  .context-svg-icon {
    width: 16px;
    height: 16px;
    display: block;
    object-fit: contain;
    flex-shrink: 0;
  }

  .harness-title-icon {
    width: 17px;
    height: 20px;
    display: block;
    object-fit: contain;
  }

  .context-svg-icon {
    width: 14px;
    height: 16px;
    display: block;
    object-fit: contain;
    margin-right: 2px;
  }

  .wm-dock-label {
    font-size: 8px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.2px;
    color: #a0a5b2;
    margin-top: 2px;
    line-height: 1;
    max-width: 44px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Running indicator LED */
  .wm-dock-led {
    position: absolute;
    bottom: 4px;
    left: 4px;
    width: 6px;
    height: 6px;
    background: #00ff66;
    border-radius: 50%;
    box-shadow: 0 0 4px #00ff66;
  }

  /* Badges */
  .wm-dock-badge {
    position: absolute;
    top: 2px;
    right: 2px;
    background: #89b4fa;
    color: #11111b;
    font-size: 8px;
    font-weight: 800;
    padding: 1px 3px;
    border-radius: 4px;
    line-height: 1;
  }

  /* Connection status pip */
  .wm-status-pip {
    position: absolute;
    bottom: 4px;
    right: 4px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #f38ba8;
    box-shadow: 0 0 5px #f38ba8;
  }

  .wm-status-pip.connected {
    background: #a6e3a1;
    box-shadow: 0 0 5px #a6e3a1;
  }

  /* Custom runner inside harness */
  .harness-custom-form {
    display: flex;
    gap: 6px;
    padding: 8px 14px;
    background: rgba(0, 0, 0, 0.25);
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  }

  .input-custom-harness {
    flex: 1;
    background: #181920;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 4px;
    padding: 5px 8px;
    font-size: 12px;
    color: #cdd6f4;
    outline: none;
  }

  .input-custom-harness:focus {
    border-color: #89b4fa;
  }

  .btn-custom-run {
    background: #89b4fa;
    color: #11111b;
    border: none;
    border-radius: 4px;
    padding: 5px 12px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .btn-custom-run:hover {
    background: #b4befe;
  }

  .launch-toast {
    position: absolute;
    top: 10px;
    left: 10px;
    background: rgba(24, 26, 30, 0.85);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border: 1px solid #454852;
    color: #f9e2af;
    padding: 6px 14px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
    z-index: 9500;
    pointer-events: none;
  }

  .print-toast-stack {
    position: absolute;
    top: 12px;
    right: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 9600;
  }

  .print-toast {
    display: flex;
    align-items: center;
    gap: 10px;
    background: rgba(24, 26, 30, 0.92);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border: 1px solid #454852;
    color: #cdd6f4;
    padding: 8px 12px;
    border-radius: 8px;
    font-size: 12px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.5);
  }

  .print-toast-title {
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }

  .print-toast-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .print-toast-btn {
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #cdd6f4;
    padding: 3px 8px;
    border-radius: 5px;
    font-size: 11px;
    cursor: pointer;
    text-decoration: none;
  }

  .print-toast-btn.primary {
    background: rgba(137, 180, 250, 0.2);
    border-color: rgba(137, 180, 250, 0.45);
    color: #89b4fa;
  }

  .session-superseded-banner {
    position: absolute;
    top: 16px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(30, 20, 20, 0.94);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border: 1px solid #f38ba8;
    color: #cdd6f4;
    padding: 12px 20px;
    border-radius: 8px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.7);
    z-index: 99999;
    display: flex;
    align-items: center;
    gap: 18px;
    animation: toast-fade 0.25s ease-out;
  }

  .superseded-content {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .superseded-icon {
    font-size: 24px;
  }

  .superseded-title {
    font-size: 13px;
    font-weight: 600;
    color: #f38ba8;
  }

  .superseded-desc {
    font-size: 12px;
    color: #a6adc8;
  }

  .btn-takeover {
    background: #f38ba8;
    color: #11111b;
    border: none;
    border-radius: 5px;
    padding: 6px 14px;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s ease;
  }

  .btn-takeover:hover {
    background: #f5c2e7;
  }

  .btn-hero.primary {
    background: linear-gradient(135deg, #89b4fa 0%, #cba6f7 100%);
    color: #11111b;
    box-shadow: 0 4px 16px rgba(137, 180, 250, 0.4);
  }

  .btn-hero.primary:hover {
    background: linear-gradient(135deg, #b4befe 0%, #f5c2e7 100%);
    transform: translateY(-2px);
  }

  /* App Test Harness Drawer with Translucent Background */
  .harness-drawer {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: 440px;
    max-width: 100%;
    background: var(--xs-drawer-bg, rgba(20, 22, 28, 0.80));
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border-right: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: 10px 0 30px rgba(0, 0, 0, 0.6);
    display: flex;
    flex-direction: column;
    z-index: 8500;
    overflow: hidden;
  }

  .harness-header {
    padding: 12px 14px;
    background: rgba(30, 30, 46, 0.75);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .harness-title-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .harness-title {
    font-size: 13px;
    font-weight: 700;
    color: #cdd6f4;
  }

  .harness-badge {
    font-size: 11px;
    background: rgba(137, 180, 250, 0.15);
    color: #89b4fa;
    padding: 2px 6px;
    border-radius: 8px;
    font-weight: 600;
  }

  .harness-header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .btn-action {
    padding: 4px 9px;
    font-size: 11px;
    font-weight: 600;
    border-radius: 5px;
    cursor: pointer;
    border: 1px solid transparent;
    transition: all 0.12s;
  }

  .btn-suite {
    background: rgba(166, 227, 161, 0.2);
    border-color: rgba(166, 227, 161, 0.4);
    color: #a6e3a1;
  }

  .btn-suite:hover {
    background: rgba(166, 227, 161, 0.35);
    color: #fff;
  }

  .btn-kill {
    background: rgba(243, 139, 168, 0.2);
    border-color: rgba(243, 139, 168, 0.4);
    color: #f38ba8;
  }

  .btn-kill:hover {
    background: rgba(243, 139, 168, 0.35);
    color: #fff;
  }

  .btn-close-harness {
    background: transparent;
    border: none;
    color: #6c7086;
    cursor: pointer;
    font-size: 14px;
    padding: 4px;
  }

  .btn-close-harness:hover {
    color: #cdd6f4;
  }

  .harness-body {
    flex: 1;
    overflow-y: auto;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .harness-category {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .category-title {
    font-size: 12px;
    font-weight: 600;
    color: #a6adc8;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin: 0;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .category-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
    gap: 8px;
  }

  .app-tile {
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.06);
    border-radius: 8px;
    padding: 8px 10px;
    display: flex;
    align-items: flex-start;
    gap: 10px;
    cursor: pointer;
    text-align: left;
    transition: all 0.12s;
  }

  .app-tile:hover {
    background: rgba(255, 255, 255, 0.08);
    border-color: rgba(137, 180, 250, 0.35);
    transform: translateY(-1px);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
  }

  .tile-icon {
    font-size: 20px;
    line-height: 1;
    margin-top: 2px;
  }

  .tile-content {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: hidden;
  }

  .tile-name {
    font-size: 12px;
    font-weight: 600;
    color: #cdd6f4;
  }

  .tile-desc {
    font-size: 10px;
    color: #6c7086;
    line-height: 1.3;
  }

  .btn-toggle-log {
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.1);
    color: #a6adc8;
    padding: 5px 12px;
    border-radius: 6px;
    font-size: 12px;
    cursor: pointer;
    transition: all 0.15s;
  }

  .btn-toggle-log:hover, .btn-toggle-log.active {
    background: #313244;
    color: #cdd6f4;
  }

  .desktop-workspace {
    grid-area: workspace;
    position: relative;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .empty-state {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .empty-card {
    pointer-events: auto;
    background: rgba(24, 24, 37, 0.75);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 16px;
    padding: 36px 44px;
    max-width: 540px;
    text-align: center;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.4);
  }

  .empty-icon {
    font-size: 42px;
    margin-bottom: 12px;
  }

  .empty-card h2 {
    font-size: 20px;
    font-weight: 600;
    margin: 0 0 10px 0;
    color: #cdd6f4;
  }

  .empty-desc {
    font-size: 14px;
    color: #a6adc8;
    margin: 0 0 24px 0;
    line-height: 1.5;
  }

  .code-pill {
    background: #313244;
    padding: 2px 6px;
    border-radius: 4px;
    font-family: monospace;
    color: #89b4fa;
  }

  .suggested-buttons {
    display: flex;
    gap: 12px;
    justify-content: center;
    margin-top: 10px;
    flex-wrap: wrap;
  }

  .btn-hero {
    background: var(--xs-accent, #89b4fa);
    color: #11111b;
    border: none;
    border-radius: 8px;
    padding: 10px 18px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 4px 14px rgba(137, 180, 250, 0.3);
    transition: transform 0.12s, background 0.12s;
  }

  .btn-hero:hover {
    background: #b4befe;
    transform: translateY(-1px);
  }

  .terminal-hint {
    margin-top: 24px;
    font-size: 12px;
    color: #6c7086;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .terminal-hint code {
    background: #11111b;
    border: 1px solid rgba(255, 255, 255, 0.08);
    padding: 8px 12px;
    border-radius: 6px;
    font-family: monospace;
    color: #a6e3a1;
  }

  /* Log Drawer with Translucent Background */
  .log-drawer {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 500px;
    max-width: 100%;
    height: 320px;
    background: rgba(17, 18, 22, 0.80);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-top: 1px solid rgba(255, 255, 255, 0.1);
    border-right: 1px solid rgba(255, 255, 255, 0.1);
    border-top-right-radius: 8px;
    display: flex;
    flex-direction: column;
    z-index: 8600;
  }

  .log-header {
    height: 32px;
    padding: 0 12px;
    background: rgba(24, 25, 30, 0.75);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border-top-right-radius: 8px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12px;
    font-weight: 600;
  }

  .btn-close-log {
    background: transparent;
    border: none;
    color: #6c7086;
    cursor: pointer;
    font-size: 14px;
  }

  .btn-close-log:hover {
    color: #cdd6f4;
  }

  .log-body {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
    font-family: monospace;
    font-size: 11px;
    line-height: 1.4;
  }

  .log-row {
    display: flex;
    gap: 8px;
    padding: 2px 0;
  }

  .log-time {
    color: #6c7086;
  }

  .log-row.x11 .log-msg { color: #89b4fa; }
  .log-row.info .log-msg { color: #a6e3a1; }
  .log-row.warn .log-msg { color: #f9e2af; }
  .log-row.error .log-msg { color: #f38ba8; }

  /* Bottom Taskbar with Translucent Background */
  .desktop-taskbar {
    grid-area: taskbar;
    height: var(--wm-taskbar-height, 26px);
    background: var(--xs-taskbar-bg, rgba(20, 21, 26, 0.75));
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 10px;
    z-index: 1000;
  }

  .taskbar-windows {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
  }

  .taskbar-item {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: #a6adc8;
    border-radius: 4px;
    padding: 2px 8px;
    font-size: 11px;
    display: flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    max-width: 180px;
    transition: all 0.12s;
  }

  .taskbar-item:hover {
    background: rgba(255, 255, 255, 0.1);
    color: #cdd6f4;
  }

  .taskbar-item.active {
    background: #313244;
    border-color: var(--xs-accent, #89b4fa);
    color: #fff;
  }

  .taskbar-dot {
    font-size: 8px;
    color: var(--xs-accent, #89b4fa);
  }

  .taskbar-title {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .taskbar-stats {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 11px;
    color: #6c7086;
  }

  .clock {
    color: #cdd6f4;
    font-weight: 500;
  }

  /* Desktop Context Menu (WindowMaker Root Menu) */
  .wm-context-menu {
    position: absolute;
    z-index: 9999;
    min-width: 200px;
    background: rgba(24, 25, 32, 0.85);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 8px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.6);
    overflow: hidden;
    user-select: none;
    box-sizing: border-box;
  }

  .wm-context-header {
    padding: 8px 12px;
    background: rgba(30, 30, 46, 0.9);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #89b4fa;
  }

  .wm-context-items {
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .wm-context-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    background: transparent;
    border: none;
    border-radius: 5px;
    color: #cdd6f4;
    font-size: 12px;
    cursor: pointer;
    text-align: left;
    transition: background 0.1s;
    width: 100%;
    box-sizing: border-box;
  }

  .wm-context-item:hover {
    background: rgba(137, 180, 250, 0.18);
    color: #fff;
  }

  .wm-context-item.danger:hover {
    background: rgba(243, 139, 168, 0.2);
    color: #f38ba8;
  }

  .context-icon {
    font-size: 14px;
    width: 18px;
    text-align: center;
  }

  .context-label {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .context-running-dot {
    font-size: 8px;
    color: #a6e3a1;
  }

  .wm-context-divider {
    height: 1px;
    background: rgba(255, 255, 255, 0.08);
    margin: 3px 0;
  }

  /* Clipboard Drawer */
  .clipboard-drawer {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 440px;
    max-width: 100%;
    background: rgba(17, 18, 22, 0.85);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-top: 1px solid rgba(255, 255, 255, 0.12);
    border-right: 1px solid rgba(255, 255, 255, 0.12);
    border-top-right-radius: 8px;
    display: flex;
    flex-direction: column;
    z-index: 8700;
    box-shadow: 0 12px 36px rgba(0, 0, 0, 0.6);
  }

  .clipboard-header {
    height: 36px;
    padding: 0 12px;
    background: rgba(24, 25, 30, 0.85);
    border-top-right-radius: 8px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .clipboard-header-title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    font-weight: 600;
    color: #cdd6f4;
  }

  .clipboard-len {
    font-size: 10px;
    color: #89b4fa;
    background: rgba(137, 180, 250, 0.15);
    padding: 1px 6px;
    border-radius: 10px;
  }

  .btn-close-clipboard {
    background: transparent;
    border: none;
    color: #6c7086;
    font-size: 12px;
    cursor: pointer;
    padding: 4px;
    border-radius: 4px;
    transition: all 0.15s;
  }

  .btn-close-clipboard:hover {
    color: #f38ba8;
    background: rgba(243, 139, 168, 0.15);
  }

  .clipboard-body {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .clipboard-hint {
    margin: 0;
    font-size: 11px;
    color: #a6adc8;
    line-height: 1.4;
  }

  .clipboard-img-preview {
    max-width: 100%;
    max-height: 120px;
    object-fit: contain;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    background: rgba(0, 0, 0, 0.35);
  }

  .clipboard-textarea {
    width: 100%;
    box-sizing: border-box;
    background: rgba(0, 0, 0, 0.35);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 6px;
    color: #cdd6f4;
    font-family: 'JetBrains Mono', 'Fira Code', monospace;
    font-size: 12px;
    padding: 8px;
    resize: vertical;
    outline: none;
    transition: border-color 0.15s;
  }

  .clipboard-textarea:focus {
    border-color: #89b4fa;
  }

  .clipboard-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .clip-action-btn {
    padding: 6px 12px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.1);
    color: #cdd6f4;
    border-radius: 5px;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s;
  }

  .clip-action-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.15);
    color: #fff;
  }

  .clip-action-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  /* File Transfer Drawer & Drop Overlay */
  .files-drawer {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 460px;
    max-width: 100%;
    max-height: 440px;
    background: rgba(17, 18, 22, 0.88);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-top: 1px solid rgba(255, 255, 255, 0.12);
    border-right: 1px solid rgba(255, 255, 255, 0.12);
    border-top-right-radius: 8px;
    display: flex;
    flex-direction: column;
    z-index: 8700;
    box-shadow: 0 12px 36px rgba(0, 0, 0, 0.6);
  }

  .files-header-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .hidden-file-input {
    display: none;
  }

  .files-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 260px;
    overflow-y: auto;
  }

  .files-empty {
    font-size: 11px;
    color: #6c7086;
    padding: 16px 8px;
    text-align: center;
  }

  .file-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 5px;
    background: rgba(255, 255, 255, 0.04);
    font-size: 12px;
    color: #cdd6f4;
  }

  .file-row:hover {
    background: rgba(255, 255, 255, 0.08);
  }

  .file-name-btn,
  .file-label {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    padding: 0;
    text-align: left;
  }

  .file-name-btn {
    cursor: pointer;
    color: #89b4fa;
  }

  .file-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .file-size {
    font-size: 10px;
    color: #a6adc8;
    white-space: nowrap;
  }

  .file-row-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .btn-icon-sm {
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: #cdd6f4;
    border-radius: 4px;
    font-size: 11px;
    padding: 2px 6px;
    cursor: pointer;
  }

  .btn-icon-sm:hover {
    background: rgba(255, 255, 255, 0.16);
    color: #fff;
  }

  .btn-icon-sm.danger:hover {
    background: rgba(243, 139, 168, 0.2);
    color: #f38ba8;
  }

  .drop-overlay {
    position: absolute;
    inset: 0;
    z-index: 9500;
    background: rgba(17, 17, 27, 0.65);
    backdrop-filter: blur(6px);
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .drop-overlay-card {
    padding: 24px 36px;
    border-radius: 12px;
    border: 2px dashed #89b4fa;
    background: rgba(30, 30, 46, 0.9);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    color: #cdd6f4;
  }

  .drop-overlay-icon {
    font-size: 32px;
  }

  .drop-overlay-text {
    font-size: 13px;
  }

  .clip-action-btn.primary {
    background: rgba(137, 180, 250, 0.2);
    border-color: rgba(137, 180, 250, 0.4);
    color: #89b4fa;
  }

  .clip-action-btn.primary:hover:not(:disabled) {
    background: #89b4fa;
    color: #11111b;
  }

  .clip-action-btn.danger {
    color: #f38ba8;
    background: rgba(243, 139, 168, 0.1);
    border-color: rgba(243, 139, 168, 0.2);
  }

  .clip-action-btn.danger:hover:not(:disabled) {
    background: #f38ba8;
    color: #11111b;
  }

  /* Toast Notification */
  .clipboard-toast {
    position: absolute;
    bottom: 14px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(30, 30, 46, 0.95);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border: 1px solid var(--xs-accent, #89b4fa);
    color: #cdd6f4;
    font-size: 12px;
    font-weight: 500;
    padding: 8px 16px;
    border-radius: 20px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    z-index: 10000;
    pointer-events: none;
    animation: toast-fade 0.2s ease-out;
  }

  .taskbar-bw {
    display: inline-flex;
    gap: 6px;
    font-family: monospace;
    font-variant-numeric: tabular-nums;
    padding: 2px 7px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.06);
  }

  .bw-rx {
    color: #7ee787;
  }

  .bw-tx {
    color: #79c0ff;
  }

  .taskbar-kbd {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 5px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.06);
  }

  .kbd-ime-btn {
    background: transparent;
    border: none;
    padding: 0 2px;
    cursor: pointer;
    font-size: 12px;
    line-height: 1;
    color: #cdd6f4;
  }

  .kbd-layout-select {
    background: transparent;
    color: #cdd6f4;
    border: none;
    font-size: 11px;
    outline: none;
    cursor: pointer;
    padding: 1px 2px;
  }

  .kbd-layout-select option {
    background: #18191d;
    color: #cdd6f4;
  }

  @keyframes toast-fade {
    from {
      opacity: 0;
      transform: translate(-50%, 10px);
    }
    to {
      opacity: 1;
      transform: translate(-50%, 0);
    }
  }
</style>

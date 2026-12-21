<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { serverState, type StoredHostSession, type X11Server } from '../x11/server.svelte';
  import { KEYBOARD_LAYOUTS } from '../x11/keysyms';
  import type { X11Window } from '../x11/types';
  import Display, { type PrintJobSummary, type X11WindowSummary } from './Display.svelte';
  import AppDrawer from './AppDrawer.svelte';
  import LogsDrawer from './LogsDrawer.svelte';
  import FilesDrawer from './FilesDrawer.svelte';
  import ClipboardDrawer from './ClipboardDrawer.svelte';
  import ContextMenu, { type ContextMenuItem } from './ContextMenu.svelte';
  import { loadWMConfig, defaultWMConfig, type WMConfig } from '../config/wm-config';
  import { resolveApiUrl, formatBytes, isImageIcon } from '../lib/ui';
  import { uploadSharedFiles } from '../lib/files-api';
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
  let launchStatus = $state<string | null>(null);
  let desktopEl = $state<HTMLElement | null>(null);
  let displayRef = $state<ReturnType<typeof Display> | null>(null);
  let filesDrawerRef = $state<ReturnType<typeof FilesDrawer> | null>(null);
  let showClipboard = $state(false);
  let clipboardToast = $state<string | null>(null);
  let audioMuted = $state(false);

  let showFiles = $state(false);
  let filesPath = $state('');
  let fileCount = $state(0);
  let uploadingFiles = $state(false);
  let isDragOverFiles = $state(false);

  function apiUrl(path: string): string {
    return resolveApiUrl(apiBase, path);
  }

  function resolveBrandIcon(): string {
    return brandIcon || svelteIcon;
  }

  async function uploadFileList(list: FileList | File[]) {
    if (list.length === 0) return;
    uploadingFiles = true;
    try {
      const names = await uploadSharedFiles(apiBase, filesPath, list);
      if (names.length > 0) {
        const targetLabel = filesPath ? `~/files/${filesPath}` : '~/files';
        showToast(
          names.length === 1
            ? `Uploaded ${names[0]} to ${targetLabel}`
            : `Uploaded ${names.length} files to ${targetLabel}`
        );
        if (showFiles) await filesDrawerRef?.loadFiles(filesPath);
      }
    } catch (err) {
      showToast(`Upload failed: ${err}`);
    } finally {
      uploadingFiles = false;
    }
  }

  function showToast(msg: string) {
    clipboardToast = msg;
    setTimeout(() => {
      if (clipboardToast === msg) clipboardToast = null;
    }, 3000);
  }

  let menuApps = $derived<ContextMenuItem[]>(
    wmConfig.menu.map((item) => ({
      id: item.id,
      name: item.name,
      icon: item.icon,
      desc: item.desc,
      titlePattern: item.titlePattern ? new RegExp(item.titlePattern, 'i') : undefined,
    }))
  );

  function isAppRunning(app: ContextMenuItem): boolean {
    if (!app.titlePattern) return false;
    for (const win of server.windows.values()) {
      if (win.mapped && app.titlePattern.test(win.title)) {
        return true;
      }
    }
    return false;
  }

  function handleDockClick(app: ContextMenuItem) {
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
    if (showFiles) showClipboard = false;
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
          {#if isImageIcon(app.icon)}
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
        {#if fileCount > 0}
          <span class="wm-dock-badge">{Math.min(fileCount, 99)}</span>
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

{#snippet defaultEmptyCard()}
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
              {@render defaultEmptyCard()}
            </svelte:element>
          {:else}
            {@render defaultEmptyCard()}
          {/if}
        </div>
      {/if}
    </Display>

    {#if showHarness}
      <AppDrawer
        {brandTitle}
        brandIcon={resolveBrandIcon()}
        categories={wmConfig.allApplications}
        onlaunch={(app) => void launchApp(app).catch(() => {})}
        onsuite={runSanitySuite}
        onkillall={() => void killAllApps().catch(() => {})}
        onclose={() => (showHarness = false)}
      />
    {/if}

    {#if showLogs}
      <LogsDrawer entries={server.logEntries} onclose={() => (showLogs = false)} />
    {/if}

    {#if showFiles}
      <FilesDrawer
        bind:this={filesDrawerRef}
        {apiBase}
        {filesPath}
        uploading={uploadingFiles}
        onpathchange={(p) => (filesPath = p)}
        oncountchange={(n) => (fileCount = n)}
        ontoast={showToast}
        onclose={() => (showFiles = false)}
      />
    {/if}

    {#if showClipboard}
      <ClipboardDrawer {server} ontoast={showToast} onclose={() => (showClipboard = false)} />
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
    <ContextMenu
      x={contextMenuPos.x}
      y={contextMenuPos.y}
      items={menuApps}
      brandIcon={resolveBrandIcon()}
      isRunning={isAppRunning}
      onselect={(item) => {
        showContextMenu = false;
        handleDockClick(item);
      }}
      onopenall={() => {
        showContextMenu = false;
        showHarness = true;
      }}
      onsuite={() => {
        showContextMenu = false;
        void runSanitySuite();
      }}
      onkillall={() => {
        showContextMenu = false;
        void killAllApps().catch(() => {});
      }}
    />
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

  /* Drag-and-Drop Upload Overlay */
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

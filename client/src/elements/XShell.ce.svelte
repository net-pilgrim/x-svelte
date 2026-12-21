<svelte:options
  customElement={{
    tag: 'x-svelte-shell',
    shadow: 'open',
    props: {
      wsUrl: { attribute: 'ws-url', type: 'String' },
      apiBase: { attribute: 'api-base', type: 'String' },
      configUrl: { attribute: 'config-url', type: 'String' },
      config: { attribute: 'config', type: 'Object' },
      brandTitle: { attribute: 'brand-title', type: 'String' },
      brandIcon: { attribute: 'brand-icon', type: 'String' },
      showDock: { attribute: 'show-dock', type: 'String' },
      showTaskbar: { attribute: 'show-taskbar', type: 'String' },
      autoConnect: { attribute: 'auto-connect', type: 'String' },
      captureGlobalKeys: { attribute: 'capture-global-keys', type: 'String' },
      autoPrint: { attribute: 'auto-print', type: 'String' },
      audio: { attribute: 'audio', type: 'String' },
    },
  }}
/>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import Desktop from '../components/Desktop.svelte';
  import type { PrintJobSummary, X11WindowSummary } from '../components/Display.svelte';
  import type { WMConfig } from '../config/wm-config';
  import { X11Server, type StoredHostSession } from '../x11/server.svelte';

  interface Props {
    wsUrl?: string;
    apiBase?: string;
    configUrl?: string;
    config?: WMConfig | string | null;
    brandTitle?: string;
    brandIcon?: string;
    showDock?: boolean | string;
    showTaskbar?: boolean | string;
    autoConnect?: boolean | string;
    captureGlobalKeys?: boolean | string;
    autoPrint?: boolean | string;
    audio?: boolean | string;
  }

  let {
    wsUrl = '',
    apiBase = '',
    configUrl = '',
    config = null,
    brandTitle = 'X11 Applications',
    brandIcon = '',
    showDock,
    showTaskbar,
    autoConnect,
    captureGlobalKeys,
    autoPrint,
    audio,
  }: Props = $props();

  const server = new X11Server();
  let desktopRef = $state<ReturnType<typeof Desktop> | null>(null);

  onDestroy(() => {
    server.destroy();
  });

  function toBool(value: boolean | string | undefined, fallback: boolean): boolean {
    if (value === undefined || value === null) return fallback;
    if (typeof value === 'boolean') return value;
    const normalized = value.trim().toLowerCase();
    if (normalized === '' || normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
    return fallback;
  }

  let parsedConfig = $derived.by<WMConfig | null>(() => {
    if (!config) return null;
    if (typeof config === 'string') {
      try {
        return JSON.parse(config) as WMConfig;
      } catch {
        return null;
      }
    }
    return config;
  });

  function emit<T>(name: string, detail?: T) {
    $host()?.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  export function connect(explicitWsUrl?: string) {
    return desktopRef?.connect(explicitWsUrl);
  }

  export function disconnect() {
    desktopRef?.disconnect();
  }

  export function launch(app: string) {
    return desktopRef?.launchApp(app);
  }

  export function killAll() {
    return desktopRef?.killAllApps();
  }

  export function focusWindow(id: number) {
    desktopRef?.focusWindow(id);
  }

  export function getServer(): X11Server {
    return server;
  }

  export function getWindows(): X11WindowSummary[] {
    return desktopRef?.getWindows() ?? [];
  }

  export function getSessionInfo(): StoredHostSession | null {
    return desktopRef?.getSessionInfo() ?? null;
  }

  export function setAudioMuted(muted: boolean) {
    desktopRef?.setAudioMuted(muted);
  }

  export function isAudioMuted(): boolean {
    return desktopRef?.isAudioMuted() ?? false;
  }

  export function toggleAppDrawer(open?: boolean) {
    desktopRef?.toggleAppDrawer(open);
  }

  export function toggleFilesDrawer(open?: boolean) {
    desktopRef?.toggleFilesDrawer(open);
  }

  export function toggleClipboardDrawer(open?: boolean) {
    desktopRef?.toggleClipboardDrawer(open);
  }

  export function toggleLogsDrawer(open?: boolean) {
    desktopRef?.toggleLogsDrawer(open);
  }
</script>

<Desktop
  bind:this={desktopRef}
  {server}
  {wsUrl}
  {apiBase}
  {configUrl}
  config={parsedConfig}
  {brandTitle}
  {brandIcon}
  showDock={toBool(showDock, true)}
  showTaskbar={toBool(showTaskbar, true)}
  autoConnect={toBool(autoConnect, true)}
  captureGlobalKeys={toBool(captureGlobalKeys, false)}
  autoPrint={toBool(autoPrint, true)}
  audio={toBool(audio, true)}
  customElementSlots={true}
  onconnect={() => emit('x11-connect')}
  ondisconnect={() => emit('x11-disconnect')}
  onwindowschange={(windows) => emit('x11-windows', { windows })}
  onprint={(job: PrintJobSummary) => emit('x11-print', { job })}
  onsuperseded={() => emit('x11-superseded')}
/>

<style>
  :host {
    display: block;
    width: 100%;
    height: 100%;
    position: relative;
    overflow: hidden;
  }
</style>

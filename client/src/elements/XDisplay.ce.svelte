<svelte:options
  customElement={{
    tag: 'x-svelte-display',
    shadow: 'open',
    props: {
      wsUrl: { attribute: 'ws-url', type: 'String' },
      apiBase: { attribute: 'api-base', type: 'String' },
      autoConnect: { attribute: 'auto-connect', type: 'String' },
      captureGlobalKeys: { attribute: 'capture-global-keys', type: 'String' },
      autoPrint: { attribute: 'auto-print', type: 'String' },
      audio: { attribute: 'audio', type: 'String' },
    },
  }}
/>

<script lang="ts">
  import Display, { type PrintJobSummary, type X11WindowSummary } from '../components/Display.svelte';
  import type { StoredHostSession, X11Server } from '../x11/server.svelte';

  interface Props {
    wsUrl?: string;
    apiBase?: string;
    autoConnect?: boolean | string;
    captureGlobalKeys?: boolean | string;
    autoPrint?: boolean | string;
    audio?: boolean | string;
  }

  let {
    wsUrl = '',
    apiBase = '',
    autoConnect,
    captureGlobalKeys,
    autoPrint,
    audio,
  }: Props = $props();

  let displayRef = $state<ReturnType<typeof Display> | null>(null);

  function toBool(value: boolean | string | undefined, fallback: boolean): boolean {
    if (value === undefined || value === null) return fallback;
    if (typeof value === 'boolean') return value;
    const normalized = value.trim().toLowerCase();
    if (normalized === '' || normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
    return fallback;
  }

  function emit<T>(name: string, detail?: T) {
    $host()?.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  export function connect(explicitWsUrl?: string) {
    return displayRef?.connect(explicitWsUrl);
  }

  export function disconnect() {
    displayRef?.disconnect();
  }

  export function launch(app: string) {
    return displayRef?.launch(app);
  }

  export function killAll() {
    return displayRef?.killAll();
  }

  export function focusWindow(id: number) {
    displayRef?.focusWindow(id);
  }

  export function focusInput() {
    displayRef?.focusInput();
  }

  export function getServer(): X11Server | undefined {
    return displayRef?.getServer();
  }

  export function getWindows(): X11WindowSummary[] {
    return displayRef?.getWindows() ?? [];
  }

  export function getSessionInfo(): StoredHostSession | null {
    return displayRef?.getSessionInfo() ?? null;
  }

  export function setAudioMuted(muted: boolean) {
    displayRef?.setAudioMuted(muted);
  }

  export function isAudioMuted(): boolean {
    return displayRef?.isAudioMuted() ?? false;
  }
</script>

<Display
  bind:this={displayRef}
  {wsUrl}
  {apiBase}
  autoConnect={toBool(autoConnect, true)}
  captureGlobalKeys={toBool(captureGlobalKeys, false)}
  autoPrint={toBool(autoPrint, true)}
  audio={toBool(audio, true)}
  onconnect={() => emit('x11-connect')}
  ondisconnect={() => emit('x11-disconnect')}
  onwindowschange={(windows) => emit('x11-windows', { windows })}
  onprint={(job: PrintJobSummary) => emit('x11-print', { job })}
  onsuperseded={() => emit('x11-superseded')}
  ontoast={(message) => emit('x11-toast', { message })}
>
  <svelte:element this={'slot'}></svelte:element>
</Display>

<style>
  :host {
    display: block;
    width: 100%;
    height: 100%;
    position: relative;
    overflow: hidden;
  }
</style>

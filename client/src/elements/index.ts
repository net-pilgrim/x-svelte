// Registers <x-svelte-display> and <x-svelte-shell> native Web Components.
import XDisplay from './XDisplay.ce.svelte';
import XShell from './XShell.ce.svelte';

export { XDisplay, XShell };
export {
  X11Server,
  listStoredHostSessions,
  clearStoredHostSession,
  normalizeWsSessionUrl,
  type StoredHostSession,
  type StoredWindowProcess,
} from '../x11/server.svelte';
export type { WMConfig, MenuItem, Category, AppEntry, InitialPopupConfig } from '../config/wm-config';
export type { X11WindowSummary, PrintJobSummary } from '../components/Display.svelte';

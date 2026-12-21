export interface StoredWindowProcess {
  id: number;
  clientId: number;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  maximized: boolean;
}

export interface StoredHostSession {
  wsUrl: string;
  apiBase: string;
  sessionId: string;
  updatedAt: number;
  clientIds: number[];
  launchedApps: string[];
  windows: StoredWindowProcess[];
}

export interface StorageLike {
  readonly length: number;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
}

export const SESSION_STORAGE_PREFIX = 'x_svelte_session:';
export const WS_SESSION_PROTOCOL_PREFIX = 'x-svelte-sid.';

function getDefaultStorage(): StorageLike | null {
  return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
}

export function normalizeWsSessionUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl, typeof window !== 'undefined' ? window.location.href : 'http://localhost');
    u.searchParams.delete('compress');
    const qs = u.searchParams.toString();
    return `${u.protocol}//${u.host}${u.pathname}${qs ? '?' + qs : ''}`;
  } catch {
    return rawUrl.replace(/[?&]compress=[^&]*/g, '').replace(/\?$/, '');
  }
}

export function generateSessionIdHex(): string {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isValidHexSessionId(sid: unknown): sid is string {
  return typeof sid === 'string' && sid.length >= 16 && sid.length <= 128 && /^[0-9a-f]+$/i.test(sid);
}

export class HostSessionStore {
  private readonly getStorage: () => StorageLike | null;

  constructor(storage?: StorageLike | null) {
    this.getStorage = storage === undefined ? getDefaultStorage : () => storage;
  }

  public loadOrCreate(normalizedUrl: string, apiBase: string): StoredHostSession {
    const storage = this.getStorage();
    if (storage) {
      try {
        const raw = storage.getItem(SESSION_STORAGE_PREFIX + normalizedUrl);
        if (raw) {
          const parsed = JSON.parse(raw) as StoredHostSession;
          if (parsed && isValidHexSessionId(parsed.sessionId)) {
            return {
              ...parsed,
              launchedApps: Array.isArray(parsed.launchedApps) ? parsed.launchedApps.slice(0, 20) : [],
            };
          }
        }
      } catch {}
    }

    const created: StoredHostSession = {
      wsUrl: normalizedUrl,
      apiBase,
      sessionId: generateSessionIdHex(),
      updatedAt: Date.now(),
      clientIds: [],
      launchedApps: [],
      windows: [],
    };
    this.save(created);
    return created;
  }

  public save(entry: StoredHostSession) {
    const storage = this.getStorage();
    if (!storage || !entry.wsUrl) return;
    try {
      storage.setItem(SESSION_STORAGE_PREFIX + entry.wsUrl, JSON.stringify(entry));
    } catch {}
  }

  public list(): StoredHostSession[] {
    const storage = this.getStorage();
    if (!storage) return [];
    const out: StoredHostSession[] = [];
    try {
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k || !k.startsWith(SESSION_STORAGE_PREFIX)) continue;
        const raw = storage.getItem(k);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as StoredHostSession;
          if (parsed && parsed.wsUrl && isValidHexSessionId(parsed.sessionId)) {
            out.push(parsed);
          }
        } catch {}
      }
    } catch {}
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public clear(wsUrl?: string) {
    const storage = this.getStorage();
    if (!storage) return;
    try {
      if (wsUrl) {
        storage.removeItem(SESSION_STORAGE_PREFIX + normalizeWsSessionUrl(wsUrl));
        return;
      }
      const keys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(SESSION_STORAGE_PREFIX)) keys.push(k);
      }
      for (const k of keys) storage.removeItem(k);
    } catch {}
  }
}

export function listStoredHostSessions(storage?: StorageLike | null): StoredHostSession[] {
  return new HostSessionStore(storage).list();
}

export function clearStoredHostSession(wsUrl?: string, storage?: StorageLike | null) {
  new HostSessionStore(storage).clear(wsUrl);
}

export function resolveApiUrl(apiBase: string, path: string): string {
  const base = apiBase.replace(/\/+$/, '');
  return base ? `${base}${path}` : path;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes;
  let i = -1;
  do {
    value /= 1024;
    i++;
  } while (value >= 1024 && i < units.length - 1);
  return `${value.toFixed(1)} ${units[i]}`;
}

export function parseBoolAttr(value: boolean | string | undefined | null, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  const normalized = value.trim().toLowerCase();
  if (normalized === '' || normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return fallback;
}

export function isImageIcon(icon?: string | null): boolean {
  if (!icon) return false;
  return (
    icon.startsWith('/') ||
    icon.startsWith('http') ||
    icon.startsWith('data:') ||
    icon.endsWith('.svg') ||
    icon.endsWith('.png')
  );
}

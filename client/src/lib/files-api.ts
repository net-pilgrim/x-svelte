import { resolveApiUrl } from './ui';

export interface SharedFileEntry {
  name: string;
  path: string;
  size: number;
  is_dir: boolean;
  mod_time: number;
}

export function parentDirectory(relPath: string): string {
  const parts = relPath.split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

export function sharedFileDownloadUrl(apiBase: string, relPath: string): string {
  return resolveApiUrl(apiBase, `/api/files/download?path=${encodeURIComponent(relPath)}`);
}

export async function listSharedFiles(
  apiBase: string,
  subPath = '',
  fetchFn: typeof fetch = fetch
): Promise<{ path: string; entries: SharedFileEntry[] }> {
  const q = subPath ? `?path=${encodeURIComponent(subPath)}` : '';
  const res = await fetchFn(resolveApiUrl(apiBase, `/api/files${q}`), { credentials: 'same-origin' });
  if (!res.ok) throw new Error(await res.text());
  const data = await res.json();
  return { path: data.path || '', entries: data.entries || [] };
}

export async function uploadSharedFiles(
  apiBase: string,
  subPath: string,
  list: FileList | File[],
  fetchFn: typeof fetch = fetch
): Promise<string[]> {
  const items = Array.from(list);
  if (items.length === 0) return [];
  const fd = new FormData();
  for (const f of items) fd.append('files', f, f.name);
  const q = subPath ? `?path=${encodeURIComponent(subPath)}` : '';
  const res = await fetchFn(resolveApiUrl(apiBase, `/api/files/upload${q}`), {
    method: 'POST',
    body: fd,
    credentials: 'same-origin',
  });
  if (!res.ok) throw new Error(await res.text());
  const data = await res.json();
  return data.uploaded || [];
}

export async function deleteSharedFile(
  apiBase: string,
  relPath: string,
  fetchFn: typeof fetch = fetch
): Promise<void> {
  const res = await fetchFn(resolveApiUrl(apiBase, `/api/files?path=${encodeURIComponent(relPath)}`), {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (!res.ok) throw new Error(await res.text());
}

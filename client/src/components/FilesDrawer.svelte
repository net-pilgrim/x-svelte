<script lang="ts">
  import { formatBytes } from '../lib/ui';
  import {
    deleteSharedFile,
    listSharedFiles,
    parentDirectory,
    sharedFileDownloadUrl,
    uploadSharedFiles,
    type SharedFileEntry,
  } from '../lib/files-api';

  interface Props {
    apiBase: string;
    filesPath: string;
    uploading?: boolean;
    onpathchange: (path: string) => void;
    oncountchange?: (count: number) => void;
    ontoast: (msg: string) => void;
    onclose: () => void;
  }

  let { apiBase, filesPath, uploading = false, onpathchange, oncountchange, ontoast, onclose }: Props = $props();

  let fileEntries = $state<SharedFileEntry[]>([]);
  let filesLoading = $state(false);
  let localUploading = $state(false);
  let fileInputEl = $state<HTMLInputElement | null>(null);

  export async function loadFiles(subPath = filesPath) {
    filesLoading = true;
    try {
      const data = await listSharedFiles(apiBase, subPath);
      onpathchange(data.path);
      fileEntries = data.entries;
      oncountchange?.(data.entries.length);
    } catch (err) {
      ontoast(`Could not load files: ${err}`);
    } finally {
      filesLoading = false;
    }
  }

  async function handleInputUpload(files: FileList) {
    localUploading = true;
    try {
      const names = await uploadSharedFiles(apiBase, filesPath, files);
      if (names.length > 0) {
        const targetLabel = filesPath ? `~/files/${filesPath}` : '~/files';
        ontoast(
          names.length === 1
            ? `Uploaded ${names[0]} to ${targetLabel}`
            : `Uploaded ${names.length} files to ${targetLabel}`
        );
        await loadFiles(filesPath);
      }
    } catch (err) {
      ontoast(`Upload failed: ${err}`);
    } finally {
      localUploading = false;
    }
  }

  function downloadFile(entry: SharedFileEntry) {
    const a = document.createElement('a');
    a.href = sharedFileDownloadUrl(apiBase, entry.path);
    a.download = entry.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function removeFile(entry: SharedFileEntry) {
    try {
      await deleteSharedFile(apiBase, entry.path);
      ontoast(`Deleted ${entry.name}`);
      await loadFiles(filesPath);
    } catch (err) {
      ontoast(`Delete failed: ${err}`);
    }
  }

  $effect(() => {
    void loadFiles(filesPath);
  });
</script>

<aside class="files-drawer">
  <div class="drawer-header">
    <div class="drawer-header-title">
      <span>📁 Shared Files</span>
      <span class="drawer-badge">~/files{filesPath ? '/' + filesPath : ''}</span>
    </div>
    <div class="files-header-actions">
      {#if filesPath}
        <button class="btn-icon-sm" onclick={() => loadFiles(parentDirectory(filesPath))} title="Up one folder">↑</button>
      {/if}
      <button class="btn-icon-sm" onclick={() => loadFiles(filesPath)} title="Refresh">↻</button>
      <button class="btn-close-drawer" onclick={onclose}>✕</button>
    </div>
  </div>
  <div class="drawer-body">
    <p class="drawer-hint">
      Drop files anywhere on the desktop or upload below. Accessible to Linux apps at <code>~/files</code> and Wine apps in <code>My Documents</code>.
    </p>
    <input
      type="file"
      multiple
      class="hidden-file-input"
      bind:this={fileInputEl}
      onchange={(e) => {
        const input = e.currentTarget as HTMLInputElement;
        if (input.files) void handleInputUpload(input.files);
        input.value = '';
      }}
    />
    <div class="drawer-actions">
      <button
        class="action-btn primary"
        onclick={() => fileInputEl?.click()}
        disabled={uploading || localUploading}
      >
        {uploading || localUploading ? '⏳ Uploading...' : '📤 Upload Files'}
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
                <button class="btn-icon-sm danger" onclick={() => removeFile(entry)} title="Delete">🗑</button>
              </div>
            {/if}
          </div>
        {/each}
      {/if}
    </div>
  </div>
</aside>

<style>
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

  .drawer-header {
    height: 36px;
    padding: 0 12px;
    background: rgba(24, 25, 30, 0.85);
    border-top-right-radius: 8px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .drawer-header-title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    font-weight: 600;
    color: #cdd6f4;
  }

  .drawer-badge {
    font-size: 10px;
    color: #89b4fa;
    background: rgba(137, 180, 250, 0.15);
    padding: 1px 6px;
    border-radius: 10px;
  }

  .files-header-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .btn-close-drawer {
    background: transparent;
    border: none;
    color: #6c7086;
    font-size: 12px;
    cursor: pointer;
    padding: 4px;
    border-radius: 4px;
    transition: all 0.15s;
  }

  .btn-close-drawer:hover {
    color: #f38ba8;
    background: rgba(243, 139, 168, 0.15);
  }

  .drawer-body {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .drawer-hint {
    margin: 0;
    font-size: 11px;
    color: #a6adc8;
    line-height: 1.4;
  }

  .hidden-file-input {
    display: none;
  }

  .drawer-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .action-btn {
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

  .action-btn.primary {
    background: rgba(137, 180, 250, 0.2);
    border-color: rgba(137, 180, 250, 0.4);
    color: #89b4fa;
  }

  .action-btn.primary:hover:not(:disabled) {
    background: #89b4fa;
    color: #11111b;
  }

  .action-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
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
</style>

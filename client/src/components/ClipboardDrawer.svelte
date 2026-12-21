<script lang="ts">
  import type { X11Server } from '../x11/server.svelte';
  import { formatBytes } from '../lib/ui';

  interface Props {
    server: X11Server;
    ontoast: (msg: string) => void;
    onclose: () => void;
  }

  let { server, ontoast, onclose }: Props = $props();

  async function pasteFromHost() {
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          if (item.types.includes('image/png')) {
            const blob = await item.getType('image/png');
            const buf = new Uint8Array(await blob.arrayBuffer());
            server.setHostClipboardImage(buf);
            ontoast(`Synced PNG image (${formatBytes(buf.length)}) from host`);
            return;
          }
          if (item.types.includes('text/plain')) {
            const blob = await item.getType('text/plain');
            const text = await blob.text();
            if (text) {
              server.setHostClipboardText(text);
              ontoast(`Synced ${text.length} characters from host`);
              return;
            }
          }
        }
      }
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text) {
          server.setHostClipboardText(text);
          ontoast(`Synced ${text.length} characters from host`);
        }
      }
    } catch {
      ontoast('Clipboard read access blocked by browser');
    }
  }

  async function copyToHost() {
    try {
      if (server.clipboardText && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(server.clipboardText);
        ontoast('Copied to host clipboard!');
      }
    } catch {
      ontoast('Could not copy to host');
    }
  }
</script>

<aside class="clipboard-drawer">
  <div class="clipboard-header">
    <div class="clipboard-header-title">
      <span>📋 Bidirectional Clipboard</span>
      <span class="clipboard-len">{server.clipboardText ? server.clipboardText.length + ' chars' : 'Empty'}</span>
    </div>
    <button class="btn-close-clipboard" onclick={onclose}>✕</button>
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

<style>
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
</style>

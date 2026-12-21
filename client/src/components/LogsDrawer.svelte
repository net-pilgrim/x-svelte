<script lang="ts">
  interface LogEntry {
    id: number;
    time: string;
    msg: string;
    type: string;
  }

  interface Props {
    entries: LogEntry[];
    onclose: () => void;
  }

  let { entries, onclose }: Props = $props();
</script>

<aside class="log-drawer">
  <div class="log-header">
    <span>X11 Protocol Wire Activity</span>
    <button class="btn-close-log" onclick={onclose}>✕</button>
  </div>
  <div class="log-body">
    {#each entries.slice().reverse() as log (log.id)}
      <div class="log-row {log.type}">
        <span class="log-time">{log.time}</span>
        <span class="log-msg">{log.msg}</span>
      </div>
    {/each}
  </div>
</aside>

<style>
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
</style>

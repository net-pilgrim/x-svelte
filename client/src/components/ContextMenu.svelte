<script lang="ts">
  import { isImageIcon } from '../lib/ui';

  export interface ContextMenuItem {
    id: string;
    name: string;
    icon: string;
    desc?: string;
    titlePattern?: RegExp;
  }

  interface Props {
    x: number;
    y: number;
    items: ContextMenuItem[];
    brandIcon: string;
    isRunning: (item: ContextMenuItem) => boolean;
    onselect: (item: ContextMenuItem) => void;
    onopenall: () => void;
    onsuite: () => void;
    onkillall: () => void;
  }

  let { x, y, items, brandIcon, isRunning, onselect, onopenall, onsuite, onkillall }: Props = $props();
</script>

<div class="wm-context-menu" style="left: {x}px; top: {y}px;">
  <div class="wm-context-header">❖ Applications Menu</div>
  <div class="wm-context-items">
    {#each items as item}
      <button class="wm-context-item" onclick={() => onselect(item)}>
        {#if isImageIcon(item.icon)}
          <img src={item.icon} class="context-svg-icon" alt="" />
        {:else}
          <span class="context-icon">{item.icon}</span>
        {/if}
        <span class="context-label">{item.name}</span>
        {#if isRunning(item)}
          <span class="context-running-dot">●</span>
        {/if}
      </button>
    {/each}
    <div class="wm-context-divider"></div>
    <button class="wm-context-item" onclick={onopenall}>
      <img src={brandIcon} class="context-svg-icon" alt="" />
      <span class="context-label">All Applications...</span>
    </button>
    <button class="wm-context-item" onclick={onsuite}>
      <span class="context-icon">🚀</span>
      <span class="context-label">Run Sanity Suite</span>
    </button>
    <div class="wm-context-divider"></div>
    <button class="wm-context-item danger" onclick={onkillall}>
      <span class="context-icon">🛑</span>
      <span class="context-label">Terminate All Apps</span>
    </button>
  </div>
</div>

<style>
  .wm-context-menu {
    position: absolute;
    z-index: 9999;
    min-width: 200px;
    background: rgba(24, 25, 32, 0.85);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 8px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.6);
    overflow: hidden;
    user-select: none;
    box-sizing: border-box;
  }

  .wm-context-header {
    padding: 8px 12px;
    background: rgba(30, 30, 46, 0.9);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #89b4fa;
  }

  .wm-context-items {
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .wm-context-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    background: transparent;
    border: none;
    border-radius: 5px;
    color: #cdd6f4;
    font-size: 12px;
    cursor: pointer;
    text-align: left;
    transition: background 0.1s;
    width: 100%;
    box-sizing: border-box;
  }

  .wm-context-item:hover {
    background: rgba(137, 180, 250, 0.18);
    color: #fff;
  }

  .wm-context-item.danger:hover {
    background: rgba(243, 139, 168, 0.2);
    color: #f38ba8;
  }

  .context-icon {
    font-size: 14px;
    width: 18px;
    text-align: center;
  }

  .context-svg-icon {
    width: 14px;
    height: 16px;
    display: block;
    object-fit: contain;
    flex-shrink: 0;
    margin-right: 2px;
  }

  .context-label {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .context-running-dot {
    font-size: 8px;
    color: #a6e3a1;
  }

  .wm-context-divider {
    height: 1px;
    background: rgba(255, 255, 255, 0.08);
    margin: 3px 0;
  }
</style>

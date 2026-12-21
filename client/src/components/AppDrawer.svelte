<script lang="ts">
  import type { Category } from '../config/wm-config';
  import { isImageIcon } from '../lib/ui';

  interface Props {
    brandTitle: string;
    brandIcon: string;
    categories: Category[];
    onlaunch: (app: string) => void;
    onsuite: () => void;
    onkillall: () => void;
    onclose: () => void;
  }

  let { brandTitle, brandIcon, categories, onlaunch, onsuite, onkillall, onclose }: Props = $props();
  let customCmd = $state('');

  let totalApps = $derived(categories.reduce((acc, c) => acc + c.apps.length, 0));

  function handleCustomSubmit(e: SubmitEvent) {
    e.preventDefault();
    const trimmed = customCmd.trim();
    if (trimmed) {
      onlaunch(trimmed);
      customCmd = '';
    }
  }
</script>

<aside class="harness-drawer" part="drawer">
  <div class="harness-header">
    <div class="harness-title-group">
      <img src={brandIcon} class="harness-title-icon" alt="" />
      <span class="harness-title">{brandTitle}</span>
      <span class="harness-badge">{totalApps} apps</span>
    </div>
    <div class="harness-header-actions">
      <button class="btn-action btn-suite" onclick={onsuite} title="Launch xlogo, xclock, xeyes, xcalc, xterm simultaneously">
        🚀 Suite
      </button>
      <button class="btn-action btn-kill" onclick={onkillall} title="Kill all launched applications">
        🛑 Kill
      </button>
      <button class="btn-close-harness" onclick={onclose}>✕</button>
    </div>
  </div>
  <form class="harness-custom-form" onsubmit={handleCustomSubmit}>
    <input
      type="text"
      placeholder="Run custom command (e.g. xcalc)"
      bind:value={customCmd}
      class="input-custom-harness"
    />
    <button type="submit" class="btn-custom-run">Run</button>
  </form>
  <div class="harness-body">
    {#each categories as cat}
      <div class="harness-category">
        <h4 class="category-title">{cat.icon} {cat.name}</h4>
        <div class="category-grid">
          {#each cat.apps as app}
            <button class="app-tile" onclick={() => onlaunch(app.id)}>
              {#if isImageIcon(app.icon)}
                <img src={app.icon} class="tile-svg-icon" alt="" />
              {:else}
                <span class="tile-icon">{app.icon}</span>
              {/if}
              <div class="tile-content">
                <span class="tile-name">{app.name}</span>
                <span class="tile-desc">{app.desc}</span>
              </div>
            </button>
          {/each}
        </div>
      </div>
    {/each}
  </div>
</aside>

<style>
  .harness-drawer {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: 440px;
    max-width: 100%;
    background: var(--xs-drawer-bg, rgba(20, 22, 28, 0.80));
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border-right: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: 10px 0 30px rgba(0, 0, 0, 0.6);
    display: flex;
    flex-direction: column;
    z-index: 8500;
    overflow: hidden;
  }

  .harness-header {
    padding: 12px 14px;
    background: rgba(30, 30, 46, 0.75);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .harness-title-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .harness-title-icon {
    width: 17px;
    height: 20px;
    display: block;
    object-fit: contain;
  }

  .harness-title {
    font-size: 13px;
    font-weight: 700;
    color: #cdd6f4;
  }

  .harness-badge {
    font-size: 11px;
    background: rgba(137, 180, 250, 0.15);
    color: #89b4fa;
    padding: 2px 6px;
    border-radius: 8px;
    font-weight: 600;
  }

  .harness-header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .btn-action {
    padding: 4px 9px;
    font-size: 11px;
    font-weight: 600;
    border-radius: 5px;
    cursor: pointer;
    border: 1px solid transparent;
    transition: all 0.12s;
  }

  .btn-suite {
    background: rgba(166, 227, 161, 0.2);
    border-color: rgba(166, 227, 161, 0.4);
    color: #a6e3a1;
  }

  .btn-suite:hover {
    background: rgba(166, 227, 161, 0.35);
    color: #fff;
  }

  .btn-kill {
    background: rgba(243, 139, 168, 0.2);
    border-color: rgba(243, 139, 168, 0.4);
    color: #f38ba8;
  }

  .btn-kill:hover {
    background: rgba(243, 139, 168, 0.35);
    color: #fff;
  }

  .btn-close-harness {
    background: transparent;
    border: none;
    color: #6c7086;
    cursor: pointer;
    font-size: 14px;
    padding: 4px;
  }

  .btn-close-harness:hover {
    color: #cdd6f4;
  }

  .harness-custom-form {
    display: flex;
    gap: 6px;
    padding: 8px 14px;
    background: rgba(0, 0, 0, 0.25);
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  }

  .input-custom-harness {
    flex: 1;
    background: #181920;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 4px;
    padding: 5px 8px;
    font-size: 12px;
    color: #cdd6f4;
    outline: none;
  }

  .input-custom-harness:focus {
    border-color: #89b4fa;
  }

  .btn-custom-run {
    background: #89b4fa;
    color: #11111b;
    border: none;
    border-radius: 4px;
    padding: 5px 12px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .btn-custom-run:hover {
    background: #b4befe;
  }

  .harness-body {
    flex: 1;
    overflow-y: auto;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .harness-category {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .category-title {
    font-size: 12px;
    font-weight: 600;
    color: #a6adc8;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin: 0;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .category-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
    gap: 8px;
  }

  .app-tile {
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.06);
    border-radius: 8px;
    padding: 8px 10px;
    display: flex;
    align-items: flex-start;
    gap: 10px;
    cursor: pointer;
    text-align: left;
    transition: all 0.12s;
  }

  .app-tile:hover {
    background: rgba(255, 255, 255, 0.08);
    border-color: rgba(137, 180, 250, 0.35);
    transform: translateY(-1px);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
  }

  .tile-svg-icon {
    width: 24px;
    height: 24px;
    display: block;
    object-fit: contain;
    flex-shrink: 0;
  }

  .tile-icon {
    font-size: 20px;
    line-height: 1;
    margin-top: 2px;
  }

  .tile-content {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: hidden;
  }

  .tile-name {
    font-size: 12px;
    font-weight: 600;
    color: #cdd6f4;
  }

  .tile-desc {
    font-size: 10px;
    color: #6c7086;
    line-height: 1.3;
  }
</style>

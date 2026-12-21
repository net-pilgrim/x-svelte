import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import assert from 'assert';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const bridgeBin = path.join(rootDir, 'server/go/x11-bridge');
const staticDir = path.join(rootDir, 'client/dist');

const TEST_PORT = 6095;
const TEST_DISPLAY = '35';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  assert(
    fs.existsSync(path.join(staticDir, 'x-svelte-elements.js')),
    'client/dist/x-svelte-elements.js must exist (run npm run build in client/)'
  );

  // Copy examples temporarily into dist for same-origin serving during test
  const tempFiles = [];
  for (const name of ['embedded-display.html', 'whitelabel-shell.html', 'custom-chrome-shell.html']) {
    const dest = path.join(staticDir, `__test_${name}`);
    fs.copyFileSync(path.join(rootDir, 'examples', name), dest);
    tempFiles.push(dest);
  }

  let bridge = null;
  let browser = null;

  try {
    bridge = spawn(
      bridgeBin,
      ['-ws-port', String(TEST_PORT), '-display', TEST_DISPLAY, '-static', staticDir],
      { stdio: 'pipe' }
    );
    await sleep(1000);

    browser = await chromium.launch({ headless: true });

    // 1. Test <x-svelte-display> embedded example
    const page1 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors1 = [];
    page1.on('pageerror', (e) => errors1.push(e.message));

    await page1.goto(`http://127.0.0.1:${TEST_PORT}/__test_embedded-display.html`);
    await page1.waitForFunction(
      () => document.getElementById('status')?.textContent === 'Connected',
      { timeout: 10000 }
    );

    const displayDefined = await page1.evaluate(() => ({
      defined: Boolean(customElements.get('x-svelte-display')),
      hasShadow: Boolean(document.getElementById('display')?.shadowRoot),
      hasMethods: typeof document.getElementById('display')?.launch === 'function',
    }));
    assert(displayDefined.defined, '<x-svelte-display> should be registered');
    assert(displayDefined.hasShadow, '<x-svelte-display> should render open Shadow DOM');
    assert(displayDefined.hasMethods, '<x-svelte-display> should expose imperative methods');

    // Host input must stay functional (keyboard capture scoped to display focus)
    const search = page1.locator('#host-search');
    await search.click();
    await page1.keyboard.type('hello host');
    assert.strictEqual(await search.inputValue(), 'hello host', 'Host input must not be hijacked');

    await page1.evaluate(() => document.getElementById('display').disconnect());
    await page1.close();
    assert.strictEqual(errors1.length, 0, `Unexpected errors in display test: ${errors1.join('; ')}`);
    console.log('✔ <x-svelte-display> passed (Shadow DOM, connection, methods, host input isolation)');

    // 2. Test <x-svelte-shell> white-label example
    const page2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors2 = [];
    page2.on('pageerror', (e) => errors2.push(e.message));

    await page2.goto(`http://127.0.0.1:${TEST_PORT}/__test_whitelabel-shell.html`);
    await page2.waitForFunction(
      () => document.getElementById('shell')?.getServer?.()?.connected === true,
      { timeout: 10000 }
    );

    const shellChecks = await page2.evaluate(() => {
      const shell = document.getElementById('shell');
      const root = shell.shadowRoot;
      const dock = root.querySelector('.wm-dock');
      const tiles = root.querySelectorAll('.wm-dock-tile');
      const slot = root.querySelector('slot[name="empty-state"]');
      const assigned = slot ? slot.assignedElements() : [];
      shell.toggleAppDrawer(true);
      const brand = root.querySelector('.harness-title')?.textContent;
      return {
        defined: Boolean(customElements.get('x-svelte-shell')),
        hasDock: Boolean(dock),
        tileCount: tiles.length,
        hasCustomEmptyState: assigned.some((el) => el.classList.contains('custom-welcome')),
        brand,
      };
    });

    assert(shellChecks.defined, '<x-svelte-shell> should be registered');
    assert(shellChecks.hasDock, '<x-svelte-shell> should render dock inside Shadow DOM');
    assert(shellChecks.tileCount >= 3, `Expected configured dock tiles, got ${shellChecks.tileCount}`);
    assert(shellChecks.hasCustomEmptyState, 'slot="empty-state" should project custom welcome card');
    assert.strictEqual(shellChecks.brand, 'Acme Cloud Apps', `Expected custom brandTitle, got ${shellChecks.brand}`);

    await page2.close();
    assert.strictEqual(errors2.length, 0, `Unexpected errors in shell test: ${errors2.join('; ')}`);
    console.log('✔ <x-svelte-shell> passed (Shadow DOM, custom config, brand-title, slots, methods)');

    // 3. Test <x-svelte-shell> custom slotted chrome (header, dock, sidebar, taskbar)
    const page3 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors3 = [];
    page3.on('pageerror', (e) => errors3.push(e.message));

    await page3.goto(`http://127.0.0.1:${TEST_PORT}/__test_custom-chrome-shell.html`);
    await page3.waitForFunction(
      () => document.getElementById('shell')?.getServer?.()?.connected === true,
      { timeout: 10000 }
    );

    const slotChecks = await page3.evaluate(() => {
      const root = document.getElementById('shell').shadowRoot;
      const ws = root.querySelector('.desktop-workspace').getBoundingClientRect();
      return {
        headerAssigned: root.querySelector('slot[name="header"]').assignedElements().length,
        dockAssigned: root.querySelector('slot[name="dock"]').assignedElements().length,
        sidebarAssigned: root.querySelector('slot[name="sidebar"]').assignedElements().length,
        taskbarAssigned: root.querySelector('slot[name="taskbar"]').assignedElements().length,
        wsLeft: Math.round(ws.left),
        wsTop: Math.round(ws.top),
        wsWidth: Math.round(ws.width),
      };
    });

    assert.strictEqual(slotChecks.headerAssigned, 1, 'header slot should be assigned');
    assert.strictEqual(slotChecks.dockAssigned, 1, 'dock slot should be assigned');
    assert.strictEqual(slotChecks.sidebarAssigned, 1, 'sidebar slot should be assigned');
    assert.strictEqual(slotChecks.taskbarAssigned, 1, 'taskbar slot should be assigned');
    assert(slotChecks.wsLeft >= 180, `Workspace should shift right of 190px custom dock, got left=${slotChecks.wsLeft}`);
    assert(slotChecks.wsTop >= 40, `Workspace should shift below 46px custom header, got top=${slotChecks.wsTop}`);
    assert(slotChecks.wsWidth < 900, `Workspace should shrink for 230px custom sidebar, got width=${slotChecks.wsWidth}`);

    await page3.close();
    assert.strictEqual(errors3.length, 0, `Unexpected errors in custom-chrome test: ${errors3.join('; ')}`);
    console.log('✔ <x-svelte-shell> custom chrome slots passed (header, dock, sidebar, taskbar)');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (bridge) bridge.kill('SIGKILL');
    for (const f of tempFiles) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
}

run().catch((err) => {
  console.error('❌ Web Components test failed:', err);
  process.exit(1);
});

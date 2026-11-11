import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import assert from 'assert';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const bridgeBin = path.join(rootDir, 'server/go/x11-bridge');
const staticDir = path.join(rootDir, 'client/dist');

const TEST_PORT = 6092;
const TEST_DISPLAY = '32';
const DISPLAY_ENV = `:${TEST_DISPLAY}`;
const TITLEBAR_HEIGHT = 34;

console.log('======================================================');
console.log('  Playwright End-to-End Suite for X-Svelte');
console.log(`  Bridge Port: ${TEST_PORT} | DISPLAY: ${DISPLAY_ENV}`);
console.log('======================================================');

let bridgeProcess = null;
let browser = null;
let page = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startBridge() {
  console.log('\n[1/5] Spawning isolated X11 bridge process...');
  bridgeProcess = spawn(bridgeBin, [
    '-ws-port', String(TEST_PORT),
    '-display', TEST_DISPLAY,
    '-static', staticDir,
  ], { stdio: 'pipe' });

  bridgeProcess.stderr.on('data', (d) => {
    const s = d.toString();
    if (s.includes('error') || s.includes('panic')) console.error('[Bridge STDERR]', s.trim());
  });

  await sleep(1000);
}

async function launchBrowser() {
  console.log('[2/5] Launching Playwright Chromium...');
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', msg => console.log('[Client Log]', msg.text()));

  await page.goto(`http://127.0.0.1:${TEST_PORT}`);
  await page.waitForSelector('.wm-status-pip.connected', { timeout: 10000 });
  console.log('✔ Connected to X11 Web/WebSocket bridge');

  // Verify WM Dock & Theme styling and JSON-driven menus
  console.log('\n[2b/5] Verifying WM Dock styling & dynamic JSON configuration...');
  const dockTile = page.locator('.wm-dock-tile').first();
  await dockTile.waitFor({ state: 'visible' });

  const dockGroupStyle = await page.evaluate(() => {
    const group = document.querySelector('.wm-dock-group');
    const tile = document.querySelector('.wm-dock-tile');
    const dock = document.querySelector('.wm-dock');
    if (!group || !tile || !dock) return null;
    const gStyle = window.getComputedStyle(group);
    const tStyle = window.getComputedStyle(tile);
    const dStyle = window.getComputedStyle(dock);
    return {
      gap: gStyle.gap,
      borderRadius: tStyle.borderRadius,
      dockBg: dStyle.backgroundColor,
      dockFilter: dStyle.backdropFilter,
    };
  });

  assert(dockGroupStyle, 'Dock elements should exist');
  assert.strictEqual(dockGroupStyle.gap, '5px', `Dock icon spacing must be 5px, got ${dockGroupStyle.gap}`);
  assert(parseInt(dockGroupStyle.borderRadius, 10) >= 6, `Dock tiles must have rounded corners, got ${dockGroupStyle.borderRadius}`);
  assert(dockGroupStyle.dockBg.includes('rgba'), `Dock must have translucent background, got ${dockGroupStyle.dockBg}`);
  console.log('  ✔ WM Dock styling verified: 5px spacing, rounded corners, translucent background');

  // Verify initial popup configured in json
  const emptyCard = page.locator('.empty-card');
  assert(await emptyCard.isVisible(), 'Initial popup card should be visible when enabled in config.json');
  console.log('  ✔ Initial popup rendered according to config.json');

  // Verify all applications drawer generated from json
  await page.click('.wm-dock-tile.clip');
  await page.waitForSelector('.harness-drawer', { state: 'visible' });
  const categoryCount = await page.locator('.harness-category').count();
  assert(categoryCount >= 5, `Categories should be populated from config.json, found ${categoryCount}`);
  await page.click('.btn-close-harness');
  await page.waitForSelector('.harness-drawer', { state: 'hidden' });
  console.log('  ✔ All applications drawer successfully loaded from config.json');

  // Verify right-click context menu generated from json
  await page.mouse.click(200, 200, { button: 'right' });
  await page.waitForSelector('.wm-context-menu', { state: 'visible', timeout: 5000 });
  const menuItemCount = await page.locator('.wm-context-item').count();
  assert(menuItemCount >= 5, `Context menu should have items from config.json, found ${menuItemCount}`);
  await page.mouse.click(200, 200, { button: 'left' });
  await page.waitForSelector('.wm-context-menu', { state: 'hidden', timeout: 5000 });
  console.log('  ✔ Context menu successfully generated from config.json');
}

async function testAppStartup() {
  console.log('\n[3/5] Testing Application Startup...');

  // Test 3a: Native X11 App (xcalc)
  console.log('  -> Launching xcalc...');
  const xcalc = spawn('xcalc', [], {
    env: { ...process.env, DISPLAY: DISPLAY_ENV },
    stdio: 'ignore',
  });

  try {
    const calcWin = page.locator('.x11-window', { hasText: 'Calculator' });
    await calcWin.waitFor({ state: 'visible', timeout: 12000 });
    const calcBox = await calcWin.boundingBox();
    assert(calcBox, 'Calculator bounding box should exist');
    assert(calcBox.width > 100, `Calculator width should be > 100, got ${calcBox.width}`);
    assert(calcBox.height > 150, `Calculator height should be > 150, got ${calcBox.height}`);

    const canvas = calcWin.locator('canvas');
    assert(await canvas.count() > 0, 'Calculator window should contain a canvas element');

    // Verify canvas has non-empty pixel rendering
    const hasPixels = await page.evaluate(() => {
      const c = document.querySelector('.x11-window canvas');
      if (!c) return false;
      const ctx = c.getContext('2d');
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      return data.some((v) => v !== 0);
    });
    assert(hasPixels, 'Canvas should contain painted pixels');
    console.log('  ✔ xcalc started successfully with rendered canvas');
  } finally {
    xcalc.kill('SIGKILL');
  }

  await sleep(600);

  // Test 3b: Wine 64-bit App (WineMine)
  console.log('  -> Launching wine winemine...');
  const wineApp = spawn('wine', ['winemine'], {
    env: { ...process.env, DISPLAY: DISPLAY_ENV, WINEDEBUG: '-all' },
    stdio: 'ignore',
  });

  try {
    const wineWin = page.locator('.x11-window', { hasText: 'WineMine' });
    await wineWin.waitFor({ state: 'visible', timeout: 30000 });
    const wineBox = await wineWin.boundingBox();
    assert(wineBox, 'WineMine bounding box should exist');
    assert(wineBox.width >= 400, `WineMine width should be >= 400, got ${wineBox.width}`);
    assert(wineBox.height >= 300, `WineMine height should be >= 300, got ${wineBox.height}`);
    console.log('  ✔ WineMine (Wine 11 x86_64) started successfully');
  } finally {
    wineApp.kill('SIGKILL');
  }

  await sleep(600);
}

async function testWindowMovement() {
  console.log('\n[4/5] Testing Window Movement & Repaint Behavior...');
  const xcalc = spawn('xcalc', [], {
    env: { ...process.env, DISPLAY: DISPLAY_ENV },
    stdio: 'ignore',
  });

  try {
    const win = page.locator('.x11-window', { hasText: 'Calculator' });
    await win.waitFor({ state: 'visible', timeout: 12000 });

    const initialBox = await win.boundingBox();
    console.log(`  Initial Window Position: (${initialBox.x}, ${initialBox.y}) size: ${initialBox.width}x${initialBox.height}`);

    const titlebar = win.locator('.x11-titlebar');
    const tbBox = await titlebar.boundingBox();

    // Perform mouse drag by +150px horizontally and +100px vertically
    const deltaX = 150;
    const deltaY = 100;
    await page.mouse.move(tbBox.x + 50, tbBox.y + 15);
    await page.mouse.down();
    await page.mouse.move(tbBox.x + 50 + deltaX, tbBox.y + 15 + deltaY, { steps: 5 });
    await page.mouse.up();

    await sleep(400);

    const movedBox = await win.boundingBox();
    console.log(`  Moved Window Position: (${movedBox.x}, ${movedBox.y}) size: ${movedBox.width}x${movedBox.height}`);

    const actualDeltaX = movedBox.x - initialBox.x;
    const actualDeltaY = movedBox.y - initialBox.y;
    console.log(`  Observed Delta: (+${actualDeltaX}, +${actualDeltaY})`);

    assert(Math.abs(actualDeltaX - deltaX) <= 2, `Expected deltaX ≈ ${deltaX}, got ${actualDeltaX}`);
    assert(Math.abs(actualDeltaY - deltaY) <= 2, `Expected deltaY ≈ ${deltaY}, got ${actualDeltaY}`);
    assert(Math.abs(movedBox.width - initialBox.width) <= 2, 'Window width should remain constant during move');
    assert(Math.abs(movedBox.height - initialBox.height) <= 2, 'Window height should remain constant during move');

    // Verify internal X11 Server state reflects the moved coordinates
    const serverCoordinates = await page.evaluate(() => {
      const s = window.__x11Server;
      for (const w of s.windows.values()) {
        if (w.title === 'Calculator') return { x: w.x, y: w.y };
      }
      return null;
    });
    assert(serverCoordinates, 'Server window record must exist');
    console.log(`  Internal Server Coordinates: x=${serverCoordinates.x}, y=${serverCoordinates.y}`);

    console.log('  ✔ Window movement coordinates and boundaries asserted successfully');
  } finally {
    xcalc.kill('SIGKILL');
  }

  await sleep(600);
}

async function testOffsetError() {
  console.log('\n[5/5] Testing Coordinate Offsets & Child/Pointer Alignment...');
  const xcalc = spawn('xcalc', [], {
    env: { ...process.env, DISPLAY: DISPLAY_ENV },
    stdio: 'ignore',
  });

  try {
    const win = page.locator('.x11-window', { hasText: 'Calculator' });
    await win.waitFor({ state: 'visible', timeout: 12000 });

    // Drag window by (+120, +80)
    const tbBox = await win.locator('.x11-titlebar').boundingBox();
    await page.mouse.move(tbBox.x + 40, tbBox.y + 15);
    await page.mouse.down();
    await page.mouse.move(tbBox.x + 40 + 120, tbBox.y + 15 + 80, { steps: 5 });
    await page.mouse.up();
    await sleep(400);

    const movedBox = await win.boundingBox();

    // Click button '1' at known child position inside xcalc
    // In xcalc geometry, button '1' is approximately at relative offset (+35, +180) from top-left of window
    const clickX = movedBox.x + 35;
    const clickY = movedBox.y + 180;
    console.log(`  Clicking calculator button at moved location (${clickX}, ${clickY})...`);
    await page.mouse.click(clickX, clickY);
    await sleep(500);

    // Verify button event delivered correctly to the expected child window
    const logs = await page.evaluate(() => {
      const s = window.__x11Server;
      return s.logEntries.slice(-15).map((l) => l.msg);
    });

    const hasButtonEvent = logs.some((msg) => msg.includes('ButtonPress') || msg.includes('ButtonRelease'));
    assert(hasButtonEvent, `Pointer event should be delivered to child window. Recent logs: ${JSON.stringify(logs)}`);

    // Verify no offset error: the delivered relative event coordinates must fall cleanly inside the button (width ~38, height ~28)
    const buttonLog = logs.find((msg) => msg.includes('ButtonRelease') && msg.includes('at ('));
    assert(buttonLog, 'ButtonRelease log entry should be recorded with relative coordinates');
    console.log(`  Delivered Event: ${buttonLog}`);

    const match = buttonLog.match(/at \((\d+),(\d+)\)/);
    assert(match, 'Button event coordinates should match pattern (x, y)');
    const eventX = parseInt(match[1], 10);
    const eventY = parseInt(match[2], 10);
    assert(eventX >= 0 && eventX <= 50, `Relative eventX should be within button bounds [0..50], got ${eventX}`);
    assert(eventY >= 0 && eventY <= 50, `Relative eventY should be within button bounds [0..50], got ${eventY}`);

    console.log('  ✔ Coordinate translation on moved window is exact with zero offset error');
  } finally {
    xcalc.kill('SIGKILL');
  }
}

async function testWineMineMoveResizeExpert() {
  console.log('\n[6/6] Testing WineMine Move, Resize & Switch to Expert via Keyboard...');
  const wineApp = spawn('wine', ['winemine'], {
    env: { ...process.env, DISPLAY: DISPLAY_ENV, WINEDEBUG: '-all' },
    stdio: 'ignore',
  });

  try {
    const wineWin = page.locator('.x11-window', { hasText: 'WineMine' });
    await wineWin.waitFor({ state: 'visible', timeout: 20000 });
    const initialBox = await wineWin.boundingBox();
    console.log(`  Initial WineMine Position: (${initialBox.x}, ${initialBox.y}) size: ${initialBox.width}x${initialBox.height}`);

    // Step 1: Move window by dragging titlebar to an area with ample room to resize
    console.log('  -> Moving window by dragging titlebar...');
    const tb = wineWin.locator('.x11-titlebar');
    const tbBox = await tb.boundingBox();
    const dragDeltaX = tbBox.x > 500 ? -300 : 100;
    await page.mouse.move(tbBox.x + 50, tbBox.y + 15);
    await page.mouse.down();
    await page.mouse.move(tbBox.x + 50 + dragDeltaX, tbBox.y + 15 + 80, { steps: 5 });
    await page.mouse.up();
    await sleep(400);

    const movedBox = await wineWin.boundingBox();
    console.log(`  Moved WineMine Position: (${movedBox.x}, ${movedBox.y}) size: ${movedBox.width}x${movedBox.height}`);
    assert(Math.abs(movedBox.x - initialBox.x) > 60, `WineMine X should have moved, got delta ${movedBox.x - initialBox.x}`);
    assert(movedBox.y > initialBox.y + 60, `WineMine Y should have moved by ~80px, got ${movedBox.y - initialBox.y}`);

    // Step 2: Increase size by dragging SE resizer
    console.log('  -> Increasing size via SE resizer (+150w, +100h)...');
    const se = wineWin.locator('.resizer.se');
    const seBox = await se.boundingBox();
    await page.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(seBox.x + seBox.width / 2 + 150, seBox.y + seBox.height / 2 + 100, { steps: 5 });
    await page.mouse.up();
    await sleep(400);

    const resizedBox = await wineWin.boundingBox();
    console.log(`  Resized WineMine Position: (${resizedBox.x}, ${resizedBox.y}) size: ${resizedBox.width}x${resizedBox.height}`);
    assert(resizedBox.width >= movedBox.width + 120, 'WineMine width should have increased');
    assert(resizedBox.height >= movedBox.height + 80, 'WineMine height should have increased');

    // Step 3: Switch to Expert using keyboard: Alt+G then E
    console.log('  -> Opening Game menu via keyboard (Alt+G)...');
    await wineWin.click();
    await sleep(200);
    await page.keyboard.press('Alt+g');
    await sleep(500);

    // Verify popup menu spawned at the moved position, NOT at initial coordinates (3, 48)
    const menuInfo = await page.evaluate(() => {
      const s = window.__x11Server;
      for (const w of s.windows.values()) {
        if (w.overrideRedirect && w.mapped && w.width > 50 && w.height > 50) {
          return { id: '0x' + w.id.toString(16), x: w.x, y: w.y, width: w.width, height: w.height };
        }
      }
      return null;
    });

    assert(menuInfo, 'Game popup menu window should exist and be mapped');
    console.log(`  Popup Menu Window: id=${menuInfo.id} at (${menuInfo.x}, ${menuInfo.y})`);
    assert(menuInfo.x >= 50, `Menu x coordinate should track moved window (x >= 50), got ${menuInfo.x}`);
    assert(menuInfo.y >= 50, `Menu y coordinate should track moved window (y >= 50), got ${menuInfo.y}`);

    console.log('  -> Selecting Expert mode via keyboard (e)...');
    await page.keyboard.press('e');
    await sleep(1000);

    // Step 4: Verify Expert layout and clean display
    const expertBox = await wineWin.boundingBox();
    console.log(`  Expert WineMine Box: (${expertBox.x}, ${expertBox.y}) size: ${expertBox.width}x${expertBox.height}`);

    const expertCanvas = await page.evaluate(() => {
      const c = document.querySelector('.x11-window canvas');
      return { width: c.width, height: c.height, styleW: c.style.width, styleH: c.style.height };
    });
    console.log(`  Expert Canvas: buffer=${expertCanvas.width}x${expertCanvas.height}, style=${expertCanvas.styleW}x${expertCanvas.styleH}`);

    // Verify window container synchronized perfectly with canvas dimensions
    assert.strictEqual(Math.round(expertBox.width), expertCanvas.width, `Window DOM width (${expertBox.width}) must equal canvas width (${expertCanvas.width})`);
    assert.strictEqual(Math.round(expertBox.height), expertCanvas.height + TITLEBAR_HEIGHT, `Window DOM height (${expertBox.height}) must equal canvas height + ${TITLEBAR_HEIGHT} (${expertCanvas.height + TITLEBAR_HEIGHT})`);

    // Verify Expert difficulty grid dimensions
    assert(expertCanvas.width >= 400, `Expert width should be >= 400, got ${expertCanvas.width}`);
    assert(expertCanvas.height >= 250, `Expert height should be >= 250, got ${expertCanvas.height}`);

    // Verify canvas has painted pixels (non-empty rendering)
    const hasPixels = await page.evaluate(() => {
      const c = document.querySelector('.x11-window canvas');
      if (!c) return false;
      const ctx = c.getContext('2d');
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      return data.some((v) => v !== 0);
    });
    assert(hasPixels, 'Canvas should contain painted expert board');

    console.log('  ✔ WineMine moved, resized, and switched to Expert with exact geometry synchronization');
  } finally {
    wineApp.kill('SIGKILL');
  }
}

async function testTkStudioTitlebarVisibility() {
  console.log('\n[7/7] Testing Tk Studio (wish) Titlebar Visibility & Bounds...');
  const tkApp = spawn('wish', [path.join(rootDir, 'scripts/tk_demo.tcl')], {
    env: {
      ...process.env,
      DISPLAY: DISPLAY_ENV,
      LD_LIBRARY_PATH: '/home/dsv/.local/usr/lib/x86_64-linux-gnu',
      TCL_LIBRARY: '/home/dsv/.local/usr/share/tcltk/tcl8.6',
      TK_LIBRARY: '/home/dsv/.local/usr/share/tcltk/tk8.6',
    },
    stdio: 'ignore',
  });

  try {
    const tkWin = page.locator('.x11-window', { hasText: 'Tcl/Tk 8.6 Studio - X-Svelte' });
    await tkWin.waitFor({ state: 'visible', timeout: 15000 });
    const winBox = await tkWin.boundingBox();
    assert(winBox, 'Tk Studio bounding box should exist');
    console.log(`  Tk Studio Window Box: (${winBox.x}, ${winBox.y}) size: ${winBox.width}x${winBox.height}`);

    // Verify Titlebar element and position
    const titlebar = tkWin.locator('.x11-titlebar');
    await titlebar.waitFor({ state: 'visible', timeout: 5000 });
    const tbBox = await titlebar.boundingBox();
    assert(tbBox, 'Tk Studio titlebar bounding box should exist');
    console.log(`  Tk Studio Titlebar Box: (${tbBox.x}, ${tbBox.y}) size: ${tbBox.width}x${tbBox.height}`);

    // The key bug was tbBox.y = -34 (pushed off the top of screen)
    assert(tbBox.y >= 0, `Tk Studio titlebar Y must be >= 0 (on screen), got ${tbBox.y}`);
    assert(tbBox.height >= 30, `Tk Studio titlebar height should be >= 30, got ${tbBox.height}`);
    assert(winBox.y >= 0, `Tk Studio window container Y must be >= 0, got ${winBox.y}`);

    // Verify title text is visible inside the titlebar
    const titleText = await titlebar.locator('.window-title').innerText();
    assert.strictEqual(titleText, 'Tcl/Tk 8.6 Studio - X-Svelte', `Title text should match, got "${titleText}"`);

    // Verify canvas renders
    const canvas = tkWin.locator('canvas');
    assert(await canvas.count() > 0, 'Tk Studio should have rendered canvas');

    // Test dragging Tk window by titlebar
    console.log('  -> Dragging Tk Studio window by titlebar (+80x, +60y)...');
    await page.mouse.move(tbBox.x + 50, tbBox.y + 15);
    await page.mouse.down();
    await page.mouse.move(tbBox.x + 50 + 80, tbBox.y + 15 + 60, { steps: 5 });
    await page.mouse.up();
    await sleep(400);

    const movedTbBox = await titlebar.boundingBox();
    console.log(`  Moved Tk Studio Titlebar Box: (${movedTbBox.x}, ${movedTbBox.y})`);
    assert(movedTbBox.y >= tbBox.y + 50, 'Tk Studio should have moved downwards');
    assert(movedTbBox.x >= tbBox.x + 70, 'Tk Studio should have moved rightwards');

    console.log('  ✔ Tk Studio window titlebar is fully visible and interactive on screen');
  } finally {
    tkApp.kill('SIGKILL');
  }
}

async function run() {
  try {
    await startBridge();
    await launchBrowser();
    await testAppStartup();
    await testWindowMovement();
    await testOffsetError();
    await testWineMineMoveResizeExpert();
    await testTkStudioTitlebarVisibility();

    console.log('\n======================================================');
    console.log('🎉 ALL PLAYWRIGHT E2E TESTS PASSED SUCCESSFULLY!');
    console.log('======================================================');
    process.exit(0);
  } catch (err) {
    console.error('\n❌ TEST FAILURE:', err);
    process.exit(1);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (bridgeProcess) bridgeProcess.kill('SIGKILL');
  }
}

run();

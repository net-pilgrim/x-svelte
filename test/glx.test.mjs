import { chromium } from 'playwright';
import { execSync, spawn } from 'child_process';

console.log('Testing GLX with Playwright and Container xsvelte...');

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on('console', msg => {
  const text = msg.text();
  if (text.includes('GLX') || text.includes('X11') || text.includes('Error') || text.includes('Window') || text.includes('CreateWindow') || text.includes('MapWindow') || text.includes('PutImage')) {
    console.log(`[Browser Console] ${text}`);
  }
});

await page.goto('http://localhost:6080');
await page.waitForTimeout(2000);
console.log('✔ Connected to desktop in browser');

// 1. Run glxinfo
try {
  console.log('--- Running glxinfo ---');
  const out = execSync('/mnt/c/WINDOWS/system32/wsl.exe -d rancher-desktop -e /usr/local/bin/nerdctl --address /run/k3s/containerd/containerd.sock exec xsvelte sh -c "DISPLAY=:10 glxinfo" < /dev/null', {
    encoding: 'utf-8',
    timeout: 10000,
  });
  console.log('=== glxinfo output ===');
  console.log(out.split('\n').slice(0, 35).join('\n'));
} catch (err) {
  console.error('glxinfo error:', err.stdout || err.message);
}

// 2. Launch glxgears in background, wait 6 seconds
console.log('--- Launching glxgears ---');
const gears = spawn('/mnt/c/WINDOWS/system32/wsl.exe', [
  '-d', 'rancher-desktop',
  '-e', '/usr/local/bin/nerdctl',
  '--address', '/run/k3s/containerd/containerd.sock',
  'exec', 'xsvelte',
  'sh', '-c', 'DISPLAY=:10 LIBGL_DEBUG=verbose glxgears',
], { stdio: ['ignore', 'pipe', 'pipe'] });

gears.stdout.on('data', d => console.log(`[glxgears stdout] ${d}`));
gears.stderr.on('data', d => console.log(`[glxgears stderr] ${d}`));

await page.waitForTimeout(6000);

await page.screenshot({ path: '/home/dsv/.gemini/antigravity-cli/brain/282ab5af-8075-4725-8f72-ca6ae590f648/live_glxgears.png' });
console.log('✔ Captured live_glxgears.png');

gears.kill();
try {
  execSync('/mnt/c/WINDOWS/system32/wsl.exe -d rancher-desktop -e /usr/local/bin/nerdctl --address /run/k3s/containerd/containerd.sock exec xsvelte killall -9 glxgears 2>/dev/null || true < /dev/null');
} catch {}

await browser.close();
console.log('TEST COMPLETE! 🚀');

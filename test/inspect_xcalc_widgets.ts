// @ts-nocheck
import fs from 'fs';

globalThis.$state = (v) => v;
globalThis.$derived = (fn) => fn();
globalThis.$effect = (fn) => fn();

if (typeof document === 'undefined') {
  globalThis.document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 150,
          height: 100,
          getContext: () => ({
            beginPath: () => {},
            ellipse: () => {},
            stroke: () => {},
            fill: () => {},
            fillRect: () => {},
            strokeRect: () => {},
            clearRect: () => {},
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            fillText: () => {},
            measureText: (t) => ({ width: t.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }),
            drawImage: () => {},
            createImageData: () => ({ data: new Uint8Array(100) }),
            putImageData: () => {},
            save: () => {},
            restore: () => {},
          }),
        };
      }
      return {};
    },
  } as any;
}

async function run() {
  const { X11Server } = await import('../client/src/x11/server.svelte.ts');
  const { spawn } = await import('child_process');
  const net = await import('net');

  const srv = new X11Server();

  const xcalcDefaults = fs.readFileSync('/tmp/x11-apps/etc/X11/app-defaults/XCalc', 'utf-8');
  const rootWin = srv.windows.get(srv.rootWindowId)!;
  const enc = new TextEncoder();
  rootWin.properties.set(23, {
    type: 31,
    format: 8,
    data: enc.encode(xcalcDefaults)
  });

  const tcp = net.createServer((sock) => {
    const clientId = 1;
    srv.handleClientConnect(clientId);

    srv.sendToClient = (cid: number, data: Uint8Array) => {
      sock.write(data);
    };

    sock.on('data', (chunk) => {
      srv.handleClientData(clientId, new Uint8Array(chunk));
    });
  }).listen(6032, () => {
    const app = spawn('xcalc', [], {
      env: { ...process.env, DISPLAY: ':32', LD_LIBRARY_PATH: '/home/dsv/.local/lib:' + (process.env.LD_LIBRARY_PATH || '') },
      stdio: 'inherit'
    });

    setTimeout(() => {
      console.log('--- Windows in server ---');
      for (const [id, w] of srv.windows) {
        if (id === srv.rootWindowId) continue;
        const off = srv.getDrawableOffset(id);
        console.log(`Window 0x${id.toString(16)}: ${w.width}x${w.height} at off=(${off.x},${off.y}), mask=0x${w.eventMask.toString(16)}`);
      }
      app.kill();
      tcp.close();
      process.exit(0);
    }, 1500);
  });
}

run();

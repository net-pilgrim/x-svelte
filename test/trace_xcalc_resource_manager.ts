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
            fillRect: (x, y, w, h) => {},
            strokeRect: () => {},
            clearRect: () => {},
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            fillText: (t, x, y) => { console.log(`[Canvas] fillText "${t}" at ${x},${y}`); },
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

  // Populate RESOURCE_MANAGER on root window
  const xcalcDefaults = fs.readFileSync('/tmp/x11-apps/etc/X11/app-defaults/XCalc', 'utf-8');
  const rootWin = srv.windows.get(srv.rootWindowId)!;
  const enc = new TextEncoder();
  rootWin.properties.set(23, { // 23 = XA_RESOURCE_MANAGER
    type: 31, // 31 = XA_STRING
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
  }).listen(6030, () => {
    console.log('Listening on 6030. Spawning xcalc with NO XFILESEARCHPATH...');
    const env = { ...process.env, DISPLAY: ':30', LD_LIBRARY_PATH: '/home/dsv/.local/lib:' + (process.env.LD_LIBRARY_PATH || '') };
    delete env.XFILESEARCHPATH;
    delete env.XUSERFILESEARCHPATH;
    delete env.XAPPLRESDIR;

    const app = spawn('xcalc', [], {
      env,
      stdio: 'inherit'
    });

    setTimeout(() => {
      console.log('--- Windows in server ---');
      for (const [id, w] of srv.windows) {
        if (id === srv.rootWindowId) continue;
        if (w.isTopLevel) {
          console.log(`Top Window 0x${id.toString(16)}: title="${w.title}" x=${w.x}, y=${w.y}, ${w.width}x${w.height}`);
        }
      }

      app.kill();
      tcp.close();
      process.exit(0);
    }, 2000);
  });
}

run();

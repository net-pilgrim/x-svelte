// @ts-nocheck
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
            fillRect: (x, y, w, h) => { /* console.log(`[Canvas] fillRect: ${x},${y} ${w}x${h}`); */ },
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

  const tcp = net.createServer((sock) => {
    const clientId = 1;
    srv.handleClientConnect(clientId);

    srv.sendToClient = (cid: number, data: Uint8Array) => {
      sock.write(data);
    };

    sock.on('data', (chunk) => {
      srv.handleClientData(clientId, new Uint8Array(chunk));
    });
  }).listen(6028, () => {
    console.log('Listening on 6028. Spawning xcalc...');
    const app = spawn('xcalc', [], {
      env: {
        ...process.env,
        DISPLAY: ':28',
        LD_LIBRARY_PATH: '/home/dsv/.local/lib:' + (process.env.LD_LIBRARY_PATH || '')
      },
      stdio: 'inherit'
    });

    setTimeout(() => {
      console.log('--- Windows in server ---');
      let topWin = null;
      for (const [id, w] of srv.windows) {
        if (id === srv.rootWindowId) continue;
        console.log(`Window 0x${id.toString(16)}: title="${w.title}" x=${w.x}, y=${w.y}, ${w.width}x${w.height}, mapped=${w.mapped}, parent=0x${w.parentId.toString(16)}`);
        if (w.isTopLevel) topWin = w;
      }
      
      console.log('--- Server Logs ---');
      for (const l of srv.logEntries) {
        if (l.type === 'warn' || l.type === 'error' || l.msg.includes('Unhandled')) {
          console.log(`[${l.type}] ${l.msg}`);
        }
      }

      app.kill();
      tcp.close();
      process.exit(0);
    }, 2000);
  });
}

run();

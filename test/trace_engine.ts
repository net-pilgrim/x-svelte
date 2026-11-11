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
            ellipse: (cx, cy, rx, ry) => { console.log(`[Canvas] ellipse at cx=${cx}, cy=${cy}, rx=${rx}, ry=${ry}`); },
            stroke: () => { console.log('[Canvas] stroke'); },
            fill: () => { console.log('[Canvas] fill'); },
            fillRect: (x, y, w, h) => { console.log(`[Canvas] fillRect: ${x},${y} ${w}x${h}`); },
            strokeRect: () => {},
            clearRect: () => {},
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            fillText: () => {},
            measureText: () => ({ width: 10 }),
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
  }).listen(6026, () => {
    console.log('Listening on 6026. Spawning xeyes...');
    const app = spawn('xeyes', [], {
      env: { ...process.env, DISPLAY: ':26', LD_LIBRARY_PATH: '/home/dsv/.local/lib:' + (process.env.LD_LIBRARY_PATH || '') },
      stdio: 'inherit'
    });

    setTimeout(() => {
      console.log('--- Logs ---');
      for (const l of srv.logEntries) {
        console.log(`[${l.type}] ${l.msg}`);
      }
      app.kill();
      tcp.close();
      process.exit(0);
    }, 2000);
  });
}

run();

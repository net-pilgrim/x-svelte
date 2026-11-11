// @ts-nocheck
import fs from 'fs';

globalThis.$state = (v) => v;
globalThis.$derived = (fn) => fn();
globalThis.$effect = (fn) => fn();

const ops: string[] = [];

if (typeof document === 'undefined') {
  globalThis.document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 150,
          height: 100,
          style: {},
          getContext: () => ({
            fillStyle: '#000',
            strokeStyle: '#000',
            beginPath: () => {},
            ellipse: () => {},
            stroke: () => {},
            fill: () => {},
            fillRect: (x, y, w, h) => {
              ops.push(`[Canvas] fillRect: ${x},${y} ${w}x${h} fillStyle=${this?.fillStyle}`);
              console.log(`[Canvas] fillRect: ${x},${y} ${w}x${h}`);
            },
            strokeRect: (x, y, w, h) => {
              ops.push(`[Canvas] strokeRect: ${x},${y} ${w}x${h}`);
            },
            clearRect: (x, y, w, h) => {
              ops.push(`[Canvas] clearRect: ${x},${y} ${w}x${h}`);
              console.log(`[Canvas] clearRect: ${x},${y} ${w}x${h}`);
            },
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            fillText: (t, x, y) => {
              ops.push(`[Canvas] fillText "${t}" at ${x},${y}`);
              console.log(`[Canvas] fillText "${t}" at ${x},${y}`);
            },
            measureText: (t) => ({ width: t.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }),
            drawImage: (img, ...args) => {
              ops.push(`[Canvas] drawImage args=${args.join(',')}`);
              console.log(`[Canvas] drawImage args=${args.join(',')}`);
            },
            createImageData: () => ({ data: new Uint8Array(100) }),
            putImageData: (id, x, y) => {
              ops.push(`[Canvas] putImageData at ${x},${y}`);
            },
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
  }).listen(6033, () => {
    console.log('Listening on 6033. Spawning xcalc...');
    const env = { ...process.env, DISPLAY: ':33', LD_LIBRARY_PATH: '/home/dsv/.local/lib:' + (process.env.LD_LIBRARY_PATH || '') };

    const app = spawn('xcalc', [], {
      env,
      stdio: 'inherit'
    });

    setTimeout(() => {
      console.log('--- Windows in server ---');
      let topWin = null;
      for (const [id, w] of srv.windows) {
        if (id === srv.rootWindowId) continue;
        if (w.isTopLevel) topWin = w;
      }

      topWin.canvas.getBoundingClientRect = () => ({
        left: topWin.x,
        top: topWin.y,
        width: topWin.width,
        height: topWin.height,
      });

      console.log("=== Click button 7 ===");
      // Button 7 is at (48, 272) inside top window
      srv.handleButtonEvent(topWin.id, {
        clientX: topWin.x + 64,
        clientY: topWin.y + 280,
        buttons: 1,
        button: 0,
      }, true);

      setTimeout(() => {
        srv.handleButtonEvent(topWin.id, {
          clientX: topWin.x + 64,
          clientY: topWin.y + 280,
          buttons: 0,
          button: 0,
        }, false);

        setTimeout(() => {
          console.log("=== Click completed, checking server logs ===");
          for (const l of srv.logEntries.slice(-40)) {
            console.log(`[${l.type}] ${l.msg}`);
          }
          app.kill();
          tcp.close();
          process.exit(0);
        }, 800);
      }, 200);
    }, 1500);
  });
}

run();

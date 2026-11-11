// @ts-nocheck
import fs from 'fs';

globalThis.$state = (v) => v;
globalThis.$derived = (fn) => fn();
globalThis.$effect = (fn) => fn();

const drawnTexts: { text: string; x: number; y: number }[] = [];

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
            fillRect: () => {},
            strokeRect: () => {},
            clearRect: () => {},
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            fillText: (t, x, y) => {
              drawnTexts.push({ text: t, x, y });
              console.log(`[Canvas] fillText "${t}" at ${x},${y}`);
            },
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
  }).listen(6035, () => {
    console.log('Listening on 6035. Spawning xcalc...');
    const env = { ...process.env, DISPLAY: ':35', LD_LIBRARY_PATH: '/home/dsv/.local/lib:' + (process.env.LD_LIBRARY_PATH || '') };

    const app = spawn('xcalc', [], {
      env,
      stdio: 'inherit'
    });

    setTimeout(() => {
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

      function click(relX: number, relY: number, cb: () => void) {
        srv.handleButtonEvent(topWin.id, {
          clientX: topWin.x + relX,
          clientY: topWin.y + relY,
          buttons: 1,
          button: 0,
        }, true);
        setTimeout(() => {
          srv.handleButtonEvent(topWin.id, {
            clientX: topWin.x + relX,
            clientY: topWin.y + relY,
            buttons: 0,
            button: 0,
          }, false);
          setTimeout(cb, 200);
        }, 100);
      }

      // Button 1 is at off=(48,332) -> center (68, 345)
      // Button + is at off=(180,332) -> center (200, 345)
      // Button 2 is at off=(92,332) -> center (112, 345)
      // Button = is at off=(180,362) -> center (200, 375)

      console.log("--> Clicking 1");
      click(68, 345, () => {
        console.log("--> Clicking +");
        click(200, 345, () => {
          console.log("--> Clicking 2");
          click(112, 345, () => {
            console.log("--> Clicking =");
            click(200, 375, () => {
              setTimeout(() => {
                console.log("All clicks completed! Filtered LCD texts (x around 202, y around 19):");
                const lcdValues = drawnTexts.filter(d => Math.abs(d.y - 19) < 5);
                console.log(lcdValues);
                app.kill();
                tcp.close();
                process.exit(0);
              }, 500);
            });
          });
        });
      });
    }, 1500);
  });
}

run();

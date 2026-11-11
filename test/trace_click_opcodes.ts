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
          style: {},
          getContext: () => ({
            fillStyle: '#000',
            strokeStyle: '#000',
            beginPath: () => {},
            ellipse: () => {},
            stroke: () => {},
            fill: () => {},
            fillRect: (x, y, w, h) => {
              console.log(`[Canvas] fillRect: ${x},${y} ${w}x${h}`);
            },
            strokeRect: (x, y, w, h) => {},
            clearRect: (x, y, w, h) => {},
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            fillText: (t, x, y) => {
              console.log(`[Canvas] fillText "${t}" at ${x},${y}`);
            },
            measureText: (t) => ({ width: t.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }),
            drawImage: (img, ...args) => {},
            createImageData: () => ({ data: new Uint8Array(100) }),
            putImageData: (id, x, y) => {},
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
  const { OPCODES } = await import('../client/src/x11/protocol.ts');
  const { spawn } = await import('child_process');
  const net = await import('net');

  const opcodeNames = {};
  for (const [k, v] of Object.entries(OPCODES)) {
    opcodeNames[v] = k;
  }

  const srv = new X11Server();
  let loggingActive = false;

  const origDispatch = srv.dispatchRequest.bind(srv);
  srv.dispatchRequest = function(client, opcode, dataByte, reqLen, payload) {
    if (loggingActive) {
      console.log(`[OPCODE] ${opcodeNames[opcode] || opcode} (len=${reqLen}, dataByte=${dataByte})`);
    }
    return origDispatch(client, opcode, dataByte, reqLen, payload);
  };

  const tcp = net.createServer((sock) => {
    const clientId = 1;
    srv.handleClientConnect(clientId);

    srv.sendToClient = (cid: number, data: Uint8Array) => {
      sock.write(data);
    };

    sock.on('data', (chunk) => {
      srv.handleClientData(clientId, new Uint8Array(chunk));
    });
  }).listen(6034, () => {
    console.log('Listening on 6034. Spawning xcalc...');
    const env = { ...process.env, DISPLAY: ':34', LD_LIBRARY_PATH: '/home/dsv/.local/lib:' + (process.env.LD_LIBRARY_PATH || '') };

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

      console.log("=== STARTING OP LOGGING FOR CLICK ===");
      loggingActive = true;

      // Click button 7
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
          loggingActive = false;
          console.log("=== END OP LOGGING ===");
          app.kill();
          tcp.close();
          process.exit(0);
        }, 800);
      }, 200);
    }, 1500);
  });
}

run();

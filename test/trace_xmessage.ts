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
            fillRect: (x, y, w, h) => { console.log(`[Canvas] fillRect: ${x},${y} ${w}x${h}`); },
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
  }).listen(6027, () => {
    console.log('Listening on 6027. Spawning xmessage...');
    const app = spawn('xmessage', ['-center', 'Test Message!'], {
      env: { ...process.env, DISPLAY: ':27', LD_LIBRARY_PATH: '/home/dsv/.local/lib:' + (process.env.LD_LIBRARY_PATH || '') },
      stdio: 'inherit'
    });

    setTimeout(() => {
      console.log('--- Windows in server ---');
      let topWin = null;
      let okayWin = null;
      for (const [id, w] of srv.windows) {
        const off = srv.getDrawableOffset(id);
        console.log(`Window 0x${id.toString(16)}: x=${w.x}, y=${w.y}, off=(${off.x},${off.y}), ${w.width}x${w.height}, mapped=${w.mapped}, parent=0x${w.parentId.toString(16)}, eventMask=0x${w.eventMask.toString(16)}`);
        if (w.isTopLevel) topWin = w;
        if (w.width === 40 && w.height === 17) okayWin = w;
      }
      
      if (topWin && okayWin) {
        console.log("Simulating click on OK button...");
        const off = srv.getDrawableOffset(okayWin.id);
        const clickEvent = {
          clientX: topWin.x + off.x + 10,
          clientY: topWin.y + off.y + 5,
          buttons: 1,
          button: 0,
        };
        topWin.canvas.getBoundingClientRect = () => ({
          left: topWin.x,
          top: topWin.y,
          width: topWin.width,
          height: topWin.height,
        });
        console.log("Dispatching ButtonPress...");
        srv.handleButtonEvent(topWin.id, clickEvent, true);
        console.log("Dispatching ButtonRelease...");
        clickEvent.buttons = 0;
        srv.handleButtonEvent(topWin.id, clickEvent, false);
      }

      setTimeout(() => {
        console.log("xmessage exited? exitCode =", app.exitCode);
        console.log('--- Logs ---');
        for (const l of srv.logEntries) {
          console.log(`[${l.type}] ${l.msg}`);
        }
        app.kill();
        tcp.close();
        process.exit(0);
      }, 500);
    }, 1500);
  });
}

run();

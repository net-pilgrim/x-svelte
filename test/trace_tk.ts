// @ts-nocheck
globalThis.$state = (v) => v;
globalThis.$derived = (fn) => fn();
globalThis.$effect = (fn) => fn();

if (typeof document === 'undefined') {
  globalThis.document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 440,
          height: 360,
          style: {},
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
            measureText: (t) => ({ width: t.length * 8, actualBoundingBoxAscent: 11, actualBoundingBoxDescent: 2 }),
            drawImage: () => {},
            createImageData: () => ({ data: new Uint8Array(100) }),
            putImageData: () => {},
            save: () => {},
            restore: () => {},
          }),
        };
      }
      return { style: {} };
    },
  } as any;
}

async function run() {
  const { X11Server } = await import('../client/src/x11/server.svelte.ts');
  const { spawn } = await import('child_process');
  const net = await import('net');

  const srv = new X11Server();
  const PORT = 6033;
  const DISPLAY = ':33';

  const tcp = net.createServer((sock) => {
    const clientId = 1;
    srv.handleClientConnect(clientId);

    const origHandle = srv.handleClientData.bind(srv);
    srv.handleClientData = (cid, data) => {
      const opcode = data[0];
      const { BinaryReader } = require('../client/src/x11/buffer.ts');
      const r = new BinaryReader(data, 4, true);
      const did = data.length >= 8 ? r.readCard32() : 0;
      console.log(`[TK OPCODE ${opcode}] did=0x${did.toString(16)} len=${data.length}`);
      return origHandle(cid, data);
    };

    srv.sendToClient = (cid: number, data: Uint8Array) => {
      sock.write(data);
    };

    sock.on('data', (chunk) => {
      srv.handleClientData(clientId, new Uint8Array(chunk));
    });

    sock.on('error', (err) => {
      console.log('Client sock error:', err.message);
    });
  }).listen(PORT, () => {
    console.log(`Listening on ${PORT} (DISPLAY=${DISPLAY}). Spawning wish...`);

    const env = {
      ...process.env,
      DISPLAY,
      PATH: `/home/dsv/.local/bin:${process.env.PATH}`,
      LD_LIBRARY_PATH: `/home/dsv/.local/lib:/home/dsv/.local/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH}`,
      TCL_LIBRARY: '/home/dsv/.local/usr/share/tcltk/tcl8.6',
      TK_LIBRARY: '/home/dsv/.local/usr/share/tcltk/tk8.6',
    };

    const app = spawn('wish', ['/home/dsv/work/x-svelte/scripts/tk_demo.tcl'], {
      env,
      stdio: ['ignore', 'inherit', 'inherit'],
    });

    app.on('exit', (code, sig) => {
      console.log(`wish exited with code=${code}, signal=${sig}`);
    });

    setTimeout(() => {
      console.log('\n--- MOVING WINDOW 0x200051 to 150, 150 ---');
    srv.addLog = (msg, type) => {
      console.log(`[${type}] ${msg}`);
    };
      srv.moveWindow(0x200051, 150, 150);

      setTimeout(() => {
        console.log('\n================== Windows in Server ==================');
        for (const [wid, win] of srv.windows.entries()) {
          if (wid === srv.rootWindowId) continue;
          console.log(`Window 0x${wid.toString(16)}: eventMask=0x${win.eventMask.toString(16)} clientEventMasks=[${Array.from(win.clientEventMasks.entries()).map(([k,v])=>k+':0x'+v.toString(16)).join(',')}] title="${win.title}" parent=0x${win.parentId.toString(16)} mapped=${win.mapped}`);
        }
        
        console.log('\n--- SIMULATING POINTER MOVE AND CLICK ON BUTTON ---');
        const btn = srv.windows.get(0x200061);
        if (btn) {
          const btnOrigin = srv.getWindowRootOrigin(btn);
          console.log(`Button 0x200061 root origin: x=${btnOrigin.x}, y=${btnOrigin.y}`);
          
          srv.handlePointerMotion(0x200051, {
            clientX: btnOrigin.x + 10,
            clientY: btnOrigin.y + 10,
            buttons: 0,
          } as any);

          srv.handleButtonEvent(0x200051, {
            clientX: btnOrigin.x + 10,
            clientY: btnOrigin.y + 10,
            button: 0,
            buttons: 1,
          } as any, true);

          srv.handleButtonEvent(0x200051, {
            clientX: btnOrigin.x + 10,
            clientY: btnOrigin.y + 10,
            button: 0,
            buttons: 0,
          } as any, false);
        }

        setTimeout(() => {
          app.kill();
          tcp.close();
          process.exit(0);
        }, 1000);
      }, 1000);
    }, 2500);
  });
}

run().catch(console.error);

// @ts-nocheck
globalThis.$state = (v) => v;
globalThis.$derived = (fn) => fn();
globalThis.$effect = (fn) => fn();

if (typeof document === 'undefined') {
  globalThis.document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        let w = 150, h = 150;
        return {
          get width() { return w; },
          set width(v) { w = v; console.log(`[CANVAS RESIZE] width -> ${v}`); },
          get height() { return h; },
          set height(v) { h = v; console.log(`[CANVAS RESIZE] height -> ${v}`); },
          style: {},
          getContext: () => ({
            beginPath: () => {},
            ellipse: () => {},
            stroke: () => {},
            fill: () => {},
            fillRect: (x, y, width, height) => { console.log(`[CANVAS fillRect] ${x},${y} ${width}x${height}`); },
            strokeRect: (x, y, width, height) => { console.log(`[CANVAS strokeRect] ${x},${y} ${width}x${height}`); },
            clearRect: (x, y, width, height) => { console.log(`[CANVAS clearRect] ${x},${y} ${width}x${height}`); },
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            fillText: () => {},
            measureText: () => ({ width: 10, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }),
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
  const { BinaryReader } = await import('../client/src/x11/buffer.ts');
  const { spawn } = await import('child_process');
  const net = await import('net');

  const srv = new X11Server();
  const PORT = 6034;
  const DISPLAY = ':34';

  const tcp = net.createServer((sock) => {
    const clientId = 1;
    srv.handleClientConnect(clientId);
    srv.sendToClient = (cid, data) => sock.write(data);
    sock.on('data', (chunk) => srv.handleClientData(clientId, new Uint8Array(chunk)));
  }).listen(PORT, () => {
    const app = spawn('xclock', ['-update', '1'], {
      env: { ...process.env, DISPLAY },
      stdio: 'inherit'
    });

    const origHandle = srv.handleClientData.bind(srv);
    srv.handleClientData = (cid, data) => {
      const opcode = data[0];
      if (opcode === 55 || opcode === 56) {
        // CreateGC or ChangeGC
        const r = new BinaryReader(data, 4, true);
        const gcid = r.readCard32();
        const mask = r.readCard32();
        console.log(`[GC MOD] opcode=${opcode} gcid=0x${gcid.toString(16)} mask=0x${mask.toString(16)}`);
      }
      return origHandle(cid, data);
    };

    setTimeout(() => {
      console.log('\n--- GRAPHICS CONTEXTS ---');
      for (const [gcid, gc] of srv.graphicsContexts.entries()) {
        console.log(`GC 0x${gcid.toString(16)}: func=${gc.function} fg=0x${(gc.foreground||0).toString(16)} bg=0x${(gc.background||0).toString(16)}`);
      }
      console.log('\n--- XCLOCK WINDOWS ---');
      for (const [wid, win] of srv.windows.entries()) {
        if (wid === srv.rootWindowId) continue;
        console.log(`Window 0x${wid.toString(16)}: bgPixel=0x${(win.backgroundPixel||0).toString(16)} mask=0x${win.eventMask.toString(16)} parent=0x${win.parentId.toString(16)} top=${win.isTopLevel}`);
      }
      console.log('\n--- RESIZING XCLOCK TO 300x300 ---');
      // find top level window
      let topWid = 0;
      for (const [wid, win] of srv.windows.entries()) {
        if (win.isTopLevel && win.mapped) topWid = wid;
      }
      console.log(`Top level window: 0x${topWid.toString(16)}`);
      srv.resizeWindow(topWid, 300, 300);

      const win = srv.windows.get(topWid)!;
      const child = srv.windows.get(win.children[0])!;

      setTimeout(async () => {
        console.log('\n--- SENDING POST-RECONFIGURE EXPOSE TO CHILD 0x' + child.id.toString(16) + ' ---');
        const client = srv.clients.get(child.clientId)!;
        const { serializeExpose } = await import('../client/src/x11/protocol.ts');
        srv.sendToClient(client.id, serializeExpose(client.sequenceNumber, child.id, 0, 0, child.width, child.height));
      }, 500);

      setTimeout(() => {
        app.kill();
        tcp.close();
        process.exit(0);
      }, 3000);
    }, 2000);
  });
}

run().catch(console.error);

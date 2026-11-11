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

  const tcp = net.createServer((sock) => {
    const clientId = 1;
    srv.handleClientConnect(clientId);

    srv.sendToClient = (cid: number, data: Uint8Array) => {
      sock.write(data);
    };

    sock.on('data', (chunk) => {
      srv.handleClientData(clientId, new Uint8Array(chunk));
    });
  }).listen(6036, () => {
    console.log('Listening on 6036. Spawning xcalc to test SVG nodes...');
    const env = { ...process.env, DISPLAY: ':36', LD_LIBRARY_PATH: '/home/dsv/.local/lib:' + (process.env.LD_LIBRARY_PATH || '') };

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

      if (!topWin) {
        console.error('No top window found!');
        process.exit(1);
      }

      console.log(`Top window 0x${topWin.id.toString(16)} title="${topWin.title}"`);
      console.log(`Total SVG nodes generated: ${topWin.svgNodes.length}`);
      
      const nodeTypes = {};
      for (const n of topWin.svgNodes) {
        nodeTypes[n.type] = (nodeTypes[n.type] || 0) + 1;
      }
      console.log('SVG node type breakdown:', nodeTypes);

      const textNodes = topWin.svgNodes.filter(n => n.type === 'text');
      console.log(`Text nodes sample (first 10 of ${textNodes.length}):`, textNodes.slice(0, 10).map(t => t.text));

      app.kill();
      tcp.close();
      process.exit(0);
    }, 2000);
  });
}

run();

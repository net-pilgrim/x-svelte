// @ts-nocheck
globalThis.$state = (v) => v;
globalThis.$derived = (fn) => fn();
globalThis.$effect = (fn) => fn();

if (typeof document === 'undefined') {
  globalThis.document = {
    createElement: (tag: string) => ({
      width: 100,
      height: 100,
      style: {},
      getContext: () => ({
        beginPath: () => {},
        fillRect: () => {},
        clearRect: () => {},
        moveTo: () => {},
        lineTo: () => {},
        closePath: () => {},
        stroke: () => {},
        fill: () => {},
        save: () => {},
        restore: () => {},
        drawImage: () => {},
        createImageData: () => ({ data: new Uint8Array(400) }),
        putImageData: () => {},
        getImageData: () => ({ data: new Uint8Array(400) }),
      }),
    }),
  } as any;
}

async function run() {
  const { X11Server } = await import('../client/src/x11/server.svelte.ts');
  const { spawn } = await import('child_process');
  const net = await import('net');

  const srv = new X11Server();
  const PORT = 6044;
  const DISPLAY = ':44';

  const tcp = net.createServer((sock) => {
    const clientId = 1;
    srv.handleClientConnect(clientId);

    sock.on('data', (buf) => {
      srv.handleClientData(clientId, new Uint8Array(buf.buffer, buf.byteOffset, buf.length));
    });

    sock.on('close', () => {
      srv.handleClientDisconnected(clientId);
    });

    srv.sendToClient = (id, data) => {
      sock.write(Buffer.from(data));
    };
  });

  tcp.listen(PORT, '127.0.0.1', () => {
    console.log(`Listening on ${PORT} (${DISPLAY}). Spawning oneko...`);
    const proc = spawn('oneko', ['-debug', '-display', DISPLAY], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    proc.stdout.on('data', (d) => console.log(`[oneko stdout] ${d.toString()}`));
    proc.stderr.on('data', (d) => console.log(`[oneko stderr] ${d.toString()}`));

    setTimeout(() => {
      console.log('Windows in server:', Array.from(srv.windows.values()).map(w => ({
        id: '0x' + w.id.toString(16),
        title: w.title,
        overrideRedirect: w.overrideRedirect,
        shaped: w.shaped,
        x: w.x,
        y: w.y,
        w: w.width,
        h: w.height
      })));
      proc.kill();
      tcp.close();
      process.exit(0);
    }, 2000);
  });
}

run();

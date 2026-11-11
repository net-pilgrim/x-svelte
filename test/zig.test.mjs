import { spawn } from 'child_process';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const bridgeBin = path.join(rootDir, 'server/zig/zig-out/bin/x11-bridge-zig');

console.log('Testing Zig Bridge...');

const bridge = spawn(bridgeBin, [], { stdio: 'inherit' });

await new Promise((r) => setTimeout(r, 600));

try {
  const ws = new WebSocket('ws://127.0.0.1:6080/ws');
  ws.binaryType = 'arraybuffer';

  let setupSent = false;

  await new Promise((resolve, reject) => {
    ws.onopen = () => {
      console.log('✔ WebSocket connected to Zig bridge');
      resolve();
    };
    ws.onerror = (e) => reject(e);
    setTimeout(() => reject(new Error('WS timeout')), 3000);
  });

  const x11Tcp = net.connect({ port: 6010, host: '127.0.0.1' });

  ws.onmessage = async (event) => {
    let raw;
    if (event.data instanceof ArrayBuffer) {
      raw = new Uint8Array(event.data);
    } else if (event.data instanceof Blob) {
      raw = new Uint8Array(await event.data.arrayBuffer());
    } else {
      return;
    }

    const msgType = raw[0];
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const clientId = view.getUint32(1, false);

    console.log(`[Zig Test WS Received] MsgType=${msgType}, ClientId=${clientId}, Len=${raw.length}`);

    if (msgType === 1) {
      console.log(`✔ Zig: Received MSG_CLIENT_CONNECT for client #${clientId}`);
    } else if (msgType === 2) {
      const x11Payload = raw.subarray(5);
      console.log(`✔ Zig: Received MSG_CLIENT_DATA from client #${clientId} (${x11Payload.length} bytes)`);

      if (!setupSent && x11Payload.length >= 12) {
        // Send reply
        const reply = new Uint8Array(5 + 32);
        reply[0] = 2; // MSG_DATA
        const rv = new DataView(reply.buffer);
        rv.setUint32(1, clientId, false);
        reply[5] = 1; // Success
        setupSent = true;
        ws.send(reply);
        console.log('✔ Zig: Sent Setup Reply to client #' + clientId);
      }
    }
  };

  await new Promise((resolve, reject) => {
    x11Tcp.on('connect', () => {
      console.log('✔ TCP Client connected to Zig bridge on :6010');
      const setupReq = new Uint8Array([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      x11Tcp.write(setupReq);
      console.log('✔ Sent 12-byte Setup Request');
    });

    x11Tcp.on('data', (data) => {
      console.log(`✔ TCP Client received ${data.length} bytes from Zig server!`);
      if (data[0] === 1) {
        console.log('🎉 SUCCESS: Zig bridge communicated end-to-end!');
        resolve();
      }
    });

    x11Tcp.on('error', reject);
    setTimeout(() => reject(new Error('Zig TCP handshake timeout')), 4000);
  });

  x11Tcp.end();
  ws.close();
  console.log('ZIG BRIDGE VERIFIED 100%! 🚀');
} finally {
  bridge.kill('SIGKILL');
}

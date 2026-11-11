import { spawn } from 'child_process';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const bridgeBin = path.join(rootDir, 'server/go/x11-bridge');
const staticDir = path.join(rootDir, 'client/dist');

console.log('Testing X11 Wire Protocol & Bridge...');

// Start Go bridge on display 15, WS port 6085
const bridge = spawn(bridgeBin, [
  '-ws-port', '6085',
  '-display', '15',
  '-static', staticDir,
], { stdio: 'inherit' });

await new Promise((r) => setTimeout(r, 600));

try {
  const ws = new WebSocket('ws://127.0.0.1:6085/ws');
  ws.binaryType = 'arraybuffer';

  let setupSent = false;

  await new Promise((resolve, reject) => {
    ws.onopen = () => {
      console.log('✔ WebSocket connected to bridge');
      resolve();
    };
    ws.onerror = (e) => reject(e);
    setTimeout(() => reject(new Error('WS timeout')), 3000);
  });

  const x11Tcp = net.connect({ port: 6015, host: '127.0.0.1' });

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

    console.log(`[Test WS Received] MsgType=${msgType}, ClientId=${clientId}, Len=${raw.length}`);

    if (msgType === 1) {
      console.log(`✔ Received MSG_CLIENT_CONNECT for client #${clientId}`);
    } else if (msgType === 2) {
      const x11Payload = raw.subarray(5);
      console.log(`✔ Received MSG_CLIENT_DATA from client #${clientId} (${x11Payload.length} bytes)`);

      // If this is the setup handshake
      if (!setupSent && x11Payload.length >= 12) {
        console.log('Parsing X11 Setup Request: ByteOrder = 0x' + x11Payload[0].toString(16));

        // Send a valid Success setup reply
        const vendor = 'X-Svelte Test';
        const vLen = vendor.length;
        const vPad = (4 - (vLen % 4)) % 4;
        const bodyLen = 32 + (vLen + vPad) + 16 + (40 + 8 + 24);
        const replyLen = 8 + bodyLen;
        const reply = new Uint8Array(5 + replyLen);
        reply[0] = 2; // MSG_DATA
        const rv = new DataView(reply.buffer);
        rv.setUint32(1, clientId, false);

        // Header
        const off = 5;
        reply[off] = 1; // Success
        reply[off + 1] = 0;
        rv.setUint16(off + 2, 11, true); // Major
        rv.setUint16(off + 4, 0, true); // Minor
        rv.setUint16(off + 6, bodyLen / 4, true); // Additional length

        // Fixed fields
        rv.setUint32(off + 8, 11000000, true); // Release
        rv.setUint32(off + 12, clientId << 21, true); // Base
        rv.setUint32(off + 16, 0x001fffff, true); // Mask
        rv.setUint32(off + 20, 256, true);
        rv.setUint16(off + 24, vLen, true);
        rv.setUint16(off + 26, 65535, true);
        reply[off + 28] = 1; // Screens
        reply[off + 29] = 2; // Formats
        reply[off + 30] = 0; // LSBFirst
        reply[off + 31] = 0;
        reply[off + 32] = 32;
        reply[off + 33] = 32;
        reply[off + 34] = 8;
        reply[off + 35] = 255;

        // Vendor
        let cur = off + 40;
        for (let i = 0; i < vLen; i++) reply[cur + i] = vendor.charCodeAt(i);
        cur += vLen + vPad;

        // Format 1 (1-bit)
        reply[cur] = 1; reply[cur + 1] = 1; reply[cur + 2] = 32;
        cur += 8;

        // Format 2 (24-bit)
        reply[cur] = 24; reply[cur + 1] = 32; reply[cur + 2] = 32;
        cur += 8;

        // Screen
        rv.setUint32(cur, 1, true); // Root window
        rv.setUint32(cur + 4, 2, true); // Default colormap
        rv.setUint32(cur + 8, 0xffffff, true); // White
        rv.setUint32(cur + 12, 0, true); // Black
        rv.setUint16(cur + 20, 1920, true); // W
        rv.setUint16(cur + 22, 1080, true); // H
        rv.setUint32(cur + 32, 0x20, true); // Root visual
        reply[cur + 36] = 2; // Backing store
        reply[cur + 37] = 1; // Save unders
        reply[cur + 38] = 24; // Depth
        reply[cur + 39] = 1; // Num depths
        cur += 40;

        // Depth 24
        reply[cur] = 24;
        rv.setUint16(cur + 2, 1, true); // 1 visual
        cur += 8;

        // Visual
        rv.setUint32(cur, 0x20, true);
        reply[cur + 4] = 4; // TrueColor
        reply[cur + 5] = 8;
        rv.setUint16(cur + 6, 256, true);
        rv.setUint32(cur + 8, 0x00ff0000, true);
        rv.setUint32(cur + 12, 0x0000ff00, true);
        rv.setUint32(cur + 16, 0x000000ff, true);

        setupSent = true;
        ws.send(reply);
        console.log('✔ Sent Setup Reply to client #' + clientId);
      }
    }
  };

  await new Promise((resolve, reject) => {
    x11Tcp.on('connect', () => {
      console.log('✔ TCP Client connected to 127.0.0.1:6015');

      const setupReq = new Uint8Array([
        0x6c, 0x00, // 'l', unused
        0x0b, 0x00, // Major 11
        0x00, 0x00, // Minor 0
        0x00, 0x00, // Auth proto name len 0
        0x00, 0x00, // Auth proto data len 0
        0x00, 0x00, // Unused
      ]);
      x11Tcp.write(setupReq);
      console.log('✔ Sent 12-byte X11 Setup Request from TCP client');
    });

    x11Tcp.on('data', (data) => {
      console.log(`✔ TCP Client received ${data.length} bytes from server!`);
      if (data[0] === 1) {
        console.log('🎉 SUCCESS: TCP Client received valid Setup Reply (Success = 1)!');
        resolve();
      }
    });

    x11Tcp.on('error', reject);
    setTimeout(() => reject(new Error('TCP handshake timeout')), 4000);
  });

  x11Tcp.end();
  ws.close();
  console.log('ALL TESTS PASSED SUCCESSFULLY! 🚀');
} finally {
  bridge.kill('SIGKILL');
}

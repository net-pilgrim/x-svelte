import { spawn } from 'child_process';
import net from 'net';

console.log('Tracing xmessage protocol stream...');

// Connect to bridge ws
const ws = new WebSocket('ws://localhost:6080/ws');
ws.binaryType = 'arraybuffer';

ws.onopen = () => console.log('WS Open');
ws.onmessage = async (e) => {
  const raw = new Uint8Array(e.data instanceof ArrayBuffer ? e.data : await e.data.arrayBuffer());
  const type = raw[0];
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const clientId = view.getUint32(1, false);

  if (type === 1) {
    console.log(`[Trace] Client #${clientId} CONNECTED`);
  } else if (type === 2) {
    const payload = raw.subarray(5);
    console.log(`[Trace] Client #${clientId} DATA: len=${payload.length}`);
  }
};

// Wayland wire protocol codec and /ws/wayland bridge framing constants.

export const WL_MSG = {
  CONNECT: 1,
  DATA: 2,
  DISCONNECT: 3,
  SHM_BLIT: 4,
  SCROLL_COPY: 5,
  KEYMAP: 6,
  SEND_KEYMAP: 7,
  ACK: 8,
  CLIPBOARD_READ: 9,
  CLIPBOARD_DATA: 10,
  CLIPBOARD_TEXT: 11,
  ZSTD: 9, // Note: ZSTD uses top-level Bridge MsgZstd=9 only when wrapped before dispatch
} as const;

// On /ws/wayland, Go's writeWSFrame wraps frames >= 128 bytes with byte[0] == 9 (MsgZstd).
// To avoid any ambiguity with WL_MSG.CLIPBOARD_READ (9, browser->bridge only),
// bridge->browser frames with byte[0] == 9 are ALWAYS zstd envelopes (bridge never emits 9).
export const WL_ZSTD_ENVELOPE = 9;

export const WL_CODEC = {
  RGBA: 0,
  JPEG: 1,
} as const;

export const WL_WIN_ID_BASE = 0x70000000;
export const WL_SERVER_OBJ_BASE = 0xff000000;

export const WL_GLOBALS: ReadonlyArray<{ name: number; iface: string; version: number }> = [
  { name: 1, iface: 'wl_compositor', version: 5 },
  { name: 2, iface: 'wl_shm', version: 1 },
  { name: 3, iface: 'wl_subcompositor', version: 1 },
  { name: 4, iface: 'wl_output', version: 4 },
  { name: 5, iface: 'wl_seat', version: 7 },
  { name: 6, iface: 'wl_data_device_manager', version: 3 },
  { name: 7, iface: 'xdg_wm_base', version: 5 },
  { name: 8, iface: 'zxdg_decoration_manager_v1', version: 1 },
  { name: 9, iface: 'wp_fractional_scale_manager_v1', version: 1 },
];

export const WL_SHM_FORMAT = {
  ARGB8888: 0,
  XRGB8888: 1,
} as const;

export const WL_SEAT_CAP = {
  POINTER: 1,
  KEYBOARD: 2,
} as const;

export const LINUX_BTN = {
  LEFT: 0x110,
  RIGHT: 0x111,
  MIDDLE: 0x112,
} as const;

export const XDG_TOPLEVEL_STATE = {
  MAXIMIZED: 1,
  FULLSCREEN: 2,
  RESIZING: 3,
  ACTIVATED: 4,
} as const;

export const ZXDG_DECORATION_MODE = {
  CLIENT_SIDE: 1,
  SERVER_SIDE: 2,
} as const;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function deriveWaylandWsUrl(x11WsUrl: string): string {
  try {
    const u = new URL(x11WsUrl);
    u.search = '?compress=zstd';
    if (u.pathname.endsWith('/ws')) {
      u.pathname = `${u.pathname}/wayland`;
    } else if (!u.pathname.endsWith('/ws/wayland')) {
      u.pathname = `${u.pathname.replace(/\/+$/, '')}/ws/wayland`;
    }
    return u.toString();
  } catch {
    const clean = x11WsUrl.split('?')[0].replace(/\/+$/, '');
    const path = clean.endsWith('/ws') ? `${clean}/wayland` : `${clean}/ws/wayland`;
    return `${path}?compress=zstd`;
  }
}

export function wlFixedFromNumber(v: number): number {
  return Math.round(v * 256) | 0;
}

export class WlReader {
  private dv: DataView;
  private pos: number;
  private end: number;

  constructor(private readonly buf: Uint8Array, offset = 0, length = buf.byteLength - offset) {
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.pos = offset;
    this.end = offset + length;
  }

  public remaining(): number {
    return this.end - this.pos;
  }

  public u32(): number {
    if (this.pos + 4 > this.end) return 0;
    const v = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  public i32(): number {
    if (this.pos + 4 > this.end) return 0;
    const v = this.dv.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  public str(): string {
    const len = this.u32();
    const padded = (len + 3) & ~3;
    if (len === 0 || this.pos + padded > this.end) {
      this.pos = Math.min(this.end, this.pos + padded);
      return '';
    }
    const raw = this.buf.subarray(this.pos, this.pos + len);
    this.pos += padded;
    const actualLen = raw[raw.length - 1] === 0 ? raw.length - 1 : raw.length;
    return textDecoder.decode(raw.subarray(0, actualLen));
  }
}

export class WlWriter {
  private chunks: Uint8Array[] = [];
  private totalLen = 0;

  public message(objId: number, opcode: number, writeArgs?: (w: WlMsgBuilder) => void): this {
    const b = new WlMsgBuilder();
    if (writeArgs) writeArgs(b);
    const body = b.finish();
    const total = 8 + body.byteLength;
    const pkt = new Uint8Array(total);
    const dv = new DataView(pkt.buffer);
    dv.setUint32(0, objId >>> 0, true);
    dv.setUint32(4, ((total & 0xffff) << 16) | (opcode & 0xffff), true);
    if (body.byteLength > 0) pkt.set(body, 8);
    this.chunks.push(pkt);
    this.totalLen += total;
    return this;
  }

  public toUint8Array(): Uint8Array {
    if (this.chunks.length === 1) return this.chunks[0];
    const out = new Uint8Array(this.totalLen);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    return out;
  }
}

export class WlMsgBuilder {
  private buf = new Uint8Array(64);
  private dv = new DataView(this.buf.buffer);
  private len = 0;

  private ensure(extra: number) {
    if (this.len + extra <= this.buf.byteLength) return;
    let cap = this.buf.byteLength * 2;
    while (cap < this.len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
    this.dv = new DataView(this.buf.buffer);
  }

  public u32(v: number): this {
    this.ensure(4);
    this.dv.setUint32(this.len, v >>> 0, true);
    this.len += 4;
    return this;
  }

  public i32(v: number): this {
    this.ensure(4);
    this.dv.setInt32(this.len, v | 0, true);
    this.len += 4;
    return this;
  }

  public fixed(v: number): this {
    return this.i32(wlFixedFromNumber(v));
  }

  public str(s: string): this {
    const enc = textEncoder.encode(s);
    const strLen = enc.byteLength + 1;
    const padded = (strLen + 3) & ~3;
    this.ensure(4 + padded);
    this.dv.setUint32(this.len, strLen, true);
    this.len += 4;
    this.buf.set(enc, this.len);
    this.buf.fill(0, this.len + enc.byteLength, this.len + padded);
    this.len += padded;
    return this;
  }

  public u32Array(values: number[]): this {
    const byteLen = values.length * 4;
    this.ensure(4 + byteLen);
    this.dv.setUint32(this.len, byteLen, true);
    this.len += 4;
    for (const v of values) {
      this.dv.setUint32(this.len, v >>> 0, true);
      this.len += 4;
    }
    return this;
  }

  public finish(): Uint8Array {
    return this.buf.subarray(0, this.len);
  }
}

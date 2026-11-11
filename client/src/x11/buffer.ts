export class BinaryReader {
  public offset: number;
  private view: DataView;
  private littleEndian: boolean;

  constructor(public buffer: Uint8Array, offset = 0, littleEndian = true) {
    this.offset = offset;
    this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    this.littleEndian = littleEndian;
  }

  public setLittleEndian(le: boolean) {
    this.littleEndian = le;
  }

  public readCard8(): number {
    const val = this.view.getUint8(this.offset);
    this.offset += 1;
    return val;
  }

  public readInt8(): number {
    const val = this.view.getInt8(this.offset);
    this.offset += 1;
    return val;
  }

  public readCard16(): number {
    const val = this.view.getUint16(this.offset, this.littleEndian);
    this.offset += 2;
    return val;
  }

  public readInt16(): number {
    const val = this.view.getInt16(this.offset, this.littleEndian);
    this.offset += 2;
    return val;
  }

  public readCard32(): number {
    const val = this.view.getUint32(this.offset, this.littleEndian);
    this.offset += 4;
    return val;
  }

  public readInt32(): number {
    const val = this.view.getInt32(this.offset, this.littleEndian);
    this.offset += 4;
    return val;
  }

  public readBytes(length: number): Uint8Array {
    const slice = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  public readString(length: number): string {
    const bytes = this.readBytes(length);
    let str = '';
    for (let i = 0; i < bytes.length; i++) {
      str += String.fromCharCode(bytes[i]);
    }
    return str;
  }

  public skip(bytes: number) {
    this.offset += bytes;
  }

  public skipPad(unpaddedLen: number) {
    const pad = (4 - (unpaddedLen % 4)) % 4;
    this.offset += pad;
  }

  public remaining(): number {
    return this.buffer.byteLength - this.offset;
  }
}

export class BinaryWriter {
  private chunks: Uint8Array[] = [];
  private currentBuffer: Uint8Array;
  private view: DataView;
  private offset: number = 0;
  private littleEndian: boolean;

  constructor(initialCapacity = 256, littleEndian = true) {
    this.currentBuffer = new Uint8Array(initialCapacity);
    this.view = new DataView(this.currentBuffer.buffer);
    this.littleEndian = littleEndian;
  }

  private ensure(bytes: number) {
    if (this.offset + bytes > this.currentBuffer.byteLength) {
      const newCapacity = Math.max(this.currentBuffer.byteLength * 2, this.offset + bytes + 64);
      const newBuf = new Uint8Array(newCapacity);
      newBuf.set(this.currentBuffer.subarray(0, this.offset));
      this.currentBuffer = newBuf;
      this.view = new DataView(this.currentBuffer.buffer);
    }
  }

  public writeCard8(val: number) {
    this.ensure(1);
    this.view.setUint8(this.offset, val & 0xff);
    this.offset += 1;
  }

  public writeInt8(val: number) {
    this.ensure(1);
    this.view.setInt8(this.offset, val);
    this.offset += 1;
  }

  public writeCard16(val: number) {
    this.ensure(2);
    this.view.setUint16(this.offset, val & 0xffff, this.littleEndian);
    this.offset += 2;
  }

  public writeInt16(val: number) {
    this.ensure(2);
    this.view.setInt16(this.offset, val, this.littleEndian);
    this.offset += 2;
  }

  public writeCard32(val: number) {
    this.ensure(4);
    this.view.setUint32(this.offset, val >>> 0, this.littleEndian);
    this.offset += 4;
  }

  public writeInt32(val: number) {
    this.ensure(4);
    this.view.setInt32(this.offset, val, this.littleEndian);
    this.offset += 4;
  }

  public writeBytes(bytes: Uint8Array | number[]) {
    this.ensure(bytes.length);
    this.currentBuffer.set(bytes, this.offset);
    this.offset += bytes.length;
  }

  public writeString(str: string) {
    this.ensure(str.length);
    for (let i = 0; i < str.length; i++) {
      this.currentBuffer[this.offset + i] = str.charCodeAt(i) & 0xff;
    }
    this.offset += str.length;
  }

  public writePad(unpaddedLen: number) {
    const pad = (4 - (unpaddedLen % 4)) % 4;
    for (let i = 0; i < pad; i++) {
      this.writeCard8(0);
    }
  }

  public padTo4() {
    this.writePad(this.offset);
  }

  public toUint8Array(): Uint8Array {
    return this.currentBuffer.slice(0, this.offset);
  }

  public length(): number {
    return this.offset;
  }
}

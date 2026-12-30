/** Appends compact binary values. Angles and positions are quantised here and nowhere else. */
export class ByteWriter {
  private readonly view: DataView<ArrayBuffer>;
  length = 0;

  constructor(readonly capacity = 8192) {
    this.view = new DataView(new ArrayBuffer(capacity));
  }
  u8(v: number): this { this.view.setUint8(this.length, v); this.length += 1; return this; }
  i8(v: number): this { this.view.setInt8(this.length, v); this.length += 1; return this; }
  u16(v: number): this { this.view.setUint16(this.length, v); this.length += 2; return this; }
  i16(v: number): this { this.view.setInt16(this.length, Math.max(-32768, Math.min(32767, Math.round(v)))); this.length += 2; return this; }
  u32(v: number): this { this.view.setUint32(this.length, v); this.length += 4; return this; }
  f32(v: number): this { this.view.setFloat32(this.length, v); this.length += 4; return this; }
  /** Metres across the map, to 1/4096 m within 2 km. */
  metres(v: number): this {
    const n = Math.max(-0x7fffff, Math.min(0x7fffff, Math.round(v * 4096))) + 0x800000;
    return this.u8(n >> 16).u16(n & 0xffff);
  }
  angle(v: number): this { return this.u16(Math.round((v / (2 * Math.PI)) * 65536) & 0xffff); }
  speed(v: number): this { return this.i16(v * 256); }
  /** Rotation as its three smallest parts, 10 bits each. */
  rotation(q: Rotation): this {
    const parts = [q.x, q.y, q.z, q.w];
    let big = 0;
    for (let i = 1; i < 4; i++) if (Math.abs(parts[i]!) > Math.abs(parts[big]!)) big = i;
    const sign = parts[big]! < 0 ? -1 : 1;
    let bits = big;
    for (let i = 0; i < 4; i++) if (i !== big) bits = bits * 1024 + Math.max(0, Math.min(1023, Math.round(((parts[i]! * sign * Math.SQRT2 + 1) / 2) * 1023)));
    return this.u32(bits);
  }
  done(): ArrayBuffer { return this.view.buffer.slice(0, this.length); }
}

export interface Rotation { x: number; y: number; z: number; w: number }

/** Reads what ByteWriter wrote. Running off the end throws RangeError, which callers treat as a bad packet. */
export class ByteReader {
  private readonly view: DataView;
  private at = 0;

  constructor(data: ArrayBuffer) {
    this.view = new DataView(data);
  }
  get left(): number { return this.view.byteLength - this.at; }
  private skip(n: number): number { const a = this.at; this.at += n; return a; }
  u8(): number { return this.view.getUint8(this.skip(1)); }
  i8(): number { return this.view.getInt8(this.skip(1)); }
  u16(): number { return this.view.getUint16(this.skip(2)); }
  i16(): number { return this.view.getInt16(this.skip(2)); }
  u32(): number { return this.view.getUint32(this.skip(4)); }
  f32(): number { return this.view.getFloat32(this.skip(4)); }
  metres(): number { return (this.u8() * 65536 + this.u16() - 0x800000) / 4096; }
  angle(): number { const a = (this.u16() / 65536) * 2 * Math.PI; return a > Math.PI ? a - 2 * Math.PI : a; }
  speed(): number { return this.i16() / 256; }
  rotation(): Rotation {
    const bits = this.u32();
    const big = bits >>> 30;
    const parts = [0, 0, 0, 0];
    let sum = 0, shift = 20;
    for (let i = 0; i < 4; i++) {
      if (i === big) continue;
      const v = ((((bits >>> shift) & 1023) / 1023) * 2 - 1) / Math.SQRT2;
      parts[i] = v;
      sum += v * v;
      shift -= 10;
    }
    parts[big] = Math.sqrt(Math.max(0, 1 - sum));
    return { x: parts[0]!, y: parts[1]!, z: parts[2]!, w: parts[3]! };
  }
}

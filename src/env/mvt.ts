// Reader for Mapbox Vector Tiles (protobuf): layer names, feature properties and geometry in tile units.
// Enough to paint the ground map; points, ids and unknown fields are skipped.

export type Props = Record<string, string | number | boolean>;
/** type 1 point, 2 line, 3 polygon. geom holds lines or rings as flat [x0, y0, x1, y1, ...] in tile units. */
export interface Feature { type: number; props: Props; geom: number[][] }
export interface Layer { extent: number; features: Feature[] }
export type VectorTile = Record<string, Layer>;

const utf8 = new TextDecoder();

class Reader {
  pos = 0;
  readonly buf: Uint8Array;
  private view: DataView;
  constructor(buf: Uint8Array) { this.buf = buf; this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }

  varint(): number {
    let v = 0, mul = 1, b: number;
    do { b = this.buf[this.pos++]; v += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80 && this.pos < this.buf.length);
    return v;
  }
  /** Reads a length prefix and returns where that field ends. */
  end(): number { const n = this.varint(); return this.pos + n; }
  string(): string { const e = this.end(), s = utf8.decode(this.buf.subarray(this.pos, e)); this.pos = e; return s; }
  /** Appends a packed (or single) repeated varint field to `out`. */
  packed(wire: number, out: number[]) {
    if (wire !== 2) { out.push(this.varint()); return; }
    const e = this.end();
    while (this.pos < e) out.push(this.varint());
  }
  float(): number { const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  double(): number { const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
  skip(wire: number) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.pos = this.end();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`unknown wire type ${wire}`);
  }
  /** Calls fn(field, wire) for each field until `end`; fn returns false to have the field skipped. */
  fields(end: number, fn: (field: number, wire: number) => boolean | void) {
    while (this.pos < end) {
      const key = this.varint(), wire = key & 7;
      if (fn(Math.floor(key / 8), wire) === false) this.skip(wire);
    }
  }
}

const zigzag = (n: number) => (n >>> 1) ^ -(n & 1);

/** Decodes MoveTo / LineTo / ClosePath commands into lines or closed rings. */
export function decodeGeometry(cmds: number[]): number[][] {
  const out: number[][] = [];
  let x = 0, y = 0, cur: number[] | null = null;
  for (let i = 0; i < cmds.length;) {
    const c = cmds[i++], id = c & 7, n = Math.floor(c / 8);
    if (id === 7) { if (cur) cur.push(cur[0], cur[1]); continue; }
    if (id !== 1 && id !== 2) break;
    for (let k = 0; k < n && i + 1 < cmds.length; k++) {
      x += zigzag(cmds[i++]); y += zigzag(cmds[i++]);
      if (id === 1) out.push(cur = [x, y]);
      else cur?.push(x, y);
    }
  }
  return out;
}

function readValue(r: Reader, end: number): string | number | boolean {
  let v: string | number | boolean = '';
  r.fields(end, (f, w) => {
    if (f === 1 && w === 2) v = r.string();
    else if (f === 2 && w === 5) v = r.float();
    else if (f === 3 && w === 1) v = r.double();
    else if ((f === 4 || f === 5) && w === 0) v = r.varint();
    else if (f === 6 && w === 0) v = zigzag(r.varint());
    else if (f === 7 && w === 0) v = r.varint() !== 0;
    else return false;
  });
  return v;
}

function readLayer(r: Reader, end: number): [string, Layer] {
  let name = '', extent = 4096;
  const keys: string[] = [], values: (string | number | boolean)[] = [];
  const raw: { tags: number[]; type: number; cmds: number[] }[] = [];
  r.fields(end, (f, w) => {
    if (f === 1 && w === 2) name = r.string();
    else if (f === 2 && w === 2) {
      const feat = { tags: [] as number[], type: 0, cmds: [] as number[] };
      r.fields(r.end(), (ff, fw) => {
        if (ff === 2) r.packed(fw, feat.tags);
        else if (ff === 3 && fw === 0) feat.type = r.varint();
        else if (ff === 4) r.packed(fw, feat.cmds);
        else return false;
      });
      raw.push(feat);
    } else if (f === 3 && w === 2) keys.push(r.string());
    else if (f === 4 && w === 2) values.push(readValue(r, r.end()));
    else if (f === 5 && w === 0) extent = r.varint();
    else return false;
  });
  const features = raw.map(({ tags, type, cmds }) => {
    const props: Props = {};
    for (let i = 0; i + 1 < tags.length; i += 2) {
      const k = keys[tags[i]];
      if (k !== undefined && values[tags[i + 1]] !== undefined) props[k] = values[tags[i + 1]];
    }
    return { type, props, geom: type === 1 ? [] : decodeGeometry(cmds) };
  });
  return [name, { extent, features }];
}

/** Decodes a whole tile (already decompressed) into its layers by name. */
export function readVectorTile(data: ArrayBuffer | Uint8Array): VectorTile {
  const r = new Reader(data instanceof Uint8Array ? data : new Uint8Array(data));
  const out: VectorTile = {};
  r.fields(r.buf.length, (f, w) => {
    if (f !== 3 || w !== 2) return false;
    const [name, layer] = readLayer(r, r.end());
    out[name] = layer;
  });
  return out;
}

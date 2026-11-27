// Reads a vector PDF page and finds the hall outline, its scale, labelled equipment and zones.
// All geometry is returned in drawing units: viewport coordinates at scale 1, x right, y down.
// Conversion to metres happens later so a manual recalibration can reuse the same detections.

export type Mat = [number, number, number, number, number, number];
export interface Box { x0: number; y0: number; x1: number; y1: number }
export interface DRect extends Box { fill?: string; stroke?: string }
export interface DText { str: string; cx: number; cy: number; size: number; vertical: boolean }

export interface DetectedItem { box: Box; label: string; name: string; assetId: string }
export interface DetectedZone { box: Box; name: string; color: string; kind: 'work' | 'corridor' | 'storage' | 'loading' | 'room' | 'safety' }

export interface Detection {
  hall: Box | null;
  metresPerUnit: number | null;
  scaleNote: string;
  confidence: 'high' | 'medium' | 'low';
  items: DetectedItem[];
  zones: DetectedZone[];
}

/** Minimal shapes of the pdf.js objects we read, so this module stays free of runtime imports. */
export interface OpList { fnArray: number[]; argsArray: unknown[] }
export interface TextItemLike { str?: string; transform?: number[]; width?: number; height?: number }
export type OpsTable = Record<string, number>;

const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Mat, x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const area = (b: Box) => (b.x1 - b.x0) * (b.y1 - b.y0);
const contains = (b: Box, x: number, y: number) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
const inside = (a: Box, b: Box, tol = 0.5) => a.x0 >= b.x0 - tol && a.y0 >= b.y0 - tol && a.x1 <= b.x1 + tol && a.y1 <= b.y1 + tol;

/** Walks the operator list and returns every axis-aligned rectangle with its paint style. */
export function collectRects(ops: OpList, OPS: OpsTable, viewport: Mat): DRect[] {
  const out: DRect[] = [];
  let ctm: Mat = [1, 0, 0, 1, 0, 0];
  let fill: string | undefined = '#000000';
  let stroke: string | undefined = '#000000';
  const stack: { ctm: Mat; fill?: string; stroke?: string }[] = [];
  const push = () => stack.push({ ctm, fill, stroke });
  const pop = () => { const s = stack.pop(); if (s) ({ ctm, fill, stroke } = s); };
  const FILLS = new Set([OPS.fill, OPS.eoFill]);
  const STROKES = new Set([OPS.stroke, OPS.closeStroke]);
  const BOTH = new Set([OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i] as unknown[] | null;
    if (fn === OPS.save) push();
    else if (fn === OPS.restore) pop();
    else if (fn === OPS.transform && args) ctm = mul(ctm, args as Mat);
    else if (fn === OPS.paintFormXObjectBegin) {
      push();
      const m = args?.[0] as ArrayLike<number> | null | undefined;
      if (m && m.length === 6) ctm = mul(ctm, Array.from(m) as Mat);
    } else if (fn === OPS.paintFormXObjectEnd) pop();
    else if (fn === OPS.setFillRGBColor && args) fill = String(args[0]);
    else if (fn === OPS.setStrokeRGBColor && args) stroke = String(args[0]);
    else if (fn === OPS.setFillTransparent) fill = undefined;
    else if (fn === OPS.setStrokeTransparent) stroke = undefined;
    else if (fn === OPS.constructPath && args) {
      const paint = args[0] as number;
      const isFill = FILLS.has(paint) || BOTH.has(paint);
      const isStroke = STROKES.has(paint) || BOTH.has(paint);
      if (!isFill && !isStroke) continue;
      const data = (args[1] as ArrayLike<number>[] | undefined)?.[0];
      if (!data) continue;
      const m = mul(viewport, ctm);
      for (const sub of subpaths(data)) {
        const r = asRect(sub, m);
        if (r) out.push({ ...r, fill: isFill ? fill : undefined, stroke: isStroke ? stroke : undefined });
      }
    }
  }
  return out;
}

type Pt = { x: number; y: number };
interface Sub { pts: Pt[]; curved: boolean }

/** Splits drawing-op path data into subpaths; curve control points are kept for the bounding box. */
function subpaths(d: ArrayLike<number>): Sub[] {
  const res: Sub[] = [];
  let cur: Sub = { pts: [], curved: false };
  const flush = () => { if (cur.pts.length > 1) res.push(cur); cur = { pts: [], curved: false }; };
  for (let i = 0; i < d.length;) {
    const op = d[i++];
    if (op === 0) { flush(); cur.pts.push({ x: d[i++], y: d[i++] }); }
    else if (op === 1) cur.pts.push({ x: d[i++], y: d[i++] });
    else if (op === 2) { cur.curved = true; cur.pts.push({ x: d[i + 4], y: d[i + 5] }); i += 6; }
    else if (op === 3) { cur.curved = true; cur.pts.push({ x: d[i + 2], y: d[i + 3] }); i += 4; }
    else if (op === 4) flush();
    else break;
  }
  flush();
  return res;
}

/** Plain rectangles, rounded rectangles and circles all become their bounding box. */
function asRect(sub: Sub, m: Mat): Box | null {
  let pts = sub.pts.map(p => apply(m, p.x, p.y));
  const first = pts[0], last = pts[pts.length - 1];
  if (pts.length > 1 && Math.abs(first.x - last.x) < 0.01 && Math.abs(first.y - last.y) < 0.01) pts = pts.slice(0, -1);
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const r = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  const w = r.x1 - r.x0, h = r.y1 - r.y0;
  if (w < 0.5 || h < 0.5) return null;
  if (!sub.curved) {
    if (pts.length !== 4) return null;
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4];
      if (Math.abs(a.x - b.x) > 0.05 && Math.abs(a.y - b.y) > 0.05) return null;
    }
    return r;
  }
  // Curved outline: every vertex must sit on the box edge (rounded rect corners or a circle).
  const tol = Math.min(w, h) * 0.32;
  const onEdge = pts.every(p => Math.min(p.x - r.x0, r.x1 - p.x) < 0.05 || Math.min(p.y - r.y0, r.y1 - p.y) < 0.05 || (Math.min(p.x - r.x0, r.x1 - p.x) < tol && Math.min(p.y - r.y0, r.y1 - p.y) < tol));
  return onEdge && pts.length >= 4 ? r : null;
}

/** Text items with their visual centre in drawing units. */
export function collectTexts(items: TextItemLike[], viewport: Mat): DText[] {
  const out: DText[] = [];
  for (const t of items) {
    const str = t.str?.trim();
    if (!str || !t.transform) continue;
    const [a, b, c, d, e, f] = t.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b);
    const len = Math.hypot(a, b) || 1;
    const ux = a / len, uy = b / len;          // baseline direction in page space
    const w = t.width ?? 0;
    const px = e + ux * w / 2 - uy * size * 0.35;
    const py = f + uy * w / 2 + ux * size * 0.35;
    const p = apply(viewport, px, py);
    out.push({ str, cx: p.x, cy: p.y, size, vertical: Math.abs(b) > Math.abs(a) });
  }
  return out;
}

/** "22 000 mm", "22,0 m", "13.5m" -> metres. Areas (m²) and grid notes are ignored. */
export function parseLength(s: string): number | null {
  const m = s.match(/(\d{1,3}(?:[  ]\d{3})+|\d+(?:[.,]\d+)?)\s*(mm|cm|m)(?![²2\w])/i);
  if (!m) return null;
  const v = parseFloat(m[1].replace(/[  ]/g, '').replace(',', '.'));
  const unit = m[2].toLowerCase();
  const metres = unit === 'mm' ? v / 1000 : unit === 'cm' ? v / 100 : v;
  return metres >= 1 && metres <= 1000 ? metres : null;
}

const KEYWORDS: [RegExp, string][] = [
  [/CNC|FRÄS|MILL/i, 'cnc-mill'], [/SVARV|LATHE/i, 'lathe'], [/BORR|DRILL/i, 'drill'], [/SÅG|SAW/i, 'bandsaw'],
  [/KANTPRESS|PRESS BRAKE/i, 'press-brake'], [/KOMP|COMPRESSOR/i, 'compressor'], [/PRESS/i, 'press'], [/TVÄTT|WASH/i, 'washer'],
  [/SVETSBORD|WELDING TABLE/i, 'welding-table'], [/MIG|WELDER|SVETS/i, 'welder'],
  [/KVALITET|QUALITY|QC/i, 'qc-table'], [/MONTERING|ASSEMBLY/i, 'assembly-table'],
  [/KONTOR|ARBETSBORD|DESK/i, 'desk'], [/BÄNK|BENCH/i, 'bench'], [/HYLLA|RACK|SHELF/i, 'rack'],
  [/PALL|PALLET/i, 'pallet'], [/TANK/i, 'tank'],
  [/SPÅN|BIN|SWARF/i, 'bin'], [/TROLLEY|VAGN/i, 'trolley'],
  [/SKÅP|CABINET|LOCKER|ELCENTRAL|SWITCHBOARD/i, 'cabinet'],
];

export function classify(text: string, label: string): string {
  for (const [re, id] of KEYWORDS) if (re.test(text)) return id;
  if (/^V\d/.test(label)) return 'trolley';
  if (/^H\d/.test(label)) return 'rack';
  if (/^A\d/.test(label)) return 'bench';
  if (/^M\d/.test(label)) return 'cnc-mill';
  return 'box';
}

function zoneKind(name: string, b: Box): DetectedZone['kind'] {
  if (/GÅNG|STRÅK|CORRIDOR|AISLE|GANG/i.test(name)) return 'corridor';
  if (/LAST|LOADING|DOCK/i.test(name)) return 'loading';
  if (/FÖRRÅD|LAGER|STORE|STORAGE/i.test(name)) return 'storage';
  if (/DRAPERI|CURTAIN|SAFETY|SÄKERHET/i.test(name)) return 'safety';
  if (/KONTOR|OFFICE|PERSONAL|TEKNIK|ROOM/i.test(name)) return 'room';
  const w = b.x1 - b.x0, h = b.y1 - b.y0;
  return Math.max(w / h, h / w) > 6 ? 'corridor' : 'work';
}

function lightness(hex?: string): number {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return 0;
  const n = parseInt(hex.slice(1), 16);
  return (Math.max(n >> 16, (n >> 8) & 255, n & 255) + Math.min(n >> 16, (n >> 8) & 255, n & 255)) / 510;
}
const isWhite = (hex?: string) => !!hex && /^#f[a-f0-9]f[a-f0-9]f[a-f0-9]$/i.test(hex) && lightness(hex) > 0.985;

const letters = (s: string) => (s.match(/\p{L}/gu) ?? []).length;
/** "H U V U D G Å N G" -> "HUVUDGÅNG" (letter-spaced headings). */
const unspace = (s: string) => (/^(\S )+\S$/.test(s) ? s.replace(/ /g, '') : s);
const isTag = (s: string) => /^[A-ZÅÄÖ]{1,3}\d{1,3}(?![\p{L}\d])/u.test(s);
const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s);

export function detect(rects: DRect[], texts: DText[], page: { width: number; height: number }): Detection {
  const pageArea = page.width * page.height;
  const empty: Detection = { hall: null, metresPerUnit: null, scaleNote: 'No hall outline found. Set the scale by hand.', confidence: 'low', items: [], zones: [] };
  texts = texts.map(t => ({ ...t, str: unspace(t.str) }));

  // Hall: largest stroked rectangle that is not the sheet border.
  const stroked = rects.filter(r => r.stroke && area(r) < pageArea * 0.85 && area(r) > pageArea * 0.05)
    .sort((a, b) => area(b) - area(a));
  const hall = stroked[0];
  if (!hall) return empty;
  const hw = hall.x1 - hall.x0, hh = hall.y1 - hall.y0;

  // Scale: the dimension text closest to each side of the hall.
  const near = Math.max(hw, hh) * 0.12;
  const candidates: { mpu: number; text: string; side: 'w' | 'h'; gap: number }[] = [];
  for (const t of texts) {
    if (/m²|m2\b|[×x] *\d/i.test(t.str)) continue;
    const m = parseLength(t.str);
    if (m == null) continue;
    if (!t.vertical && t.cx > hall.x0 && t.cx < hall.x1) {
      const gap = Math.min(Math.abs(t.cy - hall.y0), Math.abs(t.cy - hall.y1));
      if (gap < near) candidates.push({ mpu: m / hw, text: t.str, side: 'w', gap });
    } else if (t.vertical && t.cy > hall.y0 && t.cy < hall.y1) {
      const gap = Math.min(Math.abs(t.cx - hall.x0), Math.abs(t.cx - hall.x1));
      if (gap < near) candidates.push({ mpu: m / hh, text: t.str, side: 'h', gap });
    }
  }
  candidates.sort((a, b) => a.gap - b.gap);
  const w = candidates.find(c => c.side === 'w');
  const h = candidates.find(c => c.side === 'h');
  const best = w ?? h;
  let confidence: Detection['confidence'] = 'low';
  let scaleNote = 'No dimension text found along the hall. Set the scale by hand.';
  if (best) {
    const other = best === w ? h : undefined;
    const agree = !!other && Math.abs(other.mpu - best.mpu) / best.mpu < 0.02;
    confidence = agree ? 'high' : 'medium';
    const quote = (s: string) => `“${s.replace(/\s*\(.*\)/, '')}”`;
    scaleNote = agree && other
      ? `Scale read from ${quote(best.text)} and ${quote(other.text)}; both sides agree.`
      : `Scale read from ${quote(best.text)}. Check it against a known distance.`;
  }

  // Equipment: filled shapes inside the hall that carry a label in or right next to them.
  const hallArea = hw * hh;
  const zoneMin = hallArea * 0.025;
  const filled = rects.filter(r => r.fill && !isWhite(r.fill) && inside(r, hall) && area(r) < hallArea * 0.5 && area(r) > hallArea * 0.0002);
  const small = filled.filter(r => area(r) < zoneMin);
  const inHall = texts.filter(t => contains(hall, t.cx, t.cy) && letters(t.str) + (t.str.match(/\d/g) ?? []).length >= 2);
  const tagsIn = (r: Box, self: DText) => inHall.filter(t => t !== self && isTag(t.str) && contains(r, t.cx, t.cy)).length;
  const groups = new Map<DRect, DText[]>();
  const add = (r: DRect, t: DText) => groups.set(r, [...(groups.get(r) ?? []), t]);
  const loose: DText[] = [];
  for (const t of inHall) {
    const holders = small.filter(r => contains(r, t.cx, t.cy)).sort((a, b) => area(b) - area(a));
    const own = holders.find(r => !isTag(t.str) || tagsIn(r, t) === 0) ?? holders[holders.length - 1];
    if (own) add(own, t); else if (isTag(t.str)) loose.push(t);
  }
  // Labels printed just outside a shape (small cabinets, trolleys).
  for (const t of loose) {
    let bestR: DRect | undefined, bestD = t.size * 2.5;
    for (const r of small) {
      if (groups.has(r) || [...groups.keys()].some(g => inside(r, g))) continue;
      const dx = Math.max(r.x0 - t.cx, 0, t.cx - r.x1), dy = Math.max(r.y0 - t.cy, 0, t.cy - r.y1);
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; bestR = r; }
    }
    if (bestR) add(bestR, t);
  }

  const used = new Set<DText>();
  const items: DetectedItem[] = [];
  const taken = new Set<string>();
  const pending: { box: Box; text: string; name: string }[] = [];
  for (const [r, ts] of groups) {
    if (!ts.some(t => letters(t.str) >= 2 || isTag(t.str))) continue;
    const ordered = [...ts].sort((a, b) => (a.vertical ? a.cx - b.cx : a.cy - b.cy) || a.cx - b.cx);
    const text = ordered.map(t => t.str).join(' ').replace(/- (?=\p{L})/gu, '').replace(/\s+/g, ' ').trim();
    ts.forEach(t => used.add(t));
    const box = { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 };
    const colon = text.indexOf(':');
    const head = ordered[0].str.split(' ')[0];
    if (colon > 0 && colon <= 5) {
      const label = text.slice(0, colon).trim();
      items.push({ box, label, name: sentence(text.slice(colon + 1).trim()) || label, assetId: classify(text, label) });
      taken.add(label);
    } else if (isTag(head)) {
      const name = text.slice(head.length).trim();
      items.push({ box, label: head, name: sentence(name) || head, assetId: classify(text, head) });
      taken.add(head);
    } else pending.push({ box, text, name: sentence(text) });
  }
  // Unlabelled objects get a short tag from their name (MIG, TANK, E1, K2...).
  for (const p of pending) {
    let label = /^[A-ZÅÄÖ]{2,4}$/.test(p.text) ? p.text : '';
    if (!label || taken.has(label)) {
      const ch = p.text.match(/[A-ZÅÄÖ]/)?.[0] ?? 'D';
      let n = 1;
      while (taken.has(`${ch}${n}`)) n++;
      label = `${ch}${n}`;
    }
    taken.add(label);
    items.push({ box: p.box, label, name: p.name, assetId: classify(p.text, label) });
  }

  // Zones: large, light filled rectangles; named by the biggest free text inside them.
  const zones: DetectedZone[] = [];
  const zoneRects = filled.filter(r => area(r) >= zoneMin && lightness(r.fill) > 0.75)
    .filter((r, i, all) => all.findIndex(o => Math.abs(o.x0 - r.x0) < 1 && Math.abs(o.y0 - r.y0) < 1 && Math.abs(o.x1 - r.x1) < 1 && Math.abs(o.y1 - r.y1) < 1) === i);
  for (const r of zoneRects) {
    const free = inHall.filter(t => !used.has(t) && letters(t.str) >= 2 && contains(r, t.cx, t.cy) && !parseLength(t.str));
    const top = [...free].sort((a, b) => b.size - a.size)[0];
    // One heading per line at the top size; several headings mean a block of rooms.
    const heads = top ? free.filter(t => Math.abs(t.size - top.size) < 0.5) : [];
    const rows = [...new Set(heads.map(t => Math.round(t.cy)))].sort((a, b) => a - b);
    const line = rows.map(y => texts.filter(t => !used.has(t) && contains(r, t.cx, t.cy) && Math.abs(t.cy - y) < 1.5 && top && Math.abs(t.size - top.size) < 0.5)
      .sort((a, b) => a.cx - b.cx).map(t => t.str).join(' '));
    heads.forEach(t => used.add(t));
    const raw = line.join(' · ').replace(/\( /g, '(').replace(/ \)/g, ')').replace(/\s+/g, ' ').trim();
    zones.push({ box: { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 }, name: raw.split(' · ').map(sentence).join(' · ') || `Zone ${zones.length + 1}`, color: r.fill ?? '#e2e8f0', kind: rows.length > 1 ? 'room' : zoneKind(raw, r) });
  }

  return { hall: { x0: hall.x0, y0: hall.y0, x1: hall.x1, y1: hall.y1 }, metresPerUnit: best?.mpu ?? null, scaleNote, confidence, items, zones };
}

/** Full pipeline on a pdf.js page. */
export async function detectPage(
  page: { getOperatorList: () => Promise<OpList>; getTextContent: () => Promise<{ items: unknown[] }> },
  viewport: { width: number; height: number; transform: number[] },
  OPS: OpsTable,
): Promise<Detection> {
  const [ops, tc] = await Promise.all([page.getOperatorList(), page.getTextContent()]);
  const vt = viewport.transform as Mat;
  return detect(collectRects(ops, OPS, vt), collectTexts(tc.items as TextItemLike[], vt), viewport);
}

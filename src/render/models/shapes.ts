import { Matrix4 } from 'three';
import { Kit, cachedModel, type Built, type Role } from './kit';
import { AIRCRAFT_BUILDERS } from './aircraft';
import { VEHICLE_BUILDERS } from '../levels/vehicles';

/**
 * Procedural low-poly equipment. Each builder works in local item space
 * (footprint centred at origin, base at y = 0, front = +Z) and scales its parts
 * from the item's own w, d, h so the drawn model always matches the footprint.
 */
type Builder = (k: Kit, v: string) => void;

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

function legs4(k: Kit, role: 'steel' | 'main' | 'metal', x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, t: number) {
  for (const x of [x0 + t / 2, x1 - t / 2]) for (const z of [z0 + t / 2, z1 - t / 2]) k.box(role, x, y0, z, t, y1 - y0, t);
}

/** Drawer front lines and handles on a face at zf, between y0 and y1. */
function drawers(k: Kit, x0: number, x1: number, y0: number, y1: number, zf: number, n: number, handleDepth: number, graded = true) {
  const weights = Array.from({ length: n }, (_, i) => (graded ? 1 + 0.28 * (n - 1 - i) : 1));
  const total = weights.reduce((a, b) => a + b, 0);
  let y = y0;
  const wd = x1 - x0;
  for (let i = 0; i < n; i++) {
    const dh = ((y1 - y0) * weights[i]) / total;
    if (i > 0) k.span('dark', x0 + 0.01, x1 - 0.01, y - 0.004, y + 0.004, zf, zf + 0.004);
    const hy = y + dh - Math.min(0.05, dh * 0.3);
    k.span('metal', x0 + wd * 0.25, x1 - wd * 0.25, hy - 0.01, hy + 0.006, zf, zf + handleDepth);
    y += dh;
  }
}

/**
 * Painted enclosure with darker trims on the vertical corners and top rim so it reads bevelled.
 * hole = [x0, x1, y0, y1, depth] cuts a chamber into the front face (seen through a window).
 */
function shell(k: Kit, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, role: Role = 'main', hole?: [number, number, number, number, number]) {
  const e = 0.004;
  const t = clamp(Math.min(x1 - x0, z1 - z0, y1 - y0) * 0.04, 0.012, 0.035);
  const bx0 = x0 + e, bx1 = x1 - e, by1 = y1 - e, bz0 = z0 + e, bz1 = z1 - e;
  if (hole) {
    const [hx0, hx1, hy0, hy1, hd] = hole;
    const zc = bz1 - hd;
    k.span(role, bx0, bx1, y0, by1, bz0, zc);
    k.span(role, bx0, hx0, y0, by1, zc, bz1);
    k.span(role, hx1, bx1, y0, by1, zc, bz1);
    k.span(role, hx0, hx1, y0, hy0, zc, bz1);
    k.span(role, hx0, hx1, hy1, by1, zc, bz1);
  } else {
    k.span(role, bx0, bx1, y0, by1, bz0, bz1);
  }
  for (const x of [x0, x1 - t]) for (const z of [z0, z1 - t]) k.span('edge', x, x + t, y0, y1, z, z + t);
  k.span('edge', x0, x1, y1 - t, y1, z0, z0 + t);
  k.span('edge', x0, x1, y1 - t, y1, z1 - t, z1);
  k.span('edge', x0, x0 + t, y1 - t, y1, z0, z1);
  k.span('edge', x1 - t, x1, y1 - t, y1, z0, z1);
  k.span('edge', x0, x1, y0, y0 + t, z1 - t, z1);
}

/** Stack light: dark base, short stem, amber band and a green glowing tip. Fits within hMax above y0. */
function beacon(k: Kit, x: number, y0: number, z: number, hMax: number) {
  const hh = Math.min(0.24, hMax);
  if (hh < 0.05) return;
  const r = clamp(hh * 0.15, 0.012, 0.03);
  k.cyl('dark', x, y0, z, r * 1.3, hh * 0.14, 10);
  k.cyl('metal', x, y0 + hh * 0.14, z, r * 0.35, hh * 0.32, 6);
  k.cyl('accent', x, y0 + hh * 0.46, z, r, hh * 0.22, 10);
  k.cyl('led', x, y0 + hh * 0.68, z, r, hh * 0.25, 10);
  k.dome('led', x, y0 + hh * 0.93, z, r, hh * 0.07, false, 10);
}

/** Rubber tyre with a steel hub; the axle runs along X. */
function wheelX(k: Kit, x: number, cy: number, z: number, r: number, wd: number) {
  k.cylX('rubber', x, cy, z, r, wd, 14);
  k.cylX('metal', x, cy, z, r * 0.5, wd + 0.002, 8);
}

/** Small round indicator light on a front face at z. */
function lamp(k: Kit, x: number, y: number, z: number, r = 0.014) {
  k.cylZ('led', x, y, z + 0.004, r, 0.008, 8);
}

function rng(seed: number) {
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const box: Builder = (k) => {
  const { w, d, h } = k;
  const b = Math.min(0.08, h * 0.08);
  const lid = Math.min(0.03, h * 0.05);
  k.span('dark', -w / 2 + 0.02, w / 2 - 0.02, 0, b, -d / 2 + 0.02, d / 2 - 0.02);
  shell(k, -w / 2, w / 2, b, h - lid, -d / 2, d / 2 - 0.008);
  k.span('trim', -w / 2 + 0.03, w / 2 - 0.03, h - lid, h, -d / 2 + 0.03, d / 2 - 0.04);
  // front marker so orientation is readable
  k.span('accent', -w * 0.18, w * 0.18, b + (h - b) * 0.62, b + (h - b) * 0.7, d / 2 - 0.01, d / 2);
};

const cncMill: Builder = (k) => {
  const { w, d, h } = k;
  const pd = clamp(d * 0.1, 0.06, 0.2);
  const zf = d / 2 - pd;
  const pw = clamp(w * 0.18, 0.25, 0.55);
  const base = h * 0.07;
  const top = h * 0.84;
  const roof = top + h * 0.03;
  k.span('steel', -w / 2 + 0.03, w / 2 - 0.03, 0, base, -d / 2 + 0.03, zf);
  // enclosure with a working chamber visible through the door window
  const dx0 = -w / 2 + w * 0.07, dx1 = w / 2 - pw - w * 0.03;
  const ww = dx1 - dx0;
  const gx0 = dx0 + ww * 0.12, gx1 = dx1 - ww * 0.12;
  const gy0 = base + h * 0.32, gy1 = top - h * 0.11;
  const cav = clamp(d * 0.32, 0.15, 0.7);
  shell(k, -w / 2, w / 2, base, top, -d / 2, zf, 'main', [gx0, gx1, gy0, gy1, cav]);
  const zc = zf - 0.004 - cav;
  k.span('trim', gx0, gx1, gy0, gy1, zc, zc + 0.006);
  const gw = gx1 - gx0, gh = gy1 - gy0, mx = (gx0 + gx1) / 2, mz = zc + cav * 0.5;
  // machine table with a part, spindle head and tool above it
  k.span('steel', gx0 + gw * 0.08, gx1 - gw * 0.08, gy0, gy0 + gh * 0.1, zc, zc + cav * 0.85);
  for (let i = 1; i < 4; i++) k.span('dark', gx0 + gw * 0.08, gx1 - gw * 0.08, gy0 + gh * 0.1, gy0 + gh * 0.102, zc + (cav * 0.85 * i) / 4 - 0.006, zc + (cav * 0.85 * i) / 4 + 0.006);
  k.span('metal', mx - gw * 0.14, mx + gw * 0.14, gy0 + gh * 0.1, gy0 + gh * 0.24, mz - cav * 0.2, mz + cav * 0.2);
  k.span('mainDark', mx - gw * 0.12, mx + gw * 0.12, gy1 - gh * 0.3, gy1, zc, zc + cav * 0.75);
  k.cyl('metal', mx, gy1 - gh * 0.42, mz, Math.min(gw * 0.06, cav * 0.2), gh * 0.12, 12);
  k.cyl('dark', mx, gy1 - gh * 0.5, mz, Math.min(gw * 0.035, cav * 0.12), gh * 0.08, 10, Math.min(gw * 0.06, cav * 0.2));
  k.cyl('metal', mx, gy0 + gh * 0.3, mz, Math.min(gw * 0.012, 0.012), gh * 0.2, 6);
  k.span('trim', -w / 2 + 0.03, w / 2 - 0.03, top, roof, -d / 2 + 0.03, zf - 0.03);
  // spindle head housing rising through the roof
  k.span('mainDark', -w * 0.15, w * 0.15, roof, h, -d / 2 + d * 0.1, -d / 2 + d * 0.5);
  k.span('edge', -w * 0.15, w * 0.15, h - Math.min(0.03, (h - roof) * 0.3), h, -d / 2 + d * 0.1, -d / 2 + d * 0.5);
  // sliding door frame around the window
  const dp = Math.min(0.03, pd * 0.35);
  const fy0 = base + h * 0.1, fy1 = top - h * 0.05;
  k.span('trim', dx0, dx1, fy0, gy0, zf, zf + dp);
  k.span('trim', dx0, dx1, gy1, fy1, zf, zf + dp);
  k.span('trim', dx0, gx0, gy0, gy1, zf, zf + dp);
  k.span('trim', gx1, dx1, gy0, gy1, zf, zf + dp);
  k.span('glass', gx0, gx1, gy0, gy1, zf + dp - 0.006, zf + dp);
  k.span('dark', dx1 - ww * 0.07, dx1 - ww * 0.04, base + h * 0.28, base + h * 0.5, zf + dp, zf + dp + 0.02);
  k.span('dark', dx0, dx1, base + 0.02, base + h * 0.08, zf, zf + 0.008);
  // seam where the two door leaves meet
  k.span('dark', (dx0 + dx1) / 2 - 0.004, (dx0 + dx1) / 2 + 0.004, base + h * 0.1, top - h * 0.05, zf + dp, zf + dp + 0.003);
  // control panel, front right
  const px = w / 2 - pw / 2;
  k.span('steel', px - 0.03, px + 0.03, h * 0.72, top, zf, zf + pd * 0.5);
  k.span('dark', px - pw * 0.42, px + pw * 0.42, h * 0.4, h * 0.73, zf, d / 2 - 0.006);
  k.span('screen', px - pw * 0.32, px + pw * 0.32, h * 0.57, h * 0.7, d / 2 - 0.006, d / 2);
  k.span('trim', px - pw * 0.32, px + pw * 0.32, h * 0.44, h * 0.54, d / 2 - 0.006, d / 2 - 0.002);
  // signal tower
  const sx = w / 2 - 0.12, sz = -d / 2 + 0.15;
  beacon(k, sx, roof, sz, h - roof);
  // chip conveyor at the back-left
  k.span('mainDark', -w / 2 + 0.05, -w / 2 + w * 0.22, base, h * 0.35, -d / 2, -d / 2 + 0.02);
};

const lathe: Builder = (k) => {
  const { w, d, h } = k;
  const ped = h * 0.52;
  const pz0 = -d / 2 + d * 0.14, pz1 = d / 2 - d * 0.26;
  shell(k, -w / 2, -w / 2 + w * 0.24, 0, ped, pz0, pz1);
  shell(k, w / 2 - w * 0.16, w / 2, 0, ped, pz0, pz1);
  k.span('steel', -w / 2 + w * 0.2, w / 2 - w * 0.12, ped - h * 0.12, ped, -d / 2 + d * 0.08, d / 2 - d * 0.12);
  const bedTop = ped + h * 0.1;
  const bz0 = -d * 0.22, bz1 = d * 0.12;
  k.span('steel', -w / 2 + w * 0.04, w / 2 - w * 0.02, ped, bedTop, bz0, bz1);
  // headstock + controls
  const hsx1 = -w / 2 + w * 0.25, hsTop = h * 0.86;
  shell(k, -w / 2, hsx1, ped, hsTop, -d / 2 + d * 0.12, d * 0.18);
  k.span('dark', -w / 2 + w * 0.04, hsx1 - w * 0.04, ped + h * 0.12, h * 0.8, d * 0.18, d * 0.18 + 0.02);
  k.span('screen', -w / 2 + w * 0.07, hsx1 - w * 0.1, h * 0.63, h * 0.76, d * 0.18 + 0.02, d * 0.18 + 0.026);
  lamp(k, -w / 2 + w * 0.07, h * 0.56, d * 0.18 + 0.02);
  k.cylZ('accent', hsx1 - w * 0.08, h * 0.56, d * 0.18 + 0.026, 0.02, 0.012, 10);
  beacon(k, -w / 2 + w * 0.05, hsTop, -d / 2 + d * 0.22, h - hsTop);
  // spindle nose, three-jaw chuck
  const ay = bedTop + (hsTop - bedTop) * 0.5;
  const az = -d * 0.05;
  const cr = Math.min((ay - bedTop) * 0.9, d * 0.18);
  k.cylX('metal', hsx1 + w * 0.008, ay, az, cr * 0.7, w * 0.016, 14);
  k.cylX('steel', hsx1 + w * 0.032, ay, az, cr, w * 0.034, 16);
  k.cylX('metal', hsx1 + w * 0.05, ay, az, cr * 0.85, w * 0.004, 16);
  for (let i = 0; i < 3; i++) {
    const a = Math.PI / 2 + (i * Math.PI * 2) / 3;
    const jy = ay + Math.sin(a) * cr * 0.55, jz = az + Math.cos(a) * cr * 0.55;
    k.box('metal', hsx1 + w * 0.06, jy - cr * 0.16, jz, w * 0.016, cr * 0.32, cr * 0.32);
  }
  k.span('accent', hsx1, hsx1 + w * 0.06, ay + cr + 0.01, ay + cr + 0.04, az - cr, az + cr);
  // tailstock + quill
  const tx = w / 2 - w * 0.14;
  k.span('main', tx - w * 0.05, tx + w * 0.05, bedTop, ay + cr * 0.5, bz0 + 0.02, bz1 - 0.02);
  k.cylX('metal', tx - w * 0.08, ay, az, cr * 0.32, w * 0.06, 10);
  // workpiece between centres
  const wx0 = hsx1 + w * 0.05, wx1 = tx - w * 0.11;
  k.cylX('metal', (wx0 + wx1) / 2, ay, az, cr * 0.28, wx1 - wx0, 10);
  // carriage, apron, tool post
  const cx = (hsx1 + tx) / 2 + w * 0.05;
  k.span('trim', cx - w * 0.07, cx + w * 0.07, bedTop, bedTop + h * 0.04, bz0 - 0.01, bz1 + d * 0.06);
  k.span('main', cx - w * 0.06, cx + w * 0.06, ped - h * 0.04, bedTop, bz1, bz1 + d * 0.12);
  k.span('dark', cx - w * 0.02, cx + w * 0.02, bedTop + h * 0.04, bedTop + h * 0.09, az + cr * 0.4, az + cr * 0.4 + d * 0.1);
  k.cylX('metal', 0, bedTop - h * 0.05, bz1 + 0.02, 0.012, w * 0.8, 8);
  // rear splash guard
  k.span('trim', hsx1, w / 2 - w * 0.02, ped, h, -d / 2 + d * 0.06, -d / 2 + d * 0.08);
};

const drill: Builder = (k) => {
  const { w, d, h } = k;
  const s = Math.min(w, d);
  const by = h * 0.05;
  k.span('main', -w * 0.4, w * 0.4, 0, by, -d / 2, d * 0.4);
  k.span('dark', -w * 0.25, w * 0.25, by, by + 0.004, -d * 0.1, d * 0.3);
  const colZ = -d / 2 + d * 0.16, colR = s * 0.05;
  k.cyl('metal', 0, by, colZ, colR, h * 0.88 - by, 12);
  // table on an arm
  const ty = h * 0.44;
  k.span('main', -colR * 1.6, colR * 1.6, ty - h * 0.06, ty, colZ - colR * 1.5, d * 0.02);
  k.cyl('trim', 0, ty, d * 0.08, s * 0.24, h * 0.025, 16);
  // head, belt guard and motor
  const hy0 = h * 0.66, hy1 = h * 0.88;
  k.span('main', -w * 0.2, w * 0.2, hy0, hy1, colZ - colR * 2, d * 0.22);
  k.span('mainDark', -w * 0.22, w * 0.22, hy1, h * 0.94, colZ - colR * 2, d * 0.24);
  k.span('steel', -w * 0.12, w * 0.12, h * 0.94, h, colZ - colR * 2, colZ + d * 0.22);
  k.span('dark', w * 0.08, w * 0.17, hy0 + h * 0.03, hy0 + h * 0.08, d * 0.22, d * 0.22 + 0.015);
  lamp(k, w * 0.105, hy0 + h * 0.055, d * 0.22 + 0.011, Math.min(0.012, h * 0.01));
  k.span('edge', -w * 0.2, w * 0.2, hy0, hy0 + Math.min(0.02, h * 0.01), d * 0.22 - 0.002, d * 0.22 + 0.003);
  // quill + chuck
  const qz = d * 0.08;
  k.cyl('metal', 0, hy0 - h * 0.06, qz, s * 0.035, h * 0.06, 10);
  k.cyl('dark', 0, hy0 - h * 0.1, qz, s * 0.018, h * 0.04, 10, s * 0.03);
  // feed handle spokes on the right side
  const hx = w * 0.2 + 0.03, hyc = (hy0 + hy1) / 2, hzc = 0;
  const L = Math.min(w * 0.25, 0.22, d * 0.4);
  k.cylX('steel', hx - 0.01, hyc, hzc, s * 0.04, 0.04, 10);
  for (let i = 0; i < 3; i++) {
    const a = 0.4 + (i * Math.PI * 2) / 3;
    const ez = hzc + L * Math.cos(a), ey = hyc + L * Math.sin(a);
    k.bar('metal', [hx, hyc, hzc], [hx, ey, ez], 0.014);
    k.sphere('dark', hx, ey, ez, 0.022, 8, 6);
  }
};

const bandsaw: Builder = (k) => {
  const { w, d, h } = k;
  const sy = h * 0.5;
  shell(k, -w * 0.4, w * 0.22, 0, sy, -d * 0.34, d * 0.3);
  k.span('stripe', -w * 0.4 + 0.03, w * 0.22 - 0.03, 0.01, Math.min(0.07, sy * 0.12), d * 0.3, d * 0.3 + 0.003);
  k.span('steel', -w / 2, w / 2, sy, sy + h * 0.04, -d * 0.42, d * 0.38);
  k.span('steel', -w / 2 + 0.02, -w / 2 + 0.06, 0, sy, -0.03, 0.03);
  k.span('steel', w / 2 - 0.06, w / 2 - 0.02, 0, sy, -0.03, 0.03);
  // infeed rollers carrying the bar stock into the vice
  const vy = sy + h * 0.04;
  const rr = clamp(h * 0.014, 0.012, 0.025);
  const sz0 = -d * 0.18, sz1 = d * 0.03, szc = (sz0 + sz1) / 2;
  const rx1 = -w * 0.12;
  const nr = Math.max(2, Math.round((rx1 - (-w / 2 + 0.06)) / 0.14) + 1);
  for (let i = 0; i < nr; i++) {
    const x = -w / 2 + 0.06 + (i * (rx1 - (-w / 2 + 0.06))) / (nr - 1);
    k.cylZ('metal', x, vy + rr, szc, rr, (sz1 - sz0) * 1.6, 10);
  }
  for (const z of [szc - (sz1 - sz0) * 0.85, szc + (sz1 - sz0) * 0.85]) k.span('mainDark', -w / 2 + 0.03, rx1 + 0.04, vy, vy + rr * 1.3, z - 0.008, z + 0.008);
  k.span('dark', -w * 0.06, w * 0.06, vy, vy + h * 0.09, -d * 0.3, -d * 0.2);
  k.span('dark', -w * 0.06, w * 0.06, vy, vy + h * 0.09, d * 0.05, d * 0.15);
  k.cylZ('metal', 0, vy + h * 0.04, d * 0.25, 0.015, d * 0.2, 8);
  k.cylZ('accent', 0, vy + h * 0.04, d * 0.35, 0.03, 0.02, 10);
  k.span('metal', -w / 2 + 0.03, w * 0.04, vy + rr * 2, vy + rr * 2 + h * 0.05, sz0, sz1);
  beacon(k, w / 2 - 0.05, vy, -d * 0.38, h * 0.22);
  // saw bow, hinged at the right and raised at the left
  const pivotX = w * 0.38, pivotY = vy + h * 0.06;
  const L = w * 0.84, bh = h * 0.2, bz0 = -d * 0.32, bz1 = d * 0.02;
  const wr = bh / 2, zc = (bz0 + bz1) / 2;
  const tilt = 0.2;
  const m = new Matrix4().makeTranslation(pivotX, pivotY, 0).multiply(new Matrix4().makeRotationZ(-tilt));
  k.with(m, () => {
    k.span('main', -L + wr, -wr, bh * 0.55, bh, bz0, bz1);
    k.cylZ('mainDark', -L + wr, wr, zc, wr, bz1 - bz0, 16);
    k.cylZ('mainDark', -wr, wr, zc, wr, bz1 - bz0, 16);
    k.span('metal', -L + wr, -wr, 0, bh * 0.06, zc - 0.006, zc + 0.006);
    k.span('dark', -L * 0.62, -L * 0.55, 0, bh * 0.55, zc - 0.03, zc + 0.03);
    k.span('dark', -L * 0.3, -L * 0.23, 0, bh * 0.55, zc - 0.03, zc + 0.03);
    k.span('dark', -wr * 2.2, -wr * 0.4, bh * 0.2, bh * 0.85, bz0 - d * 0.12, bz0);
  });
  // control box
  k.span('dark', w * 0.04, w * 0.18, sy - h * 0.22, sy - h * 0.06, d * 0.3, d * 0.36);
  k.span('accent', w * 0.09, w * 0.13, sy - h * 0.12, sy - h * 0.09, d * 0.36, d * 0.37);
  lamp(k, w * 0.11, sy - h * 0.16, d * 0.36, 0.012);
};

const cabinet: Builder = (k, v) => {
  const { w, d, h } = k;
  const pl = Math.min(0.08, h * 0.05);
  const hz = Math.min(0.02, d * 0.05);
  const zf = d / 2 - hz;
  k.span('dark', -w / 2 + 0.02, w / 2 - 0.02, 0, pl, -d / 2 + 0.02, zf - 0.02);
  shell(k, -w / 2, w / 2, pl, h, -d / 2, zf);
  const vline = (x: number) => k.span('dark', x - 0.004, x + 0.004, pl + 0.01, h - 0.01, zf, zf + 0.004);
  if (v.includes('locker') || v.includes('panel')) {
    const locker = v.includes('locker');
    const n = Math.max(1, Math.round(w / (locker ? 0.48 : 0.6)));
    const dw = w / n;
    for (let i = 0; i < n; i++) {
      const x0 = -w / 2 + i * dw;
      if (i > 0) vline(x0);
      const hy = pl + (h - pl) * 0.5;
      k.span('metal', x0 + dw * 0.8, x0 + dw * 0.86, hy - 0.06, hy + 0.06, zf, zf + hz);
      if (locker) {
        for (let j = 0; j < 3; j++) {
          const y = h - 0.12 - j * 0.035;
          k.span('dark', x0 + dw * 0.3, x0 + dw * 0.7, y, y + 0.012, zf, zf + 0.003);
        }
      } else {
        const sy = h - Math.min(0.3, h * 0.18);
        k.span('accent', x0 + dw * 0.4, x0 + dw * 0.6, sy, sy + Math.min(dw * 0.2, 0.12), zf, zf + 0.004);
        lamp(k, x0 + dw * 0.3, sy - 0.08, zf, 0.012);
        k.span('screen', x0 + dw * 0.4, x0 + dw * 0.6, sy - 0.12, sy - 0.04, zf, zf + 0.005);
      }
    }
  } else {
    const n = clamp(Math.round((h - pl) / 0.2), 3, 10);
    drawers(k, -w / 2, w / 2, pl, h - 0.01, zf, n, hz);
  }
};

const bench: Builder = (k, v) => {
  const { w, d, h } = k;
  const heavy = v.includes('heavy') || w >= 2.5;
  const grind = v.includes('grind');
  const meas = v.includes('measur');
  const extra = grind ? clamp(h * 0.24, 0.12, 0.3) : heavy ? clamp(h * 0.14, 0.08, 0.16) : meas ? clamp(h * 0.07, 0.04, 0.08) : 0;
  const top = h - extra;
  const tt = Math.min(0.05, top * 0.06);
  const t = clamp(Math.min(w, d) * 0.06, 0.04, 0.07);
  const ins = 0.04;
  k.span('main', -w / 2, w / 2, top - tt, top, -d / 2, d / 2);
  legs4(k, 'steel', -w / 2 + ins, w / 2 - ins, -d / 2 + ins, d / 2 - ins, 0, top - tt, t);
  if (w > 2.2) for (const z of [-d / 2 + ins + t / 2, d / 2 - ins - t / 2]) k.box('steel', 0, 0, z, t, top - tt, t);
  k.span('steel', -w / 2 + ins, w / 2 - ins, top * 0.16, top * 0.16 + 0.04, -d / 2 + ins, -d / 2 + ins + t);
  k.span('trim', -w / 2 + ins + t, w / 2 - ins - t, top * 0.16, top * 0.16 + 0.02, -d / 2 + ins + t, d / 2 - ins - t);
  // drawer unit under the right side
  const dw = Math.min(0.5, w * 0.24);
  const dx1 = w / 2 - ins - t, dx0 = dx1 - dw;
  const dy1 = top - tt, dy0 = dy1 - Math.min(0.32, top * 0.4);
  k.span('mainDark', dx0, dx1, dy0, dy1, -d / 2 + ins + t, d / 2 - 0.06);
  drawers(k, dx0, dx1, dy0, dy1, d / 2 - 0.06, 2, 0.015, false);
  if (heavy) {
    const vx = -w / 2 + Math.min(0.3, w * 0.14);
    const vz1 = d / 2, vz0 = d / 2 - Math.min(0.24, d * 0.32);
    k.span('steel', vx - 0.08, vx + 0.08, top, top + extra * 0.35, vz0, vz1 - 0.03);
    k.span('steel', vx - 0.06, vx + 0.06, top + extra * 0.35, top + extra * 0.75, vz0 + 0.02, vz1 - 0.05);
    k.span('dark', vx - 0.075, vx + 0.075, top + extra * 0.75, h, vz1 - 0.09, vz1 - 0.06);
    k.span('dark', vx - 0.075, vx + 0.075, top + extra * 0.75, h, vz1 - 0.05, vz1 - 0.02);
    k.cylX('metal', vx, top + extra * 0.5, vz1 - 0.012, 0.01, 0.22, 8);
  }
  if (grind) {
    const gy = top + extra * 0.5, r = extra * 0.45;
    k.span('steel', -0.07, 0.07, top, top + extra * 0.12, -0.08, 0.06);
    k.cylX('main', 0, gy, 0, extra * 0.3, Math.min(0.24, w * 0.15), 12);
    for (const sx of [-1, 1]) {
      const x = sx * Math.min(0.17, w * 0.11);
      k.cylX('trim', x, gy, 0, r, 0.03, 16);
      k.span('accent', x - 0.025, x + 0.025, gy + r * 0.6, h, -r, r * 0.4);
    }
  }
  if (meas) {
    k.span('dark', -w * 0.32, w * 0.05, top, top + extra * 0.7, -d * 0.35, d * 0.2);
    k.span('metal', w * 0.1, w * 0.16, top, top + extra * 0.2, -d * 0.2, -d * 0.08);
    k.span('metal', w * 0.12, w * 0.14, top + extra * 0.2, h, -d * 0.16, -d * 0.12);
  }
};

const bin: Builder = (k) => {
  const { w, d, h } = k;
  const fh = h * 0.12;
  for (const x of [-w * 0.25, w * 0.25]) k.span('steel', x - w * 0.08, x + w * 0.08, 0, fh, -d / 2 + 0.03, d / 2 - d * 0.32);
  const z0 = -d / 2, z1 = d / 2;
  const lip = Math.min(0.04, h * 0.05);
  k.prismX('main', [[z0, fh], [z1 - d * 0.42, fh], [z1, h * 0.62], [z1, h - lip], [z0, h - lip]], -w / 2 + w * 0.03, w / 2 - w * 0.03);
  // rolled rim and dark opening
  k.span('steel', -w / 2, w / 2, h - lip, h, z1 - 0.035, z1);
  k.span('steel', -w / 2, w / 2, h - lip, h, z0, z0 + 0.035);
  k.span('steel', -w / 2, -w / 2 + 0.035, h - lip, h, z0, z1);
  k.span('steel', w / 2 - 0.035, w / 2, h - lip, h, z0, z1);
  k.span('dark', -w / 2 + 0.035, w / 2 - 0.035, h - lip, h - lip + 0.004, z0 + 0.035, z1 - 0.035);
  // tipping hinge pins
  for (const sx of [-1, 1]) k.cylX('accent', sx * (w / 2 - w * 0.015), h * 0.35, -d * 0.05, Math.min(0.04, h * 0.05), w * 0.03, 10);
};

const weldingTable: Builder = (k) => {
  const { w, d, h } = k;
  const tt = Math.min(0.03, h * 0.04);
  const ah = Math.min(0.12, h * 0.13);
  const t = clamp(Math.min(w, d) * 0.07, 0.05, 0.09);
  const yA = h - tt - ah, yB = h - tt;
  k.span('main', -w / 2 + 0.02, w / 2 - 0.02, yA, yB, d / 2 - 0.02 - t, d / 2 - 0.02);
  k.span('main', -w / 2 + 0.02, w / 2 - 0.02, yA, yB, -d / 2 + 0.02, -d / 2 + 0.02 + t);
  k.span('main', -w / 2 + 0.02, -w / 2 + 0.02 + t, yA, yB, -d / 2 + 0.02, d / 2 - 0.02);
  k.span('main', w / 2 - 0.02 - t, w / 2 - 0.02, yA, yB, -d / 2 + 0.02, d / 2 - 0.02);
  legs4(k, 'main', -w / 2 + 0.04, w / 2 - 0.04, -d / 2 + 0.04, d / 2 - 0.04, 0, yA, t);
  k.span('steel', -w / 2 + 0.04 + t, w / 2 - 0.04 - t, h * 0.15, h * 0.15 + 0.015, -d / 2 + 0.04 + t, d / 2 - 0.04 - t);
  k.span('dark', -w / 2 + 0.03, w / 2 - 0.03, yB - 0.01, yB - 0.004, -d / 2 + 0.03, d / 2 - 0.03);
  const n = Math.max(4, Math.round(d / 0.1));
  const pitch = d / n, sw = pitch * 0.72;
  for (let i = 0; i < n; i++) {
    const zc = -d / 2 + pitch * (i + 0.5);
    k.span('metal', -w / 2, w / 2, yB, h, zc - sw / 2, zc + sw / 2);
  }
  // earth clamp hanging on the side
  k.span('accent', w / 2 - 0.02, w / 2, yA - 0.12, yA, d * 0.1, d * 0.1 + 0.06);
};

const welder: Builder = (k) => {
  const { w, d, h } = k;
  const wr = clamp(h * 0.06, 0.04, 0.08);
  const py = wr * 2;
  for (const x of [-w / 2 + 0.021, w / 2 - 0.021]) for (const z of [-d / 2 + wr + 0.01, d / 2 - wr - 0.01]) wheelX(k, x, wr, z, wr, 0.04);
  k.span('steel', -w / 2 + 0.045, w / 2 - 0.045, py - 0.03, py, -d / 2 + 0.02, d / 2 - 0.02);
  const bz0 = -d / 2 + d * 0.38, bz1 = d / 2 - 0.02;
  shell(k, -w / 2 + 0.05, w / 2 - 0.05, py, h * 0.62, bz0, bz1 - 0.01);
  k.span('dark', -w / 2 + 0.09, w / 2 - 0.09, h * 0.3, h * 0.56, bz1 - 0.01, bz1);
  k.span('screen', -w * 0.15, w * 0.15, h * 0.46, h * 0.53, bz1, bz1 + 0.004);
  lamp(k, w * 0.2, h * 0.5, bz1 - 0.004, 0.01);
  for (const x of [-w * 0.12, w * 0.12]) k.cylZ('trim', x, h * 0.37, bz1 + 0.008, 0.018, 0.016, 10);
  k.span('mainDark', -w / 2 + 0.07, w / 2 - 0.07, h * 0.62, h * 0.8, bz0 + 0.02, bz1 - 0.05);
  // gas bottles at the back
  const br = clamp(Math.min(w * 0.2, (bz0 + d / 2) * 0.45), 0.05, 0.12);
  const bz = -d / 2 + br + 0.03;
  const xs = w > br * 4.6 + 0.1 ? [-br * 1.15, br * 1.15] : [0];
  for (const x of xs) {
    const shoulder = h * 0.86 - br * 0.6;
    k.cyl('bottle', x, py, bz, br, shoulder - py, 12);
    k.cyl('bottle', x, shoulder, bz, br, br * 0.6, 12, br * 0.35);
    k.cyl('metal', x, h * 0.86, bz, br * 0.22, h * 0.07, 8);
    k.span('accent', x - br * 0.3, x + br * 0.3, h * 0.88, h * 0.92, bz + br * 0.2, bz + br * 0.55);
  }
  // bottle frame and push handle
  for (const x of [-w / 2 + 0.05, w / 2 - 0.05]) k.span('steel', x - 0.015, x + 0.015, py, h - 0.03, -d / 2 + 0.01, -d / 2 + 0.04);
  k.cylX('steel', 0, h - 0.015, -d / 2 + 0.025, 0.015, w - 0.1, 8);
};

const pressBrake: Builder = (k) => {
  const { w, d, h } = k;
  const ft = clamp(w * 0.09, 0.08, 0.25);
  const fz0 = -d / 2 + d * 0.1, fz1 = d * 0.1;
  const fTop = h * 0.9;
  for (const sx of [-1, 1]) {
    const x0 = sx < 0 ? -w / 2 : w / 2 - ft, x1 = x0 + ft;
    shell(k, x0, x1, 0, fTop, fz0, fz1);
    k.span('dark', x0 - 0.0005, x1 + 0.0005, h * 0.42, h * 0.5, fz1 - d * 0.18, fz1 + 0.0005);
    k.span('stripe', x0 + 0.01, x1 - 0.01, 0.02, Math.min(0.3, h * 0.12), fz1, fz1 + 0.004);
    k.cyl('metal', (x0 + x1) / 2, fTop, (fz0 + fz1) / 2 + d * 0.06, ft * 0.35, h - fTop, 12);
  }
  k.span('mainDark', -w / 2 + ft, w / 2 - ft, fTop - h * 0.06, h * 0.97, fz0, fz0 + d * 0.18);
  k.span('main', -w / 2 + ft, w / 2 - ft, h * 0.78, fTop, fz0, fz0 + d * 0.1);
  const rz0 = fz1 - d * 0.16, rz1 = fz1, rc = (rz0 + rz1) / 2;
  k.span('main', -w / 2 + ft * 0.5, w / 2 - ft * 0.5, h * 0.52, h * 0.78, rz0, rz1);
  k.span('metal', -w / 2 + ft, w / 2 - ft, h * 0.46, h * 0.52, rc - 0.02, rc + 0.02);
  k.span('main', -w / 2 + ft * 0.5, w / 2 - ft * 0.5, 0, h * 0.38, rz0, rz1);
  k.span('stripe', -w / 2 + ft, w / 2 - ft, 0.02, Math.min(0.14, h * 0.07), rz1, rz1 + 0.004);
  k.span('edge', -w / 2 + ft * 0.5, w / 2 - ft * 0.5, h * 0.38 - 0.02, h * 0.38, rz1, rz1 + 0.006);
  beacon(k, -w / 2 + ft / 2, fTop, fz1 - Math.min(0.05, ft * 0.4), h - fTop);
  k.span('metal', -w / 2 + ft, w / 2 - ft, h * 0.38, h * 0.42, rc - 0.04, rc + 0.04);
  k.span('steel', -w / 2 + ft, w / 2 - ft, h * 0.4, h * 0.44, fz0 + d * 0.15, fz0 + d * 0.19);
  for (const xa of [-w * 0.25, w * 0.25]) k.span('metal', xa - 0.03, xa + 0.03, h * 0.38, h * 0.41, rz1, d / 2 - 0.02);
  // light curtain posts
  for (const sx of [-1, 1]) k.span('accent', sx * (w / 2 - ft * 0.5) - 0.025, sx * (w / 2 - ft * 0.5) + 0.025, h * 0.3, h * 0.78, rz1 + 0.02, rz1 + 0.06);
  // pendant
  const pw = Math.min(0.3, w * 0.25);
  k.span('dark', w / 2 - pw, w / 2, h * 0.5, h * 0.72, rz1 + 0.07, rz1 + 0.15);
  k.span('screen', w / 2 - pw * 0.85, w / 2 - pw * 0.15, h * 0.6, h * 0.69, rz1 + 0.15, rz1 + 0.155);
  // foot pedal
  k.span('dark', -0.12, 0.12, 0, Math.min(0.1, h * 0.05), d / 2 - 0.32, d / 2 - 0.06);
  k.span('accent', -0.12, 0.12, Math.min(0.1, h * 0.05), Math.min(0.14, h * 0.07), d / 2 - 0.32, d / 2 - 0.2);
};

const rack: Builder = (k) => {
  const { w, d, h } = k;
  const bays = Math.max(1, Math.round(w / 1.35));
  const ut = clamp(Math.min(w, d) * 0.08, 0.05, 0.09);
  const xs: number[] = [];
  for (let i = 0; i <= bays; i++) xs.push(-w / 2 + ut / 2 + (i * (w - ut)) / bays);
  for (const x of xs) {
    k.box('main', x, 0, -d / 2 + ut / 2, ut, h, ut);
    k.box('main', x, 0, d / 2 - ut / 2, ut, h, ut);
    const zA = -d / 2 + ut, zB = d / 2 - ut;
    const steps = 4;
    for (let j = 0; j < steps; j++) {
      const y0 = 0.06 * h + (j * 0.88 * h) / steps, y1 = 0.06 * h + ((j + 1) * 0.88 * h) / steps;
      k.bar('main', [x, y0, j % 2 ? zA : zB], [x, y1, j % 2 ? zB : zA], 0.02);
    }
  }
  const rnd = rng(w * 1000 + h * 100 + d * 10);
  const gap = h * 0.24;
  const bh = Math.min(0.1, h * 0.035);
  for (let L = 0; L < 4; L++) {
    const y = h * (0.04 + L * 0.24) + bh;
    k.span('accent', -w / 2 + ut, w / 2 - ut, y - bh, y, d / 2 - ut, d / 2 - ut * 0.2);
    k.span('accent', -w / 2 + ut, w / 2 - ut, y - bh, y, -d / 2 + ut * 0.2, -d / 2 + ut);
    k.span('trim', -w / 2 + ut, w / 2 - ut, y - 0.015, y, -d / 2 + ut, d / 2 - ut);
    for (let b = 0; b < bays; b++) {
      const bx0 = xs[b] + ut / 2 + 0.03, bx1 = xs[b + 1] - ut / 2 - 0.03;
      let x = bx0;
      while (x < bx1 - 0.15) {
        const bw = Math.min(bx1 - x, (bx1 - bx0) * (0.22 + rnd() * 0.22));
        if (rnd() > 0.3) {
          const bd = (d - 2 * ut) * (0.55 + rnd() * 0.35);
          const hh = gap * (0.3 + rnd() * 0.32);
          const pick = rnd();
          const role: Role = pick < 0.22 ? 'crateA' : pick < 0.36 ? 'crateB' : pick < 0.5 ? 'crateC' : 'cardboard';
          k.span(role, x, x + bw - 0.02, y, y + hh, -bd / 2, bd / 2);
          if (role === 'cardboard') k.span('trim', x + (bw - 0.02) * 0.42, x + (bw - 0.02) * 0.58, y + hh, y + hh + 0.003, -bd / 2, bd / 2);
          else k.span('dark', x + (bw - 0.02) * 0.2, x + (bw - 0.02) * 0.8, y + hh * 0.55, y + hh * 0.75, bd / 2, bd / 2 + 0.004);
        }
        x += bw + 0.02;
      }
    }
  }
};

const compressor: Builder = (k) => {
  const { w, d, h } = k;
  const sk = Math.min(0.08, h * 0.06);
  const bt = h * 0.94;
  k.span('steel', -w / 2, w / 2, 0, sk, -d / 2, d / 2 - 0.02);
  shell(k, -w / 2 + 0.02, w / 2 - 0.02, sk, bt, -d / 2 + 0.02, d / 2 - 0.02);
  lamp(k, -w * 0.3, h * 0.6, d / 2 - 0.012, 0.012);
  k.cyl('dark', w * 0.12, bt, -d * 0.05, Math.min(w, d) * 0.24, h * 0.025, 18);
  k.span('metal', w * 0.12 - Math.min(w, d) * 0.24, w * 0.12 + Math.min(w, d) * 0.24, bt + h * 0.025, bt + h * 0.03, -d * 0.05 - 0.01, -d * 0.05 + 0.01);
  k.cyl('metal', -w * 0.3, bt, -d * 0.3, 0.04, h - bt, 10);
  // side vents
  for (let j = 0; j < 5; j++) {
    const y = sk + (bt - sk) * (0.25 + j * 0.1);
    for (const sx of [-1, 1]) k.span('dark', sx * (w / 2 - 0.02), sx * (w / 2 - 0.012), y, y + 0.03, -d * 0.3, d * 0.3);
  }
  // front panel, door seams, stop button
  k.span('dark', -w * 0.35, -w * 0.05, h * 0.55, h * 0.8, d / 2 - 0.02, d / 2 - 0.008);
  k.span('screen', -w * 0.3, -w * 0.1, h * 0.66, h * 0.76, d / 2 - 0.008, d / 2 - 0.004);
  k.cylZ('accent', -w * 0.2, h * 0.6, d / 2 - 0.006, 0.025, 0.008, 10);
  for (const x of [w * 0.05, w * 0.3]) k.span('dark', x - 0.004, x + 0.004, sk + 0.03, bt - 0.04, d / 2 - 0.02, d / 2 - 0.016);
};

const tank: Builder = (k) => {
  const { w, d, h } = k;
  const R = Math.min(w, d) / 2;
  const r = R * 0.9;
  const ly = h * 0.12;
  const capH = Math.min(r * 0.45, h * 0.12);
  const fit = h * 0.07;
  const cy0 = ly + capH, cy1 = h - fit - capH;
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3 + Math.PI / 6;
    const x = Math.cos(a) * r * 0.7, z = Math.sin(a) * r * 0.7;
    k.box('steel', x, 0, z, 0.05, cy0 - capH * 0.3, 0.05);
    k.box('steel', x, 0, z, 0.12, 0.012, 0.12);
  }
  k.cyl('main', 0, cy0, 0, r, cy1 - cy0, 20);
  k.dome('main', 0, cy1, 0, r, capH, false, 20);
  k.dome('main', 0, cy0, 0, r, capH, true, 20);
  k.cyl('mainDark', 0, (cy0 + cy1) / 2, 0, r * 1.01, 0.02, 20);
  // safety valve on top, gauge and nameplate on the front
  k.cyl('metal', 0, cy1 + capH * 0.85, 0, 0.03, h - 0.03 - (cy1 + capH * 0.85), 8);
  k.cyl('accent', 0, h - 0.03, 0, 0.035, 0.03, 10);
  const gy = cy1 - Math.min(0.12, (cy1 - cy0) * 0.1);
  k.cylZ('dark', 0, gy, r + Math.min(0.02, (R - r) * 0.4), Math.min(0.06, r * 0.18), Math.min(0.03, (R - r) * 0.6), 14);
  k.cylZ('metal', 0, gy - Math.min(0.06, r * 0.18) - 0.02, r - 0.005, 0.012, 0.03, 8);
  k.span('trim', -r * 0.25, r * 0.25, (cy0 + cy1) / 2 + 0.06, (cy0 + cy1) / 2 + 0.2, r * 0.97, r * 0.97 + 0.004);
};

const desk: Builder = (k) => {
  const { w, d, h } = k;
  const top = h * 0.97, tt = Math.min(0.03, h * 0.04);
  k.span('main', -w / 2, w / 2, top - tt, top, -d / 2, d / 2);
  for (const sx of [-1, 1]) {
    const x = sx * (w / 2 - 0.08);
    k.span('steel', x - 0.03, x + 0.03, 0, 0.035, -d / 2 + 0.04, d / 2 - 0.04);
    k.span('steel', x - 0.025, x + 0.025, 0.035, top - tt, -0.025, 0.025);
    k.span('steel', x - 0.025, x + 0.025, top - tt - 0.04, top - tt, -d / 2 + 0.06, d / 2 - 0.06);
  }
  k.span('trim', -w / 2 + 0.11, w / 2 - 0.11, top * 0.38, top - tt, -d / 2 + 0.08, -d / 2 + 0.095);
  const pw = Math.min(0.42, w * 0.24);
  const px1 = w / 2 - 0.12, px0 = px1 - pw;
  k.span('trim', px0, px1, 0.02, top - tt - 0.02, -d / 2 + 0.12, d / 2 - 0.05);
  drawers(k, px0, px1, 0.02, top - tt - 0.02, d / 2 - 0.05, 3, 0.012);
  const lw = Math.min(0.34, w * 0.2), ld = Math.min(0.24, d * 0.3);
  k.span('dark', -w * 0.1 - lw / 2, -w * 0.1 + lw / 2, top, h, -ld / 2, ld / 2);
  k.span('trim', w * 0.12, w * 0.12 + Math.min(0.21, w * 0.12), top, top + (h - top) * 0.4, -0.15, 0.15);
};

const trolley: Builder = (k) => {
  const { w, d, h } = k;
  const cr = clamp(h * 0.05, 0.035, 0.06);
  const by = cr * 2 + 0.02;
  const hx = clamp(w * 0.1, 0.05, 0.09);
  const bx0 = -w / 2 + hx, bx1 = w / 2;
  const hz = 0.015;
  for (const x of [bx0 + 0.06, bx1 - 0.06]) for (const z of [-d / 2 + 0.06, d / 2 - 0.06 - hz]) {
    wheelX(k, x, cr, z, cr, 0.03);
    k.span('steel', x - 0.022, x - 0.016, cr * 0.7, by, z - 0.012, z + 0.012);
    k.span('steel', x + 0.016, x + 0.022, cr * 0.7, by, z - 0.012, z + 0.012);
    k.span('steel', x - 0.025, x + 0.025, by - 0.012, by, z - 0.025, z + 0.025);
  }
  const top = h * 0.9;
  k.span('main', bx0, bx1, by, top, -d / 2, d / 2 - hz);
  const n = clamp(Math.round((top - by) / 0.12), 3, 7);
  drawers(k, bx0, bx1, by + 0.02, top - 0.01, d / 2 - hz, n, hz);
  // top tray with rim
  k.span('dark', bx0 + 0.02, bx1 - 0.02, top, top + 0.008, -d / 2 + 0.02, d / 2 - hz - 0.02);
  const rimY = top + (h * 0.96 - top);
  k.span('trim', bx0, bx1, top, rimY, -d / 2, -d / 2 + 0.015);
  k.span('trim', bx0, bx1, top, rimY, d / 2 - hz - 0.015, d / 2 - hz);
  k.span('trim', bx0, bx0 + 0.015, top, rimY, -d / 2, d / 2 - hz);
  k.span('trim', bx1 - 0.015, bx1, top, rimY, -d / 2, d / 2 - hz);
  // push handle
  const hy = h * 0.8;
  for (const z of [-d * 0.3, d * 0.3]) k.cylX('metal', -w / 2 + hx / 2, hy, z, 0.012, hx, 8);
  k.cylZ('metal', -w / 2 + 0.015, hy, 0, 0.015, d * 0.66, 8);
};

const assemblyTable: Builder = (k, v) => {
  const { w, d, h } = k;
  const qc = v.includes('qc');
  const extra = qc ? clamp(h * 0.14, 0.06, 0.14) : clamp(h * 0.1, 0.04, 0.1);
  const top = h - extra;
  const tt = 0.04;
  const t = clamp(Math.min(w, d) * 0.05, 0.04, 0.06);
  k.span('main', -w / 2, w / 2, top - tt, top - 0.006, -d / 2, d / 2);
  k.span('trim', -w / 2 + 0.025, w / 2 - 0.025, top - 0.006, top, -d / 2 + 0.025, d / 2 - 0.025);
  legs4(k, 'main', -w / 2 + 0.05, w / 2 - 0.05, -d / 2 + 0.05, d / 2 - 0.05, 0.03, top - tt, t);
  for (const x of [-w / 2 + 0.05 + t / 2, w / 2 - 0.05 - t / 2]) for (const z of [-d / 2 + 0.05 + t / 2, d / 2 - 0.05 - t / 2]) k.cyl('dark', x, 0, z, 0.025, 0.03, 8);
  k.span('steel', -w / 2 + 0.05 + t, w / 2 - 0.05 - t, top * 0.18, top * 0.18 + 0.02, -d / 2 + 0.05 + t, d / 2 - 0.05 - t);
  k.span('main', -w / 2 + 0.05, w / 2 - 0.05, top * 0.18, top * 0.18 + 0.04, -d / 2 + 0.05, -d / 2 + 0.05 + t);
  if (qc) {
    k.span('dark', -w * 0.32, w * 0.15, top, top + extra * 0.55, -d * 0.32, d * 0.22);
    k.span('metal', w * 0.24, w * 0.34, top, top + extra * 0.15, -d * 0.2, -d * 0.05);
    k.span('metal', w * 0.28, w * 0.3, top + extra * 0.15, h, -d * 0.14, -d * 0.11);
    k.span('screen', w * 0.36, w * 0.45, top, top + extra * 0.8, -d * 0.35, -d * 0.3);
  } else {
    const bw = 0.2, n = Math.max(2, Math.floor((w * 0.6) / (bw + 0.03)));
    const x0 = -((n * (bw + 0.03)) - 0.03) / 2;
    for (let i = 0; i < n; i++) {
      const x = x0 + i * (bw + 0.03);
      k.span(i % 3 === 1 ? 'accent' : 'mainDark', x, x + bw, top, h, -d / 2 + 0.04, -d / 2 + 0.04 + Math.min(0.2, d * 0.2));
    }
  }
};

const press: Builder = (k, v) => {
  const { w, d, h } = k;
  const fx0 = -w / 2, fx1 = w / 2 - w * 0.28;
  const fw = fx1 - fx0, fc = (fx0 + fx1) / 2;
  const pt = clamp(fw * 0.12, 0.06, 0.15);
  const fz0 = -d * 0.25, fz1 = d * 0.25;
  if (v.includes('cframe')) {
    k.span('main', fx0 + fw * 0.1, fx1 - fw * 0.1, 0, h * 0.92, fz0 - d * 0.2, fz0);
    k.span('main', fx0 + fw * 0.1, fx1 - fw * 0.1, h * 0.7, h * 0.92, fz0, fz1);
    k.span('main', fx0 + fw * 0.1, fx1 - fw * 0.1, 0, h * 0.35, fz0, fz1);
  } else {
    for (const x of [fx0 + 0.02, fx1 - pt - 0.02]) {
      k.span('steel', Math.max(-w / 2, x - 0.04), x + pt + 0.04, 0, 0.06, -d / 2 + 0.04, d / 2 - 0.04);
      shell(k, x, x + pt, 0.06, h * 0.92, fz0, fz1);
      k.span('stripe', x + 0.008, x + pt - 0.008, 0.08, 0.08 + Math.min(0.3, h * 0.12), fz1, fz1 + 0.004);
    }
    beacon(k, fx0 + 0.02 + pt / 2, h * 0.92, fz1 - Math.min(0.05, pt * 0.4), h * 0.08);
    k.span('main', fx0 + 0.02, fx1 - 0.02, h * 0.78, h * 0.92, fz0, fz1);
    // adjustable bed on pins
    k.span('main', fx0 + 0.02 + pt, fx1 - 0.02 - pt, h * 0.3, h * 0.38, fz0 + 0.02, fz1 - 0.02);
    for (const x of [fx0 + 0.02 + pt / 2, fx1 - 0.02 - pt / 2]) k.cylZ('metal', x, h * 0.28, 0, 0.025, fz1 - fz0 + 0.06, 8);
  }
  const cr = Math.min(0.12, fw * 0.15);
  k.cyl('metal', fc, h * 0.92, 0, cr, h * 0.08, 14);
  k.cyl('metal', fc, h * 0.6, 0, cr * 0.45, h * 0.18, 10);
  k.span('mainDark', fc - fw * 0.25, fc + fw * 0.25, h * 0.55, h * 0.6, fz0 + 0.03, fz1 - 0.03);
  // power unit and controls
  const ux0 = fx1 + 0.03, ux1 = w / 2;
  shell(k, ux0, ux1, 0, h * 0.32, -d * 0.35, d * 0.2, 'mainDark');
  k.span('stripe', ux0 + 0.01, ux1 - 0.01, 0.02, Math.min(0.1, h * 0.05), d * 0.2, d * 0.2 + 0.004);
  k.cyl('steel', (ux0 + ux1) / 2, h * 0.32, -d * 0.1, Math.min(0.09, (ux1 - ux0) * 0.3), h * 0.15, 12);
  k.span('dark', ux0, ux1 - 0.02, h * 0.42, h * 0.55, d * 0.2, d * 0.3);
  k.cylZ('trim', (ux0 + ux1) / 2, h * 0.5, d * 0.31, 0.04, 0.02, 12);
  k.span('accent', (ux0 + ux1) / 2 - 0.01, (ux0 + ux1) / 2 + 0.01, h * 0.55, h * 0.64, d * 0.24, d * 0.26);
  k.cyl('dark', (ux0 + ux1) / 2, h * 0.32, d * 0.25, 0.015, h * 0.1, 6);
};

const washer: Builder = (k) => {
  const { w, d, h } = k;
  const ly = h * 0.08, bt = h * 0.72, rim = h * 0.76;
  legs4(k, 'steel', -w / 2 + 0.04, w / 2 - 0.04, -d / 2 + 0.04, d / 2 - 0.04, 0, ly, 0.05);
  k.span('main', -w / 2 + 0.01, w / 2 - 0.01, ly, bt, -d / 2 + 0.01, d / 2 - 0.02);
  k.span('metal', -w / 2, w / 2, bt, rim, d / 2 - 0.05, d / 2);
  k.span('metal', -w / 2, -w / 2 + 0.05, bt, rim, -d / 2, d / 2);
  k.span('metal', w / 2 - 0.05, w / 2, bt, rim, -d / 2, d / 2);
  k.span('dark', -w / 2 + 0.05, w / 2 - 0.05, bt, bt + 0.004, -d / 2 + 0.05, d / 2 - 0.05);
  // raised lid at the back
  k.span('metal', -w / 2, w / 2, bt, h, -d / 2, -d / 2 + 0.035);
  // nozzle and brush
  const nx = w * 0.22, nz = -d / 2 + 0.08;
  k.cyl('metal', nx, rim, nz, 0.012, h * 0.88 - rim, 8);
  k.cylZ('metal', nx, h * 0.88, nz + 0.1, 0.012, 0.2, 8);
  k.span('accent', -w * 0.25, -w * 0.05, bt + 0.004, bt + 0.04, -d * 0.1, d * 0.05);
  // access door and switch
  k.span('dark', -w / 2 + 0.08, w / 2 - 0.08, ly + 0.05, ly + 0.055, d / 2 - 0.02, d / 2 - 0.015);
  k.span('dark', -w * 0.1, w * 0.1, bt - 0.12, bt - 0.04, d / 2 - 0.02, d / 2 - 0.012);
  k.span('accent', -w * 0.03, w * 0.03, bt - 0.1, bt - 0.06, d / 2 - 0.012, d / 2 - 0.008);
  lamp(k, w * 0.07, bt - 0.08, d / 2 - 0.016, 0.01);
};

const pallet: Builder = (k) => {
  const { w, d } = k;
  // A pallet taller than a bare EUR pallet carries a strapped stack of cartons.
  const loaded = k.h > 0.35;
  const h = loaded ? Math.min(0.144, k.h * 0.3) : k.h;
  if (loaded) {
    const ly1 = k.h;
    const ins = Math.min(0.03, w * 0.03);
    const nx = Math.max(1, Math.round((w - 2 * ins) / 0.42));
    const nz = Math.max(1, Math.round((d - 2 * ins) / 0.4));
    const ny = Math.max(1, Math.round((ly1 - h) / 0.32));
    const cw = (w - 2 * ins) / nx, cd = (d - 2 * ins) / nz, ch = (ly1 - h) / ny;
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) for (let l = 0; l < ny; l++) {
      const x0 = -w / 2 + ins + i * cw, z0 = -d / 2 + ins + j * cd, y0 = h + l * ch;
      k.span('cardboard', x0 + 0.004, x0 + cw - 0.004, y0, y0 + ch - 0.004, z0 + 0.004, z0 + cd - 0.004);
      k.span('trim', x0 + cw * 0.42, x0 + cw * 0.58, y0 + ch - 0.004, y0 + ch - 0.001, z0 + 0.004, z0 + cd - 0.004);
    }
    for (const fx of [-0.25, 0.25]) {
      const x = fx * (w - 2 * ins);
      k.span('dark', x - 0.012, x + 0.012, h, ly1, -d / 2 + ins - 0.002, -d / 2 + ins);
      k.span('dark', x - 0.012, x + 0.012, h, ly1, d / 2 - ins, d / 2 - ins + 0.002);
      k.span('dark', x - 0.012, x + 0.012, ly1 - 0.002, ly1, -d / 2 + ins, d / 2 - ins);
    }
  }
  const tb = h * (22 / 144), bl = h * (78 / 144);
  const rows: [number, number][] = [[-d / 2 + 0.0625 * d, 0.125 * d], [0, 0.18 * d], [d / 2 - 0.0625 * d, 0.125 * d]];
  const cols = [-w / 2 + 0.06 * w, 0, w / 2 - 0.06 * w];
  for (const [zc, bw] of rows) {
    k.span('main', -w / 2, w / 2, 0, tb, zc - bw / 2, zc + bw / 2);
    for (const xc of cols) k.span('wood', xc - 0.06 * w, xc + 0.06 * w, tb, tb + bl, zc - bw / 2, zc + bw / 2);
  }
  for (const xc of cols) k.span('main', xc - 0.06 * w, xc + 0.06 * w, tb + bl, tb * 2 + bl, -d / 2, d / 2);
  const widths = [0.18, 0.125, 0.18, 0.125, 0.18].map(f => f * d);
  const gap = (d - widths.reduce((a, b) => a + b, 0)) / 4;
  let z = -d / 2;
  for (const bw of widths) {
    k.span('main', -w / 2, w / 2, h - tb, h, z, z + bw);
    z += bw + gap;
  }
};

const jig: Builder = (k) => {
  const { w, d, h } = k;
  const ct = clamp(Math.min(w, d) * 0.06, 0.12, 0.35);
  const pd = clamp(d * 0.22, Math.min(0.8, d * 0.3), 1.5);
  const fz0 = -d / 2, fz1 = d / 2 - pd;
  const nx = Math.max(2, Math.round(w / 3) + 1);
  const xs = Array.from({ length: nx }, (_, i) => -w / 2 + ct / 2 + (i * (w - ct)) / (nx - 1));
  for (const x of xs) {
    k.box('main', x, 0, fz0 + ct / 2, ct, h, ct);
    k.box('main', x, 0, fz1 - ct / 2, ct, h, ct);
    k.span('main', x - ct * 0.4, x + ct * 0.4, h - ct * 0.8, h, fz0 + ct, fz1 - ct);
    const px = clamp(x, -w / 2 + ct * 0.7, w / 2 - ct * 0.7);
    for (const z of [fz0 + ct * 0.7, fz1 - ct * 0.7]) k.box('steel', px, 0, z, ct * 1.4, 0.02, ct * 1.4);
  }
  k.span('main', -w / 2, w / 2, h - ct, h, fz0, fz0 + ct);
  k.span('main', -w / 2, w / 2, h - ct, h, fz1 - ct, fz1);
  k.span('steel', -w / 2 + ct, w / 2 - ct, 0, ct * 0.8, fz0, fz0 + ct);
  k.span('steel', -w / 2 + ct, w / 2 - ct, 0, ct * 0.8, fz1 - ct, fz1);
  // curved skin panel held by contour ribs
  const iz0 = fz0 + ct, iz1 = fz1 - ct, zc = (iz0 + iz1) / 2;
  const half = ((iz1 - iz0) / 2) * 0.88;
  const arc = 1.6;
  const R = half / Math.sin(arc / 2);
  const yt = h * 0.74;
  const yc = yt - R;
  const yEnd = yc + R * Math.cos(arc / 2);
  const px0 = -w / 2 + ct * 1.4, px1 = w / 2 - ct * 1.4;
  k.arcX('panel', px0, px1, yc, zc, R, arc, 20);
  const tube = Math.max(0.03, ct * 0.18);
  const ribs = Math.max(2, Math.round((px1 - px0) / 1.2) + 1);
  for (let i = 0; i < ribs; i++) {
    const x = px0 + 0.05 + (i * (px1 - px0 - 0.1)) / (ribs - 1);
    k.ribX('steel', x, yc, zc, R + tube, arc, tube);
    for (const sz of [-1, 1]) {
      const ze = zc + sz * (R + tube) * Math.sin(arc / 2);
      k.span('steel', x - tube, x + tube, ct * 0.8, yEnd, ze - tube, ze + tube);
      k.span('accent', x - tube * 1.5, x + tube * 1.5, yEnd - tube * 2, yEnd + tube, ze - tube * 1.5, ze + tube * 1.5);
    }
  }
  k.span('steel', px0, px1, ct * 0.8, ct * 0.8 + tube * 2, zc - (R + tube) * Math.sin(arc / 2) - tube, zc - (R + tube) * Math.sin(arc / 2) + tube);
  k.span('steel', px0, px1, ct * 0.8, ct * 0.8 + tube * 2, zc + (R + tube) * Math.sin(arc / 2) - tube, zc + (R + tube) * Math.sin(arc / 2) + tube);
  // work platform with steps at the left end
  const ph = Math.min(h * 0.35, 1.8);
  const sw = clamp(ph * 1.1, 0.8, Math.max(0.8, w * 0.25));
  const dz0 = fz1, dz1 = d / 2;
  k.span('metal', -w / 2 + sw, w / 2, ph - 0.05, ph, dz0, dz1);
  k.span('stripe', -w / 2 + sw, w / 2, ph - 0.05, ph + Math.min(0.1, (h - ph) * 0.1), dz1 - 0.008, dz1);
  const posts = Math.max(2, Math.round((w - sw) / 1.5) + 1);
  for (let i = 0; i < posts; i++) {
    const x = -w / 2 + sw + 0.04 + (i * (w - sw - 0.08)) / (posts - 1);
    k.box('steel', x, 0, dz1 - 0.06, 0.06, ph - 0.05, 0.06);
    k.box('steel', x, 0, dz0 + 0.06, 0.06, ph - 0.05, 0.06);
    k.box('accent', x, ph, dz1 - 0.03, 0.04, Math.min(1.0, h - ph), 0.04);
  }
  const rail = Math.min(1.0, h - ph);
  k.span('accent', -w / 2 + sw, w / 2, ph + rail - 0.04, ph + rail, dz1 - 0.05, dz1 - 0.01);
  k.span('accent', -w / 2 + sw, w / 2, ph + rail * 0.5 - 0.03, ph + rail * 0.5, dz1 - 0.05, dz1 - 0.01);
  const n = Math.max(3, Math.round(ph / 0.2));
  for (let i = 0; i < n; i++) {
    const x0 = -w / 2 + (i * sw) / n;
    const y = ((i + 1) * ph) / n;
    k.span('metal', x0, x0 + sw / n + 0.02, y - 0.04, y, dz0 + 0.05, dz1 - 0.05);
  }
  k.bar('steel', [-w / 2 + 0.05, 0.03, dz0 + 0.03], [-w / 2 + sw, ph - 0.03, dz0 + 0.03], 0.05);
  k.bar('steel', [-w / 2 + 0.05, 0.03, dz1 - 0.03], [-w / 2 + sw, ph - 0.03, dz1 - 0.03], 0.05);
};

const robot: Builder = (k) => {
  const { w, d, h } = k;
  const s = Math.min(w, d);
  const pedH = h * 0.2;
  k.box('stripe', 0, 0, 0, s * 0.62, 0.03, s * 0.62);
  k.box('steel', 0, 0.03, 0, s * 0.4, pedH - 0.03, s * 0.4);
  beacon(k, s * 0.17, pedH, -s * 0.17, h * 0.12);
  k.cyl('main', 0, pedH, 0, s * 0.2, h * 0.08, 16);
  k.box('main', 0, pedH + h * 0.08, 0, s * 0.28, h * 0.12, s * 0.3);
  const shY = pedH + h * 0.14;
  k.cylX('mainDark', 0, shY, 0, h * 0.06, s * 0.36, 14);
  const L1 = h * 0.42;
  const ez = -L1 * Math.sin(0.17), ey = shY + L1 * Math.cos(0.17);
  k.bar('main', [0, shY, 0], [0, ey, ez], h * 0.09, h * 0.11);
  k.cylX('mainDark', 0, ey, ez, h * 0.05, s * 0.28, 14);
  const wz = Math.min(d / 2 - h * 0.06, h * 0.36), wy = ey + h * 0.03;
  k.bar('main', [0, ey, ez], [0, wy, wz], h * 0.07);
  k.bar('mainDark', [0, ey, ez], [0, ey - h * 0.01, Math.max(-d / 2 + h * 0.06, ez - h * 0.1)], h * 0.1);
  k.cylX('mainDark', 0, wy, wz, h * 0.035, h * 0.08, 12);
  k.bar('steel', [0, wy, wz], [0, wy - h * 0.1, wz], h * 0.04);
  k.cyl('dark', 0, wy - h * 0.14, wz, h * 0.03, h * 0.04, 10);
  k.span('accent', -h * 0.02, h * 0.02, wy - h * 0.17, wy - h * 0.14, wz - h * 0.025, wz + h * 0.025);
};

const person: Builder = (k) => {
  const { w, d, h } = k;
  const S = Math.min(h / 1.75, w / 0.5, d / 0.3);
  k.with(new Matrix4().makeScale(S, S, S), () => {
    for (const sx of [-1, 1]) {
      k.box('dark', sx * 0.09, 0, 0.02, 0.1, 0.07, 0.24);
      k.box('cloth', sx * 0.09, 0.07, 0, 0.13, 0.78, 0.15);
      k.box('cloth', sx * 0.205, 0.86, 0, 0.08, 0.52, 0.1);
      k.sphere('skin', sx * 0.205, 0.83, 0.01, 0.042, 8, 6);
    }
    k.box('cloth', 0, 0.78, 0, 0.32, 0.14, 0.18);
    k.box('main', 0, 0.9, 0, 0.34, 0.5, 0.21);
    k.box('trim', 0, 1.02, 0, 0.345, 0.035, 0.215);
    k.box('trim', 0, 1.16, 0, 0.345, 0.035, 0.215);
    k.cyl('skin', 0, 1.4, 0, 0.05, 0.06, 8);
    k.sphere('skin', 0, 1.56, 0, 0.11, 10, 8);
    k.dome('accent', 0, 1.6, 0, 0.125, 0.1, false, 12);
    k.cyl('accent', 0, 1.595, 0.01, 0.14, 0.012, 12);
  });
};

const forklift: Builder = (k) => {
  const { w, d, h } = k;
  const fl = clamp(w * 0.36, 0.5, 1.2);
  const bx0 = -w / 2, bx1 = w / 2 - fl;
  const mx = bx1 - 0.06;
  const wr = clamp(h * 0.12, 0.12, 0.3);
  const ch = Math.min(h * 0.45, wr * 2 + 0.35);
  const wz = d / 2 - 0.083;
  for (const x of [bx0 + w * 0.12, bx1 - wr * 1.2]) for (const z of [-wz, wz]) {
    k.cylZ('rubber', x, wr, z, wr, 0.16, 16);
    k.cylZ('metal', x, wr, z, wr * 0.5, 0.162, 10);
  }
  shell(k, bx0 + w * 0.08, bx1 - 0.1, wr * 0.6, ch, -d / 2 + 0.17, d / 2 - 0.17);
  k.span('mainDark', bx0, bx0 + w * 0.1, wr * 0.5, ch + h * 0.05, -d / 2 + 0.1, d / 2 - 0.1);
  k.span('main', bx0 + w * 0.06, bx1 - 0.1, ch - 0.06, ch, -d / 2 + 0.02, d / 2 - 0.02);
  k.span('dark', bx0 + w * 0.14, bx0 + w * 0.26, ch, ch + h * 0.12, -d * 0.18, d * 0.18);
  k.span('dark', bx0 + w * 0.12, bx0 + w * 0.15, ch, ch + h * 0.26, -d * 0.18, d * 0.18);
  k.bar('dark', [bx1 - 0.25, ch, 0], [bx1 - 0.32, ch + h * 0.16, 0], 0.04);
  k.cyl('dark', bx1 - 0.32, ch + h * 0.16, 0, 0.1, 0.03, 12);
  // overhead guard
  const gy = h * 0.86;
  for (const x of [bx0 + w * 0.1, bx1 - 0.16]) for (const z of [-d / 2 + 0.1, d / 2 - 0.1]) k.span('steel', x - 0.025, x + 0.025, ch, gy, z - 0.025, z + 0.025);
  for (let i = 0; i < 5; i++) {
    const z = -d / 2 + 0.1 + (i * (d - 0.2)) / 4;
    k.span('steel', bx0 + w * 0.1 - 0.025, bx1 - 0.16 + 0.025, gy, gy + 0.04, z - 0.02, z + 0.02);
  }
  beacon(k, bx0 + w * 0.16, gy + 0.04, 0, h - gy - 0.04);
  // mast, carriage and forks
  for (const z of [-d * 0.26, d * 0.26]) k.span('steel', mx - 0.04, mx + 0.04, 0.05, h, z - 0.04, z + 0.04);
  for (const y of [h * 0.35, h * 0.98 - 0.05]) k.span('steel', mx - 0.03, mx + 0.03, y, y + 0.05, -d * 0.26, d * 0.26);
  k.span('dark', mx + 0.04, mx + 0.08, 0.1, Math.min(0.8, h * 0.4), -d * 0.32, d * 0.32);
  for (const z of [-d * 0.2, d * 0.2]) {
    k.span('metal', mx + 0.08, mx + 0.12, 0.05, Math.min(0.75, h * 0.38), z - 0.06, z + 0.06);
    k.span('metal', mx + 0.08, w / 2, 0.05, 0.095, z - 0.06, z + 0.06);
  }
};

const agv: Builder = (k) => {
  const { w, d, h } = k;
  const wr = clamp(h * 0.16, 0.03, 0.07);
  for (const x of [-w * 0.3, w * 0.3]) for (const z of [-d / 2 + 0.06, d / 2 - 0.06]) k.cylZ('rubber', x, wr, z, wr, 0.05, 12);
  const top = h * 0.78;
  shell(k, -w / 2, w / 2, wr * 0.6, top, -d / 2, d / 2);
  const bh = Math.min(0.08, (top - wr) * 0.35);
  for (const sx of [-1, 1]) k.span('stripe', sx * (w / 2 - 0.006), sx * w / 2, wr, wr + bh, -d / 2 + 0.04, d / 2 - 0.04);
  k.span('stripe', -w / 2 + 0.04, w / 2 - 0.04, wr, wr + bh, d / 2 - 0.006, d / 2);
  k.span('led', -w * 0.3, w * 0.3, top - bh * 0.6, top - bh * 0.3, d / 2 - 0.006, d / 2);
  k.span('dark', -w / 2 + 0.04, w / 2 - 0.04, top, top + h * 0.04, -d / 2 + 0.04, d / 2 - 0.04);
  k.span('trim', -w * 0.34, w * 0.34, top + h * 0.04, h, -d * 0.36, d * 0.36);
  k.cyl('dark', w / 2 - 0.08, top + h * 0.04, 0, Math.min(0.04, d * 0.08), h * 0.18, 12);
};

export const BUILDERS: Record<string, Builder> = {
  forklift, agv,
  box, 'cnc-mill': cncMill, lathe, drill, bandsaw, cabinet, bench, bin, 'welding-table': weldingTable, welder,
  'press-brake': pressBrake, rack, compressor, tank, desk, trolley, 'assembly-table': assemblyTable, press,
  washer, pallet, jig, robot, person,
  ...AIRCRAFT_BUILDERS,
  ...VEHICLE_BUILDERS,
};

/** Shapes whose contact shadow reads better round. */
export const ROUND = new Set(['tank', 'robot', 'person']);

const MATCH: [string, RegExp][] = [
  ['press-brake', /press[-_ ]?brake|brake[-_ ]?press|bending/],
  ['welding-table', /weld(ing)?[-_ ]?table/],
  ['cnc-mill', /cnc|\bmill|machining|\bvmc\b|\bhmc\b/],
  ['lathe', /lathe|turning/],
  ['drill', /drill/],
  ['bandsaw', /band[-_ ]?saw|\bsaw/],
  ['welder', /welder|\bmig\b|\btig\b|welding[-_ ]?(machine|unit|set)/],
  ['compressor', /compressor/],
  ['tank', /\btank|receiver|vessel|silo/],
  ['washer', /wash/],
  ['forklift', /fork[-_ ]?lift|lift[-_ ]?truck|reach[-_ ]?truck/],
  ['agv', /\bagv\b|\bamr\b|autonomous|mobile[-_ ]?robot/],
  ['pallet', /pallet/],
  ['rack', /\brack|shel(f|ves|ving)/],
  ['trolley', /trolley|\bcart\b/],
  ['bench', /bench/],
  ['desk', /desk|office/],
  ['cabinet', /cabinet|locker|cupboard|switchboard|wardrobe/],
  ['bin', /\bbins?\b|\bskip\b|swarf|container/],
  ['assembly-table', /assembly|quality|inspection|\btable/],
  ['press', /\bpress/],
  ['jig', /\bjig|fixture/],
  ['robot', /robot|\bcobot|\barm\b/],
  ['person', /person|operator|worker|human|people/],
  ['fighter-complete', /fighter/],
];

const CATEGORY_FALLBACK: Record<string, string> = {
  bench: 'bench', cabinet: 'cabinet', storage: 'rack', jig: 'jig', robot: 'robot', transport: 'pallet',
};

export function resolveShape(hints: (string | undefined)[], category?: string): string {
  for (const hint of hints) if (hint && BUILDERS[hint]) return hint;
  for (const hint of hints) {
    if (!hint) continue;
    const s = hint.toLowerCase();
    for (const [shape, re] of MATCH) if (re.test(s)) return shape;
  }
  return (category && CATEGORY_FALLBACK[category]) || 'box';
}

export function variantFlags(name: string): string {
  const s = name.toLowerCase();
  const f: string[] = [];
  if (/locker/.test(s)) f.push('locker');
  if (/switch|electr|chemical|flammable|fuse|panel/.test(s)) f.push('panel');
  if (/heavy|vise|vice|fitting/.test(s)) f.push('heavy');
  if (/grind/.test(s)) f.push('grind');
  if (/measur|setup|metrolog/.test(s)) f.push('measur');
  if (/quality|inspect|\bqc\b|measur/.test(s)) f.push('qc');
  if (/c[-_ ]?frame/.test(s)) f.push('cframe');
  return f.join(',');
}

export function buildModel(shape: string, variant: string, w: number, d: number, h: number): Built {
  const W = Math.max(0.02, w), D = Math.max(0.02, d), H = Math.max(0.02, h);
  const key = `${shape}|${variant}|${W.toFixed(3)}|${D.toFixed(3)}|${H.toFixed(3)}`;
  return cachedModel(key, () => {
    const k = new Kit(W, D, H);
    try {
      (BUILDERS[shape] ?? box)(k, variant);
      return k.build();
    } catch {
      const fb = new Kit(W, D, H);
      box(fb, '');
      return fb.build();
    }
  });
}

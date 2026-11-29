import type { Kit } from '../models/kit';

/**
 * Road vehicles and parking equipment, low-poly, in local item space (footprint centred at the origin,
 * base at y = 0, front = +Z). Side profiles are drawn at a reference length and height and scaled to the item.
 */

type Profile = [number, number][];

/** Extrude a side profile, given in metres for a vehicle `len` long and `hgt` tall, across a share of the width. */
function profile(k: Kit, role: Parameters<Kit['prismX']>[0], pts: Profile, len: number, hgt: number, share: number) {
  const sz = k.d / len, sy = k.h / hgt;
  k.prismX(role, pts.map(([z, y]) => [z * sz, y * sy]), -k.w * share / 2, k.w * share / 2);
}

/** Tyre with a hub, its outer face on the side of the footprint. */
function wheel(k: Kit, side: number, z: number, r: number, width: number) {
  const x = side * (k.w / 2 - width / 2 - 0.003);
  k.cylX('rubber', x, r, z, r, width, 16);
  k.cylX('metal', x, r, z, r * 0.55, width + 0.004, 10);
}

const car = (k: Kit) => {
  const { w, d, h } = k;
  const L = 4.6, H = 1.5, sz = d / L, sy = h / H;
  const r = 0.32 * Math.min(sy, sz * 1.2), tw = Math.min(0.22, w * 0.12);
  for (const side of [-1, 1]) for (const z of [-1.42 * sz, 1.38 * sz]) wheel(k, side, z, r, tw);
  // Lower body up to the belt line, bonnet sloping to the nose.
  profile(k, 'main', [[-2.27, 0.26], [-2.27, 0.82], [-2.1, 0.95], [1.0, 0.97], [2.18, 0.83], [2.3, 0.6], [2.28, 0.26]], L, H, 0.94);
  // Glasshouse, then the roof panel and pillars in body colour.
  profile(k, 'dark', [[-2.02, 0.95], [-1.32, 1.39], [0.22, 1.44], [1.06, 0.97]], L, H, 0.84);
  profile(k, 'main', [[-1.22, 1.38], [-1.18, 1.5], [0.1, 1.5], [0.2, 1.43]], L, H, 0.8);
  // Bumpers, lamps and mirrors.
  k.span('dark', -w * 0.47, w * 0.47, 0.22 * sy, 0.42 * sy, d / 2 - 0.06, d / 2);
  k.span('dark', -w * 0.47, w * 0.47, 0.22 * sy, 0.42 * sy, -d / 2, -d / 2 + 0.06);
  for (const sx of [-1, 1]) {
    k.span('trim', sx * w * 0.3, sx * w * 0.44, 0.66 * sy, 0.76 * sy, d / 2 - 0.12, d / 2 - 0.02);
    k.span('crateB', sx * w * 0.3, sx * w * 0.45, 0.72 * sy, 0.84 * sy, -d / 2, -d / 2 + 0.05);
    k.span('main', sx * w * 0.42, sx * w * 0.5, 1.0 * sy, 1.1 * sy, 0.82 * sz, 0.92 * sz);
  }
};

const van = (k: Kit) => {
  const { w, d, h } = k;
  const L = 5.4, H = 2.3, sz = d / L, sy = h / H;
  const r = 0.34 * Math.min(sy * 1.4, sz * 1.2), tw = Math.min(0.24, w * 0.12);
  for (const side of [-1, 1]) for (const z of [-1.75 * sz, 1.72 * sz]) wheel(k, side, z, r, tw);
  // Cargo box and cab in one profile, a short bonnet in front of a raked windscreen.
  profile(k, 'main', [[-2.68, 0.3], [-2.68, 2.2], [-2.58, 2.3], [1.2, 2.3], [1.86, 1.28], [2.62, 1.02], [2.7, 0.76], [2.7, 0.3]], L, H, 0.98);
  profile(k, 'dark', [[1.12, 2.22], [1.79, 1.28], [1.88, 1.3], [1.22, 2.27]], L, H, 0.9);
  for (const sx of [-1, 1]) {
    k.span('dark', sx * w * 0.485, sx * w * 0.5, 1.3 * sy, 1.95 * sy, 0.55 * sz, 1.55 * sz);
    k.span('dark', sx * w * 0.485, sx * w * 0.5, 0.35 * sy, 0.5 * sy, -d / 2 + 0.1, d / 2 - 0.1);
    k.span('trim', sx * w * 0.3, sx * w * 0.45, 0.82 * sy, 0.94 * sy, d / 2 - 0.12, d / 2 - 0.02);
    k.span('crateB', sx * w * 0.38, sx * w * 0.48, 0.9 * sy, 1.45 * sy, -d / 2, -d / 2 + 0.05);
    k.span('mainDark', sx * w * 0.44, sx * w * 0.5, 1.55 * sy, 1.75 * sy, 1.62 * sz, 1.72 * sz);
  }
  k.span('dark', -w * 0.48, w * 0.48, 0.26 * sy, 0.5 * sy, d / 2 - 0.08, d / 2);
  k.span('dark', -w * 0.48, w * 0.48, 0.26 * sy, 0.45 * sy, -d / 2, -d / 2 + 0.06);
  k.span('mainDark', -0.004, 0.004, 0.4 * sy, 2.15 * sy, -d / 2, -d / 2 + 0.01);
};

const evCharger = (k: Kit) => {
  const { w, d, h } = k;
  k.span('dark', -w / 2, w / 2, 0, 0.08, -d / 2, d / 2);
  k.span('main', -w * 0.42, w * 0.42, 0.08, h - 0.06, -d * 0.38, d * 0.38);
  k.span('dark', -w * 0.45, w * 0.45, h - 0.06, h, -d * 0.42, d * 0.42);
  k.span('screen', -w * 0.24, w * 0.24, h * 0.66, h * 0.8, d * 0.38, d * 0.4);
  k.span('led', -w * 0.3, w * 0.3, h * 0.86, h * 0.89, d * 0.38, d * 0.41);
  k.span('dark', -w * 0.12, w * 0.12, h * 0.42, h * 0.56, d * 0.38, d / 2);
};

const payStation = (k: Kit) => {
  const { w, d, h } = k;
  k.span('dark', -w / 2, w / 2, 0, 0.06, -d / 2, d / 2);
  k.span('main', -w * 0.44, w * 0.44, 0.06, h - 0.08, -d * 0.42, d * 0.36);
  k.span('dark', -w / 2, w / 2, h - 0.08, h, -d / 2, d / 2);
  k.span('trim', -w * 0.36, w * 0.36, h * 0.3, h * 0.86, d * 0.36, d * 0.38);
  k.span('screen', -w * 0.24, w * 0.24, h * 0.66, h * 0.8, d * 0.38, d * 0.4);
  k.span('dark', -w * 0.18, w * 0.18, h * 0.5, h * 0.54, d * 0.38, d * 0.42);
  k.span('dark', -w * 0.22, w * 0.22, h * 0.36, h * 0.42, d * 0.38, d * 0.44);
};

const boomBarrier = (k: Kit) => {
  const { w, d, h } = k;
  const cab = Math.min(0.42, w * 0.2), top = h * 0.84, arm = Math.min(0.09, h * 0.08);
  const x0 = -w / 2;
  k.span('dark', x0, x0 + cab, 0, 0.06, -d / 2, d / 2);
  k.span('main', x0 + 0.02, x0 + cab - 0.02, 0.06, top, -d * 0.4, d * 0.4);
  k.cyl('accent', x0 + cab / 2, top, 0, Math.min(0.06, d * 0.12), h - top, 10);
  // Red and white boom resting on a fork at the far end.
  const seg = 0.5;
  for (let x = x0 + cab, i = 0; x < w / 2 - 1e-6; x += seg, i++) {
    k.span(i % 2 ? 'trim' : 'main', x, Math.min(w / 2, x + seg), top - arm * 1.6, top - arm * 0.6, -arm / 2, arm / 2);
  }
  k.span('dark', w / 2 - 0.08, w / 2 - 0.02, 0, top - arm * 1.6, -0.04, 0.04);
};

export const VEHICLE_BUILDERS: Record<string, (k: Kit) => void> = {
  car, van, 'ev-charger': evCharger, 'pay-station': payStation, 'boom-barrier': boomBarrier,
};

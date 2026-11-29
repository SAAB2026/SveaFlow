import type { Kit } from '../../models/kit';

/**
 * Outdoor vehicles and equipment, low-poly, in local item space (footprint centred at the origin, base at y = 0,
 * length along Z, front = +Z). Parts are laid out as shares of the footprint, so a resized entry keeps its look.
 */

/** Tyre pair across the width at z. */
function axle(k: Kit, z: number, r: number, width: number) {
  for (const side of [-1, 1]) {
    const x = side * (k.w / 2 - width / 2 - 0.01);
    k.cylX('rubber', x, r, z, r, width, 14);
    k.cylX('metal', x, r, z, r * 0.5, width + 0.006, 8);
  }
}

/** Articulated lorry: cab-over tractor in body colour pulling a box trailer. */
const truck = (k: Kit) => {
  const { w, d, h } = k;
  const r = Math.min(0.5, h * 0.13), tw = Math.min(0.32, w * 0.13);
  const cab = Math.min(2.4, d * 0.16), front = d / 2;
  // Tractor: chassis, cab with a dark windscreen band and a roof fairing.
  k.span('dark', -w * 0.42, w * 0.42, r * 0.6, r * 1.5, front - cab - 1.6, front);
  k.span('main', -w / 2, w / 2, r * 1.4, h * 0.78, front - cab, front);
  k.span('dark', -w * 0.47, w * 0.47, h * 0.52, h * 0.7, front - 0.04, front);
  k.span('mainDark', -w * 0.44, w * 0.44, h * 0.78, h * 0.9, front - cab, front - cab * 0.35);
  k.span('trim', -w * 0.42, w * 0.42, r * 1.5, r * 2.1, front - 0.03, front);
  // Trailer: a long light box with a rear frame.
  const t0 = -d / 2, t1 = front - cab - 0.5;
  k.span('trim', -w / 2, w / 2, r * 2.2, h, t0, t1);
  k.span('dark', -w * 0.42, w * 0.42, r * 1.2, r * 2.2, t0, t1);
  k.span('edge', -w / 2, w / 2, r * 2.2, h, t0, t0 + 0.06);
  for (const z of [front - 0.8, front - cab - 0.9, front - cab - 2.2]) axle(k, z, r, tw);
  for (const z of [t0 + 1.2, t0 + 2.6, t0 + 4.0]) axle(k, z, r, tw);
};

/** ISO container: corrugated sides in body colour, door end with locking bars. */
const container = (k: Kit) => {
  const { w, d, h } = k;
  const f = 0.08;
  k.span('main', -w / 2 + 0.03, w / 2 - 0.03, f, h - f, -d / 2 + f, d / 2 - f);
  const step = 0.6;
  for (let z = -d / 2 + f + step / 2; z < d / 2 - f; z += step) {
    for (const side of [-1, 1]) k.span('mainDark', side * (w / 2 - 0.04), side * w / 2, f, h - f, z - 0.12, z + 0.12);
  }
  // Corner posts and rails.
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.span('edge', sx * w / 2 - f / 2, sx * w / 2 + f / 2, 0, h, sz * d / 2 - f / 2, sz * d / 2 + f / 2);
  for (const y of [0, h - f]) for (const sx of [-1, 1]) k.span('edge', sx * w / 2 - f / 2, sx * w / 2 + f / 2, y, y + f, -d / 2, d / 2);
  k.span('edge', -w / 2, w / 2, h - f, h, -d / 2, -d / 2 + f);
  k.span('edge', -w / 2, w / 2, 0, f, -d / 2, -d / 2 + f);
  for (const x of [-w * 0.3, -w * 0.1, w * 0.1, w * 0.3]) k.span('steel', x - 0.02, x + 0.02, f, h - f, -d / 2 - 0.01, -d / 2 + f);
};

/** Low tow tractor with a small cab offset to one side. */
const tug = (k: Kit) => {
  const { w, d, h } = k;
  const r = Math.min(0.42, h * 0.26), tw = Math.min(0.32, w * 0.16);
  k.span('main', -w / 2 + 0.05, w / 2 - 0.05, r * 0.5, h * 0.5, -d / 2, d / 2);
  k.span('dark', -w / 2 + 0.05, w / 2 - 0.05, r * 0.5, r * 0.8, d / 2 - 0.1, d / 2);
  k.span('dark', -w / 2 + 0.05, w / 2 - 0.05, r * 0.5, r * 0.8, -d / 2, -d / 2 + 0.1);
  k.span('mainDark', -w * 0.44, -w * 0.02, h * 0.5, h * 0.62, -d * 0.12, d * 0.24);
  k.span('dark', -w * 0.42, -w * 0.04, h * 0.62, h * 0.96, -d * 0.1, d * 0.22);
  k.span('main', -w * 0.44, -w * 0.02, h * 0.96, h, -d * 0.12, d * 0.24);
  k.cyl('accent', w * 0.3, h * 0.5, -d * 0.3, 0.06, h * 0.25, 8);
  axle(k, d * 0.3, r, tw);
  axle(k, -d * 0.3, r, tw);
};

/** Ground power unit on a two-axle trailer with a tow bar. */
const groundPower = (k: Kit) => {
  const { w, d, h } = k;
  const r = Math.min(0.28, h * 0.17), tw = Math.min(0.2, w * 0.13), bar = Math.min(0.9, d * 0.25);
  const z0 = -d / 2, z1 = d / 2 - bar;
  k.span('dark', -w * 0.4, w * 0.4, r, r * 1.6, z0, z1);
  k.span('main', -w / 2 + 0.03, w / 2 - 0.03, r * 1.6, h, z0, z1);
  k.span('dark', -w / 2, w / 2, h * 0.45, h * 0.75, z0 + (z1 - z0) * 0.15, z0 + (z1 - z0) * 0.55);
  k.span('panel', w / 2 - 0.02, w / 2, h * 0.5, h * 0.7, z0 + (z1 - z0) * 0.62, z0 + (z1 - z0) * 0.85);
  k.span('stripe', -w / 2, w / 2, r * 1.6, r * 1.6 + 0.12, z1 - 0.03, z1);
  k.bar('steel', [0, r * 1.3, z1], [0, r * 0.9, d / 2], 0.08);
  axle(k, z0 + (z1 - z0) * 0.2, r, tw);
  axle(k, z0 + (z1 - z0) * 0.8, r, tw);
};

/** Refuelling truck: cab in front of a rounded tank in body colour with a hose cabinet at the rear. */
const fuelBowser = (k: Kit) => {
  const { w, d, h } = k;
  const r = Math.min(0.5, h * 0.15), tw = Math.min(0.3, w * 0.12);
  const cab = Math.min(2.2, d * 0.24), front = d / 2;
  k.span('dark', -w * 0.42, w * 0.42, r * 0.6, r * 1.5, -d / 2, front);
  k.span('trim', -w / 2, w / 2, r * 1.4, h * 0.82, front - cab, front);
  k.span('dark', -w * 0.47, w * 0.47, h * 0.5, h * 0.72, front - 0.04, front);
  const tr = Math.min((w / 2) * 0.96, (h - r * 2) / 2);
  const t0 = -d / 2 + 1.1, t1 = front - cab - 0.3;
  k.cylZ('main', 0, r * 1.7 + tr, (t0 + t1) / 2, tr, t1 - t0, 18);
  k.span('mainDark', -w * 0.15, w * 0.15, r * 1.7 + tr * 1.9, r * 1.7 + tr * 2, t0 + 0.4, t1 - 0.4);
  k.span('steel', -w / 2 + 0.05, w / 2 - 0.05, r * 1.4, h * 0.7, -d / 2, t0 - 0.1);
  axle(k, front - 0.9, r, tw);
  axle(k, -d / 2 + 1.6, r, tw);
  axle(k, -d / 2 + 3.0, r, tw);
};

export const OUTDOOR_BUILDERS: Record<string, (k: Kit) => void> = {
  truck, 'container-20': container, 'container-40': container, 'aircraft-tug': tug, 'ground-power': groundPower, 'fuel-bowser': fuelBowser,
};

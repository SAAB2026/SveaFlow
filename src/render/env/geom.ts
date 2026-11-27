import * as THREE from 'three';
import type { Vec2 } from '../../core/types';

/** Convex hull (monotone chain) of site points. */
export function hull(pts: Vec2[]): Vec2[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [], upper: Vec2[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Flat convex polygons (site coords) merged into one horizontal geometry at height y. */
export function fanGeometry(polys: Vec2[][], y: number): THREE.BufferGeometry {
  const pos: number[] = [];
  for (const poly of polys) {
    for (let i = 1; i < poly.length - 1; i++) {
      const a = poly[0], b = poly[i], c = poly[i + 1];
      // Wind so the face points up (+Y) in world space (X = x, Z = y).
      pos.push(a.x, y, a.y, c.x, y, c.y, b.x, y, b.y);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Tube along a list of world points (for glowing arcs). */
export function tube(points: THREE.Vector3[], radius: number): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const curve = new THREE.CatmullRomCurve3(points);
  return new THREE.TubeGeometry(curve, Math.max(8, points.length * 2), radius, 8, false);
}

/** Runs of consecutive points with y above the horizon. */
export function aboveRuns(points: THREE.Vector3[], minY = 0): THREE.Vector3[][] {
  const runs: THREE.Vector3[][] = [];
  let cur: THREE.Vector3[] = [];
  for (const p of points) {
    if (p.y >= minY) cur.push(p);
    else if (cur.length) { runs.push(cur); cur = []; }
  }
  if (cur.length) runs.push(cur);
  return runs.filter(r => r.length > 1);
}

/** A pie wedge of unit radius and unit height, centred on world -Z (north when the site is compass-aligned). */
export function wedgeGeometry(spanRad: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  const a0 = Math.PI / 2 - spanRad / 2, a1 = Math.PI / 2 + spanRad / 2;
  s.moveTo(0, 0);
  s.absarc(0, 0, 1, a0, a1, false);
  s.lineTo(0, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false, curveSegments: 6 });
  g.rotateX(-Math.PI / 2);
  return g;
}

export const lerpColor = (a: string, b: string, t: number) => new THREE.Color(a).lerp(new THREE.Color(b), Math.max(0, Math.min(1, t)));
export const smooth = (e0: number, e1: number, x: number) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

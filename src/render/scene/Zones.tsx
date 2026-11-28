import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Text } from '@react-three/drei';
import { useStore } from '../../core/store';
import { bounds, footprint } from '../../core/geometry';
import type { Item, Zone } from '../../core/types';
import { patchLookFlat } from '../look/patchLook';

const lensFlat = (m: THREE.Material | null) => { if (m) patchLookFlat(m); };

const STRIPE = 0.08;   // painted aisle line width, metres
const INSET = 0.06;

/** Painted floor lines along the long edges of a corridor, laid just inside the polygon. */
function stripeGeo(zone: Zone): THREE.BufferGeometry | null {
  const poly = zone.polygon;
  if (poly.length < 3) return null;
  const b = bounds(poly);
  const minDim = Math.min(b.x1 - b.x0, b.y1 - b.y0);
  const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length, cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
  const pos: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], c = poly[(i + 1) % poly.length];
    const dx = c.x - a.x, dy = c.y - a.y, L = Math.hypot(dx, dy);
    if (L < minDim * 1.5) continue;
    let nx = -dy / L, ny = dx / L;
    if ((cx - a.x) * nx + (cy - a.y) * ny < 0) { nx = -nx; ny = -ny; }
    const o0 = INSET, o1 = INSET + STRIPE;
    const p = (q: { x: number; y: number }, o: number) => [q.x + nx * o, 0, q.y + ny * o];
    const A0 = p(a, o0), B0 = p(c, o0), B1 = p(c, o1), A1 = p(a, o1);
    pos.push(...A0, ...B0, ...B1, ...A0, ...B1, ...A1);
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

function ZoneDecal({ zone, layer, dark }: { zone: Zone; layer: number; dark: boolean }) {
  const y = 0.008 + layer * 0.002;
  const corridor = zone.kind === 'corridor';
  const geo = useMemo(() => {
    const g = new THREE.ShapeGeometry(new THREE.Shape(zone.polygon.map(p => new THREE.Vector2(p.x, p.y))));
    g.rotateX(Math.PI / 2); // shape x,y -> world x,z
    return g;
  }, [zone.polygon]);
  const stripes = useMemo(() => (corridor ? stripeGeo(zone) : null), [zone, corridor]);
  useEffect(() => () => geo.dispose(), [geo]);
  useEffect(() => () => stripes?.dispose(), [stripes]);

  return (
    <>
      <mesh geometry={geo} position-y={y} renderOrder={2 + layer} raycast={() => {}}>
        <meshBasicMaterial color={zone.color} transparent opacity={corridor ? 0.1 : dark ? 0.12 : 0.18} depthWrite={false} side={THREE.DoubleSide}
          polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1 - layer} toneMapped={false} ref={lensFlat} />
      </mesh>
      {stripes && (
        <mesh geometry={stripes} position-y={y + 0.002} renderOrder={3 + layer} raycast={() => {}}>
          <meshBasicMaterial color={dark ? '#c99a06' : '#e8b100'} transparent opacity={0.9} depthWrite={false} side={THREE.DoubleSide}
            polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2 - layer} toneMapped={false} ref={lensFlat} />
        </mesh>
      )}
    </>
  );
}

/** One type size for every zone and corridor name, painted on the floor (metres). */
export const ZONE_FONT = 0.3;
const NAME_X = 0.22, NAME_Y = 0.2;
const named = (zone: Zone) => zone.kind !== 'safety' && zone.kind !== 'keepout';

type NameRect = { x0: number; y0: number; x1: number; y1: number };
const clash = (r: NameRect, items: readonly Item[]) => items.some(i => {
  const f = bounds(footprint(i, 0.15)); // margin for the status ring drawn around each item
  return r.x0 < f.x1 && f.x0 < r.x1 && r.y0 < f.y1 && f.y0 < r.y1;
});

/** Floor area a zone name covers, so plan labels can keep clear of it. Null when the name is not drawn.
 *  The name sits in the zone's top-left corner, or the bottom-left corner when equipment covers the top. */
export function zoneNameRect(zone: Zone, items: readonly Item[] = []): NameRect | null {
  if (!named(zone) || zone.polygon.length < 3) return null;
  const b = bounds(zone.polygon);
  const w = b.x1 - b.x0, h = b.y1 - b.y0;
  if (w < 1.2 || h < ZONE_FONT * 2.6) return null;
  const tw = Math.min(w - NAME_X * 2, zone.name.length * ZONE_FONT * 0.56), th = ZONE_FONT * 1.25;
  const top = { x0: b.x0 + NAME_X, y0: b.y0 + NAME_Y, x1: b.x0 + NAME_X + tw, y1: b.y0 + NAME_Y + th };
  if (!clash(top, items)) return top;
  const bottom = { ...top, y0: b.y1 - NAME_Y - th, y1: b.y1 - NAME_Y };
  if (!clash(bottom, items)) return bottom;
  // Both corners covered: the first free gap down the zone's left side, otherwise the top corner.
  for (let y = top.y0 + 0.05; y < bottom.y0; y += 0.05) {
    const r = { ...top, y0: y, y1: y + th };
    if (!clash(r, items)) return r;
  }
  return top;
}

/** Zone name painted on the floor at the zone's top-left corner (plan view only). */
function ZoneName({ zone, items, dark }: { zone: Zone; items: readonly Item[]; dark: boolean }) {
  const r = zoneNameRect(zone, items);
  if (!r) return null;
  const b = bounds(zone.polygon);
  return (
    <Text position={[r.x0, 0.03, r.y0]} rotation={[-Math.PI / 2, 0, 0]} fontSize={ZONE_FONT} maxWidth={b.x1 - b.x0 - NAME_X * 2}
      color={dark ? '#7d879a' : '#8b8680'} anchorX="left" anchorY="top" letterSpacing={0.01} renderOrder={6}
      material-depthWrite={false} material-toneMapped={false}>
      {zone.name}
    </Text>
  );
}

export default function Zones() {
  const zones = useStore(s => s.project.zones);
  const plan = useStore(s => s.view === 'plan');
  const dark = useStore(s => s.theme === 'dark');
  const items = useStore(s => s.project.items);
  return (
    <group>
      {zones.map((z, i) => <ZoneDecal key={z.id} zone={z} layer={i} dark={dark} />)}
      {plan && zones.map(z => <ZoneName key={z.id} zone={z} items={items} dark={dark} />)}
    </group>
  );
}

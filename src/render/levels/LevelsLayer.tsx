import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { useStore } from '../../core/store';
import { activeBuilding } from '../../core/site';
import { DECK_SLAB, activeDeck, elevationFor, levelCount, levelOf } from '../../core/levels';
import type { Id, Item } from '../../core/types';
import { useWorld } from '../scene/world';
import { patchLook, patchLookFlat } from '../look/patchLook';
import { DECK_PALETTE, buildDecks } from './decks';

// Decks of a multi-deck building. In plan and 3D everything above the active deck is cut away, like the
// hall's own cutaway walls, and only items on the active deck answer the pointer. The plan shows the active deck alone.

const noRaycast = () => {};
/** A cut this high keeps everything (the plane stays, so switching decks never recompiles materials). */
const OPEN = 1e6;

let byId: { items: Item[]; map: Map<Id, Item> } | null = null;
const itemMap = (items: Item[]) => {
  if (byId?.items !== items) byId = { items, map: new Map(items.map(i => [i.id, i])) };
  return byId.map;
};

const itemIdOf = (o: THREE.Object3D | null): Id | null => {
  for (let x = o; x; x = x.parent) if (typeof x.userData?.itemId === 'string') return x.userData.itemId as Id;
  return null;
};

/** Pointer hits on items off the active deck are dropped: they are cut away above it, and covered by its slab below. */
function deckHits(hits: THREE.Intersection[]): THREE.Intersection[] {
  const s = useStore.getState();
  const hall = s.project.hall;
  if (levelCount(hall) < 2) return hits;
  const deck = activeDeck(s), items = itemMap(s.project.items);
  return hits.filter(h => {
    const id = itemIdOf(h.object);
    const it = id ? items.get(id) : undefined;
    return !it || levelOf(it, hall) === deck;
  });
}

export default function LevelsLayer() {
  const hall = useStore(s => s.project.hall);
  const zones = useStore(s => s.project.zones);
  const parking = useStore(s => activeBuilding(s.project)?.kind === 'parking');
  const view = useStore(s => s.view);
  const dark = useStore(s => s.theme === 'dark');
  const deck = useStore(activeDeck);
  const inside = useWorld(s => s.world) === 'building';
  const gl = useThree(s => s.gl);
  const invalidate = useThree(s => s.invalidate);
  const setEvents = useThree(s => s.setEvents);
  const n = levelCount(hall);
  const multi = inside && n > 1;
  const plan = view === 'plan';
  const cutting = multi && (plan || view === 'orbit');

  const geo = useMemo(() => (multi ? buildDecks(hall, zones, { parking, dark, plan }) : null), [multi, hall, zones, parking, dark, plan]);
  useEffect(() => () => { if (geo) for (const g of Object.values(geo)) g?.dispose(); }, [geo]);

  const planes = useRef<[THREE.Plane, THREE.Plane] | null>(null);
  useEffect(() => {
    if (!cutting) return;
    const p: [THREE.Plane, THREE.Plane] = [new THREE.Plane(new THREE.Vector3(0, -1, 0), OPEN), new THREE.Plane(new THREE.Vector3(0, 1, 0), OPEN)];
    planes.current = p;
    gl.clippingPlanes = p;
    setEvents({ filter: deckHits });
    return () => {
      planes.current = null;
      gl.clippingPlanes = [];
      setEvents({ filter: undefined });
      invalidate();
    };
  }, [cutting, gl, setEvents, invalidate]);

  // Above: cut just inside the slab of the deck above, so the active deck's columns and walls show their tops.
  // Below, in plan only: everything under the active deck's floor, including the ground floor's markings.
  useEffect(() => {
    if (!planes.current) return;
    const [above, below] = planes.current;
    above.constant = deck < n - 1 ? elevationFor(deck + 1, hall) - DECK_SLAB + 0.01 : OPEN;
    below.constant = plan && deck > 0 ? 0.05 - elevationFor(deck, hall) : OPEN;
    invalidate();
  }, [deck, n, hall, plan, cutting, invalidate]);

  if (!geo) return null;
  const pal = DECK_PALETTE[dark ? 'dark' : 'light'];
  return (
    <group name="decks">
      {geo.body && (
        <mesh geometry={geo.body} raycast={noRaycast}>
          {plan
            ? <meshBasicMaterial key="plan" color={pal.plan} toneMapped={false} />
            : <meshStandardMaterial key="lit" vertexColors roughness={0.92} metalness={0} envMapIntensity={0.8}
                ref={(m: THREE.MeshStandardMaterial | null) => { if (m) patchLook(m); }} />}
        </mesh>
      )}
      {geo.caps && (
        <mesh geometry={geo.caps} raycast={noRaycast}>
          <meshBasicMaterial vertexColors toneMapped={false} ref={(m: THREE.MeshBasicMaterial | null) => { if (m) patchLookFlat(m); }} />
        </mesh>
      )}
      {geo.tops && (
        <mesh geometry={geo.tops} raycast={noRaycast}>
          <meshBasicMaterial vertexColors toneMapped={false} />
        </mesh>
      )}
      {geo.marks && (
        <mesh geometry={geo.marks} raycast={noRaycast} renderOrder={2}>
          <meshBasicMaterial vertexColors toneMapped={false} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2}
            ref={(m: THREE.MeshBasicMaterial | null) => { if (m) patchLookFlat(m); }} />
        </mesh>
      )}
    </group>
  );
}

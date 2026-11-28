import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  BoxGeometry, Color, CylinderGeometry, Frustum, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial,
  SphereGeometry, Sphere, Vector3, type BufferGeometry, type Group, type Material, type Object3D,
} from 'three';
import { useStore } from '../../core/store';
import type { Id, Item } from '../../core/types';
import { getAsset } from '../../catalog/catalog';
import { resolveShape, variantFlags } from '../models/shapes';
import { outlineParts } from '../models/materials';
import { patchLook, patchLookFlat } from '../look/patchLook';
import { itemsRoot } from '../scene/Items';
import { SHADOW_LAYER, shadowBake } from '../scene/Shadows';
import { ambientFrame } from '../scene/AdaptiveQuality';
import { useSimStore, type StationState } from '../../sim/simStore';
import {
  HOME, MACHINE_SHAPES, armCycle, emitArm, emitBody, idleBody, machineAnchors, mixPose, workBody,
  type Anchors, type ArmColors, type ArmPose, type BodyColors, type BodyPose, type Emit, type Part,
} from './rig';

// Life in the hall: robot arms run a pick-and-place cycle, operators shift and work at the bench they face,
// and with the Day Reel on, machines show their simulated state (busy spindle, status light).
// Static robot and operator models are hidden while their animated twin stands in; everything here is
// four instanced draw calls, and frames are only requested while something moves on screen.

const ROBOT_CAD = new Set(['cad-irb-120']);
const WORK_CATEGORIES = new Set(['bench', 'jig', 'machine', 'product', 'robot']);
const noRaycast = () => {};

const hash = (s: string, salt = 0) => {
  let x = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619);
  return ((x >>> 0) % 10007) / 10007;
};

const DARKEN = new Color('#111827');
const hsl = { h: 0, s: 0, l: 0 };
/** Same paint treatment as the static models' 'main' role. */
function paint(hex: string): Color {
  const c = new Color(hex);
  c.getHSL(hsl);
  return c.setHSL(hsl.h, Math.min(1, hsl.s * 1.12 + 0.04), Math.min(0.62, hsl.l * 0.96));
}

const FIXED = {
  steel: new Color('#58616d'), black: new Color('#25292f'), base: new Color('#f5b301'), accent: new Color('#f7b500'),
  part: new Color('#c3cad2'), cloth: new Color('#2d4363'), skin: new Color('#e2b08e'), band: new Color('#e4e8ed'),
};
const GLOW = {
  idle: new Color('#94a3b8'), flowing: new Color('#22c55e'), backing: new Color('#f59e0b'), overflow: new Color('#e11d48'),
  spindle: new Color('#9bd8ff'),
};

interface RobotLife { kind: 'robot'; item: Item; colors: ArmColors; phase: number; cycle: number; blend: number; pose: ArmPose }
interface PersonLife { kind: 'person'; item: Item; colors: BodyColors; phase: number; target: Id | null; toward: number; pose: BodyPose }
interface MachineLife { kind: 'machine'; item: Item; anchors: Anchors; spin: number }

interface Cast { robots: RobotLife[]; people: PersonLife[]; machines: MachineLife[] }

function castOf(items: Item[], library: Parameters<typeof getAsset>[1]): Cast {
  const robots: RobotLife[] = [], people: PersonLife[] = [], machines: MachineLife[] = [];
  const workSpots: { it: Item }[] = [];
  const persons: Item[] = [];
  for (const it of items) {
    const asset = getAsset(it.assetId, library);
    const glb = asset?.model.kind === 'glb';
    const shape = glb ? '' : resolveShape([asset?.model.kind === 'procedural' ? asset.model.shape : undefined, it.assetId, it.name], asset?.category);
    const color = it.color ?? asset?.color ?? '#94a3b8';
    if (asset && WORK_CATEGORIES.has(asset.category)) workSpots.push({ it });
    if (shape === 'robot' || ROBOT_CAD.has(it.assetId)) {
      const main = paint(color);
      robots.push({
        kind: 'robot', item: it, phase: hash(it.id), cycle: 6 + 4 * hash(it.id, 7), blend: useSimStore.getState().on ? 0 : 1, pose: { ...HOME },
        colors: { main, dark: main.clone().lerp(DARKEN, 0.4), steel: FIXED.steel, base: FIXED.base, black: FIXED.black, accent: FIXED.accent, part: FIXED.part },
      });
    } else if (shape === 'person') {
      persons.push(it);
      people.push({
        kind: 'person', item: it, phase: hash(it.id), target: null, toward: 0, pose: idleBody(0, 0, {} as BodyPose),
        colors: { cloth: FIXED.cloth, vest: paint(color), skin: FIXED.skin, boots: FIXED.black, band: FIXED.band, hat: FIXED.accent },
      });
    } else if (MACHINE_SHAPES.has(shape)) {
      const anchors = machineAnchors(shape, variantFlags(it.name), it.size.w, it.size.d, it.size.h);
      if (anchors) machines.push({ kind: 'machine', item: it, anchors, spin: hash(it.id) * 6 });
    }
  }
  // Each operator works at the nearest bench, jig or machine in front of them (within reach of a step or two).
  for (const p of people) {
    const a = (p.item.rotation * Math.PI) / 180;
    let best = 2.2;
    for (const { it } of workSpots) {
      if (it.id === p.item.id) continue;
      const dx = it.position.x - p.item.position.x, dz = it.position.y - p.item.position.y;
      const lx = Math.cos(a) * dx - Math.sin(a) * dz, lz = Math.sin(a) * dx + Math.cos(a) * dz;
      const yaw = Math.atan2(lx, lz);
      const gap = Math.hypot(dx, dz) - 0.5 * Math.min(it.size.w, it.size.d);
      if (lz <= 0 || Math.abs(yaw) > 1.2 || gap >= best) continue;
      best = gap;
      p.target = it.id;
      p.toward = yaw;
    }
  }
  return { robots, people, machines };
}

// Shared unit geometry and materials (never disposed; tiny and reused across halls).
let shared: { box: BufferGeometry; cyl: BufferGeometry; sph: BufferGeometry; lit: Material; glow: Material } | null = null;
function sharedParts() {
  if (!shared) {
    shared = {
      box: new BoxGeometry(1, 1, 1),
      cyl: new CylinderGeometry(1, 1, 1, 14),
      sph: new SphereGeometry(1, 10, 8),
      lit: patchLook(new MeshStandardMaterial({ color: '#ffffff', roughness: 0.48, metalness: 0.12, flatShading: true })),
      glow: patchLookFlat(new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false })),
    };
  }
  return shared;
}

const pow2 = (n: number) => Math.max(8, 2 ** Math.ceil(Math.log2(Math.max(1, n))));

function makeMesh(geo: BufferGeometry, mat: Material, cap: number, lit: boolean): InstancedMesh {
  const m = new InstancedMesh(geo, mat, cap);
  m.count = 0;
  m.frustumCulled = false;
  m.raycast = noRaycast;
  m.setColorAt(0, new Color());
  if (lit) m.layers.enable(SHADOW_LAYER);
  else m.renderOrder = 3;
  return m;
}

let reduced: MediaQueryList | null = null;
const reducedMotion = () => {
  if (!reduced && typeof window !== 'undefined' && window.matchMedia) reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  return !!reduced?.matches;
};

const isOutline = (o: Object3D) => {
  const mat = (o as Object3D & { material?: unknown }).material;
  const p = outlineParts();
  return mat === p.edgeMat || mat === p.padMat;
};

const rootOf = (o: Object3D) => { let r = o; while (r.parent) r = r.parent; return r; };

export default function LifeLayer() {
  const items = useStore(s => s.project.items);
  const library = useStore(s => s.project.library);
  const xray = useStore(s => s.xray);
  const invalidate = useThree(s => s.invalidate);
  const group = useRef<Group>(null);
  const cast = useMemo(() => castOf(items, library), [items, library]);

  const meshes = useMemo(() => {
    const p = sharedParts();
    const R = cast.robots.length, P = cast.people.length, M = cast.machines.length;
    return {
      box: makeMesh(p.box, p.lit, pow2(R * 11 + P * 12), true),
      cyl: makeMesh(p.cyl, p.lit, pow2(R * 5 + P * 2), true),
      sph: makeMesh(p.sph, p.lit, pow2(P * 4), true),
      glow: makeMesh(p.sph, p.glow, pow2(M * 5), false),
    };
    // Capacity follows the head count, rounded up so small edits keep the same buffers.
  }, [cast]);
  useEffect(() => () => { for (const m of Object.values(meshes)) m.dispose(); }, [meshes]);

  // Static models hidden by this layer; restored when they leave the cast or the layer unmounts.
  const hidden = useRef(new Set<Object3D>());
  useEffect(() => () => { hidden.current.forEach(o => { o.visible = true; }); hidden.current.clear(); }, []);

  useEffect(() => {
    const kick = () => invalidate();
    const sim = useSimStore.subscribe(kick);
    document.addEventListener('visibilitychange', kick);
    const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    mq?.addEventListener?.('change', kick);
    return () => { sim(); document.removeEventListener('visibilitychange', kick); mq?.removeEventListener?.('change', kick); };
  }, [invalidate]);

  const scratch = useMemo(() => ({
    inv: new Matrix4(), F: new Matrix4(), work: { ...HOME } as ArmPose, body: {} as BodyPose, frustum: new Frustum(),
    pv: new Matrix4(), sphere: new Sphere(), v: new Vector3(), c: new Color(), M: new Matrix4(), S: new Matrix4(), last: 0,
  }), []);

  useFrame(({ scene, camera }) => {
    const root = group.current;
    if (!root) return;
    const now = performance.now() / 1000;
    const dt = scratch.last ? Math.min(0.1, now - scratch.last) : 0;
    scratch.last = now;
    const still = reducedMotion();
    const sim = useSimStore.getState();
    const states: Map<Id, StationState> | null = sim.on ? sim.stationStateAt(sim.t) : null;

    // Item groups currently in the hall (Items publishes its root; it is detached in the site view).
    const g = itemsRoot.current;
    const groups = new Map<Id, Object3D>();
    if (g && rootOf(g) === scene) for (const ch of g.children) if (ch.userData.itemId) groups.set(ch.userData.itemId as Id, ch);

    root.updateWorldMatrix(true, false);
    scratch.inv.copy(root.matrixWorld).invert();
    const { frustum, sphere, v } = scratch;
    frustum.setFromProjectionMatrix(scratch.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    let moving = false;
    const seen = (o: Object3D, r: number) => {
      sphere.center.copy(v.setFromMatrixPosition(o.matrixWorld));
      sphere.radius = r;
      return frustum.intersectsSphere(sphere);
    };

    const counts: Record<Part | 'glow', number> = { box: 0, cyl: 0, sph: 0, glow: 0 };
    const emit: Emit = (part, m, color) => {
      const mesh = meshes[part];
      const n = counts[part];
      if (n >= mesh.instanceMatrix.count) return;
      mesh.setMatrixAt(n, m);
      mesh.setColorAt(n, color);
      counts[part] = n + 1;
    };
    const glow = (m: Matrix4, color: Color) => {
      const n = counts.glow;
      if (n >= meshes.glow.instanceMatrix.count) return;
      meshes.glow.setMatrixAt(n, m);
      meshes.glow.setColorAt(n, color);
      counts.glow = n + 1;
    };

    const nextHidden = new Set<Object3D>();
    const standIn = (o: Object3D) => {
      const model = o.children[0];
      if (!model) return;
      for (const ch of model.children) {
        if (isOutline(ch)) continue;
        ch.visible = false;
        nextHidden.add(ch);
      }
    };
    const frameOf = (o: Object3D) => {
      o.updateWorldMatrix(true, false);
      return scratch.F.multiplyMatrices(scratch.inv, o.matrixWorld);
    };

    if (!xray) {
      for (const r of cast.robots) {
        const o = groups.get(r.item.id);
        if (!o) continue;
        const busy = states ? (states.get(r.item.id)?.busy ?? 0) > 0 : true;
        const target = still || !busy ? 0 : 1;
        const prev = r.blend;
        r.blend = still ? target : r.blend + (target - r.blend) * Math.min(1, dt * 2.5);
        if (Math.abs(r.blend - target) < 0.002) r.blend = target;
        const inView = seen(o, r.item.size.h + 0.5);
        if (inView && (r.blend > 0 || prev !== r.blend)) moving = moving || !still;
        const p = ((now / r.cycle + r.phase) % 1 + 1) % 1;
        mixPose(HOME, armCycle(p, scratch.work), r.blend, r.pose);
        standIn(o);
        const { w, d, h } = r.item.size;
        emitArm(frameOf(o), w, d, h, r.pose, r.colors, emit);
      }
      for (const p of cast.people) {
        const o = groups.get(p.item.id);
        if (!o) continue;
        const working = p.target !== null && (states ? (states.get(p.target)?.busy ?? 0) > 0 : true);
        const t = still ? 0 : now;
        if (working) workBody(t, p.phase, p.toward, p.pose);
        else idleBody(t, p.phase, p.pose);
        if (!still && seen(o, 1.2)) moving = true;
        standIn(o);
        const { w, d, h } = p.item.size;
        emitBody(frameOf(o), w, d, h, p.pose, p.colors, emit);
      }
    }

    if (states) {
      const { c, M, S } = scratch;
      for (const m of cast.machines) {
        const o = groups.get(m.item.id);
        if (!o) continue;
        const st = states.get(m.item.id);
        const busy = (st?.busy ?? 0) > 0;
        const inView = seen(o, Math.max(m.item.size.w, m.item.size.d));
        const F0 = frameOf(o);
        const [bx, by, bz, br] = m.anchors.beacon;
        const pulse = busy && !still ? 0.5 + 0.5 * Math.sin(now * 4 + m.spin) : 1;
        const tone = busy ? GLOW[st?.pressure === 'backing' || st?.pressure === 'overflow' ? st.pressure : 'flowing'] : GLOW.idle;
        const rr = busy ? br * (1.7 + 0.5 * pulse) : br * 1.25;
        c.copy(tone).multiplyScalar(busy ? 0.75 + 0.45 * pulse : 0.6);
        glow(M.copy(F0).multiply(S.makeTranslation(bx, by, bz)).multiply(S.makeScale(rr, rr, rr)), c);
        if (busy && m.anchors.spindle) {
          const [sx, sy, sz, sr, axis] = m.anchors.spindle;
          if (!still) m.spin += dt * 14;
          const core = sr * (0.75 + 0.15 * pulse);
          c.copy(GLOW.spindle).multiplyScalar(0.8 + 0.3 * pulse);
          glow(M.copy(F0).multiply(S.makeTranslation(sx, sy, sz)).multiply(S.makeScale(core, core, core)), c);
          c.copy(GLOW.spindle).multiplyScalar(1.3);
          for (let i = 0; i < 3; i++) {
            const a = m.spin + (i * Math.PI * 2) / 3;
            const ox = axis === 'y' ? Math.cos(a) * sr * 1.6 : 0;
            const oy = axis === 'x' ? Math.cos(a) * sr * 1.6 : 0;
            const oz = Math.sin(a) * sr * 1.6;
            const dr = sr * 0.26;
            glow(M.copy(F0).multiply(S.makeTranslation(sx + ox, sy + oy, sz + oz)).multiply(S.makeScale(dr, dr, dr)), c);
          }
          if (inView && !still) moving = true;
        } else if (busy && inView && !still) moving = true;
      }
    }

    // Restore anything no longer stood in for; a change in who is hidden re-bakes the floor shadows.
    let changed = nextHidden.size !== hidden.current.size;
    hidden.current.forEach(o => {
      if (!nextHidden.has(o)) { o.visible = true; changed = true; }
    });
    hidden.current = nextHidden;
    if (changed) shadowBake.dirty = true;

    for (const key of ['box', 'cyl', 'sph', 'glow'] as const) {
      const mesh = meshes[key];
      mesh.count = counts[key];
      mesh.visible = counts[key] > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    if (moving && typeof document !== 'undefined' && document.visibilityState === 'visible') ambientFrame(invalidate);
  });

  return (
    <group ref={group}>
      <primitive object={meshes.box} />
      <primitive object={meshes.cyl} />
      <primitive object={meshes.sph} />
      <primitive object={meshes.glow} />
    </group>
  );
}

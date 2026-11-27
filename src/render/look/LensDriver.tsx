import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { DataTexture, LinearFilter, PlaneGeometry, RGBAFormat, UnsignedByteType, Vector3, type Mesh, type Texture } from 'three';
import { useStore } from '../../core/store';
import type { Project } from '../../core/types';
import { MODE, U, setMainRenderer } from './uniforms';
import { createLensFloorMaterial, createLensSkyMaterial } from './patchLook';
import { buildField, type Field } from './field';
import { rampTexture } from './ramps';
import { availableLenses, useLens, type LensId } from './lensStore';

// Drives the lens uniforms: builds fields, runs the scan-curtain wipe and keeps the lens floor in place.

const WIPE_MS = 650;
const SOFT_MS = 150;
const REBUILD_MS = 150;
const FLOOR_Y = 0.005;
const BUILDING_VIEWS = new Set(['plan', 'orbit', 'walk']);

const THEME = {
  light: { clay: '#d8d3cb', floor: '#ebe7e1' },
  dark: { clay: '#5a616c', floor: '#1d2129' },
};

const BLANK = { field: U.uSfFieldA.value, ramp: U.uSfRampA.value };
const noRaycast = () => {};
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const modeOf = (l: LensId) => (l === 'normal' ? MODE.normal : l === 'blueprint' ? MODE.blueprint : MODE.data);

function makeTexture(f: Field): DataTexture {
  const t = new DataTexture(f.data, f.cols, f.rows, RGBAFormat, UnsignedByteType);
  t.magFilter = t.minFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}

interface Slot { lens: LensId; tex: Texture | null; w: number; d: number }

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export default function LensDriver() {
  const gl = useThree(s => s.gl);
  const camera = useThree(s => s.camera);
  const invalidate = useThree(s => s.invalidate);
  const view = useStore(s => s.view);
  const theme = useStore(s => s.theme);
  const hall = useStore(s => s.project.hall);
  const flows = useStore(s => s.project.flows);
  const items = useStore(s => s.project.items);
  const lens = useLens(s => s.lens);
  const active = BUILDING_VIEWS.has(view);
  const effective: LensId = active ? lens : 'normal';

  const floorMat = useMemo(createLensFloorMaterial, []);
  const skyMat = useMemo(createLensSkyMaterial, []);
  const floorGeo = useMemo(() => new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), []);
  const skyGeo = useMemo(() => new PlaneGeometry(2, 2), []);
  const floorRef = useRef<Mesh>(null);
  const skyRef = useRef<Mesh>(null);
  const slots = useRef<{ A: Slot; B: Slot }>({ A: { lens: 'normal', tex: null, w: 1, d: 1 }, B: { lens: 'normal', tex: null, w: 1, d: 1 } });
  const wipe = useRef<{ start: number; dur: number } | null>(null);

  useEffect(() => {
    setMainRenderer(gl);
    invalidate();
    return () => setMainRenderer(null);
  }, [gl, invalidate]);

  useEffect(() => () => { floorMat.dispose(); skyMat.dispose(); floorGeo.dispose(); skyGeo.dispose(); }, [floorMat, skyMat, floorGeo, skyGeo]);

  useEffect(() => {
    U.uSfClay.value.set(THEME[theme].clay);
    U.uSfFloorClay.value.set(THEME[theme].floor);
    invalidate();
  }, [theme, invalidate]);

  // Drop to Normal when the building no longer has the data a lens needs.
  useEffect(() => {
    if (!availableLenses({ hall, flows, items }).includes(lens)) useLens.getState().setLens('normal');
  }, [hall, flows, items, lens]);

  // ---- slots → uniforms ----

  const release = (tex: Texture | null) => {
    const s = slots.current;
    if (tex && tex !== s.A.tex && tex !== s.B.tex) tex.dispose();
  };

  const sync = () => {
    const { A, B } = slots.current;
    U.uSfModeA.value = modeOf(A.lens);
    U.uSfModeB.value = modeOf(B.lens);
    U.uSfFieldA.value = A.tex ?? BLANK.field;
    U.uSfFieldB.value = B.tex ?? BLANK.field;
    U.uSfRampA.value = rampTexture(A.lens) ?? BLANK.ramp;
    U.uSfRampB.value = rampTexture(B.lens) ?? BLANK.ramp;
    U.uSfBoundsA.value.set(0, 0, A.w, A.d);
    U.uSfBoundsB.value.set(0, 0, B.w, B.d);
    const shown = A.lens !== 'normal' || B.lens !== 'normal' || !!wipe.current;
    if (floorRef.current) floorRef.current.visible = shown;
    if (skyRef.current) skyRef.current.visible = A.lens === 'blueprint' || B.lens === 'blueprint';
    invalidate();
  };

  /** Builds the lens field into a slot; returns the texture it replaced (release it once no slot uses it). */
  const fill = (slot: Slot, l: LensId, p: Project): Texture | null => {
    const old = slot.tex;
    const f = buildField(p, l);
    slot.lens = l;
    slot.tex = f ? makeTexture(f) : null;
    slot.w = f ? f.cols * f.cell : 1;
    slot.d = f ? f.rows * f.cell : 1;
    return old;
  };

  const finishWipe = () => {
    const s = slots.current;
    if (!wipe.current) return;
    wipe.current = null;
    const old = s.A.tex;
    s.A = { ...s.B };
    release(old);
    U.uSfWipe.value = 0;
    U.uSfWipeOn.value = 0;
    sync();
  };

  const aimCurtain = () => {
    const h = useStore.getState().project.hall;
    const f = camera.getWorldDirection(new Vector3());
    const up = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    let dx = f.x + up.x, dz = f.z + up.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) { dx = 0; dz = -1; } else { dx /= len; dz /= len; }
    const proj = [[0, 0], [h.width, 0], [0, h.depth], [h.width, h.depth]].map(([x, z]) => x * dx + z * dz);
    const lo = Math.min(...proj), hi = Math.max(...proj), pad = (hi - lo) * 0.06 + 0.5;
    U.uSfDir.value.set(dx, dz);
    U.uSfRange.value.set(lo - pad, hi + pad);
  };

  // ---- lens changes: wipe to the new lens ----

  const shownLens = useRef<LensId>('normal');
  useEffect(() => {
    if (shownLens.current === effective) return;
    shownLens.current = effective;
    finishWipe();
    const s = slots.current;
    const p = useStore.getState().project;
    if (!active) {
      // Leaving the building views: switch instantly, nothing to sweep across.
      const oldB = fill(s.B, 'normal', p);
      const old = s.A.tex;
      s.A = { ...s.B };
      release(old);
      release(oldB);
      sync();
      return;
    }
    release(fill(s.B, effective, p));
    aimCurtain();
    const soft = reducedMotion();
    U.uSfSoft.value = soft ? 1 : 0;
    U.uSfWipe.value = 0;
    U.uSfWipeOn.value = 1;
    wipe.current = { start: performance.now(), dur: soft ? SOFT_MS : WIPE_MS };
    sync();
    // finishWipe/fill/sync only touch refs and shared uniforms, so they are not dependencies.
  }, [effective, active]);

  // ---- project changes: rebuild the shown field shortly after (only Status while dragging) ----

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = useStore.subscribe((st, prev) => {
      if (st.project === prev.project && st.gestureBase === prev.gestureBase) return;
      const s = slots.current;
      const target = wipe.current ? s.B : s.A;
      if (target.lens !== 'status' && target.lens !== 'flow' && target.lens !== 'safety') return;
      if (st.gestureBase && target.lens !== 'status') return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const cur = wipe.current ? slots.current.B : slots.current.A;
        if (!BUILDING_VIEWS.has(useStore.getState().view)) return;
        const old = fill(cur, cur.lens, useStore.getState().project);
        if (!wipe.current) slots.current.B = { ...slots.current.A };
        release(old);
        sync();
      }, REBUILD_MS);
    });
    return () => { clearTimeout(timer); unsub(); };
  }, []);

  // ---- per frame: advance the wipe, keep the floor on the hall ----

  useFrame(() => {
    const w = wipe.current;
    if (!w) return;
    const t = Math.min(1, (performance.now() - w.start) / w.dur);
    U.uSfWipe.value = ease(t);
    if (t >= 1) finishWipe();
    else invalidate();
  });

  const cx = hall.width / 2, cz = hall.depth / 2;
  const size = (Math.max(hall.width, hall.depth) + 24) * 3.2;
  useEffect(() => {
    floorMat.uniforms.uSfHall.value.set(0, 0, hall.width, hall.depth);
    invalidate();
  }, [hall.width, hall.depth, floorMat, invalidate]);

  if (!active) return null;
  return (
    <>
      <mesh
        ref={floorRef}
        geometry={floorGeo}
        material={floorMat}
        position={[cx, FLOOR_Y, cz]}
        scale={[size, 1, size]}
        renderOrder={1.5}
        raycast={noRaycast}
        visible={slots.current.A.lens !== 'normal' || slots.current.B.lens !== 'normal'}
        userData={{ noExport: true }}
      />
      <mesh
        ref={skyRef}
        geometry={skyGeo}
        material={skyMat}
        frustumCulled={false}
        renderOrder={-1000}
        raycast={noRaycast}
        visible={slots.current.A.lens === 'blueprint' || slots.current.B.lens === 'blueprint'}
        userData={{ noExport: true }}
      />
    </>
  );
}

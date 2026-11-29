import { Component, Suspense, memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { Line, useGLTF } from '@react-three/drei';
import { Box3, EdgesGeometry, Matrix4, Vector3, type BufferGeometry, type Color, type Group, type Material, type Mesh } from 'three';

const STEEL = '#7d8794';
import type { Item } from '../core/types';
import { useStore } from '../core/store';
import { getAsset } from '../catalog/catalog';
import { buildModel, resolveShape, variantFlags } from './models/shapes';
import { ACCENT, ghostMaterial, outlineParts, roleMaterial, xrayMaterial, type Look } from './models/materials';
import { useBatch, type Part } from './batch/batches';
import { castShadows } from './models/castShadows';

interface Props { item: Item; selected: boolean; hovered: boolean; ghost?: boolean }

const noRaycast = () => {};
const FALLBACK_COLOR = '#94a3b8'; // neutral grey for items without a colour

/**
 * One piece of equipment in local item space: footprint centred at the origin, base at y = 0,
 * width along X, depth along Z, front towards +Z. The parent group places and rotates it.
 */
function ItemModel({ item, selected, hovered, ghost = false }: Props) {
  const library = useStore(s => s.project.library);
  const asset = useMemo(() => getAsset(item.assetId, library), [item.assetId, library]);
  const xray = useStore(s => s.xray);
  const { w, d, h } = item.size;
  const color = item.color ?? asset?.color ?? FALLBACK_COLOR;
  const look: Look = { ghost, xray, selected, hovered };
  // Idle items may be drawn by a batch of identical ones. Selected, hovered and ghost items draw themselves, and so does
  // everything in X-ray, where see-through parts must blend in per-mesh depth order.
  const batchable = !ghost && !selected && !hovered && !xray;
  const glbUrl = asset?.model.kind === 'glb' ? asset.model.url : undefined;
  const shape = resolveShape(
    [asset?.model.kind === 'procedural' ? asset.model.shape : undefined, item.assetId, item.name],
    asset?.category,
  );
  const variant = variantFlags(item.name);
  const box = <Procedural batchable={batchable} shape="box" variant="" w={w} d={d} h={h} color={color} look={look} />;

  return (
    <group>
      {/* Floor contact shadows are baked for the whole layout in scene/Shadows.tsx. */}
      {glbUrl ? (
        <GlbBoundary key={glbUrl} fallback={box}>
          <Suspense fallback={box}>
            <GlbModel url={glbUrl} batchable={batchable} w={w} d={d} h={h} color={color} tint={item.color} look={look} />
          </Suspense>
        </GlbBoundary>
      ) : (
        <Procedural batchable={batchable} shape={shape} variant={variant} w={w} d={d} h={h} color={color} look={look} />
      )}
      {selected && !ghost && <Outline w={w} d={d} h={h} />}
    </group>
  );
}

export default memo(ItemModel);

/** Roles that carry the silhouette; the selection outline traces their hard edges. */
const OUTLINED = new Set(['main', 'mainDark']);

const edges = new WeakMap<BufferGeometry, number[]>();

/** Hard edges (over 30°) of a part, worked out once per geometry however many identical items are selected. */
function edgePoints(g: BufferGeometry): number[] {
  let p = edges.get(g);
  if (!p) {
    const e = new EdgesGeometry(g, 30);
    p = Array.from(e.attributes.position.array);
    e.dispose();
    edges.set(g, p);
  }
  return p;
}

interface ProceduralProps { batchable: boolean; shape: string; variant: string; w: number; d: number; h: number; color: string; look: Look }

function Procedural({ batchable, shape, variant, w, d, h, color, look }: ProceduralProps) {
  // The parts sit straight in the item model's group, which a batch then places and stands in for.
  const anchor = useRef<Mesh>(null);
  const built = useMemo(() => buildModel(shape, variant, w, d, h), [shape, variant, w, d, h]);
  const { ghost, xray, selected, hovered } = look;
  const parts = useMemo<Part[]>(
    () => built.map(([role, geometry]) => ({ geometry, material: roleMaterial(role, color, { ghost, xray, selected, hovered }), matrix: null })),
    [built, color, ghost, xray, selected, hovered],
  );
  useBatch(() => anchor.current?.parent ?? null, batchable, parts);
  const outline = selected && !ghost;
  return (
    <>
      {built.map(([role, geometry], k) => (
        <mesh
          key={role}
          ref={k === 0 ? anchor : undefined}
          geometry={geometry}
          material={parts[k].material}
          {...(ghost ? { raycast: noRaycast } : {})}
        >
          {outline && OUTLINED.has(role) && (
            <Line segments points={edgePoints(geometry)} color={ACCENT} lineWidth={2} transparent opacity={0.95} renderOrder={2} raycast={noRaycast} />
          )}
        </mesh>
      ))}
    </>
  );
}

function Outline({ w, d, h }: { w: number; d: number; h: number }) {
  const p = outlineParts();
  return (
    <>
      <lineSegments geometry={p.edgeGeo} material={p.edgeMat} position={[0, h / 2, 0]} scale={[w + 0.03, h + 0.03, d + 0.03]} raycast={noRaycast} />
      <mesh geometry={p.padGeo} material={p.padMat} position={[0, 0.006, 0]} scale={[w + 0.12, 1, d + 0.12]} raycast={noRaycast} />
    </>
  );
}

// ---- imported models (GLB, e.g. converted CAD) ----

const steel = new WeakMap<Material, Material>();

/** CAD exports often carry near-white default materials; those get a brushed-steel finish so they read in the hall. */
function finish(mat: Material): Material {
  const std = mat as Material & { color?: Color; metalness?: number; roughness?: number };
  if (!std.color) return mat;
  const { r, g, b } = std.color;
  if (0.2126 * r + 0.7152 * g + 0.0722 * b < 0.72) return mat;
  let c = steel.get(mat) as typeof std | undefined;
  if (!c) {
    c = mat.clone() as typeof std;
    c.color!.set(STEEL);
    if (c.metalness !== undefined) c.metalness = 0.55;
    if (c.roughness !== undefined) c.roughness = 0.42;
    steel.set(mat, c);
  }
  return c;
}

const tints = new WeakMap<Material, Map<string, Material>>();

/** A colour chosen by the user tints the CAD model while keeping its shading and finish. */
function tinted(mat: Material, tint: string): Material {
  let byTint = tints.get(mat);
  if (!byTint) tints.set(mat, (byTint = new Map()));
  let c = byTint.get(tint);
  if (!c) {
    c = mat.clone();
    (c as Material & { color?: Color }).color?.set(tint);
    byTint.set(tint, c);
  }
  return c;
}

interface GlbProps { url: string; batchable: boolean; w: number; d: number; h: number; color: string; tint?: string; look: Look }

function GlbModel({ url, batchable, w, d, h, color, tint, look }: GlbProps) {
  const gltf = useGLTF(url);
  const root = useRef<Group>(null);
  const fit = useMemo(() => {
    const obj = gltf.scene.clone(true);
    obj.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(obj);
    const size = bounds.isEmpty() ? new Vector3(1, 1, 1) : bounds.getSize(new Vector3());
    const centre = bounds.isEmpty() ? new Vector3() : bounds.getCenter(new Vector3());
    const minY = bounds.isEmpty() ? 0 : bounds.min.y;
    // Where each mesh sits in the fitted model, for drawing it in a batch.
    const offset = new Matrix4().makeTranslation(-centre.x, -minY, -centre.z);
    const meshes: { mesh: Mesh; base: Material | Material[]; matrix: Matrix4 }[] = [];
    obj.traverse(o => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.material = Array.isArray(m.material) ? m.material.map(finish) : finish(m.material);
      meshes.push({ mesh: m, base: m.material, matrix: offset.clone().multiply(m.matrixWorld) });
    });
    return { obj, size, centre, minY, meshes };
  }, [gltf.scene]);

  const { ghost, xray } = look;
  const parts = useMemo<Part[]>(() => {
    const override = ghost ? ghostMaterial() : xray ? xrayMaterial(color) : null;
    const paint = (m: Material) => (tint ? tinted(m, tint) : m);
    return fit.meshes.map(({ mesh, base, matrix }) => ({
      geometry: mesh.geometry, material: override ?? (Array.isArray(base) ? base.map(paint) : paint(base)), matrix,
    }));
  }, [fit, tint, ghost, xray, color]);
  useBatch(() => root.current, batchable, parts);

  useLayoutEffect(() => {
    fit.meshes.forEach(({ mesh }, k) => {
      mesh.material = parts[k].material;
      if (ghost) mesh.raycast = noRaycast;
      else delete (mesh as Partial<Mesh>).raycast;
    });
    // The model may load well after its item appeared; its opaque meshes join the floor shadow now.
    if (!ghost) castShadows(fit.obj);
  }, [fit, parts, ghost]);

  const s = (v: number, size: number) => (size > 1e-6 ? v / size : 1);
  return (
    <group ref={root} scale={[s(w, fit.size.x), s(h, fit.size.y), s(d, fit.size.z)]}>
      <group position={[-fit.centre.x, -fit.minY, -fit.centre.z]}>
        <primitive object={fit.obj} />
      </group>
    </group>
  );
}

class GlbBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {}
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

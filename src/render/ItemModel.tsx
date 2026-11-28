import { Component, Suspense, memo, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { Edges, useGLTF } from '@react-three/drei';
import { Box3, Vector3, type Color, type Material, type Mesh } from 'three';

const STEEL = '#7d8794';
import type { Item } from '../core/types';
import { useStore } from '../core/store';
import { getAsset } from '../catalog/catalog';
import { buildModel, resolveShape, variantFlags, ROUND } from './models/shapes';
import { shadowGeometry } from './models/kit';
import { ACCENT, ghostMaterial, outlineParts, roleMaterial, shadowMaterial, xrayMaterial, type Look } from './models/materials';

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
  const glbUrl = asset?.model.kind === 'glb' ? asset.model.url : undefined;
  const shape = resolveShape(
    [asset?.model.kind === 'procedural' ? asset.model.shape : undefined, item.assetId, item.name],
    asset?.category,
  );
  const variant = variantFlags(item.name);
  const box = <Procedural shape="box" variant="" w={w} d={d} h={h} color={color} look={look} />;

  return (
    <group>
      {/* Floor contact shadows are baked for the whole layout in scene/Shadows.tsx. */}
      {glbUrl ? (
        <GlbBoundary key={glbUrl} fallback={box}>
          <Suspense fallback={box}>
            <GlbModel url={glbUrl} w={w} d={d} h={h} color={color} tint={item.color} look={look} />
          </Suspense>
        </GlbBoundary>
      ) : (
        <Procedural shape={shape} variant={variant} w={w} d={d} h={h} color={color} look={look} />
      )}
      {selected && !ghost && <Outline w={w} d={d} h={h} />}
    </group>
  );
}

export default memo(ItemModel);

/** Roles that carry the silhouette; the selection outline traces their hard edges. */
const OUTLINED = new Set(['main', 'mainDark']);

function Procedural({ shape, variant, w, d, h, color, look }: { shape: string; variant: string; w: number; d: number; h: number; color: string; look: Look }) {
  const parts = useMemo(() => buildModel(shape, variant, w, d, h), [shape, variant, w, d, h]);
  const outline = look.selected && !look.ghost;
  return (
    <>
      {parts.map(([role, geometry]) => (
        <mesh
          key={role}
          geometry={geometry}
          material={roleMaterial(role, color, look)}
          {...(look.ghost ? { raycast: noRaycast } : {})}
        >
          {outline && OUTLINED.has(role) && (
            <Edges geometry={geometry} threshold={30} color={ACCENT} lineWidth={2} transparent opacity={0.95} renderOrder={2} />
          )}
        </mesh>
      ))}
    </>
  );
}

function ContactShadow({ w, d, round, y }: { w: number; d: number; round: boolean; y: number }) {
  const geometry = useMemo(() => shadowGeometry(w, d, round), [w, d, round]);
  return <mesh geometry={geometry} material={shadowMaterial()} position={[0, y, 0]} raycast={noRaycast} renderOrder={-1} />;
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

function GlbModel({ url, w, d, h, color, tint, look }: { url: string; w: number; d: number; h: number; color: string; tint?: string; look: Look }) {
  const gltf = useGLTF(url);
  const fit = useMemo(() => {
    const obj = gltf.scene.clone(true);
    obj.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(obj);
    const size = bounds.isEmpty() ? new Vector3(1, 1, 1) : bounds.getSize(new Vector3());
    const centre = bounds.isEmpty() ? new Vector3() : bounds.getCenter(new Vector3());
    const minY = bounds.isEmpty() ? 0 : bounds.min.y;
    const originals = new Map<Mesh, Material | Material[]>();
    obj.traverse(o => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      // CAD exports often carry near-white default materials; give those a brushed-steel finish so they read in the hall.
      const fixPale = (mat: Material) => {
        const std = mat as Material & { color?: Color; metalness?: number; roughness?: number };
        if (!std.color) return mat;
        const { r, g, b } = std.color;
        if (0.2126 * r + 0.7152 * g + 0.0722 * b < 0.72) return mat;
        const c = mat.clone() as typeof std;
        c.color!.set(STEEL);
        if (c.metalness !== undefined) c.metalness = 0.55;
        if (c.roughness !== undefined) c.roughness = 0.42;
        return c;
      };
      m.material = Array.isArray(m.material) ? m.material.map(fixPale) : fixPale(m.material);
      originals.set(m, m.material);
    });
    return { obj, size, centre, minY, originals };
  }, [gltf.scene]);

  // A colour chosen by the user tints the CAD model while keeping its shading and finish.
  const tinted = useMemo(() => {
    if (!tint) return null;
    const map = new Map<Mesh, Material | Material[]>();
    const recolour = (mat: Material) => {
      const c = mat.clone() as Material & { color?: Color };
      c.color?.set(tint);
      return c;
    };
    fit.originals.forEach((orig, mesh) => map.set(mesh, Array.isArray(orig) ? orig.map(recolour) : recolour(orig)));
    return map;
  }, [fit, tint]);

  useLayoutEffect(() => {
    const override = look.ghost ? ghostMaterial() : look.xray ? xrayMaterial(color) : null;
    fit.originals.forEach((orig, mesh) => {
      mesh.material = override ?? tinted?.get(mesh) ?? orig;
      if (look.ghost) mesh.raycast = noRaycast;
      else delete (mesh as Partial<Mesh>).raycast;
    });
  }, [fit, tinted, look.ghost, look.xray, color]);

  const s = (v: number, size: number) => (size > 1e-6 ? v / size : 1);
  return (
    <group scale={[s(w, fit.size.x), s(h, fit.size.y), s(d, fit.size.z)]}>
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

import {
  CanvasTexture, Color, DoubleSide, EdgesGeometry, BoxGeometry, FrontSide, LineBasicMaterial,
  MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, RepeatWrapping, SRGBColorSpace,
  type Material, type Side, type Texture,
} from 'three';
import type { Role } from './kit';
import { patchLook } from '../look/patchLook';

export const ACCENT = '#0b5fff';

interface Base {
  color: string; rough: number; metal: number; opacity?: number; emissive?: string; ei?: number; side?: Side;
  map?: () => Texture | null;
}

/** Yellow and black hazard stripes. UVs come from Kit (u runs diagonally in metres). */
let stripeTex: Texture | null = null;
function stripeTexture(): Texture | null {
  if (stripeTex) return stripeTex;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 32; c.height = 4;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#f5b301';
  ctx.fillRect(0, 0, 16, 4);
  ctx.fillStyle = '#1b1d21';
  ctx.fillRect(16, 0, 16, 4);
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  stripeTex = t;
  return t;
}

const FIXED: Record<Exclude<Role, 'main' | 'mainDark' | 'edge'>, Base> = {
  steel: { color: '#58616d', rough: 0.4, metal: 0.65 },
  metal: { color: '#c3cad2', rough: 0.35, metal: 0.8 },
  trim: { color: '#e4e8ed', rough: 0.5, metal: 0.1 },
  dark: { color: '#25292f', rough: 0.6, metal: 0.15 },
  rubber: { color: '#17191c', rough: 0.92, metal: 0 },
  glass: { color: '#b4dcf5', rough: 0.08, metal: 0.1, opacity: 0.35 },
  accent: { color: '#f7b500', rough: 0.45, metal: 0.1 },
  wood: { color: '#c99a5b', rough: 0.85, metal: 0 },
  cardboard: { color: '#c08f55', rough: 0.9, metal: 0 },
  crateA: { color: '#2f6fe4', rough: 0.55, metal: 0.05 },
  crateB: { color: '#e5533b', rough: 0.55, metal: 0.05 },
  crateC: { color: '#22a565', rough: 0.55, metal: 0.05 },
  skin: { color: '#e2b08e', rough: 0.85, metal: 0 },
  cloth: { color: '#2d4363', rough: 0.9, metal: 0 },
  screen: { color: '#0b2036', rough: 0.25, metal: 0.1, emissive: '#4cb0ff', ei: 0.95 },
  led: { color: '#0d3b22', rough: 0.3, metal: 0, emissive: '#2bea78', ei: 1.6 },
  bottle: { color: '#2f7a52', rough: 0.4, metal: 0.2 },
  panel: { color: '#4c9be6', rough: 0.32, metal: 0.05, side: DoubleSide },
  stripe: { color: '#ffffff', rough: 0.5, metal: 0.1, map: stripeTexture },
};

const DARKEN = new Color('#111827');
const hsl = { h: 0, s: 0, l: 0 };

/** Slightly richer version of the item colour so painted enclosures read as industrial paint. */
function paint(color: string): Color {
  const c = new Color(color);
  c.getHSL(hsl);
  c.setHSL(hsl.h, Math.min(1, hsl.s * 1.12 + 0.04), Math.min(0.62, hsl.l * 0.96));
  return c;
}

function baseFor(role: Role, color: string): Base {
  if (role === 'main') return { color: '#' + paint(color).getHexString(), rough: 0.45, metal: 0.1 };
  if (role === 'mainDark') return { color: '#' + paint(color).lerp(DARKEN, 0.4).getHexString(), rough: 0.5, metal: 0.12 };
  if (role === 'edge') return { color: '#' + paint(color).lerp(DARKEN, 0.58).getHexString(), rough: 0.5, metal: 0.25 };
  return FIXED[role];
}

export interface Look { ghost: boolean; xray: boolean; selected: boolean; hovered: boolean }

export const lookKey = (l: Look) => (l.ghost ? 'g' : `${l.xray ? 'x' : ''}${l.selected ? 's' : l.hovered ? 'h' : 'n'}`);

let ghostMat: MeshStandardMaterial | null = null;
/** Translucent accent body with a brighter rim where surfaces turn away from the camera. */
export function ghostMaterial(): MeshStandardMaterial {
  if (!ghostMat) {
    const m = new MeshStandardMaterial({
      color: ACCENT, emissive: ACCENT, emissiveIntensity: 0.35, transparent: true, opacity: 0.22,
      depthWrite: false, flatShading: true, side: DoubleSide, roughness: 0.6,
    });
    m.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        float rim = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.0);
        totalEmissiveRadiance += emissive * rim * 1.4;
        diffuseColor.a = clamp(diffuseColor.a + rim * 0.55, 0.0, 0.9);`,
      );
    };
    m.customProgramCacheKey = () => 'sf-ghost-rim';
    ghostMat = m;
  }
  return ghostMat;
}

const mats = new Map<string, Material>();

/** Shared material per role, colour and highlight state. */
export function roleMaterial(role: Role, color: string, look: Look): Material {
  if (look.ghost) return ghostMaterial();
  const usesColor = role === 'main' || role === 'mainDark' || role === 'edge';
  const key = `${role}|${usesColor ? color : ''}|${lookKey(look)}`;
  const hit = mats.get(key);
  if (hit) return hit;
  const b = baseFor(role, color);
  // Lens shading (Status, Flow, Safety, Blueprint) and the soft style pass; switching lenses never recompiles.
  const m = patchLook(new MeshStandardMaterial({
    color: b.color, roughness: b.rough, metalness: b.metal, flatShading: true, side: b.side ?? FrontSide,
  }));
  const map = b.map?.();
  if (map) m.map = map;
  if (b.emissive) { m.emissive.set(b.emissive); m.emissiveIntensity = b.ei ?? 0.3; }
  let opacity = b.opacity ?? 1;
  if (look.xray) opacity = Math.min(opacity, usesColor ? 0.25 : 0.6);
  if (opacity < 1) { m.transparent = true; m.opacity = opacity; m.depthWrite = false; }
  if (!b.emissive) {
    if (look.selected) { m.emissive.set(ACCENT); m.emissiveIntensity = look.hovered ? 0.1 : 0.06; }
    else if (look.hovered) { m.emissive.set('#ffffff'); m.emissiveIntensity = 0.07; }
  }
  mats.set(key, m);
  return m;
}

const xrayMats = new Map<string, MeshStandardMaterial>();
/** Override for imported models in x-ray mode. */
export function xrayMaterial(color: string): MeshStandardMaterial {
  let m = xrayMats.get(color);
  if (!m) {
    m = new MeshStandardMaterial({ color, transparent: true, opacity: 0.25, depthWrite: false, flatShading: true, roughness: 0.7 });
    xrayMats.set(color, m);
  }
  return m;
}

// ---- contact shadow ----

let shadowMat: MeshBasicMaterial | null = null;
export function shadowMaterial(): MeshBasicMaterial {
  if (!shadowMat) {
    const size = 128;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    if (ctx) {
      const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.35, 'rgba(255,255,255,0.8)');
      g.addColorStop(0.7, 'rgba(255,255,255,0.28)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }
    const tex = new CanvasTexture(c);
    shadowMat = new MeshBasicMaterial({
      map: tex, color: '#0b1220', transparent: true, opacity: 0.34, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
  }
  return shadowMat;
}

// ---- selection outline ----

let edgeGeo: EdgesGeometry | null = null;
let edgeMat: LineBasicMaterial | null = null;
let padGeo: PlaneGeometry | null = null;
let padMat: MeshBasicMaterial | null = null;

export function outlineParts() {
  if (!edgeGeo) {
    const box = new BoxGeometry(1, 1, 1);
    edgeGeo = new EdgesGeometry(box);
    box.dispose();
    edgeMat = new LineBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.35, depthWrite: false });
    padGeo = new PlaneGeometry(1, 1);
    padGeo.rotateX(-Math.PI / 2);
    padMat = new MeshBasicMaterial({
      color: ACCENT, transparent: true, opacity: 0.12, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
  }
  return { edgeGeo: edgeGeo!, edgeMat: edgeMat!, padGeo: padGeo!, padMat: padMat! };
}

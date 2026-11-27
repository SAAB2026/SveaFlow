import {
  CanvasTexture, Color, DoubleSide, EdgesGeometry, BoxGeometry, FrontSide, LineBasicMaterial,
  MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, type Material, type Side,
} from 'three';
import type { Role } from './kit';

export const ACCENT = '#0b5fff';

interface Base { color: string; rough: number; metal: number; opacity?: number; emissive?: string; ei?: number; side?: Side }

const FIXED: Record<Exclude<Role, 'main' | 'mainDark'>, Base> = {
  steel: { color: '#3d4450', rough: 0.6, metal: 0.25 },
  metal: { color: '#aab3bd', rough: 0.45, metal: 0.3 },
  trim: { color: '#e1e5ea', rough: 0.8, metal: 0.05 },
  dark: { color: '#24282e', rough: 0.85, metal: 0.05 },
  glass: { color: '#bfe0f7', rough: 0.15, metal: 0.1, opacity: 0.45 },
  accent: { color: '#f5b301', rough: 0.6, metal: 0.05 },
  wood: { color: '#c99a5b', rough: 0.9, metal: 0 },
  skin: { color: '#e2b08e', rough: 0.9, metal: 0 },
  cloth: { color: '#2d4363', rough: 0.95, metal: 0 },
  screen: { color: '#0f2a4a', rough: 0.3, metal: 0.05, emissive: '#3aa0ff', ei: 0.45 },
  bottle: { color: '#2f6f4f', rough: 0.5, metal: 0.1 },
  panel: { color: '#c9d1da', rough: 0.5, metal: 0.25, side: DoubleSide },
};

const DARKEN = new Color('#1e293b');

function baseFor(role: Role, color: string): Base {
  if (role === 'main') return { color, rough: 0.7, metal: 0.05 };
  if (role === 'mainDark') return { color: '#' + new Color(color).lerp(DARKEN, 0.38).getHexString(), rough: 0.7, metal: 0.08 };
  return FIXED[role];
}

export interface Look { ghost: boolean; xray: boolean; selected: boolean; hovered: boolean }

export const lookKey = (l: Look) => (l.ghost ? 'g' : `${l.xray ? 'x' : ''}${l.selected ? 's' : l.hovered ? 'h' : 'n'}`);

let ghostMat: MeshStandardMaterial | null = null;
export function ghostMaterial(): MeshStandardMaterial {
  if (!ghostMat) {
    ghostMat = new MeshStandardMaterial({
      color: ACCENT, emissive: ACCENT, emissiveIntensity: 0.3, transparent: true, opacity: 0.35,
      depthWrite: false, flatShading: true, side: DoubleSide, roughness: 0.8,
    });
  }
  return ghostMat;
}

const mats = new Map<string, Material>();

/** Shared material per role, colour and highlight state. */
export function roleMaterial(role: Role, color: string, look: Look): Material {
  if (look.ghost) return ghostMaterial();
  const usesColor = role === 'main' || role === 'mainDark';
  const key = `${role}|${usesColor ? color : ''}|${lookKey(look)}`;
  const hit = mats.get(key);
  if (hit) return hit;
  const b = baseFor(role, color);
  const m = new MeshStandardMaterial({
    color: b.color, roughness: b.rough, metalness: b.metal, flatShading: true, side: b.side ?? FrontSide,
  });
  if (b.emissive) { m.emissive.set(b.emissive); m.emissiveIntensity = b.ei ?? 0.3; }
  let opacity = b.opacity ?? 1;
  if (look.xray) opacity = Math.min(opacity, usesColor ? 0.25 : 0.6);
  if (opacity < 1) { m.transparent = true; m.opacity = opacity; m.depthWrite = false; }
  if (look.selected) { m.emissive.set(ACCENT); m.emissiveIntensity = look.hovered ? 0.24 : 0.16; }
  else if (look.hovered && !b.emissive) { m.emissive.set('#ffffff'); m.emissiveIntensity = 0.05; }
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
      map: tex, color: '#0b1220', transparent: true, opacity: 0.3, depthWrite: false,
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
    edgeMat = new LineBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.9 });
    padGeo = new PlaneGeometry(1, 1);
    padGeo.rotateX(-Math.PI / 2);
    padMat = new MeshBasicMaterial({
      color: ACCENT, transparent: true, opacity: 0.12, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
  }
  return { edgeGeo: edgeGeo!, edgeMat: edgeMat!, padGeo: padGeo!, padMat: padMat! };
}

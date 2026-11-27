import { Color, DataTexture, LinearFilter, RGBAFormat, UnsignedByteType, Vector2, Vector4, type Texture, type WebGLRenderer } from 'three';

// One shared uniforms object for every patched material and the lens floor. Switching lenses only
// changes values and textures here, so no shader ever recompiles.

/** Lens shading modes: 0 = plain world, 1 = data field through a ramp, 2 = blueprint. */
export const MODE = { normal: 0, data: 1, blueprint: 2 } as const;

function blank(): DataTexture {
  const t = new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat, UnsignedByteType);
  t.magFilter = t.minFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}

export const U = {
  /** 1 while the main view renders; 0 for offscreen renders such as thumbnails. */
  uSfOn: { value: 0 },
  /** Strength of the always-on style pass (contact darkening, sky rim). */
  uSfStyle: { value: 1 },
  uSfModeA: { value: 0 },
  uSfModeB: { value: 0 },
  uSfFieldA: { value: blank() as Texture },
  uSfFieldB: { value: blank() as Texture },
  uSfRampA: { value: blank() as Texture },
  uSfRampB: { value: blank() as Texture },
  /** Field placement on the floor: x0, z0, width, depth in metres. */
  uSfBoundsA: { value: new Vector4(0, 0, 1, 1) },
  uSfBoundsB: { value: new Vector4(0, 0, 1, 1) },
  /** Wipe progress 0..1; pixels with d < wipe show lens B. */
  uSfWipe: { value: 1 },
  /** 1 while a wipe runs: draws the light curtain and grid trail. */
  uSfWipeOn: { value: 0 },
  /** 1 = reduced motion: a uniform crossfade instead of the curtain. */
  uSfSoft: { value: 0 },
  /** Ground direction of the sweep (unit, world XZ). */
  uSfDir: { value: new Vector2(0, 1) },
  /** Projection of the swept area on uSfDir: min, max. */
  uSfRange: { value: new Vector2(0, 1) },
  uSfClay: { value: new Color('#d8d3cb') },
  uSfFloorClay: { value: new Color('#ebe7e1') },
  uSfNavy: { value: new Color('#1b3766') },
  uSfFloorNavy: { value: new Color('#0d1f3c') },
  uSfCyan: { value: new Color('#62d6ff') },
  uSfBand: { value: new Color('#bfe9ff') },
};

export type SfUniforms = typeof U;

// ---- offscreen renders stay untouched ----

let main: WebGLRenderer | null = null;
let forced = 0;

/** The renderer of the live 3D view. Other renderers (thumbnails, previews) always see the plain world. */
export function setMainRenderer(r: WebGLRenderer | null) { main = r; }

/** Called by every patched material right before it draws. */
export function lookBeforeRender(renderer: WebGLRenderer) {
  U.uSfOn.value = renderer === main && forced === 0 ? 1 : 0;
}

/** Runs fn with every lens and style effect off (for offscreen captures such as thumbnails). */
export function withNormalLens<T>(fn: () => T): T {
  forced++;
  const prev = U.uSfOn.value;
  U.uSfOn.value = 0;
  try {
    return fn();
  } finally {
    forced--;
    U.uSfOn.value = prev;
  }
}

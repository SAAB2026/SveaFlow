import { MeshBasicMaterial, ShaderMaterial, Vector4, type Material, type WebGLRenderer } from 'three';
import { U, lookBeforeRender } from './uniforms';

// Lens shading for every standard material in the hall. Patched once at compile time with a fixed
// program key; a lens switch only moves uniforms, so it never triggers a recompile.

/** Shader chunk tokens the patch hooks into (checked against three's ShaderChunk by a test). */
export const LOOK_TOKENS = {
  vertex: ['#include <common>', '#include <project_vertex>'],
  fragment: ['#include <common>', '#include <color_fragment>', '#include <emissivemap_fragment>', '#include <opaque_fragment>'],
} as const;

export const LOOK_CACHE_KEY = 'sf-look';

const PARS = /* glsl */ `
uniform float uSfOn, uSfStyle, uSfModeA, uSfModeB, uSfWipe, uSfWipeOn, uSfSoft;
uniform sampler2D uSfFieldA, uSfFieldB, uSfRampA, uSfRampB;
uniform vec4 uSfBoundsA, uSfBoundsB;
uniform vec2 uSfDir, uSfRange;
uniform vec3 uSfClay, uSfFloorClay, uSfNavy, uSfFloorNavy, uSfCyan, uSfBand;
varying vec3 vSfWorld;

float sfFade(vec2 w) { return 1.0 - smoothstep(0.12, 0.45, max(w.x, w.y)); }
float sfLine(vec2 p, float s) {
  vec2 q = p / s;
  vec2 w = max(fwidth(q), vec2(1e-4));
  vec2 g = abs(fract(q - 0.5) - 0.5) / w;
  return (1.0 - min(min(g.x, g.y), 1.0)) * sfFade(w);
}
float sfLine1(float p, float s) {
  float q = p / s;
  float w = max(fwidth(q), 1e-4);
  return (1.0 - min(abs(fract(q - 0.5) - 0.5) / w, 1.0)) * sfFade(vec2(w));
}
float sfDist() { return (dot(vSfWorld.xz, uSfDir) - uSfRange.x) / max(uSfRange.y - uSfRange.x, 1e-3); }
/** 1 where the new lens (B) shows: behind the curtain, or the crossfade amount when motion is reduced. */
float sfSide() { return uSfSoft > 0.5 ? uSfWipe : step(sfDist(), uSfWipe); }
/** x = coverage, y = object mask, z = hatch, w = inside the field. col = ramp colour. */
vec4 sfField(sampler2D field, sampler2D ramp, vec4 b, out vec3 col) {
  vec2 uv = (vSfWorld.xz - b.xy) / b.zw;
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  vec4 f = texture2D(field, clamp(uv, 0.0, 1.0));
  float v = clamp(f.r / max(f.a, 0.004), 0.0, 1.0);
  col = texture2D(ramp, vec2(v * 0.996 + 0.002, 0.5)).rgb;
  return vec4(f.a, f.b, f.g, 1.0) * inside;
}
`;

const OBJECT_PARS = /* glsl */ `
vec3 sfObject(float mode, sampler2D field, sampler2D ramp, vec4 b, vec3 base) {
  if (mode < 0.5) return base;
  float l = dot(base, vec3(0.2126, 0.7152, 0.0722));
  if (mode > 1.5) return uSfNavy * (0.8 + 0.6 * l);
  vec3 col;
  vec4 f = sfField(field, ramp, b, col);
  return mix(uSfClay * (0.86 + 0.35 * l), col, f.x * f.y);
}
`;

const VERT_WORLD = /* glsl */ `
{
  vec4 sfW = vec4(transformed, 1.0);
  #ifdef USE_BATCHING
  sfW = batchingMatrix * sfW;
  #endif
  #ifdef USE_INSTANCING
  sfW = instanceMatrix * sfW;
  #endif
  vSfWorld = (modelMatrix * sfW).xyz;
}
`;

const FRAG_COLOR = /* glsl */ `
float sfNew = sfSide();
float sfLens = mix(step(0.5, uSfModeA), step(0.5, uSfModeB), sfNew) * uSfOn;
float sfBp = mix(step(1.5, uSfModeA), step(1.5, uSfModeB), sfNew) * uSfOn;
if (uSfOn > 0.5) {
  vec3 sfA = sfObject(uSfModeA, uSfFieldA, uSfRampA, uSfBoundsA, diffuseColor.rgb);
  vec3 sfB = sfObject(uSfModeB, uSfFieldB, uSfRampB, uSfBoundsB, diffuseColor.rgb);
  diffuseColor.rgb = mix(sfA, sfB, sfNew);
}
`;

const FRAG_EMISSIVE = /* glsl */ `
totalEmissiveRadiance *= 1.0 - 0.75 * sfLens;
`;

const FRAG_LIGHT = /* glsl */ `
if (uSfOn > 0.5) {
  float sfRim = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 3.0);
  float sfStyle = uSfStyle * (1.0 - sfBp);
  outgoingLight *= mix(1.0, mix(0.72, 1.0, smoothstep(0.0, 0.6, vSfWorld.y)), sfStyle);
  outgoingLight += vec3(0.55, 0.72, 1.0) * sfRim * 0.16 * sfStyle;
  vec3 sfWn = normalize(cross(dFdx(vSfWorld), dFdy(vSfWorld)));
  float sfFlat = smoothstep(0.8, 0.95, abs(sfWn.y));
  if (sfBp > 0.0) {
    float sfG = max(sfLine(vSfWorld.xz, 1.0) * 0.3, sfLine(vSfWorld.xz, 5.0) * 0.85) * sfFlat;
    outgoingLight += uSfCyan * (sfRim * 1.1 + sfG) * sfBp;
  }
  if (uSfWipeOn > 0.5 && uSfSoft < 0.5) {
    float sfD = sfDist();
    float sfBand = exp(-abs(sfD - uSfWipe) * 70.0);
    float sfGrid = max(sfLine(vSfWorld.xz, 1.0), sfLine1(vSfWorld.y, 1.0) * (1.0 - sfFlat));
    float sfTrail = sfGrid * step(sfD, uSfWipe) * exp(-(uSfWipe - sfD) * 9.0);
    outgoingLight += uSfBand * (sfBand * 2.2 + sfTrail * 0.7);
  }
}
`;

type Shader = Parameters<Material['onBeforeCompile']>[0];
const PATCHED = Symbol('sfLook');

function inject(src: string, token: string, code: string, before = false): string {
  if (!src.includes(token)) return src;
  return src.replace(token, before ? `${code}\n${token}` : `${token}\n${code}`);
}

function compileLook(shader: Shader) {
  Object.assign(shader.uniforms, U);
  let v = shader.vertexShader;
  v = inject(v, '#include <common>', 'varying vec3 vSfWorld;');
  v = inject(v, '#include <project_vertex>', VERT_WORLD);
  shader.vertexShader = v;
  let f = shader.fragmentShader;
  f = inject(f, '#include <common>', PARS + OBJECT_PARS);
  f = inject(f, '#include <color_fragment>', FRAG_COLOR);
  f = inject(f, '#include <emissivemap_fragment>', FRAG_EMISSIVE);
  f = inject(f, '#include <opaque_fragment>', FRAG_LIGHT, true);
  shader.fragmentShader = f;
}

/**
 * Adds lens shading to a lit standard material (MeshStandardMaterial / MeshPhysicalMaterial).
 * Safe to call more than once; keeps any existing onBeforeCompile / onBeforeRender.
 */
export function patchLook<M extends Material>(m: M): M {
  const tagged = m as M & { [PATCHED]?: true };
  if (tagged[PATCHED]) return m;
  tagged[PATCHED] = true;
  const prevCompile = m.onBeforeCompile;
  const hasPrev = prevCompile !== Object.getPrototypeOf(m).onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    if (hasPrev) prevCompile.call(m, shader, renderer);
    compileLook(shader);
  };
  const prevKey = m.customProgramCacheKey;
  const ownKey = prevKey !== Object.getPrototypeOf(m).customProgramCacheKey;
  m.customProgramCacheKey = ownKey ? () => `${LOOK_CACHE_KEY}|${prevKey.call(m)}` : () => LOOK_CACHE_KEY;
  const prevRender = m.onBeforeRender;
  m.onBeforeRender = function (renderer, ...rest) {
    lookBeforeRender(renderer as WebGLRenderer);
    prevRender.call(this, renderer, ...rest);
  };
  return m;
}

// ---- flat tint for unlit / simple materials (flow ribbons, overlays, wall caps) ----

const FLAT_PARS = /* glsl */ `
vec3 sfFlatTint(vec3 c, float bp, float data) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 t = mix(c, vec3(l), 0.4 * data);
  return mix(t, uSfCyan * (0.45 + 0.75 * l), 0.85 * bp);
}
`;

const FLAT_COLOR = /* glsl */ `
float sfFNew = sfSide();
float sfFBp = mix(step(1.5, uSfModeA), step(1.5, uSfModeB), sfFNew) * uSfOn;
float sfFData = mix(step(0.5, uSfModeA) - step(1.5, uSfModeA), step(0.5, uSfModeB) - step(1.5, uSfModeB), sfFNew) * uSfOn;
diffuseColor.rgb = sfFlatTint(diffuseColor.rgb, sfFBp, sfFData);
`;

const FLAT_EMISSIVE = /* glsl */ `
totalEmissiveRadiance = sfFlatTint(totalEmissiveRadiance, sfFBp, sfFData);
`;

const FLAT_LIGHT = /* glsl */ `
if (uSfOn > 0.5 && uSfWipeOn > 0.5 && uSfSoft < 0.5) {
  outgoingLight += uSfBand * exp(-abs(sfDist() - uSfWipe) * 70.0) * 1.4;
}
`;

function compileFlat(shader: Shader) {
  Object.assign(shader.uniforms, U);
  let v = shader.vertexShader;
  v = inject(v, '#include <common>', 'varying vec3 vSfWorld;');
  v = inject(v, '#include <project_vertex>', VERT_WORLD);
  shader.vertexShader = v;
  let f = shader.fragmentShader;
  f = inject(f, '#include <common>', PARS + FLAT_PARS);
  f = inject(f, '#include <color_fragment>', FLAT_COLOR);
  f = inject(f, '#include <emissivemap_fragment>', FLAT_EMISSIVE);
  f = inject(f, '#include <opaque_fragment>', FLAT_LIGHT, true);
  shader.fragmentShader = f;
}

/**
 * Lens tint for unlit and Lambert materials: cyan in Blueprint, softened colour in the data lenses,
 * and the scan curtain sweeps across them like every other surface. Status colours should not use it.
 */
export function patchLookFlat<M extends Material>(m: M): M {
  const tagged = m as M & { [PATCHED]?: true };
  if (tagged[PATCHED]) return m;
  tagged[PATCHED] = true;
  const prevCompile = m.onBeforeCompile;
  const hasPrev = prevCompile !== Object.getPrototypeOf(m).onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    if (hasPrev) prevCompile.call(m, shader, renderer);
    compileFlat(shader);
  };
  m.customProgramCacheKey = () => 'sf-look-flat';
  const prevRender = m.onBeforeRender;
  m.onBeforeRender = function (renderer, ...rest) {
    lookBeforeRender(renderer as WebGLRenderer);
    prevRender.call(this, renderer, ...rest);
  };
  return m;
}

/** An unlit material that follows the lens (for scene caps, ground lines and the like). */
export function lensBasic(color: string | number, params: ConstructorParameters<typeof MeshBasicMaterial>[0] = {}): MeshBasicMaterial {
  return patchLookFlat(new MeshBasicMaterial({ toneMapped: false, ...params, color }));
}

// ---- the lens floor and the blueprint sky (drawn by LensDriver) ----

const FLOOR_VERT = /* glsl */ `
varying vec3 vSfWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vSfWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const FLOOR_FRAG = /* glsl */ `
${PARS}
uniform vec4 uSfHall;
vec4 sfFloor(float mode, sampler2D field, sampler2D ramp, vec4 b, float inHall) {
  if (mode < 0.5) return vec4(0.0);
  if (mode > 1.5) {
    float g = max(sfLine(vSfWorld.xz, 1.0) * 0.26, sfLine(vSfWorld.xz, 5.0) * 0.8) * (0.3 + 0.7 * inHall);
    return vec4(uSfFloorNavy * (0.8 + 0.2 * inHall) + uSfCyan * g, 1.0);
  }
  if (inHall < 0.5) return vec4(0.0);
  vec3 col;
  vec4 f = sfField(field, ramp, b, col);
  float hatch = step(0.5, fract((vSfWorld.x + vSfWorld.z) * 2.0));
  vec3 c = mix(uSfFloorClay, col, f.x);
  c = mix(c, c * 0.62, f.z * hatch);
  return vec4(c, 0.94);
}
void main() {
  if (uSfOn < 0.5) discard;
  float inHall = step(uSfHall.x, vSfWorld.x) * step(vSfWorld.x, uSfHall.z) * step(uSfHall.y, vSfWorld.z) * step(vSfWorld.z, uSfHall.w);
  float n = sfSide();
  vec4 a = sfFloor(uSfModeA, uSfFieldA, uSfRampA, uSfBoundsA, inHall);
  vec4 b = sfFloor(uSfModeB, uSfFieldB, uSfRampB, uSfBoundsB, inHall);
  float alpha = mix(a.a, b.a, n);
  vec3 col = (a.rgb * a.a * (1.0 - n) + b.rgb * b.a * n) / max(alpha, 1e-4);
  if (uSfWipeOn > 0.5 && uSfSoft < 0.5) {
    float d = sfDist();
    float band = exp(-abs(d - uSfWipe) * 70.0);
    float trail = sfLine(vSfWorld.xz, 1.0) * step(d, uSfWipe) * exp(-(uSfWipe - d) * 9.0);
    float glow = clamp(band + trail * 0.55, 0.0, 1.0) * max(inHall, alpha);
    col = mix(col, uSfBand, glow);
    alpha = max(alpha, glow * 0.9);
  }
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}
`;

/** Floor plane material: the lens field inside the hall, blueprint ground outside, and the curtain on the floor. */
export function createLensFloorMaterial(): ShaderMaterial {
  const m = new ShaderMaterial({
    uniforms: { ...U, uSfHall: { value: new Vector4(0, 0, 1, 1) } },
    vertexShader: FLOOR_VERT,
    fragmentShader: FLOOR_FRAG,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  m.onBeforeRender = renderer => lookBeforeRender(renderer as WebGLRenderer);
  return m;
}

const SKY_VERT = /* glsl */ `
varying vec2 vSfUv;
void main() {
  vSfUv = uv;
  gl_Position = vec4(position.xy, 0.99999, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
uniform float uSfOn, uSfModeA, uSfModeB, uSfWipe;
uniform vec3 uSfFloorNavy;
varying vec2 vSfUv;
void main() {
  float w = mix(step(1.5, uSfModeA), step(1.5, uSfModeB), uSfWipe) * uSfOn;
  if (w < 0.002) discard;
  vec3 c = uSfFloorNavy * mix(0.8, 1.15, vSfUv.y);
  gl_FragColor = vec4(c, w);
  #include <colorspace_fragment>
}
`;

/** Screen-filling navy backdrop for the blueprint lens; only fills pixels nothing else covers. */
export function createLensSkyMaterial(): ShaderMaterial {
  const m = new ShaderMaterial({
    uniforms: U,
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    transparent: true,
    depthWrite: false,
  });
  m.onBeforeRender = renderer => lookBeforeRender(renderer as WebGLRenderer);
  return m;
}

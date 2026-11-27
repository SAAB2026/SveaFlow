import { describe, expect, it } from 'vitest';
import { MeshStandardMaterial, ShaderChunk, ShaderLib } from 'three';
import { LOOK_CACHE_KEY, LOOK_TOKENS, patchLook } from './patchLook';
import { U } from './uniforms';

const chunkName = (token: string) => token.match(/#include <(\w+)>/)![1];

describe('shader chunks the lens patch hooks into', () => {
  it('exist in ShaderChunk', () => {
    for (const t of [...LOOK_TOKENS.vertex, ...LOOK_TOKENS.fragment]) {
      expect(ShaderChunk[chunkName(t) as keyof typeof ShaderChunk], t).toBeTypeOf('string');
    }
  });

  it('appear in the standard material shaders', () => {
    for (const t of LOOK_TOKENS.vertex) expect(ShaderLib.standard.vertexShader).toContain(t);
    for (const t of LOOK_TOKENS.fragment) expect(ShaderLib.standard.fragmentShader).toContain(t);
  });

  it('still provide the names the patch relies on', () => {
    expect(ShaderChunk.normal_fragment_begin).toContain('vec3 normal');
    expect(ShaderChunk.opaque_fragment).toContain('outgoingLight');
    expect(ShaderChunk.emissivemap_fragment).toContain('totalEmissiveRadiance');
    expect(ShaderLib.standard.fragmentShader).toContain('vViewPosition');
  });
});

describe('patchLook', () => {
  it('injects the lens code with one fixed program key and shared uniforms', () => {
    const m = patchLook(new MeshStandardMaterial());
    expect(patchLook(m)).toBe(m);
    expect(m.customProgramCacheKey()).toBe(LOOK_CACHE_KEY);
    const shader = {
      vertexShader: ShaderLib.standard.vertexShader,
      fragmentShader: ShaderLib.standard.fragmentShader,
      uniforms: {} as Record<string, { value: unknown }>,
    };
    m.onBeforeCompile(shader as never, undefined as never);
    expect(shader.vertexShader).toContain('vSfWorld = (modelMatrix * sfW).xyz');
    expect(shader.vertexShader).toContain('instanceMatrix * sfW');
    expect(shader.fragmentShader).toContain('sfObject(uSfModeA');
    expect(shader.fragmentShader).toContain('exp(-abs(sfD - uSfWipe) * 70.0)');
    expect(shader.uniforms.uSfWipe).toBe(U.uSfWipe);
  });
});

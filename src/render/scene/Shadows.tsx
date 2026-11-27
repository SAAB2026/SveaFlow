import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { HorizontalBlurShader } from 'three/examples/jsm/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/examples/jsm/shaders/VerticalBlurShader.js';
import { useStore } from '../../core/store';
import { lift } from './lift';

/** Objects on this layer cast the baked floor shadow (equipment and walls). */
export const SHADOW_LAYER = 5;
/** Set when something that casts a shadow changed; the next frame re-bakes. */
export const shadowBake = { dirty: true };

const PAD = 3;        // metres of shadow canvas around the hall
const FAR = 1.4;      // shadow fades out for geometry this high above the floor
const Y = 0.003;
const BELOW = 0.08;
const RES = 1024;

/**
 * Soft contact shadows for the whole layout, rendered once into a texture whenever the layout changes
 * (every frame only while the intro lift or a drag is running). One textured quad at draw time.
 */
export default function LayoutShadows() {
  const gl = useThree(s => s.gl);
  const scene = useThree(s => s.scene);
  const invalidate = useThree(s => s.invalidate);
  const items = useStore(s => s.project.items);
  const hall = useStore(s => s.project.hall);
  const view = useStore(s => s.view);
  const dark = useStore(s => s.theme === 'dark');

  const W = hall.width + PAD * 2, D = hall.depth + PAD * 2;
  const kit = useMemo(() => {
    const rw = RES, rh = Math.max(64, Math.round((RES * D) / W));
    const opts = { type: THREE.HalfFloatType } as const;
    const rt = new THREE.WebGLRenderTarget(rw, rh, opts);
    const rtBlur = new THREE.WebGLRenderTarget(rw, rh, opts);
    rt.texture.generateMipmaps = rtBlur.texture.generateMipmaps = false;

    // Looks up from just under the floor so bases standing on it are caught; the lowest surface above wins.
    const cam = new THREE.OrthographicCamera(-W / 2, W / 2, D / 2, -D / 2, 0, FAR + BELOW);
    cam.layers.set(SHADOW_LAYER);
    cam.up.set(0, 0, 1);
    cam.position.set(hall.width / 2, -BELOW, hall.depth / 2);
    cam.lookAt(hall.width / 2, 1, hall.depth / 2);
    cam.updateMatrixWorld(true);

    const depth = new THREE.MeshDepthMaterial();
    depth.side = THREE.DoubleSide;
    depth.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace(
        'vec4( vec3( 1.0 - fragCoordZ ), opacity );',
        'vec4( vec3( 1.0 ), pow( 1.0 - fragCoordZ, 1.6 ) );',
      );
    };

    const hBlur = new THREE.ShaderMaterial(HorizontalBlurShader);
    const vBlur = new THREE.ShaderMaterial(VerticalBlurShader);
    hBlur.depthTest = vBlur.depthTest = false;
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), hBlur);
    const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);

    const geo = new THREE.PlaneGeometry(W, D).rotateX(-Math.PI / 2);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); // the bake camera looks up, so its image is mirrored in z
    return { rt, rtBlur, cam, depth, hBlur, vBlur, quad, quadCam, geo, rw, rh };
  }, [W, D, hall.width, hall.depth]);

  useEffect(() => () => {
    kit.rt.dispose(); kit.rtBlur.dispose(); kit.depth.dispose(); kit.hBlur.dispose(); kit.vBlur.dispose();
    kit.quad.geometry.dispose(); kit.geo.dispose();
  }, [kit]);

  useEffect(() => { shadowBake.dirty = true; invalidate(); }, [items, hall, view, kit, invalidate]);

  useFrame(() => {
    if (!shadowBake.dirty && !lift.active) return;
    shadowBake.dirty = false;
    const bg = scene.background, env = scene.environment, over = scene.overrideMaterial;
    const prevAlpha = gl.getClearAlpha();
    const prevColor = gl.getClearColor(new THREE.Color());
    scene.background = null;
    scene.environment = null;
    scene.overrideMaterial = kit.depth;
    gl.setClearColor(0x000000, 0);
    gl.setRenderTarget(kit.rt);
    gl.clear();
    gl.render(scene, kit.cam);
    scene.overrideMaterial = over;
    scene.background = bg;
    scene.environment = env;

    const blur = (metres: number) => {
      kit.quad.material = kit.hBlur;
      kit.hBlur.uniforms.tDiffuse.value = kit.rt.texture;
      kit.hBlur.uniforms.h.value = metres / 4 / W;
      gl.setRenderTarget(kit.rtBlur);
      gl.render(kit.quad, kit.quadCam);
      kit.quad.material = kit.vBlur;
      kit.vBlur.uniforms.tDiffuse.value = kit.rtBlur.texture;
      kit.vBlur.uniforms.v.value = metres / 4 / D;
      gl.setRenderTarget(kit.rt);
      gl.render(kit.quad, kit.quadCam);
    };
    blur(0.34);
    blur(0.16);
    gl.setRenderTarget(null);
    gl.setClearColor(prevColor, prevAlpha);
  }, -1);

  return (
    <mesh geometry={kit.geo} position={[hall.width / 2, Y, hall.depth / 2]} renderOrder={1} raycast={() => {}}>
      <meshBasicMaterial map={kit.rt.texture} color={dark ? '#000000' : '#2a2216'} transparent opacity={dark ? 0.75 : 0.55}
        depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

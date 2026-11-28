// Saved camera views (jump palette, back/forward history). The camera rig registers the live reader.
// Coordinates are those of the level being viewed: site metres on the site, the building's own plan metres inside it.
export interface CameraPose { position: [number, number, number]; target: [number, number, number] }

export const poseSource: { read: (() => CameraPose) | null } = { read: null };

export function getCameraPose(): CameraPose {
  return poseSource.read?.() ?? { position: [0, 40, 40], target: [0, 0, 0] };
}

/** When the user last steered the camera themselves (performance.now() ms), so automatic moves can keep out of the way. */
export const cameraTouch = { at: -Infinity };

/** Ask the rig to present the whole site again (fly in, then a slow turn). The rig registers the handler. */
export const siteShowcase: { request: () => void } = { request: () => {} };

/**
 * A pose `r` metres from `target`, at polar angle `phi` (0 looks straight down) and azimuth `theta`
 * (0 looks from the south, π/2 from the east), the same spherical convention the rig uses.
 */
export function poseAround(target: [number, number, number], r: number, phi: number, theta: number): CameraPose {
  const s = Math.sin(phi) * r;
  return { target: [...target], position: [target[0] + s * Math.sin(theta), target[1] + r * Math.cos(phi), target[2] + s * Math.cos(theta)] };
}

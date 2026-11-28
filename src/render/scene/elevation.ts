import { create } from 'zustand';

/** How the 3D view looks at the active building: perspective, or a flat front or side elevation. The camera rig follows it. */
export type Look = 'persp' | 'front' | 'side';

export const useElevation = create<{ look: Look }>(() => ({ look: 'persp' }));

export const setLook = (look: Look) => { if (useElevation.getState().look !== look) useElevation.setState({ look }); };

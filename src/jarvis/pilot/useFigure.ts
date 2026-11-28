import { useEffect, useMemo } from 'react';
import { createPilot } from './model';
import { createRig } from './pose';
import { makeFace } from './face';
import { newInput } from './link';

/** One pilot figure with its pose and face state, kept for the life of the component. */
export function useFigure(fade = false, exposure = 1) {
  const model = useMemo(() => createPilot({ fade, exposure }), [fade, exposure]);
  const rig = useMemo(() => createRig(newInput()), []);
  const inp = useMemo(() => newInput(), []);
  const face = useMemo(() => makeFace(inp.t), [inp]);
  useEffect(() => () => model.dispose(), [model]);
  return { model, rig, inp, face };
}

import { useEffect, useMemo } from 'react';
import { createPilot } from './model';
import { createRig } from './pose';
import { newInput } from './link';

/** One pilot figure with its pose state, kept for the life of the component. */
export function useFigure(fade = false) {
  const model = useMemo(() => createPilot({ fade }), [fade]);
  const rig = useMemo(() => createRig(newInput()), []);
  const inp = useMemo(() => newInput(), []);
  useEffect(() => () => model.dispose(), [model]);
  return { model, rig, inp };
}

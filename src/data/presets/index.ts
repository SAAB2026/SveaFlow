import type { Preset } from './kit';
import { campus } from './campus';
import { airfield } from './airfield';
import { composite } from './composite';
import { mro } from './mro';
import { workshop } from './workshop';

// Ready-made sites, each a complete, valid project. `next` links them into one story:
// workshop → composite → campus → airfield → MRO.

export type { Preset } from './kit';

export const PRESETS: Preset[] = [campus, airfield, composite, mro, workshop];

export const getPreset = (id: string): Preset | undefined => PRESETS.find(p => p.id === id);

import { sampleSite } from '../sampleSite';
import { where, type Preset } from './kit';

// The measured machining workshop in its compound: warehouse, assembly hall, paint shop and offices.

export function buildWorkshop() {
  const p = sampleSite();
  return { ...p, site: { ...p.site, location: where(57.66, 14.46, 'Småland') } };
}

export const workshop: Preset = {
  id: 'workshop',
  name: 'Mechanical workshop',
  tagline: 'Measured from the drawing',
  story: 'Machined parts leave the workshop for assembly and paint.',
  next: 'composite',
  location: { lat: 57.66, lon: 14.46, name: 'Småland' },
  build: buildWorkshop,
};

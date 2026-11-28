import { sampleSite } from '../sampleSite';
import { where, type Preset } from './kit';

// The measured machining workshop in its compound: warehouse, assembly hall, paint shop and offices.

export function buildWorkshop() {
  const p = sampleSite();
  return { ...p, site: { ...p.site, location: where(57.78, 14.16, 'Småland') } };
}

export const workshop: Preset = {
  id: 'workshop',
  name: 'Mechanical workshop',
  tagline: 'Measured from the drawing',
  story: 'Machined parts leave the workshop for assembly and paint.',
  next: 'composite',
  location: { lat: 57.78, lon: 14.16, name: 'Småland' },
  build: buildWorkshop,
};

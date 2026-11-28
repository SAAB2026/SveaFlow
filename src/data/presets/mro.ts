import type { BuildingDoc, Item, SiteElement, SiteFlow, Zone } from '../../core/types';
import { templateDoc } from '../templates';
import { P, TWO_SHIFTS, area, building, extent, hall, item, longAlong, makeProject, opening, road, treeRow, where, zone, type Preset } from './kit';

// A maintenance, repair and overhaul hangar. The aircraft flow runs the other way round: a painted aircraft
// arrives, is stripped, opened up and inspected, then rebuilt and backed out through the same door.

const BAYS: { asset: string; name: string; op: string; minutes: number }[] = [
  { asset: 'fighter-painted', name: 'Strip', op: 'Strip paint & panels', minutes: 1440 },
  { asset: 'fighter-systems', name: 'Inspect', op: 'Inspect structure & systems', minutes: 2880 },
  { asset: 'fighter-complete', name: 'Back out', op: 'Rebuild & back out', minutes: 1440 },
];

/** MRO hangar 90 × 60: three bays side by side behind one 70 m door. */
function mroHangar(): BuildingDoc {
  const W = 90, D = 60, Y = 30;
  const items: Item[] = [];
  const zones: Zone[] = [zone('z_track', 'Door track', 'keepout', 10, 57.5, 80, 59.8)];
  let op = 0;
  BAYS.forEach((b, k) => {
    const x = 15 + 30 * k, n = k + 1;
    const rot = longAlong(b.asset, 'y');
    const off = extent(b.asset, rot).x / 2 + 2.5;
    zones.push(zone(`z_bay${n}`, `Bay ${n} · ${b.name}`, 'work', 0.6 + 30 * k, 4, 29.4 + 30 * k, 52, { color: k === 1 ? '#fef3c7' : '#e0e7ff' }));
    items.push(
      item(`it_ac${n}`, b.asset, `B${n}`, `Aircraft · ${b.name}`, x, Y, rot, { operators: 4, cycleMin: b.minutes }),
      item(`it_pl${n}a`, 'work-platform', `P${2 * n - 1}`, 'Work platform', x - off, Y - 2, 90),
      item(`it_pl${n}b`, 'work-platform', `P${2 * n}`, 'Work platform', x + off, Y - 2, 90),
      item(`it_tc${n}`, 'tool-cart', `TC${n}`, 'Tool cart', x + off, Y + 3, 0),
      item(`it_r${n}a`, 'parts-rack', `R${2 * n - 1}`, 'Removed parts rack', x - 6, 0.65, 0),
      item(`it_r${n}b`, 'parts-rack', `R${2 * n}`, 'Removed parts rack', x + 6, 0.65, 0),
    );
    for (const sx of [-1, 1]) {
      op++;
      items.push(item(`it_op${op}`, 'person', `OP${op}`, `Technician · Bay ${n}`, x + sx * (off + 1.8), Y - 2, sx < 0 ? 90 : 270));
    }
  });
  items.push(
    item('it_ndt', 'qc-table', 'NDT', 'Inspection bench', 45, 6.5, 0, { operators: 1 }),
    item('it_cab1', 'cabinet', 'C1', 'Tool cabinet', 88.9, 20, 270),
    item('it_cab2', 'cabinet', 'C2', 'Tool cabinet', 88.9, 21, 270),
  );
  return {
    hall: hall(W, D, 20, [
      opening('o_door', 'gate', 'Hangar door 70 × 10 m', 10, D, 80, D, 10),
      opening('o_east', 'gate', 'Stores gate 6 × 5 m', W, 24, W, 30, 5),
      opening('o_staff', 'door', 'Staff door', W, 50, W, 51.2, 2.1),
      opening('o_exit', 'emergency', 'Emergency exit', 0, 30, 0, 30.9, 2.1),
    ]),
    zones, items,
    flows: [{ id: 'f_visit', name: 'Aircraft visit', color: '#0b5fff', batchesPerDay: 1, steps: BAYS.map((b, k) => ({ itemId: `it_ac${k + 1}`, op: b.op, minutes: b.minutes })) }],
  };
}

export function buildMro() {
  const W = 220, D = 150;
  const elements: SiteElement[] = [
    road('e_service', 'Service road', [P(140, 150), P(140, 8), P(212, 8)], 7),
    { id: 'e_gate', kind: 'gate', name: 'Main gate', position: P(140, 146), rotation: 0, size: { w: 8, d: 0.6, h: 1.4 } },
    area('e_apron', 'yard', 'MRO apron', 20, 80, 120, 130),
    road('e_twy', 'Taxiway', [P(70, 130), P(70, 150)], 23, 'taxiway'),
    area('e_side', 'yard', 'Side apron', 110, 40, 136.5, 54),
    area('e_stores_yard', 'yard', 'Stores yard', 143.5, 44, 196, 56),
    area('e_dock_yard', 'yard', 'Dock yard', 150, 11.5, 196, 20),
    area('e_parking', 'parking', 'Staff parking', 150, 95, 210, 125),
    road('e_walk_office', 'Office path', [P(165, 83), P(165, 95)], 2.5, 'walkway'),
    road('e_walk_hangar', 'Hangar path', [P(165, 90), P(112, 90), P(112, 70.6), P(111, 70.6)], 2.5, 'walkway'),
    area('e_lawn_n', 'lawn', undefined, 4, 2, 132, 16),
    area('e_lawn_s', 'lawn', undefined, 150, 130, 216, 146),
    ...treeRow('e_t_n', P(10, 10), P(125, 10), 8, 8),
    ...treeRow('e_t_s', P(156, 138), P(210, 138), 5, 6),
  ];

  const flows: SiteFlow[] = [
    { id: 'sf_in', name: 'Aircraft in', mover: 'aircraft', color: '#0f172a', tripsPerDay: 1, stops: [
      { point: P(70, 124), label: 'Taxiway' },
      { buildingId: 'b_mro', openingId: 'o_door', label: 'MRO hangar' },
    ] },
    { id: 'sf_out', name: 'Back out', mover: 'aircraft', color: '#334155', tripsPerDay: 1, stops: [
      { buildingId: 'b_mro', openingId: 'o_door', label: 'MRO hangar' },
      { point: P(70, 124), label: 'Taxiway' },
    ] },
    { id: 'sf_truck', name: 'Spares trucks', mover: 'truck', color: '#475569', tripsPerDay: 6, stops: [
      { elementId: 'e_gate', label: 'Main gate' },
      { buildingId: 'b_stores', openingId: 'o_dock2', label: 'Dock 2' },
    ] },
    { id: 'sf_fork', name: 'Spares to the hangar', mover: 'forklift', color: '#f59e0b', tripsPerDay: 18, stops: [
      { buildingId: 'b_stores', openingId: 'o_yard', label: 'Stores' },
      { buildingId: 'b_mro', openingId: 'o_east', label: 'MRO hangar' },
    ] },
    { id: 'sf_staff', name: 'Shift change', mover: 'person', color: '#16a34a', tripsPerDay: 60, stops: [
      { elementId: 'e_parking', label: 'Parking' },
      { buildingId: 'b_office', openingId: 'o_entry', label: 'Office' },
      { buildingId: 'b_mro', openingId: 'o_staff', label: 'MRO hangar' },
    ] },
  ];

  return makeProject({
    id: 'preset-mro', name: 'MRO hangar',
    site: { width: W, depth: D, elements, flows },
    location: where(59.72, 16.24, 'Mälaren Valley'),
    buildings: [
      building('b_mro', 'MRO hangar', 'hangar', P(20, 20), '#0b5fff', mroHangar()),
      building('b_stores', 'Stores', 'warehouse', P(155, 20), '#d97706', templateDoc('warehouse')),
      building('b_office', 'Office & staff', 'office', P(155, 70), '#0d9488', templateDoc('office')),
    ],
    day: TWO_SHIFTS,
  });
}

export const mro: Preset = {
  id: 'mro',
  name: 'MRO hangar',
  tagline: 'Three bays: strip, inspect, return',
  story: 'Aircraft come back for strip, inspection and a quick return to the line.',
  next: 'workshop',
  location: { lat: 59.72, lon: 16.24, name: 'Mälaren Valley' },
  build: buildMro,
};

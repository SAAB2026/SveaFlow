import type { BuildingDoc, Item, SiteElement, SiteFlow } from '../../core/types';
import { templateDoc } from '../templates';
import {
  P, TWO_SHIFTS, area, building, corridor, hall, innerWall, item, longAlong, loop, makeProject, opening, road, treeRow, where, zone,
  type Preset,
} from './kit';

// A composite parts plant. Plies are cut and laid up in a walled cleanroom, cured in the autoclave,
// trimmed and scanned under an ultrasonic gantry before they leave for assembly.

/** Composite hall 90 × 45: cleanroom west of the inner wall, cure, trim and inspection along the aisle. */
function compositeHall(): BuildingDoc {
  const W = 90, D = 45;
  const items: Item[] = [];
  let op = 0;
  const person = (x: number, y: number, rot: number, where: string) => {
    op++;
    items.push(item(`it_op${op}`, 'person', `OP${op}`, `Operator · ${where}`, x, y, rot));
  };
  // Cleanroom: six layup tables, ply cutter and prepreg freezer.
  let t = 0;
  for (const y of [10, 22]) for (const x of [7, 18, 29]) {
    t++;
    items.push(item(`it_lay${t}`, 'assembly-table', `LT${t}`, `Layup table ${t}`, x, y, 0, { size: { w: 6, d: 2.5 }, operators: 2, cycleMin: 180 }));
    person(x - 1.5, y + 2.45, 180, `LT${t}`);
    person(x + 1.5, y + 2.45, 180, `LT${t}`);
  }
  items.push(
    item('it_cutter', 'bench', 'PC', 'Ply cutter', 18, 40, 0, { size: { w: 10, d: 2.2, h: 1 }, operators: 1, cycleMin: 30 }),
    item('it_freezer', 'cabinet', 'FZ', 'Prepreg freezer', 4, 43, 180, { size: { w: 4, d: 2.5, h: 2.6 }, color: '#e2e8f0' }),
  );
  person(18, 42.3, 180, 'Cutter');
  // Cure, trim and inspection.
  items.push(
    item('it_clave', 'box', 'AC', 'Autoclave', 54, 9, 0, { size: { w: 20, d: 6, h: 6 }, color: '#94a3b8', cycleMin: 360 }),
    item('it_trim', 'cnc-mill', 'TR', 'Five-axis trim router', 80, 12, 0, { size: { w: 8, d: 4, h: 4 }, operators: 1, cycleMin: 90 }),
    item('it_part', 'wing-panel', 'WP', 'Skin panel · on scan bed', 75, 39.5, longAlong('wing-panel', 'x')),
    item('it_gantry', 'box', 'UT', 'Ultrasonic gantry', 75, 39.5, 0, { size: { w: 18, d: 1.2, h: 1 }, elevation: 3.6, color: '#0ea5e9', cycleMin: 60 }),
    item('it_ndt', 'qc-table', 'NDT', 'Scan station', 60, 42, 0, { operators: 1 }),
  );
  for (let k = 0; k < 6; k++) items.push(item(`it_cr${k + 1}`, 'parts-rack', `CR${k + 1}`, 'Consumables rack', 44 + 2.2 * k, 44.35, 180));
  person(80, 15.4, 180, 'Trim');

  return {
    hall: hall(W, D, 12, [
      opening('o_east', 'gate', 'Gate 8 × 6 m', W, 26, W, 34, 6),
      opening('o_clean', 'door', 'Cleanroom airlock', 36, 27, 36, 31, 3),
      opening('o_staff', 'door', 'Staff door', 40, D, 41.2, D, 2.1),
      opening('o_exit_w', 'emergency', 'Emergency exit', 0, 30, 0, 30.9, 2.1),
      opening('o_exit_n', 'emergency', 'Emergency exit north', 70, 0, 70.9, 0, 2.1),
    ], [innerWall('w_clean', 36, 0, 36, D, 5)]),
    zones: [
      zone('z_clean', 'Cleanroom', 'work', 0.3, 0.3, 35.7, 44.7, { color: '#e0f2fe' }),
      corridor('z_aisle', 'Main aisle', 36.2, 26, W, 34, 4),
      zone('z_cure', 'Cure', 'work', 38, 1, 70, 20, { color: '#fef3c7' }),
      zone('z_door', 'Autoclave door', 'keepout', 64.2, 4, 70, 14),
      zone('z_trim', 'Trim', 'work', 72, 1, 89, 20),
      zone('z_ndt', 'Ultrasonic inspection', 'work', 56, 35, 89, 44.6, { color: '#dcfce7' }),
    ],
    items,
    flows: [{ id: 'f_part', name: 'Composite skin', color: '#0ea5e9', batchesPerDay: 4, steps: [
      { itemId: 'it_cutter', op: 'Cut plies', minutes: 30 },
      { itemId: 'it_lay1', op: 'Lay up', minutes: 180 },
      { itemId: 'it_clave', op: 'Cure', minutes: 360 },
      { itemId: 'it_trim', op: 'Trim', minutes: 90 },
      { itemId: 'it_gantry', op: 'Ultrasonic scan', minutes: 60 },
    ] }],
  };
}

export function buildComposite() {
  const W = 200, D = 124;
  const elements: SiteElement[] = [
    { id: 'e_fence', kind: 'fence', name: 'Perimeter fence', width: 0.1,
      path: [P(25, 123.5), P(0.5, 123.5), P(0.5, 0.5), P(199.5, 0.5), P(199.5, 123.5), P(35, 123.5)] },
    { id: 'e_gate', kind: 'gate', name: 'Main gate', position: P(30, 120), rotation: 0, size: { w: 8, d: 0.6, h: 1.4 } },
    road('e_entrance', 'Site entrance', [P(30, 124), P(30, 116)], 7),
    road('e_ring', 'Ring road', loop(6, 6, 194, 116), 7),
    area('e_dock_yard', 'yard', 'Dock yard', 128, 9.5, 170, 20),
    area('e_transfer', 'yard', 'Transfer yard', 110, 44.5, 168, 62),
    road('e_transfer_in', 'Transfer lane', [P(168, 53), P(194, 53)], 6),
    area('e_parking', 'parking', 'Staff parking', 120, 98, 190, 110),
    road('e_walk_office', 'Office path', [P(140, 93), P(140, 98)], 2.5, 'walkway'),
    road('e_walk_hall', 'Hall path', [P(130, 95.5), P(60.6, 95.5), P(60.6, 66)], 2.5, 'walkway'),
    area('e_lawn_s', 'lawn', undefined, 12, 70, 116, 110),
    area('e_lawn_e', 'lawn', undefined, 172, 22, 188, 50),
    ...treeRow('e_t_s', P(20, 104), P(110, 104), 7, 7),
    ...treeRow('e_t_e', P(180, 26), P(180, 46), 3, 6),
  ];

  const flows: SiteFlow[] = [
    { id: 'sf_truck', name: 'Inbound trucks', mover: 'truck', color: '#475569', tripsPerDay: 8, stops: [
      { elementId: 'e_gate', label: 'Main gate' },
      { buildingId: 'b_wh', openingId: 'o_dock2', label: 'Dock 2' },
    ] },
    { id: 'sf_fork', name: 'Materials to the hall', mover: 'forklift', color: '#f59e0b', tripsPerDay: 16, stops: [
      { buildingId: 'b_wh', openingId: 'o_yard', label: 'Warehouse' },
      { buildingId: 'b_comp', openingId: 'o_east', label: 'Composite hall' },
    ] },
    { id: 'sf_staff', name: 'Shift change', mover: 'person', color: '#16a34a', tripsPerDay: 50, stops: [
      { elementId: 'e_parking', label: 'Parking' },
      { buildingId: 'b_office', openingId: 'o_entry', label: 'Office' },
      { buildingId: 'b_comp', openingId: 'o_staff', label: 'Composite hall' },
    ] },
  ];

  return makeProject({
    id: 'preset-composite', name: 'Composite parts plant',
    site: { width: W, depth: D, elements, flows },
    location: where(57.90, 12.38, 'West Coast'),
    buildings: [
      building('b_comp', 'Composite hall', 'composite', P(20, 20), '#0ea5e9', compositeHall()),
      building('b_wh', 'Warehouse', 'warehouse', P(130, 20), '#d97706', templateDoc('warehouse')),
      building('b_office', 'Office & staff', 'office', P(130, 80), '#0d9488', templateDoc('office')),
    ],
    day: TWO_SHIFTS,
  });
}

export const composite: Preset = {
  id: 'composite',
  name: 'Composite parts plant',
  tagline: 'Layup, autoclave, ultrasonic scan',
  story: 'Skins and spars are laid up, cured and scanned before assembly.',
  next: 'campus',
  location: { lat: 57.90, lon: 12.38, name: 'West Coast' },
  build: buildComposite,
};

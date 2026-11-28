import type { BuildingDoc, Item, SiteElement, SiteFlow } from '../../core/types';
import { P, TWO_SHIFTS, area, building, extent, hall, item, longAlong, makeProject, opening, road, treeRow, where, zone, type Preset } from './kit';

// Airfield and flight test. A 2.4 km runway runs past the site, a parallel taxiway links it to the flight line,
// the compass rose pad and the engine-run pen. Aircraft are towed from the hangars along a concrete tow way.

/** Maintenance hangar 70 × 50 × 18 with one aircraft on jacks and platforms around it. */
function maintenanceHangar(): BuildingDoc {
  const W = 70, D = 50, cx = 35, cy = 24;
  const rot = longAlong('fighter-complete', 'y');
  const half = extent('fighter-complete', rot).x / 2;
  const off = half + 2.5;
  const items: Item[] = [
    item('it_ac', 'fighter-complete', 'AC', 'Aircraft · scheduled check', cx, cy, rot, { operators: 4, cycleMin: 960 }),
    item('it_pl1', 'work-platform', 'P1', 'Work platform', cx - off, cy - 3, 90),
    item('it_pl2', 'work-platform', 'P2', 'Work platform', cx + off, cy - 3, 90),
    item('it_pl3', 'work-platform', 'P3', 'Work platform', cx - off, cy + 4, 90),
    item('it_pl4', 'work-platform', 'P4', 'Work platform', cx + off, cy + 4, 90),
    item('it_op1', 'person', 'OP1', 'Technician', cx - off - 1.8, cy - 3, 90),
    item('it_op2', 'person', 'OP2', 'Technician', cx + off + 1.8, cy - 3, 270),
    item('it_op3', 'person', 'OP3', 'Technician', cx - off - 1.8, cy + 4, 90),
    item('it_tc1', 'tool-cart', 'TC1', 'Tool cart', cx - off, cy + 8, 0),
    item('it_tc2', 'tool-cart', 'TC2', 'Tool cart', cx + off, cy + 8, 0),
  ];
  for (let k = 0; k < 6; k++) items.push(item(`it_r${k + 1}`, 'parts-rack', `R${k + 1}`, 'Spares rack', 4 + 2.2 * k, 49.35, 180));
  for (let k = 0; k < 4; k++) items.push(item(`it_c${k + 1}`, 'cabinet', `C${k + 1}`, 'Tool cabinet', 50 + 1 * k, 49.4, 180));
  items.push(
    item('it_bench', 'bench', 'WB', 'Avionics bench', 64, 48.9, 180, { operators: 1 }),
    item('it_op4', 'person', 'OP4', 'Technician', 64, 47.6, 0),
  );
  return {
    hall: hall(W, D, 18, [
      opening('o_door', 'gate', 'Hangar door 50 × 9 m', 10, 0, 60, 0, 9),
      opening('o_staff', 'door', 'Staff door', W, 40, W, 41.2, 2.1),
      opening('o_exit', 'emergency', 'Emergency exit', 0, 40, 0, 40.9, 2.1),
    ]),
    zones: [
      zone('z_bay', 'Maintenance bay', 'work', 8, 2, 62, 44, { color: '#e0e7ff' }),
      zone('z_shop', 'Spares & tools', 'storage', 1, 46, 69, 49.8),
    ],
    items,
    flows: [{ id: 'f_check', name: 'Scheduled check', color: '#0b5fff', batchesPerDay: 1, steps: [{ itemId: 'it_ac', op: 'Inspect & service', minutes: 960 }] }],
  };
}

/** Aircraft shelter 25 × 36. */
function shelter(): BuildingDoc {
  const rot = longAlong('fighter-complete', 'y');
  return {
    hall: hall(25, 36, 9, [
      opening('o_door', 'gate', 'Shelter door 21 × 7 m', 2, 0, 23, 0, 7),
      opening('o_exit', 'emergency', 'Emergency exit', 25, 32, 25, 32.9, 2.1),
    ]),
    zones: [zone('z_stand', 'Aircraft stand', 'work', 1, 1, 24, 35, { color: '#e0e7ff' })],
    items: [
      item('it_ac', 'fighter-complete', 'AC', 'Aircraft · ready', 12.5, 17, rot),
      item('it_tc', 'tool-cart', 'TC', 'Ground cart', 22.5, 33, 0),
    ],
    flows: [],
  };
}

/** Fire station 30 × 20 with three appliance bays. */
function fireStation(): BuildingDoc {
  const tender = { size: { w: 2.6, d: 10, h: 3.4 }, color: '#dc2626' };
  return {
    hall: hall(30, 20, 7, [
      opening('o_bay1', 'gate', 'Bay 1', 2, 0, 9, 0, 5),
      opening('o_bay2', 'gate', 'Bay 2', 11.5, 0, 18.5, 0, 5),
      opening('o_bay3', 'gate', 'Bay 3', 21, 0, 28, 0, 5),
      opening('o_rear', 'door', 'Rear door', 15, 20, 16.2, 20, 2.1),
    ]),
    zones: [zone('z_bays', 'Appliance bays', 'loading', 0.5, 0.5, 29.5, 14)],
    items: [
      item('it_ft1', 'box', 'FT1', 'Fire tender', 5.5, 7, 0, tender),
      item('it_ft2', 'box', 'FT2', 'Fire tender', 15, 7, 0, tender),
      item('it_ft3', 'box', 'FT3', 'Rescue tender', 24.5, 7, 0, { ...tender, size: { w: 2.5, d: 8, h: 3.2 } }),
      ...[0, 1, 2, 3].map(k => item(`it_lk${k + 1}`, 'cabinet', `L${k + 1}`, 'Kit lockers', 2 + 2.6 * k, 19.6, 180, { size: { w: 2.4, d: 0.5 }, color: '#94a3b8' })),
    ],
    flows: [],
  };
}

/** Flight test office 30 × 14. */
function testOffice(): BuildingDoc {
  const items: Item[] = [];
  let n = 0;
  for (const y of [3, 6.5]) for (let k = 0; k < 10; k++) {
    n++;
    items.push(item(`it_d${n}`, 'desk', `D${n}`, 'Desk', 2.5 + 2.4 * k, y, 0, { operators: 1 }));
  }
  items.push(item('it_brief', 'desk', 'BR', 'Briefing table', 26, 10.5, 0, { size: { w: 4, d: 1.6 } }));
  return {
    hall: hall(30, 14, 5, [
      opening('o_entry', 'door', 'Main entrance', 14.4, 14, 15.6, 14, 2.4),
      opening('o_north', 'door', 'Airside door', 14.5, 0, 15.5, 0, 2.1),
    ]),
    zones: [zone('z_open', 'Flight test office', 'room', 0.3, 0.3, 29.7, 13.7)],
    items, flows: [],
  };
}

export function buildAirfield() {
  const W = 1000, D = 450;
  const elements: SiteElement[] = [
    { id: 'e_runway', kind: 'runway', name: 'Runway 09/27', path: [P(-700, 70), P(1700, 70)], width: 45 },
    road('e_twy', 'Taxiway A', [P(110, 190), P(890, 190)], 23, 'taxiway'),
    road('e_twy_w', 'Taxiway A1', [P(120, 190), P(120, 93)], 23, 'taxiway'),
    road('e_twy_e', 'Taxiway A2', [P(880, 190), P(880, 93)], 23, 'taxiway'),
    road('e_twy_c', 'Compass link', [P(250, 202), P(250, 240)], 15, 'taxiway'),
    road('e_twy_p', 'Run-up link', [P(760, 202), P(760, 236)], 15, 'taxiway'),
    area('e_apron', 'apron', 'Flight line', 360, 202, 640, 298),
    { id: 'e_compass', kind: 'compass', name: 'Compass rose', position: P(250, 262), rotation: 0, size: { w: 36, d: 36, h: 0 } },
    { id: 'e_pen', kind: 'pen', name: 'Engine-run pen', position: P(760, 260), rotation: 0, size: { w: 44, d: 44, h: 6 } },

    area('e_hangar_yard', 'yard', 'Hangar apron', 380, 298, 620, 322),
    road('e_tow', 'Tow way', [P(600, 311), P(760, 311), P(760, 292)], 20),
    road('e_main', 'Airside road', [P(0, 420), P(1000, 420)], 8),
    road('e_access', 'Hangar road', [P(505, 420), P(505, 323)], 8),
    road('e_fire', 'Crash road', [P(195, 326), P(195, 205)], 8),
    road('e_fire_s', 'Fire station road', [P(195, 354), P(195, 420)], 8),
    { id: 'e_gate', kind: 'gate', name: 'Airside gate', position: P(990, 420), rotation: 90, size: { w: 9, d: 0.6, h: 1.6 } },
    area('e_fuel', 'yard', 'Fuel farm', 840, 386, 940, 416),
    { id: 'e_tank1', kind: 'container', name: 'Fuel tank', position: P(860, 396), rotation: 0, size: { w: 12.19, d: 2.44, h: 2.59 } },
    { id: 'e_tank2', kind: 'container', name: 'Fuel tank', position: P(880, 396), rotation: 0, size: { w: 12.19, d: 2.44, h: 2.59 } },
    { id: 'e_tank3', kind: 'container', name: 'Fuel tank', position: P(900, 396), rotation: 0, size: { w: 12.19, d: 2.44, h: 2.59 } },
    area('e_parking', 'parking', 'Crew parking', 560, 380, 660, 412),
    road('e_walk_park', 'Office path', [P(615, 380), P(615, 355)], 2.5, 'walkway'),
    road('e_walk_hangar', 'Hangar path', [P(615, 368), P(478, 368), P(478, 362.6), P(471, 362.6)], 2.5, 'walkway'),
    area('e_lawn_w', 'lawn', undefined, 20, 300, 170, 410),
    area('e_lawn_e', 'lawn', undefined, 680, 330, 980, 380),
    ...treeRow('e_t_s', P(30, 435), P(970, 435), 24, 8),
    ...treeRow('e_t_w', P(40, 330), P(150, 330), 5, 7),
  ];

  const flows: SiteFlow[] = [
    { id: 'sf_tow', name: 'Tow to engine run', mover: 'aircraft', color: '#0f172a', tripsPerDay: 2, stops: [
      { buildingId: 'b_mx', openingId: 'o_door', label: 'Maintenance hangar' },
      { point: P(760, 290), label: 'Engine-run pen' },
    ] },
    { id: 'sf_shelter', name: 'Tow to shelter', mover: 'aircraft', color: '#334155', tripsPerDay: 2, stops: [
      { point: P(760, 290), label: 'Engine-run pen' },
      { buildingId: 'b_shelter', openingId: 'o_door', label: 'Shelter' },
    ] },
    { id: 'sf_fuel', name: 'Fuel bowser', mover: 'truck', color: '#f59e0b', tripsPerDay: 6, stops: [
      { elementId: 'e_fuel', label: 'Fuel farm' },
      { point: P(520, 304), label: 'Flight line' },
    ] },
    { id: 'sf_fire', name: 'Fire cover', mover: 'truck', color: '#dc2626', tripsPerDay: 2, stops: [
      { buildingId: 'b_fire', openingId: 'o_bay2', label: 'Fire station' },
      { point: P(195, 210), label: 'Taxiway' },
    ] },
    { id: 'sf_crew', name: 'Crew', mover: 'person', color: '#16a34a', tripsPerDay: 40, stops: [
      { elementId: 'e_parking', label: 'Parking' },
      { buildingId: 'b_office', openingId: 'o_entry', label: 'Flight test office' },
      { buildingId: 'b_mx', openingId: 'o_staff', label: 'Maintenance hangar' },
    ] },
  ];

  return makeProject({
    id: 'preset-airfield', name: 'Airfield & flight test',
    site: { width: W, depth: D, elements, flows },
    location: where(58.24, 15.86, 'East Götaland'),
    buildings: [
      building('b_mx', 'Maintenance hangar', 'hangar', P(400, 322), '#0b5fff', maintenanceHangar()),
      building('b_shelter', 'Aircraft shelter', 'hangar', P(540, 322), '#64748b', shelter()),
      building('b_fire', 'Fire station', 'utility', P(180, 330), '#dc2626', fireStation()),
      building('b_office', 'Flight test office', 'office', P(600, 340), '#0d9488', testOffice()),
    ],
    day: TWO_SHIFTS,
  });
}

export const airfield: Preset = {
  id: 'airfield',
  name: 'Airfield & flight test',
  tagline: 'Runway, hangars, engine‑run pen',
  story: 'Finished aircraft are towed out, run up and flown.',
  next: 'mro',
  location: { lat: 58.24, lon: 15.86, name: 'East Götaland' },
  build: buildAirfield,
};

import type { BuildingDoc, Flow, Item, SiteElement, SiteFlow, Zone } from '../../core/types';
import {
  P, TWO_SHIFTS, area, building, corridor, extent, hall, item, longAlong, loop, makeProject, opening, road, treeRow, where, zone,
  type Preset,
} from './kit';

// A fighter assembly campus. Sections are built on 24 jigs, mated and completed on a six-station takt line,
// towed to the paint hangar and handed over. A warehouse feeds kits by tugger; AGVs carry sections between halls.

const TAKT = 480; // minutes per station

/** Section-build hall 120 × 50: twelve fuselage jigs north of the aisle, twelve wing panel jigs south of it. */
function sectionHall(): BuildingDoc {
  const W = 120, D = 50;
  const items: Item[] = [];
  const zones: Zone[] = [
    zone('z_fus', 'Fuselage section cells', 'work', 0.4, 0.4, 119.6, 20.6),
    corridor('z_aisle', 'Transport aisle', 0, 21, W, 29, 4),
    zone('z_wing', 'Wing panel cells', 'work', 0.4, 29.4, 119.6, 49.6, { color: '#ede9fe' }),
    zone('z_buf_n', 'Section buffer', 'storage', 108, 1, 119.6, 20.4),
    zone('z_buf_s', 'Panel buffer', 'storage', 108.4, 29.6, 119.6, 49),
  ];
  let op = 0;
  const person = (x: number, y: number, rot: number, where: string) => {
    op++;
    items.push(item(`it_op${op}`, 'person', `OP${op}`, `Operator · ${where}`, x, y, rot));
  };
  for (let k = 0; k < 12; k++) {
    const x = 4.5 + 9 * k, n = k + 1;
    items.push(
      item(`it_fj${n}`, 'jig-fuselage', `FJ${n}`, `Fuselage jig ${n}`, x, 11, 0, { operators: 2, cycleMin: 240 }),
      item(`it_fr${n}`, 'parts-rack', `FR${n}`, 'Parts rack', x, 0.65, 0),
      item(`it_wj${n}`, 'jig-wing', `WJ${n}`, `Wing panel jig ${n}`, x, 39, 180, { operators: 2, cycleMin: 300 }),
      item(`it_wr${n}`, 'parts-rack', `WR${n}`, 'Fastener rack', x, 49.35, 180),
    );
    person(x - 1.5, 14, 180, `FJ${n}`);
    person(x + 1.5, 14, 180, `FJ${n}`);
    person(x - 2, 36, 0, `WJ${n}`);
    person(x + 2, 36, 0, `WJ${n}`);
  }
  items.push(
    item('it_fs1', 'fuselage-section', 'FS1', 'Fuselage section · ready', 114, 10, longAlong('fuselage-section', 'y')),
    item('it_wp1', 'wing-panel', 'WP1', 'Wing panel · ready', 114, 39, longAlong('wing-panel', 'y')),
    item('it_qc', 'qc-table', 'QC', 'Section inspection', 114, 18.8, 0, { operators: 1 }),
  );

  const flows: Flow[] = [
    { id: 'f_fus', name: 'Fuselage section', color: '#7c3aed', batchesPerDay: 2, steps: [
      { itemId: 'it_fr1', op: 'Stage kit', minutes: 10 },
      { itemId: 'it_fj1', op: 'Join frames', minutes: 240 },
      { itemId: 'it_qc', op: 'Inspect', minutes: 40 },
      { itemId: 'it_fs1', op: 'Buffer', minutes: 30 },
    ] },
    { id: 'f_wing', name: 'Wing panel', color: '#0ea5e9', batchesPerDay: 2, steps: [
      { itemId: 'it_wr1', op: 'Stage kit', minutes: 10 },
      { itemId: 'it_wj1', op: 'Drill & rivet', minutes: 300 },
      { itemId: 'it_qc', op: 'Inspect', minutes: 40 },
      { itemId: 'it_wp1', op: 'Buffer', minutes: 30 },
    ] },
  ];

  return {
    hall: hall(W, D, 16, [
      opening('o_kit', 'gate', 'Kit gate 6 × 6 m', 0, 22, 0, 28, 6),
      opening('o_east', 'gate', 'Section gate 8 × 8 m', W, 21, W, 29, 8),
      opening('o_staff', 'door', 'Staff door', 100, D, 101.2, D, 2.1),
      opening('o_exit_n', 'emergency', 'Emergency exit north', 60, 0, 60.9, 0, 2.1),
      opening('o_exit_s', 'emergency', 'Emergency exit south', 30, D, 30.9, D, 2.1),
    ]),
    zones, items, flows,
  };
}

const STAGES: { asset: string; name: string; op: string }[] = [
  { asset: 'fighter-sections', name: 'Fuselage join', op: 'Join sections' },
  { asset: 'fighter-mated', name: 'Wing mate', op: 'Mate wings' },
  { asset: 'fighter-systems', name: 'Systems install', op: 'Install systems' },
  { asset: 'fighter-complete', name: 'Functional test', op: 'Test systems' },
  { asset: 'fighter-complete', name: 'Final checks', op: 'Close panels' },
  { asset: 'fighter-painted', name: 'Roll-out', op: 'Touch up & hand over' },
];

/** Final assembly hall 150 × 45: a six-station takt line where the aircraft grows station by station. */
function finalAssembly(): BuildingDoc {
  const W = 150, D = 45, Y = 17;
  const items: Item[] = [];
  const zones: Zone[] = [corridor('z_aisle', 'Line-side aisle', 0, 34, W, 40, 4)];
  let op = 0;
  STAGES.forEach((st, k) => {
    const x = 15 + 24 * k, n = k + 1;
    const rot = longAlong(st.asset, 'y');
    const half = extent(st.asset, rot).x / 2;
    const off = half + 2.5;
    zones.push(zone(`z_st${n}`, `Station ${n} · ${st.name}`, 'work', 3.4 + 24 * k, 2, 26.6 + 24 * k, 32, { color: k % 2 ? '#e0e7ff' : '#dbeafe' }));
    items.push(
      item(`it_ac${n}`, st.asset, `S${n}`, `Aircraft · ${st.name}`, x, Y, rot, { operators: 4, cycleMin: TAKT }),
      item(`it_pl${n}a`, 'work-platform', `P${2 * n - 1}`, 'Work platform', x - off, Y, 90),
      item(`it_pl${n}b`, 'work-platform', `P${2 * n}`, 'Work platform', x + off, Y, 90),
      item(`it_tc${n}`, 'tool-cart', `TC${n}`, 'Tool cart', x - off, Y - 3.4, 0),
      item(`it_kr${n}a`, 'parts-rack', `KR${2 * n - 1}`, 'Line-side rack', x - 5, 44.35, 180),
      item(`it_kr${n}b`, 'parts-rack', `KR${2 * n}`, 'Line-side rack', x + 5, 44.35, 180),
    );
    for (const sx of [-1, 1]) {
      op++;
      items.push(item(`it_op${op}`, 'person', `OP${op}`, `Operator · S${n}`, x + sx * off, Y + 2.4, 0));
    }
  });

  const flows: Flow[] = [
    { id: 'f_line', name: 'Takt line', color: '#0b5fff', batchesPerDay: 1, steps: STAGES.map((st, k) => ({ itemId: `it_ac${k + 1}`, op: st.op, minutes: TAKT })) },
  ];

  return {
    hall: hall(W, D, 20, [
      opening('o_west', 'gate', 'Section gate 15 × 8 m', 0, 15, 0, 30, 8),
      opening('o_east', 'gate', 'Roll-out door 18 × 8 m', W, 13.5, W, 31.5, 8),
      opening('o_staff', 'door', 'Staff door', 20, D, 21.2, D, 2.1),
      opening('o_exit_n', 'emergency', 'Emergency exit north', 75, 0, 75.9, 0, 2.1),
      opening('o_exit_s', 'emergency', 'Emergency exit south', 110, D, 110.9, D, 2.1),
    ]),
    zones, items, flows,
  };
}

/** Paint hangar 40 × 32 with one aircraft in the bay. */
function paintHangar(): BuildingDoc {
  const W = 40, D = 32, cx = 21, cy = 16;
  const rot = longAlong('fighter-complete', 'x');
  const half = extent('fighter-complete', rot).y / 2;
  const items: Item[] = [
    item('it_ac', 'fighter-complete', 'AC', 'Aircraft · in paint', cx, cy, rot, { operators: 2, cycleMin: 720 }),
    item('it_pl1', 'work-platform', 'P1', 'Work platform', 17, cy - half - 2.5, 0),
    item('it_pl2', 'work-platform', 'P2', 'Work platform', 25, cy + half + 2.5, 0),
    item('it_op1', 'person', 'OP1', 'Painter', 14.5, cy - half - 2.5, 90),
    item('it_op2', 'person', 'OP2', 'Painter', 27.5, cy + half + 2.5, 270),
    item('it_c1', 'cabinet', 'C1', 'Paint store', 1.5, 31.35, 180, { color: '#eab308' }),
    item('it_c2', 'cabinet', 'C2', 'Solvent cabinet', 2.5, 31.35, 180, { color: '#eab308' }),
    item('it_mix', 'bench', 'MX', 'Mixing bench', 6, 30.9, 180, { operators: 1 }),
  ];
  return {
    hall: hall(W, D, 14, [
      opening('o_west', 'gate', 'Hangar door 18 × 7 m', 0, 7, 0, 25, 7),
      opening('o_staff', 'door', 'Staff door', 30, D, 31.2, D, 2.1),
      opening('o_exit', 'emergency', 'Emergency exit', 20, 0, 20.9, 0, 2.1),
    ]),
    zones: [zone('z_bay', 'Paint bay', 'work', 4, 3, 38, 29, { color: '#fce7f3' })],
    items,
    flows: [{ id: 'f_paint', name: 'Paint', color: '#db2777', batchesPerDay: 1, steps: [{ itemId: 'it_ac', op: 'Paint & cure', minutes: 720 }] }],
  };
}

/** Warehouse 80 × 36: racking, dock staging on the south side and kit marshalling by the kit gate. */
function warehouse(): BuildingDoc {
  const W = 80, D = 36;
  const items: Item[] = [];
  const zones: Zone[] = [
    zone('z_rack', 'Pallet racking', 'storage', 0.3, 2, 50.5, 23.6),
    corridor('z_cross', 'Cross aisle', 0.3, 24, 79.7, 28, 3.5),
    zone('z_dock', 'Dock staging', 'loading', 0.3, 28.5, 79.7, 35.7),
    zone('z_kits', 'Kit marshalling', 'storage', 51, 2, 79.7, 23.6, { color: '#ede9fe' }),
    corridor('z_kitlane', 'Kit lane', 59, 0.3, 67, 24, 3.5),
  ];
  const rack = { size: { w: 2.7, d: 1.1, h: 8 } };
  for (let j = 0; j < 9; j++) {
    zones.push(corridor(`z_a${j + 1}`, `Aisle ${j + 1}`, 2.1 + 5.3 * j, 2, 5.1 + 5.3 * j, 23.6, 3));
    for (let k = 0; k < 8; k++) {
      const y = 3.35 + 2.7 * k;
      items.push(item(`it_r${j}a${k}`, 'rack', `R${2 * j + 1}.${k + 1}`, 'Pallet rack', 1.55 + 5.3 * j, y, 90, rack));
      items.push(item(`it_r${j}b${k}`, 'rack', `R${2 * j + 2}.${k + 1}`, 'Pallet rack', 5.65 + 5.3 * j, y, 270, rack));
    }
  }
  let s = 0;
  for (const dx of [12, 24, 36, 48]) for (const ox of [-0.9, 0.9]) for (const y of [31, 32.6]) {
    s++;
    items.push(item(`it_sp${s}`, 'pallet', `S${s}`, 'Staged pallet', dx + ox, y, 0, { size: { h: 1 } }));
  }
  let kp = 0;
  for (const x of [53, 55, 57, 69, 71, 73]) for (const y of [4, 6, 8, 10, 12]) {
    kp++;
    items.push(item(`it_kp${kp}`, 'pallet', `KP${kp}`, 'Kit pallet', x, y, 0, { size: { h: 1 } }));
  }
  items.push(
    item('it_kbench', 'bench', 'KB', 'Kitting bench', 77, 16, 270, { operators: 1 }),
    item('it_kitter', 'person', 'OP1', 'Operator · Kitting', 75.6, 16, 90),
    item('it_fl1', 'forklift', 'FL1', 'Forklift', 54, 18, 0),
    item('it_fl2', 'forklift', 'FL2', 'Forklift', 54, 20.2, 0),
    item('it_ch1', 'cabinet', 'CH1', 'Battery charger', 57.5, 18, 90, { color: '#eab308' }),
    item('it_ch2', 'cabinet', 'CH2', 'Battery charger', 57.5, 20.2, 90, { color: '#eab308' }),
  );
  return {
    hall: hall(W, D, 12, [
      opening('o_dock1', 'gate', 'Dock 1', 10, D, 14, D, 4.5),
      opening('o_dock2', 'gate', 'Dock 2', 22, D, 26, D, 4.5),
      opening('o_dock3', 'gate', 'Dock 3', 34, D, 38, D, 4.5),
      opening('o_dock4', 'gate', 'Dock 4', 46, D, 50, D, 4.5),
      opening('o_kit', 'gate', 'Kit gate 6 × 4.5 m', 60, 0, 66, 0, 4.5),
      opening('o_staff', 'door', 'Staff door', W, 30, W, 31, 2.1),
      opening('o_exit', 'emergency', 'Emergency exit', 0, 33, 0, 33.9, 2.1),
    ]),
    zones, items,
    flows: [{ id: 'f_in', name: 'Inbound pallet', color: '#d97706', batchesPerDay: 14, steps: [
      { itemId: 'it_sp3', op: 'Unload', minutes: 4 },
      { itemId: 'it_r2a3', op: 'Put away', minutes: 3 },
      { itemId: 'it_kp1', op: 'Pick to kit', minutes: 12 },
      { itemId: 'it_kbench', op: 'Check kit', minutes: 6 },
    ] }],
  };
}

/** Office 40 × 20: engineering desks, meeting table, lockers. */
function office(): BuildingDoc {
  const items: Item[] = [];
  let n = 0;
  for (const y of [3.5, 7]) for (let k = 0; k < 14; k++) {
    n++;
    items.push(item(`it_d${n}`, 'desk', `D${n}`, 'Desk', 2.5 + 2.4 * k, y, 0, { operators: 1 }));
  }
  for (let k = 0; k < 5; k++) items.push(item(`it_lk${k + 1}`, 'cabinet', `L${k + 1}`, 'Lockers', 2.5 + 2.6 * k, 19.6, 180, { size: { w: 2.4, d: 0.5 }, color: '#94a3b8' }));
  items.push(
    item('it_meet', 'desk', 'MT', 'Meeting table', 37, 4, 0, { size: { w: 4, d: 1.6 } }),
    item('it_break', 'desk', 'BT', 'Break table', 30, 15, 0),
  );
  return {
    hall: hall(40, 20, 6, [
      opening('o_entry', 'door', 'Main entrance', 19.4, 20, 20.6, 20, 2.4),
      opening('o_north', 'door', 'North door', 19.5, 0, 20.5, 0, 2.1),
      opening('o_exit', 'emergency', 'Emergency exit', 40, 10, 40, 10.9, 2.1),
    ]),
    zones: [zone('z_open', 'Open office', 'room', 0.3, 0.3, 39.7, 10)],
    items, flows: [],
  };
}

export function buildCampus() {
  const W = 420, D = 260;
  const elements: SiteElement[] = [
    { id: 'e_fence', kind: 'fence', name: 'Perimeter fence', width: 0.1,
      path: [P(55, 259.5), P(0.5, 259.5), P(0.5, 0.5), P(419.5, 0.5), P(419.5, 259.5), P(65, 259.5)] },
    { id: 'e_gate', kind: 'gate', name: 'Main gate', position: P(60, 256), rotation: 0, size: { w: 10, d: 0.6, h: 1.4 } },
    road('e_entrance', 'Site entrance', [P(60, 260), P(60, 252)], 8),
    road('e_ring', 'Ring road', loop(8, 8, 412, 252), 8),
    road('e_central', 'Central road', [P(8, 130), P(412, 130)], 8),
    road('e_service', 'Service road', [P(160, 8), P(160, 252)], 8),
    road('e_park_in', 'Parking entry', [P(346, 252), P(346, 240)], 6),

    area('e_kit_apron', 'yard', 'Kit apron', 12, 46, 24, 64),
    area('e_sec_apron', 'yard', 'Section apron', 144, 44, 156, 66),
    area('e_fal_apron', 'yard', 'Line apron', 164, 40, 170, 65),
    area('e_paint_apron', 'yard', 'Paint apron', 320, 34, 350, 70),
    area('e_wh_apron', 'yard', 'Warehouse apron', 80, 134, 96, 150),
    area('e_truck_yard', 'yard', 'Truck yard', 14, 186.5, 110, 248),
    { id: 'e_dock1', kind: 'dock', name: 'Dock 1', position: P(36, 190), rotation: 0, size: { w: 3.5, d: 8, h: 1.2 } },
    { id: 'e_dock2', kind: 'dock', name: 'Dock 2', position: P(48, 190), rotation: 0, size: { w: 3.5, d: 8, h: 1.2 } },
    { id: 'e_dock3', kind: 'dock', name: 'Dock 3', position: P(60, 190), rotation: 0, size: { w: 3.5, d: 8, h: 1.2 } },
    { id: 'e_dock4', kind: 'dock', name: 'Dock 4', position: P(72, 190), rotation: 0, size: { w: 3.5, d: 8, h: 1.2 } },
    area('e_parking', 'parking', 'Staff parking', 288, 182, 404, 240),

    road('e_walk_office', 'Office path', [P(320, 171), P(320, 182)], 3, 'walkway'),
    road('e_walk_staff', 'Staff walkway', [P(320, 149), P(320, 100), P(124.6, 100), P(124.6, 81)], 2.5, 'walkway'),
    road('e_walk_fal', 'Line walkway', [P(190.6, 100), P(190.6, 76)], 2.5, 'walkway'),

    area('e_lawn_n', 'lawn', undefined, 14, 14, 406, 26),
    area('e_lawn_mid_w', 'lawn', undefined, 26, 84, 154, 124),
    area('e_lawn_mid_e', 'lawn', undefined, 166, 80, 406, 124),
    area('e_lawn_s1', 'lawn', undefined, 114, 140, 154, 244),
    area('e_lawn_s2', 'lawn', undefined, 166, 140, 286, 244),
    area('e_lawn_s3', 'lawn', undefined, 344, 140, 406, 178),
    ...treeRow('e_t_n', P(20, 20), P(400, 20), 20, 8),
    ...treeRow('e_t_mid', P(30, 116), P(150, 116), 7),
    ...treeRow('e_t_s1', P(176, 160), P(276, 160), 6, 6),
    ...treeRow('e_t_s2', P(176, 224), P(276, 224), 6, 6),
    ...treeRow('e_t_e', P(360, 150), P(400, 150), 3, 6),
  ];

  const flows: SiteFlow[] = [
    { id: 'sf_truck', name: 'Inbound trucks', mover: 'truck', color: '#475569', tripsPerDay: 14, stops: [
      { elementId: 'e_gate', label: 'Main gate' },
      { buildingId: 'b_wh', openingId: 'o_dock2', label: 'Dock 2' },
    ] },
    { id: 'sf_kits', name: 'Kits to section build', mover: 'tugger', color: '#7c3aed', tripsPerDay: 12, stops: [
      { buildingId: 'b_wh', openingId: 'o_kit', label: 'Kit gate' },
      { buildingId: 'b_sb', openingId: 'o_kit', label: 'Section build' },
    ] },
    { id: 'sf_sections', name: 'Sections to the line', mover: 'agv', color: '#0b5fff', tripsPerDay: 8, stops: [
      { buildingId: 'b_sb', openingId: 'o_east', label: 'Section build' },
      { buildingId: 'b_fal', openingId: 'o_west', label: 'Final assembly' },
    ] },
    { id: 'sf_tow', name: 'Aircraft to paint', mover: 'aircraft', color: '#0f172a', tripsPerDay: 1, stops: [
      { buildingId: 'b_fal', openingId: 'o_east', label: 'Roll-out' },
      { buildingId: 'b_paint', openingId: 'o_west', label: 'Paint hangar' },
    ] },
    { id: 'sf_staff', name: 'Shift change', mover: 'person', color: '#16a34a', tripsPerDay: 120, stops: [
      { elementId: 'e_parking', label: 'Parking' },
      { buildingId: 'b_office', openingId: 'o_entry', label: 'Office' },
      { buildingId: 'b_fal', openingId: 'o_staff', label: 'Final assembly' },
      { buildingId: 'b_sb', openingId: 'o_staff', label: 'Section build' },
    ] },
  ];

  return makeProject({
    id: 'preset-campus', name: 'Fighter assembly campus',
    site: { width: W, depth: D, elements, flows },
    location: where(58.285, 15.41, 'East Götaland'),
    buildings: [
      building('b_fal', 'Final assembly', 'assembly', P(170, 30), '#0b5fff', finalAssembly()),
      building('b_sb', 'Section build', 'assembly', P(24, 30), '#7c3aed', sectionHall()),
      building('b_paint', 'Paint hangar', 'paint', P(350, 30), '#db2777', paintHangar()),
      building('b_wh', 'Warehouse', 'warehouse', P(24, 150), '#d97706', warehouse()),
      building('b_office', 'Office', 'office', P(300, 150), '#0d9488', office()),
    ],
    day: TWO_SHIFTS,
  });
}

export const campus: Preset = {
  id: 'campus',
  name: 'Fighter assembly campus',
  tagline: 'Section build, takt line, paint',
  story: 'Sections from 24 jigs become a finished aircraft one takt at a time.',
  next: 'airfield',
  location: { lat: 58.285, lon: 15.41, name: 'East Götaland' },
  build: buildCampus,
};

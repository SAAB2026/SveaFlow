import type { Building, BuildingDoc, BuildingKind, Flow, Hall, Item, Opening, Size3, Vec2, Wall, Zone, ZoneKind } from '../core/types';
import { rect } from '../core/geometry';
import { MAX_LEVELS, levelHeight, parkingLayout, type Rect } from '../core/levels';
import { CATALOG } from '../catalog/catalog';
import { sampleWorkshop } from './sampleWorkshop';

// Ready-made, fully furnished buildings. Every layout is valid as shipped: items stay inside the hall,
// nothing overlaps, corridors keep their clear width and every asset comes from the catalog.

export interface BuildingTemplate {
  id: string;
  name: string;
  kind: BuildingKind;
  size: Size3;
  description: string;
  tags: string[];
}

export const TEMPLATES: BuildingTemplate[] = [
  {
    id: 'assembly', name: 'Aircraft assembly hall', kind: 'assembly', size: { w: 60, d: 30, h: 14 },
    description: 'Four fuselage section jigs and two wing panel jigs along a 4 m transport aisle, with platforms, kitting, quality control and AGV parking.',
    tags: ['Aerospace', 'Jigs', 'Kitting', 'AGV'],
  },
  {
    id: 'machining', name: 'Mechanical workshop', kind: 'workshop', size: { w: 22, d: 13, h: 6 },
    description: 'Measured from a real drawing: machining, welding, assembly, loading, tool store and staff rooms.',
    tags: ['Measured', 'CNC', 'Welding'],
  },
  {
    id: 'warehouse', name: 'Warehouse', kind: 'warehouse', size: { w: 36, d: 24, h: 10 },
    description: 'Pallet racking in rows with 3 m aisles, four dock gates, pallet staging, kit marshalling and forklift charging.',
    tags: ['Racking', 'Docks', 'Forklift'],
  },
  {
    id: 'paint', name: 'Paint & surface shop', kind: 'paint', size: { w: 30, d: 18, h: 9 },
    description: 'Two spray booths kept clear, a mixing room, sanding and wash, masking tables and drying racks.',
    tags: ['Booths', 'Drying', 'Finishing'],
  },
  {
    id: 'office', name: 'Office & staff', kind: 'office', size: { w: 20, d: 12, h: 4 },
    description: 'Open office, meeting room, break room, lockers and washrooms off one hallway.',
    tags: ['Desks', 'Lockers', 'Staff'],
  },
  {
    id: 'parking', name: 'Parking garage', kind: 'parking', size: { w: 60, d: 32, h: 12 },
    description: 'Two-way aisles, 2.5 × 5 m bays, ramp, stairs and EV charging.',
    tags: ['Cars', 'Ramp'],
  },
  {
    id: 'blank', name: 'Empty hall', kind: 'utility', size: { w: 30, d: 20, h: 8 },
    description: 'A clear 30 × 20 m hall with one gate, ready to furnish.',
    tags: ['Blank'],
  },
];

const ACCENT: Record<string, string> = {
  assembly: '#7c3aed', machining: '#0b5fff', warehouse: '#d97706', paint: '#db2777', office: '#0d9488', blank: '#64748b',
  parking: '#65a30d',
};

// ---------------------------------------------------------------- builders

const walls4 = (w: number, d: number, h: number): Wall[] => [
  { id: 'w_n', a: { x: 0, y: 0 }, b: { x: w, y: 0 }, thickness: 0.25, height: h },
  { id: 'w_e', a: { x: w, y: 0 }, b: { x: w, y: d }, thickness: 0.25, height: h },
  { id: 'w_s', a: { x: w, y: d }, b: { x: 0, y: d }, thickness: 0.25, height: h },
  { id: 'w_w', a: { x: 0, y: d }, b: { x: 0, y: 0 }, thickness: 0.25, height: h },
];

const hall = (w: number, d: number, h: number, openings: Opening[], inner: Wall[] = []): Hall =>
  ({ width: w, depth: d, height: h, walls: [...walls4(w, d, h), ...inner], openings });

const opening = (id: string, kind: Opening['kind'], name: string, ax: number, ay: number, bx: number, by: number, height: number): Opening =>
  ({ id, kind, name, a: { x: ax, y: ay }, b: { x: bx, y: by }, height });

const innerWall = (id: string, ax: number, ay: number, bx: number, by: number, height = 3): Wall =>
  ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 0.1, height });

const ZONE_COLOR: Record<ZoneKind, string> = {
  work: '#dbeafe', corridor: '#fef08a', keepout: '#fecaca', storage: '#e2e8f0', loading: '#fef9c3', room: '#f1f5f9', safety: '#fdba74',
};

const zone = (id: string, name: string, kind: ZoneKind, x0: number, y0: number, x1: number, y1: number, extra: Partial<Zone> = {}): Zone =>
  ({ id, name, kind, polygon: rect(x0, y0, x1, y1), color: ZONE_COLOR[kind], ...extra });

const corridor = (id: string, name: string, x0: number, y0: number, x1: number, y1: number, minClearWidth: number): Zone =>
  zone(id, name, 'corridor', x0, y0, x1, y1, { minClearWidth, hard: true });

interface PlaceOpts { size?: Partial<Size3>; elevation?: number; operators?: number; cycleMin?: number; color?: string }

/** A catalog asset placed at its footprint centre. Sizes default to the catalog's typical dimensions. */
function place(id: string, assetId: string, label: string, name: string, x: number, y: number, rotation = 0, o: PlaceOpts = {}): Item {
  const asset = CATALOG.find(a => a.id === assetId);
  if (!asset) throw new Error(`Unknown asset ${assetId}`);
  const resized = !!o.size;
  return {
    id, assetId, label, name,
    position: { x, y }, rotation, elevation: o.elevation ?? 0,
    size: { ...asset.size, ...o.size },
    color: o.color ?? asset.color,
    props: { operators: o.operators, cycleMin: o.cycleMin },
    provenance: resized ? { source: 'estimate', note: 'Sized for this layout' } : { source: 'catalog', note: 'Typical dimensions' },
  };
}

// ---------------------------------------------------------------- assembly hall 60 × 30 × 14

function assemblyDoc(): BuildingDoc {
  const W = 60, D = 30, H = 14;
  const items: Item[] = [];
  const zones: Zone[] = [corridor('z_aisle', 'Transport aisle', 0, 13, W, 17, 4)];
  let person = 0;
  const op = (x: number, y: number, rot: number, where: string) => {
    person++;
    items.push(place(`it_op${person}`, 'person', `OP${person}`, `Operator · ${where}`, x, y, rot));
  };

  // North row: four fuselage section cells, 15 m each, jigs facing the aisle.
  for (let n = 1; n <= 4; n++) {
    const X = (n - 1) * 15, c = `f${n}`;
    zones.push(zone(`z_${c}`, `Fuselage cell ${n}`, 'work', X + 0.4, 0.4, X + 14.6, 12.8));
    items.push(
      place(`it_${c}_jig`, 'jig-fuselage', `J${n}`, `Fuselage section jig ${n}`, X + 7.5, 6.0, 0, { operators: 3, cycleMin: 240 }),
      place(`it_${c}_wp1`, 'work-platform', `WP${2 * n - 1}`, 'Work platform', X + 5.95, 3.15, 180),
      place(`it_${c}_wp2`, 'work-platform', `WP${2 * n}`, 'Work platform', X + 9.05, 3.15, 180),
      place(`it_${c}_cart`, 'tool-cart', `TC${n}`, 'Tool cart', X + 12.0, 8.95, 0),
      place(`it_${c}_rack`, 'parts-rack', `PR${2 * n - 1}`, 'Parts rack', X + 1.7, 12.2, 0),
      place(`it_${c}_rack2`, 'parts-rack', `PR${2 * n}`, 'Fastener rack', X + 13.3, 12.2, 0),
    );
    op(X + 6.0, 8.95, 180, `J${n}`);
    op(X + 9.0, 8.95, 180, `J${n}`);
    op(X + 3.65, 6.0, 90, `J${n}`);
  }

  // South row: kitting supermarket, two wing panel cells, quality control and AGV parking.
  zones.push(zone('z_kit', 'Kitting supermarket', 'storage', 0.4, 17.2, 12.6, 29.6));
  [1.9, 4.1, 6.3, 8.5, 10.7].forEach((x, k) => {
    items.push(place(`it_k${k + 1}`, 'parts-rack', `K${k + 1}`, 'Kitting rack', x, 18.3, 180));
    items.push(place(`it_k${k + 6}`, 'parts-rack', `K${k + 6}`, 'Kitting rack', x, 19.0, 0));
  });
  [2.0, 4.0, 6.0].forEach((x, k) => items.push(place(`it_kc${k + 1}`, 'tool-cart', `KC${k + 1}`, 'Kit cart', x, 21.3, 0)));
  items.push(place('it_ktable', 'assembly-table', 'KT', 'Kitting table', 9.0, 23.0, 180, { operators: 1 }));
  op(9.0, 21.2, 0, 'Kitting');
  [1.6, 3.2, 4.8].forEach((x, k) => items.push(place(`it_kp${k + 1}`, 'pallet', `KP${k + 1}`, 'Inbound kit pallet', x, 25.9, 0, { size: { h: 1.0 } })));

  for (let n = 1; n <= 2; n++) {
    const X = 13 + (n - 1) * 16, c = `w${n}`;
    zones.push(zone(`z_${c}`, `Wing cell ${n}`, 'work', X + 0.4, 17.2, X + 15.6, 29.6, { color: '#ede9fe' }));
    items.push(
      place(`it_${c}_jig`, 'jig-wing', `J${4 + n}`, `Wing panel jig ${n}`, X + 8, 23.5, 180, { operators: 2, cycleMin: 300 }),
      place(`it_${c}_wp1`, 'work-platform', `WP${8 + 2 * n - 1}`, 'Work platform', X + 5.6, 25.85, 0),
      place(`it_${c}_wp2`, 'work-platform', `WP${8 + 2 * n}`, 'Work platform', X + 10.4, 25.85, 0),
      place(`it_${c}_cart`, 'tool-cart', `TC${4 + n}`, 'Tool cart', X + 13.6, 21.05, 0),
      place(`it_${c}_rack`, 'parts-rack', `PR${8 + 2 * n - 1}`, 'Parts rack', X + 2.0, 17.8, 180),
      place(`it_${c}_rack2`, 'parts-rack', `PR${8 + 2 * n}`, 'Fastener rack', X + 14.0, 17.8, 180),
    );
    op(X + 6.0, 21.05, 0, `J${4 + n}`);
    op(X + 10.0, 21.05, 0, `J${4 + n}`);
  }

  // South-east: quality control either side of the AGV lane, team area and AGV parking by the AGV gate.
  zones.push(
    corridor('z_lane', 'AGV lane', 52, 17, 56, D, 3),
    zone('z_qc', 'Quality control', 'work', 45.4, 17.2, 51.8, 24.6, { color: '#dcfce7' }),
    zone('z_meas', 'Measuring', 'work', 56.2, 17.2, 59.6, 24.6, { color: '#dcfce7' }),
    zone('z_team', 'Team area', 'room', 45.4, 24.8, 51.8, 29.6),
    zone('z_agv', 'AGV parking', 'loading', 56.2, 24.8, 59.6, 29.6),
  );
  items.push(
    place('it_qc1', 'qc-table', 'QC1', 'Inspection table', 49.5, 20.5, 180, { operators: 1 }),
    place('it_qc2', 'qc-table', 'QC2', 'Measuring table', 58.6, 20.6, 270),
    place('it_gauge', 'cabinet', 'GC', 'Gauge cabinet', 59.2, 23.5, 270),
    place('it_lead', 'desk', 'TL', 'Team leader desk', 47.0, 26.5, 0),
    place('it_lockers', 'cabinet', 'L1', 'Lockers', 49.0, 29.5, 180, { size: { w: 2.4, d: 0.5 } }),
  );
  op(51.45, 20.5, 270, 'QC');
  [25.8, 27.1, 28.4].forEach((y, k) => items.push(place(`it_agv${k + 1}`, 'agv', `AGV${k + 1}`, 'AGV', 57.9, y, 0)));

  const flows: Flow[] = [
    { id: 'f_fuselage', name: 'Fuselage section', color: '#7c3aed', batchesPerDay: 2, steps: [
      { itemId: 'it_k1', op: 'Pick kit', minutes: 15 },
      { itemId: 'it_f1_rack', op: 'Stage kit', minutes: 5 },
      { itemId: 'it_f1_jig', op: 'Join section', minutes: 240 },
      { itemId: 'it_qc1', op: 'Inspect', minutes: 45 },
    ] },
    { id: 'f_wing', name: 'Wing panel', color: '#0ea5e9', batchesPerDay: 1, steps: [
      { itemId: 'it_k4', op: 'Pick kit', minutes: 15 },
      { itemId: 'it_w1_rack', op: 'Stage kit', minutes: 5 },
      { itemId: 'it_w1_jig', op: 'Drill & rivet', minutes: 300 },
      { itemId: 'it_qc1', op: 'Inspect', minutes: 60 },
    ] },
  ];

  return {
    hall: hall(W, D, H, [
      opening('o_main', 'gate', 'Main gate 6 × 7 m', 0, 12, 0, 18, 7),
      opening('o_east', 'gate', 'Transfer gate 6 × 7 m', W, 12, W, 18, 7),
      opening('o_staff', 'door', 'Staff door', 6, D, 7, D, 2.1),
      opening('o_agv', 'gate', 'AGV gate 4 × 4 m', 52, D, 56, D, 4),
      opening('o_exit_n', 'emergency', 'Emergency exit north', 29.55, 0, 30.45, 0, 2.1),
      opening('o_exit_s', 'emergency', 'Emergency exit south', 28.55, D, 29.45, D, 2.1),
    ]),
    zones, items, flows,
  };
}

// ---------------------------------------------------------------- warehouse 36 × 24 × 10

function warehouseDoc(): BuildingDoc {
  const W = 36, D = 24, H = 10;
  const items: Item[] = [];
  const rack = { size: { w: 2.7, d: 1.1, h: 6.0 } };
  // Rows run north–south; each entry is the row's x centre and which way its pick face points.
  const rows: [string, number, number][] = [
    ['A', 1.55, 90], ['B', 5.65, 270], ['C', 6.85, 90], ['D', 10.95, 270],
    ['E', 12.15, 90], ['F', 16.25, 270], ['G', 17.45, 90], ['H', 21.55, 270],
  ];
  for (const [row, x, rot] of rows) {
    for (let k = 0; k < 5; k++) {
      items.push(place(`it_r${row.toLowerCase()}${k + 1}`, 'rack', `${row}${k + 1}`, 'Pallet rack', x, 9.35 + k * 2.7, rot, rack));
    }
  }
  // Pallets staged between the dock gates.
  const staged = { size: { h: 1.0 } };
  let s = 0;
  for (const x0 of [8.6, 16.6, 24.6]) {
    for (const dx of [0, 1.8]) {
      for (const y of [1.4, 2.8]) {
        s++;
        items.push(place(`it_sp${s}`, 'pallet', `S${s}`, 'Staged pallet', x0 + dx, y, 0, staged));
      }
    }
  }
  // Kit marshalling by the east gate.
  let kp = 0;
  for (const y of [9.9, 11.7, 13.5]) {
    for (const x of [29.1, 31.1, 33.1]) {
      kp++;
      items.push(place(`it_kp${kp}`, 'pallet', `KP${kp}`, 'Kit pallet', x, y, 0, staged));
    }
  }
  items.push(
    place('it_kbench', 'bench', 'KB', 'Kitting bench', 35.3, 15.0, 270, { operators: 1 }),
    place('it_kitter', 'person', 'OP1', 'Operator · Kitting', 33.6, 15.0, 90),
    place('it_fl1', 'forklift', 'FL1', 'Forklift', 30.0, 20.0, 0),
    place('it_fl2', 'forklift', 'FL2', 'Forklift', 30.0, 22.2, 0),
    place('it_ch1', 'cabinet', 'CH1', 'Battery charger', 34.9, 20.0, 270, { color: '#eab308' }),
    place('it_ch2', 'cabinet', 'CH2', 'Battery charger', 34.9, 22.2, 270, { color: '#eab308' }),
  );

  const zones: Zone[] = [
    zone('z_dock', 'Dock staging', 'loading', 0.3, 0.3, 35.7, 5),
    corridor('z_cross', 'Cross aisle', 0.3, 5, 35.7, 8, 3),
    zone('z_racking', 'Pallet racking', 'storage', 0.3, 8, 22.4, 21.5),
    corridor('z_a1', 'Aisle 1', 2.1, 8, 5.1, 21.5, 3),
    corridor('z_a2', 'Aisle 2', 7.4, 8, 10.4, 21.5, 3),
    corridor('z_a3', 'Aisle 3', 12.7, 8, 15.7, 21.5, 3),
    corridor('z_a4', 'Aisle 4', 18.0, 8, 21.0, 21.5, 3),
    corridor('z_main', 'Forklift aisle', 23, 8, 27, D, 3.5),
    zone('z_kits', 'Kit marshalling', 'storage', 27.5, 8.3, 35.7, 17.5, { color: '#ede9fe' }),
    zone('z_fork', 'Forklift charging', 'loading', 27.5, 18, 35.7, 23.7),
  ];

  const flows: Flow[] = [
    { id: 'f_inbound', name: 'Inbound pallet', color: '#d97706', batchesPerDay: 12, steps: [
      { itemId: 'it_sp4', op: 'Unload', minutes: 4 },
      { itemId: 'it_re3', op: 'Put away', minutes: 3 },
      { itemId: 'it_kp5', op: 'Pick to kit', minutes: 12 },
      { itemId: 'it_kbench', op: 'Check kit', minutes: 6 },
    ] },
  ];

  return {
    hall: hall(W, D, H, [
      opening('o_dock1', 'gate', 'Dock 1', 4, 0, 7, 0, 3.5),
      opening('o_dock2', 'gate', 'Dock 2', 12, 0, 15, 0, 3.5),
      opening('o_dock3', 'gate', 'Dock 3', 20, 0, 23, 0, 3.5),
      opening('o_dock4', 'gate', 'Dock 4', 28, 0, 31, 0, 3.5),
      opening('o_yard', 'gate', 'Yard gate 3 × 4 m', 23.5, D, 26.5, D, 4),
      opening('o_east', 'gate', 'Kit gate 3.5 × 4 m', W, 9, W, 12.5, 4),
      opening('o_staff', 'door', 'Staff door', 33, D, 34, D, 2.1),
      opening('o_exit', 'emergency', 'Emergency exit', 0, 22.5, 0, 23.4, 2.1),
    ]),
    zones, items, flows,
  };
}

// ---------------------------------------------------------------- paint & surface shop 30 × 18 × 9

function paintDoc(): BuildingDoc {
  const W = 30, D = 18, H = 9;
  const items: Item[] = [
    place('it_store1', 'cabinet', 'C1', 'Paint store', 14.5, 1.3, 0, { color: '#eab308' }),
    place('it_store2', 'cabinet', 'C2', 'Solvent cabinet', 15.5, 1.3, 0, { color: '#eab308' }),
    place('it_mix', 'bench', 'MX', 'Mixing bench', 15.5, 5.4, 180, { operators: 1 }),
    place('it_sand', 'bench', 'SB', 'Sanding bench', 15.5, 12.0, 90, { operators: 1 }),
    place('it_wash', 'washer', 'WS', 'Pre-treatment wash', 15.5, 16.4, 180),
    place('it_mask1', 'assembly-table', 'MT1', 'Masking table', 26.5, 12.0, 270, { operators: 1 }),
    place('it_mask2', 'assembly-table', 'MT2', 'Masking table', 26.5, 15.4, 270, { operators: 1 }),
    place('it_cart', 'tool-cart', 'PC', 'Parts cart', 23.3, 9.25, 0),
    place('it_op1', 'person', 'OP1', 'Operator · Sanding', 17.3, 12.0, 270),
    place('it_op2', 'person', 'OP2', 'Operator · Masking', 24.6, 12.0, 90),
    place('it_op3', 'person', 'OP3', 'Operator · Masking', 24.6, 15.4, 90),
  ];
  let r = 0;
  for (const x of [24.3, 27.9]) {
    for (const y of [2.4, 4.6, 6.8]) {
      r++;
      items.push(place(`it_dry${r}`, 'parts-rack', `DR${r}`, 'Drying rack', x, y, 270));
    }
  }

  const zones: Zone[] = [
    zone('z_booth1', 'Paint booth', 'keepout', 1, 1, 13, 8),
    zone('z_booth2', 'Primer booth', 'keepout', 1, 10, 13, 17),
    corridor('z_aisle', 'Centre aisle', 18, 0, 22, D, 3.5),
    zone('z_mix', 'Paint mixing', 'room', 13.5, 0.5, 17.6, 6.2),
    zone('z_prep', 'Sanding & wash', 'work', 13.5, 10, 17.6, 17.5),
    zone('z_dry', 'Drying', 'work', 22.5, 0.5, 29.5, 9, { color: '#ffedd5' }),
    zone('z_mask', 'Masking', 'work', 22.5, 9.5, 29.5, 17.5, { color: '#dcfce7' }),
  ];

  const flows: Flow[] = [
    { id: 'f_finish', name: 'Surface finish', color: '#db2777', batchesPerDay: 6, steps: [
      { itemId: 'it_sand', op: 'Sand', minutes: 30 },
      { itemId: 'it_wash', op: 'Wash', minutes: 20 },
      { itemId: 'it_mask1', op: 'Mask', minutes: 45 },
      { itemId: 'it_dry1', op: 'Cure', minutes: 120 },
    ] },
  ];

  return {
    hall: hall(W, D, H, [
      opening('o_gate', 'gate', 'Gate 4 × 4.5 m', 18, 0, 22, 0, 4.5),
      opening('o_staff', 'door', 'Staff door', W, 11.5, W, 12.5, 2.1),
      opening('o_exit', 'emergency', 'Emergency exit', 19.5, D, 20.4, D, 2.1),
    ]),
    zones, items, flows,
  };
}

// ---------------------------------------------------------------- office & staff 20 × 12 × 4

function officeDoc(): BuildingDoc {
  const W = 20, D = 12, H = 4;
  const items: Item[] = [];
  let n = 0;
  for (const y of [1.45, 4.45]) {
    for (const x of [1.9, 3.9, 5.9, 8.1, 10.1]) {
      n++;
      items.push(place(`it_desk${n}`, 'desk', `D${n}`, 'Desk', x, y, 0, { operators: 1 }));
    }
  }
  items.push(
    place('it_meet', 'desk', 'MT', 'Meeting table', 16, 2.4, 0, { size: { w: 3.2, d: 1.2 } }),
    place('it_break', 'desk', 'BT', 'Break table', 16, 5.85, 0),
    place('it_kitchen', 'cabinet', 'KU', 'Kitchen unit', 19.4, 5.85, 270, { color: '#cbd5e1' }),
    place('it_lk1', 'cabinet', 'L1', 'Lockers', 1.7, 11.55, 180, { size: { w: 2.4, d: 0.5 }, color: '#94a3b8' }),
    place('it_lk2', 'cabinet', 'L2', 'Lockers', 4.3, 11.55, 180, { size: { w: 2.4, d: 0.5 }, color: '#94a3b8' }),
    place('it_lk3', 'cabinet', 'L3', 'Lockers', 6.9, 11.55, 180, { size: { w: 2.4, d: 0.5 }, color: '#94a3b8' }),
  );

  const zones: Zone[] = [
    zone('z_open', 'Open office', 'room', 0.2, 0.2, 11.9, 7.1),
    zone('z_meet', 'Meeting room', 'room', 12.1, 0.2, 19.8, 4.4),
    zone('z_breakroom', 'Break room', 'room', 12.1, 4.6, 19.8, 7.1),
    corridor('z_hall', 'Hallway', 0.2, 7.25, W, 9.15, 1.6),
    zone('z_lobby', 'Entrance', 'room', 8.6, 9.3, 11.4, 11.8),
    zone('z_lockers', 'Locker room', 'room', 0.2, 9.3, 8.4, 11.8),
    zone('z_wash', 'Washrooms', 'room', 11.6, 9.3, 19.8, 11.8),
  ];

  return {
    hall: hall(W, D, H, [
      opening('o_entry', 'door', 'Main entrance', 9.4, D, 10.6, D, 2.4),
      opening('o_side', 'door', 'Side door', W, 7.7, W, 8.7, 2.1),
      opening('o_d_open', 'door', 'Office door', 5, 7.2, 6, 7.2, 2.1),
      opening('o_d_break', 'door', 'Break room door', 15, 7.2, 16, 7.2, 2.1),
      opening('o_d_meet', 'door', 'Meeting room door', 12, 2.2, 12, 3.2, 2.1),
      opening('o_d_lock', 'door', 'Locker room door', 4, 9.2, 5, 9.2, 2.1),
      opening('o_d_wash', 'door', 'Washroom door', 15, 9.2, 16, 9.2, 2.1),
    ], [
      innerWall('w_i1', 0, 7.2, W, 7.2),
      innerWall('w_i2', 12, 0, 12, 7.2),
      innerWall('w_i3', 12, 4.5, W, 4.5),
      innerWall('w_i4', 0, 9.2, 8.5, 9.2),
      innerWall('w_i5', 11.5, 9.2, W, 9.2),
      innerWall('w_i6', 8.5, 9.2, 8.5, D),
      innerWall('w_i7', 11.5, 9.2, 11.5, D),
    ]),
    zones, items, flows: [],
  };
}

// ---------------------------------------------------------------- parking garage 60 × 32, four decks of 3 m

/** Decks a new parking garage gets unless told otherwise. */
export const PARKING_DECKS = 4;
const DECK_HEIGHT = 3;
const CAR_COLORS = ['#e8eaed', '#1f2329', '#9aa3ad', '#5b6470', '#2b4a7a', '#a32a2a', '#3f6db3'];

function parkingDoc(): BuildingDoc {
  const W = 60, D = 32, H = 1.1;
  const h: Hall = {
    ...hall(W, D, H, [
      opening('o_in', 'gate', 'Vehicle entrance', 0, 5, 0, 11, 2.2),
      opening('o_out', 'gate', 'Vehicle exit', W, 21, W, 27, 2.2),
      opening('o_door', 'door', 'Pedestrian door', 0, 15, 0, 16.2, 2.1),
      opening('o_exit', 'emergency', 'Emergency exit', W, 15, W, 15.9, 2.1),
    ]),
    height: PARKING_DECKS * DECK_HEIGHT, levels: PARKING_DECKS, levelHeight: DECK_HEIGHT,
  };
  const lay = parkingLayout(h);
  const box = (id: string, name: string, kind: ZoneKind, r: Rect, extra: Partial<Zone> = {}) => zone(id, name, kind, r.x0, r.y0, r.x1, r.y1, extra);
  const zones: Zone[] = lay.aisles.map((a, i) => box(`z_aisle${i + 1}`, 'Driving aisle', 'corridor', a, { minClearWidth: 5.5, hard: true }));
  if (lay.ramp) zones.push(box('z_ramp', 'Ramp', 'keepout', lay.ramp));
  if (lay.stairs) zones.push(box('z_stairs', 'Stairs', 'keepout', lay.stairs));

  // The ground deck is about two thirds full; the last bay by the stairs holds the pay station.
  const items: Item[] = [];
  const bays = lay.bays.filter(b => !(b.position.y < 5 && b.position.x > W - 10));
  bays.forEach((b, i) => {
    if ((i * 7) % 10 >= 6) return;
    const n = items.length + 1;
    items.push(place(`it_car${n}`, 'car', `P${n}`, 'Car', b.position.x, b.position.y, b.rotation, { color: CAR_COLORS[(i * 5) % CAR_COLORS.length] }));
  });
  items.push(place('it_pay', 'pay-station', 'U1', 'Pay station', W - 8.6, 0.35, 0));
  [2.5, 5, 7.5, 10].forEach((x, k) => items.push(place(`it_ev${k + 1}`, 'ev-charger', `U${k + 2}`, 'EV charger', x, D - 0.25, 180)));
  return { hall: h, zones, items, flows: [] };
}

// ---------------------------------------------------------------- the rest

function machiningDoc(): BuildingDoc {
  const ws = sampleWorkshop();
  return { hall: ws.hall, zones: ws.zones, items: ws.items, flows: ws.flows, underlay: ws.underlay };
}

function blankDoc(): BuildingDoc {
  return { hall: hall(30, 20, 8, [opening('o_gate', 'gate', 'Gate 4 × 4.5 m', 13, 20, 17, 20, 4.5)]), zones: [], items: [], flows: [] };
}

const DOCS: Record<string, () => BuildingDoc> = {
  assembly: assemblyDoc, machining: machiningDoc, warehouse: warehouseDoc, paint: paintDoc, office: officeDoc, blank: blankDoc,
  parking: parkingDoc,
};

/** A template's furnished contents, freshly built (safe to mutate). */
export function templateDoc(templateId: string): BuildingDoc {
  const make = DOCS[templateId];
  if (!make) throw new Error(`Unknown building template ${templateId}`);
  return make();
}

let counter = 0;

/** A new building from a template, its local (0,0) corner at `origin` on the site. `levels` restacks a multi-deck template. */
export function buildingFromTemplate(templateId: string, origin: Vec2, opts: { levels?: number } = {}): Building {
  const t = TEMPLATES.find(x => x.id === templateId);
  if (!t) throw new Error(`Unknown building template ${templateId}`);
  counter++;
  const suffix = `${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const doc = templateDoc(t.id);
  if (opts.levels && doc.hall.levels) {
    const n = Math.max(2, Math.min(MAX_LEVELS, Math.round(opts.levels)));
    doc.hall = { ...doc.hall, levels: n, height: n * levelHeight(doc.hall) };
  }
  return {
    id: `b_${t.id}_${suffix}`, name: t.name, kind: t.kind,
    origin: { x: origin.x, y: origin.y }, rotation: 0, color: ACCENT[t.id] ?? '#0b5fff',
    doc,
  };
}

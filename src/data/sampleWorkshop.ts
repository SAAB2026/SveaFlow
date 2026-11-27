import type { Item, Project, Zone, Size3, Category } from '../core/types';
import { rect } from '../core/geometry';

// Geometry measured from the vector drawing "V-2026-02" (1:50 on A3).
// The hall outline spans 990.5 pt for 22.0 m, so 45.02 pt per metre; origin is the hall's top-left inner corner.

type Row = [label: string, name: string, assetId: string, cat: Category, x0: number, y0: number, x1: number, y1: number, h: number, rot: number, color: string];

const rows: Row[] = [
  ['M1', 'CNC mill (3-axis)', 'cnc-mill', 'machine', 0.5, 0.8, 3.1, 2.6, 2.2, 0, '#3b82f6'],
  ['M2', 'Centre lathe', 'lathe', 'machine', 3.875, 0.8, 6.675, 2.0, 1.5, 0, '#3b82f6'],
  ['M3', 'Pillar drill', 'drill', 'machine', 7.5, 0.8, 8.4, 1.7, 1.9, 0, '#2563eb'],
  ['M4', 'Band saw', 'bandsaw', 'machine', 7.375, 2.625, 8.975, 3.525, 1.6, 0, '#2563eb'],
  ['V1', 'Tool cabinet CNC', 'cabinet', 'cabinet', 0.5, 3.625, 1.3, 4.225, 1.9, 0, '#dc2626'],
  ['V2', 'Tool cabinet CNC', 'cabinet', 'cabinet', 1.4, 3.625, 2.2, 4.225, 1.9, 0, '#dc2626'],
  ['A1', 'Setup & measuring bench', 'bench', 'bench', 2.875, 3.625, 4.875, 4.425, 0.9, 0, '#d97706'],
  ['S1', 'Swarf bin', 'bin', 'storage', 5.375, 3.625, 6.375, 4.425, 0.9, 0, '#64748b'],
  ['M5', 'Welding table 1', 'welding-table', 'bench', 10.376, 0.95, 12.376, 1.95, 0.9, 0, '#f97316'],
  ['M6', 'Welding table 2', 'welding-table', 'bench', 10.376, 2.875, 12.376, 3.875, 0.9, 0, '#f97316'],
  ['MIG', 'MIG welder', 'welder', 'utility', 12.751, 1.05, 13.401, 1.85, 1.0, 0, '#ea580c'],
  ['V3', 'Welding cabinet', 'cabinet', 'cabinet', 14.126, 1.05, 14.926, 1.65, 1.9, 0, '#dc2626'],
  ['M7', 'Grinding bench', 'bench', 'bench', 13.126, 3.0, 14.926, 3.8, 0.9, 0, '#d97706'],
  ['M8', 'Press brake', 'press-brake', 'machine', 15.876, 1.0, 17.076, 2.8, 2.4, 0, '#ea580c'],
  ['H1', 'Storage rack', 'rack', 'storage', 18.876, 0.7, 21.751, 1.3, 2.4, 0, '#94a3b8'],
  ['H2', 'Storage rack', 'rack', 'storage', 18.876, 2.0, 21.751, 2.6, 2.4, 0, '#94a3b8'],
  ['H3', 'Storage rack', 'rack', 'storage', 18.876, 3.3, 21.751, 3.9, 2.4, 0, '#94a3b8'],
  ['M9', 'Screw compressor', 'compressor', 'utility', 19.001, 5.05, 20.351, 6.15, 1.4, 0, '#475569'],
  ['T1', 'Air receiver tank', 'tank', 'utility', 20.626, 5.1, 21.626, 6.1, 1.8, 0, '#64748b'],
  ['E1', 'Main switchboard', 'cabinet', 'utility', 19.001, 7.45, 21.126, 7.85, 2.0, 0, '#eab308'],
  ['O1', 'Office desk', 'desk', 'generic', 19.376, 9.05, 21.251, 9.95, 0.75, 0, '#cbd5e1'],
  ['L1', 'Lockers (6)', 'cabinet', 'cabinet', 18.876, 12.05, 21.751, 12.65, 1.9, 180, '#94a3b8'],
  ['A2', 'Heavy workbench 1', 'bench', 'bench', 0.5, 8.05, 2.9, 8.9, 0.9, 180, '#d97706'],
  ['V4', 'Tool trolley', 'trolley', 'cabinet', 3.1, 8.125, 3.9, 8.775, 1.0, 180, '#dc2626'],
  ['A3', 'Assembly table 2', 'assembly-table', 'bench', 5.125, 8.375, 7.525, 9.575, 0.9, 180, '#16a34a'],
  ['V5', 'Tool trolley', 'trolley', 'cabinet', 7.7, 8.625, 8.5, 9.275, 1.0, 180, '#dc2626'],
  ['A5', 'Quality control', 'assembly-table', 'bench', 10.126, 8.375, 12.326, 9.375, 0.9, 180, '#16a34a'],
  ['A4', 'Workbench 3', 'bench', 'bench', 0.5, 11.85, 3.1, 12.7, 0.9, 180, '#d97706'],
  ['V6', 'Tool trolley', 'trolley', 'cabinet', 3.3, 11.95, 4.15, 12.65, 1.0, 180, '#dc2626'],
  ['V7', 'Tool trolley', 'trolley', 'cabinet', 4.25, 11.95, 5.1, 12.65, 1.0, 180, '#dc2626'],
  ['M10', 'Hydraulic press 30 t', 'press', 'machine', 5.875, 11.75, 7.075, 12.65, 2.2, 180, '#15803d'],
  ['M11', 'Parts washer', 'washer', 'machine', 7.625, 11.85, 8.825, 12.65, 1.2, 180, '#0284c7'],
  ['K1', 'Chemical cabinet', 'cabinet', 'safety', 10.126, 11.85, 11.226, 12.65, 1.9, 180, '#eab308'],
  ['P1', 'EUR pallet', 'pallet', 'transport', 13.751, 8.25, 14.951, 9.05, 0.15, 0, '#fde68a'],
  ['P2', 'EUR pallet', 'pallet', 'transport', 15.376, 8.25, 16.576, 9.05, 0.15, 0, '#fde68a'],
  ['P3', 'EUR pallet', 'pallet', 'transport', 13.751, 9.375, 14.951, 10.175, 0.15, 0, '#fde68a'],
];

export function sampleItems(): Item[] {
  return rows.map(([label, name, assetId, , x0, y0, x1, y1, h, rot, color]) => {
    const w = +(x1 - x0).toFixed(3), d = +(y1 - y0).toFixed(3);
    const size: Size3 = { w, d, h };
    return {
      id: `it_${label.toLowerCase()}`, assetId, label, name,
      position: { x: +((x0 + x1) / 2).toFixed(3), y: +((y0 + y1) / 2).toFixed(3) },
      rotation: rot, elevation: 0, size, color,
      props: { operators: assetId.includes('bench') || assetId.includes('table') ? 1 : undefined },
      provenance: { source: 'drawing', file: 'Example of workshop layout.pdf', note: 'Footprint measured from drawing; height estimated' },
    };
  });
}

// One genuine CAD asset placed in the sample: dimensions come from the STEP bounding box, not the drawing.
export const cadSampleItem = (): Item => ({
  id: 'it_a6', assetId: 'cad-assembly-workbench', label: 'A6', name: 'Assembly workbench (CAD)',
  position: { x: 11.4, y: 10.7 }, rotation: 180, elevation: 0,
  size: { w: 1.829, d: 1.03, h: 1.104 },
  props: { operators: 1 },
  provenance: { source: 'cad', file: 'ASSEMBLY WORKBENCH-.STEP', note: 'Bounding box measured from STEP geometry' },
});

export const sampleZones = (): Zone[] => [
  { id: 'z_cut', name: 'Zone 1 · Machining', kind: 'work', polygon: rect(0.1, 0.1, 9.6, 5.1), color: '#dbeafe' },
  { id: 'z_weld', name: 'Zone 2 · Welding & sheet metal', kind: 'work', polygon: rect(10.0, 0.1, 17.25, 5.1), color: '#ffedd5' },
  { id: 'z_curtain', name: 'Welding curtain', kind: 'safety', polygon: rect(10.051, 0.65, 15.426, 4.775), color: '#fdba74' },
  { id: 'z_corridor', name: 'Main corridor', kind: 'corridor', polygon: rect(0, 5.25, 17.5, 7.15), color: '#fef08a', minClearWidth: 1.9, hard: true },
  { id: 'z_asm', name: 'Zone 4 · Assembly & service', kind: 'work', polygon: rect(0.1, 7.25, 13.0, 12.9), color: '#dcfce7' },
  { id: 'z_load', name: 'Zone 5 · Loading', kind: 'loading', polygon: rect(13.376, 7.25, 17.25, 12.9), color: '#fef9c3' },
  { id: 'z_store', name: 'Tool store', kind: 'room', polygon: rect(17.6, 0.1, 21.9, 4.2), color: '#f1f5f9' },
  { id: 'z_tech', name: 'Compressed air', kind: 'room', polygon: rect(17.6, 4.3, 21.9, 8.2), color: '#f1f5f9' },
  { id: 'z_office', name: 'Office & staff', kind: 'room', polygon: rect(17.6, 8.3, 21.9, 12.9), color: '#f1f5f9' },
];

export function sampleWorkshop(): Project {
  const H = 6;
  const wall = (id: string, ax: number, ay: number, bx: number, by: number, t = 0.2, h = H) => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: t, height: h });
  return {
    schema: 'sveaflow/1', id: 'sample-v2026-02', name: 'Mechanical workshop V-2026-02',
    hall: {
      width: 22, depth: 13, height: H,
      walls: [
        wall('w_n', 0, 0, 22, 0), wall('w_e', 22, 0, 22, 13), wall('w_s', 22, 13, 0, 13), wall('w_w', 0, 13, 0, 0),
        wall('w_i', 17.5, 0, 17.5, 13, 0.12, 3), wall('w_i2', 17.5, 4.25, 22, 4.25, 0.1, 3), wall('w_i3', 17.5, 8.25, 22, 8.25, 0.1, 3),
      ],
      openings: [
        { id: 'o_gate', kind: 'gate', name: 'Folding gate 3.0 × 3.5 m', a: { x: 13.876, y: 13 }, b: { x: 16.876, y: 13 }, height: 3.5 },
        { id: 'o_exit', kind: 'emergency', name: 'Emergency exit', a: { x: 0, y: 5.75 }, b: { x: 0, y: 6.65 }, height: 2.1 },
        { id: 'o_d1', kind: 'door', name: 'Tool store door', a: { x: 17.5, y: 1.75 }, b: { x: 17.5, y: 2.65 }, height: 2.1 },
        { id: 'o_d2', kind: 'door', name: 'Compressor room door', a: { x: 17.5, y: 5.75 }, b: { x: 17.5, y: 6.65 }, height: 2.1 },
        { id: 'o_d3', kind: 'door', name: 'Office door', a: { x: 17.5, y: 10.0 }, b: { x: 17.5, y: 10.9 }, height: 2.1 },
      ],
    },
    underlay: { name: 'Example of workshop layout.pdf', url: '/samples/workshop-plan.png', origin: { x: -2.2209, y: -3.0031 }, widthM: 26.4434, heightM: 18.6994, opacity: 0.0 },
    zones: sampleZones(),
    items: [...sampleItems(), cadSampleItem()],
    flows: [
      { id: 'f_part', name: 'Machined bracket', color: '#2563eb', batchesPerDay: 8, steps: [
        { itemId: 'it_p1', op: 'Receive stock', minutes: 5 },
        { itemId: 'it_m4', op: 'Saw to length', minutes: 6 },
        { itemId: 'it_m1', op: 'CNC mill', minutes: 22 },
        { itemId: 'it_m3', op: 'Drill', minutes: 4 },
        { itemId: 'it_m11', op: 'Wash', minutes: 8 },
        { itemId: 'it_a5', op: 'Inspect', minutes: 10 },
        { itemId: 'it_p2', op: 'Ship', minutes: 3 },
      ] },
      { id: 'f_frame', name: 'Welded frame', color: '#ea580c', batchesPerDay: 4, steps: [
        { itemId: 'it_p3', op: 'Receive tube', minutes: 5 },
        { itemId: 'it_m8', op: 'Bend', minutes: 12 },
        { itemId: 'it_m5', op: 'Tack weld', minutes: 25 },
        { itemId: 'it_m7', op: 'Grind', minutes: 10 },
        { itemId: 'it_a3', op: 'Assemble', minutes: 30 },
        { itemId: 'it_a5', op: 'Inspect', minutes: 10 },
        { itemId: 'it_p2', op: 'Ship', minutes: 3 },
      ] },
    ],
    library: [], comments: [], proposals: [],
    site: { width: 60, depth: 40, elements: [], flows: [] },
    buildings: [],
    activeBuildingId: 'b_workshop',
  };
}

/** The drawing's workshop as a single-building project (its own building entry included). */
export function sampleWorkshopProject(): Project {
  const p = sampleWorkshop();
  return {
    ...p,
    buildings: [{ id: 'b_workshop', name: 'Mechanical workshop', kind: 'workshop', origin: { x: 19, y: 13 }, rotation: 0, color: '#0b5fff',
      doc: { hall: p.hall, zones: p.zones, items: p.items, flows: p.flows, underlay: p.underlay } }],
  };
}

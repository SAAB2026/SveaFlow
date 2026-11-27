import type { Building, Hall, Project, Wall } from '../core/types';
import { rect } from '../core/geometry';
import { sampleWorkshop } from './sampleWorkshop';

// A compound around the drawing's workshop: the measured workshop plus neighbouring buildings,
// roads, a gate, parking and site-level flows of vehicles and people.

const walls4 = (w: number, d: number, h: number): Wall[] => [
  { id: 'w_n', a: { x: 0, y: 0 }, b: { x: w, y: 0 }, thickness: 0.25, height: h },
  { id: 'w_e', a: { x: w, y: 0 }, b: { x: w, y: d }, thickness: 0.25, height: h },
  { id: 'w_s', a: { x: w, y: d }, b: { x: 0, y: d }, thickness: 0.25, height: h },
  { id: 'w_w', a: { x: 0, y: d }, b: { x: 0, y: 0 }, thickness: 0.25, height: h },
];

const hall = (w: number, d: number, h: number, openings: Hall['openings']): Hall => ({ width: w, depth: d, height: h, walls: walls4(w, d, h), openings });

export function sampleSite(): Project {
  const ws = sampleWorkshop();
  const workshop: Building = {
    id: 'b_workshop', name: 'Mechanical workshop', kind: 'workshop', origin: { x: 24, y: 40 }, rotation: 0, color: '#0b5fff',
    doc: { hall: ws.hall, zones: ws.zones, items: ws.items, flows: ws.flows, underlay: ws.underlay },
  };
  const assembly: Building = {
    id: 'b_assembly', name: 'Assembly hall', kind: 'assembly', origin: { x: 60, y: 30 }, rotation: 0, color: '#7c3aed',
    doc: {
      hall: hall(48, 26, 12, [
        { id: 'o_main', kind: 'gate', name: 'Main gate 6 × 6 m', a: { x: 0, y: 10 }, b: { x: 0, y: 16 }, height: 6 },
        { id: 'o_east', kind: 'gate', name: 'East gate 5 × 5 m', a: { x: 48, y: 11 }, b: { x: 48, y: 16 }, height: 5 },
        { id: 'o_door', kind: 'door', name: 'Staff door', a: { x: 20, y: 26 }, b: { x: 21, y: 26 }, height: 2.1 },
      ]),
      zones: [{ id: 'z_aisle', name: 'Transport aisle', kind: 'corridor', polygon: rect(0, 11, 48, 15), color: '#fef08a', minClearWidth: 3.5, hard: true }],
      items: [], flows: [],
    },
  };
  const warehouse: Building = {
    id: 'b_warehouse', name: 'Warehouse', kind: 'warehouse', origin: { x: 24, y: 8 }, rotation: 0, color: '#d97706',
    doc: {
      hall: hall(30, 20, 9, [
        { id: 'o_dock1', kind: 'gate', name: 'Dock 1', a: { x: 6, y: 0 }, b: { x: 9.5, y: 0 }, height: 4.5 },
        { id: 'o_dock2', kind: 'gate', name: 'Dock 2', a: { x: 12, y: 0 }, b: { x: 15.5, y: 0 }, height: 4.5 },
        { id: 'o_south', kind: 'gate', name: 'Yard gate', a: { x: 13, y: 20 }, b: { x: 17, y: 20 }, height: 4.5 },
      ]),
      zones: [], items: [], flows: [],
    },
  };
  const { underlay: _u, ...rest } = ws;
  return {
    ...rest,
    id: 'site-linkoping', name: 'Production site',
    underlay: ws.underlay,
    site: {
      width: 130, depth: 90,
      elements: [
        { id: 'e_road_main', kind: 'road', name: 'Ring road', path: [{ x: 4, y: 4 }, { x: 126, y: 4 }, { x: 126, y: 86 }, { x: 4, y: 86 }, { x: 4, y: 4 }], width: 7 },
        { id: 'e_road_mid', kind: 'road', path: [{ x: 4, y: 33 }, { x: 126, y: 33 }], width: 6 },
        { id: 'e_gate', kind: 'gate', name: 'Main gate', position: { x: 4, y: 60 }, rotation: 90 },
        { id: 'e_parking', kind: 'parking', name: 'Staff parking', polygon: rect(8, 62, 22, 82) },
        { id: 'e_walk', kind: 'walkway', path: [{ x: 22, y: 70 }, { x: 40, y: 70 }, { x: 40, y: 53 }], width: 2 },
      ],
      flows: [
        { id: 'sf_truck', name: 'Inbound trucks', mover: 'truck', color: '#475569', tripsPerDay: 12,
          stops: [{ elementId: 'e_gate', label: 'Gate' }, { buildingId: 'b_warehouse', openingId: 'o_dock1', label: 'Dock 1' }] },
        { id: 'sf_fork', name: 'Stock to workshop', mover: 'forklift', color: '#f59e0b', tripsPerDay: 20,
          stops: [{ buildingId: 'b_warehouse', openingId: 'o_south', label: 'Warehouse' }, { buildingId: 'b_workshop', openingId: 'o_gate', label: 'Workshop' }] },
        { id: 'sf_agv', name: 'Parts to assembly', mover: 'agv', color: '#0b5fff', tripsPerDay: 16,
          stops: [{ buildingId: 'b_workshop', openingId: 'o_gate', label: 'Workshop' }, { buildingId: 'b_assembly', openingId: 'o_main', label: 'Assembly' }] },
        { id: 'sf_staff', name: 'Shift change', mover: 'person', color: '#16a34a', tripsPerDay: 60,
          stops: [{ elementId: 'e_parking', label: 'Parking' }, { buildingId: 'b_workshop', openingId: 'o_exit', label: 'Workshop' }] },
      ],
    },
    buildings: [workshop, warehouse, assembly],
    activeBuildingId: 'b_workshop',
  };
}

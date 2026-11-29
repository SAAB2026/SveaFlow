import type { Building, Project, SiteElement, SiteFlow, Vec2 } from '../core/types';
import { rect } from '../core/geometry';
import { sampleWorkshop } from './sampleWorkshop';
import { buildingFromTemplate } from './templates';
import { freshId } from './ids';

// An aerostructures compound around the measured workshop. A ring road circles the site, an inner road
// splits it into a production half (warehouse, assembly hall) and a support half (offices, workshop, paint).
// Every vehicle stop sits on a road, yard or apron; people use walkways and cross the inner road once.

const tree = (id: string, x: number, y: number, h = 7): SiteElement =>
  ({ id, kind: 'tree', position: { x, y }, size: { w: 4, d: 4, h } });

const row = (prefix: string, from: Vec2, to: Vec2, n: number, h?: number): SiteElement[] =>
  Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 0.5 : i / (n - 1);
    return tree(`${prefix}${i + 1}`, +(from.x + (to.x - from.x) * t).toFixed(2), +(from.y + (to.y - from.y) * t).toFixed(2), h);
  });

export function sampleSite(): Project {
  const ws = sampleWorkshop();

  const workshop: Building = {
    id: 'b_workshop', name: 'Mechanical workshop', kind: 'workshop', origin: { x: 64, y: 64 }, rotation: 0, color: '#0b5fff',
    doc: { hall: ws.hall, zones: ws.zones, items: ws.items, flows: ws.flows, underlay: ws.underlay },
  };
  const assembly: Building = { ...buildingFromTemplate('assembly', { x: 66, y: 16 }), id: 'b_assembly' };
  const warehouse: Building = { ...buildingFromTemplate('warehouse', { x: 12, y: 27 }), id: 'b_warehouse' };
  const paint: Building = { ...buildingFromTemplate('paint', { x: 118, y: 66 }), id: 'b_paint' };
  const office: Building = { ...buildingFromTemplate('office', { x: 18, y: 62 }), id: 'b_office', name: 'Office & staff' };

  const elements: SiteElement[] = [
    // Boundary, gate and roads.
    { id: 'e_fence', kind: 'fence', name: 'Perimeter fence', width: 0.1,
      path: [{ x: 26, y: 134.5 }, { x: 0.5, y: 134.5 }, { x: 0.5, y: 0.5 }, { x: 159.5, y: 0.5 }, { x: 159.5, y: 134.5 }, { x: 34, y: 134.5 }] },
    { id: 'e_gate', kind: 'gate', name: 'Main gate', position: { x: 30, y: 129 }, rotation: 0, size: { w: 8, d: 0.6, h: 1.4 } },
    { id: 'e_gatehouse', kind: 'container', name: 'Gatehouse', position: { x: 37, y: 129 }, rotation: 0, size: { w: 4, d: 3, h: 3 } },
    { id: 'e_entrance', kind: 'road', name: 'Site entrance', path: [{ x: 30, y: 135 }, { x: 30, y: 96 }], width: 7 },
    { id: 'e_ring', kind: 'road', name: 'Ring road', width: 7,
      path: [{ x: 6, y: 6 }, { x: 154, y: 6 }, { x: 154, y: 96 }, { x: 6, y: 96 }, { x: 6, y: 6 }] },
    { id: 'e_plot_stub', kind: 'road', name: 'Plot access', path: [{ x: 72, y: 96 }, { x: 72, y: 104 }], width: 6 },
    { id: 'e_inner', kind: 'road', name: 'Inner road', path: [{ x: 6, y: 57 }, { x: 154, y: 57 }], width: 6 },
    { id: 'e_service', kind: 'road', name: 'Service road', path: [{ x: 100, y: 57 }, { x: 100, y: 96 }], width: 6 },
    { id: 'e_transfer', kind: 'road', name: 'Transfer lane', path: [{ x: 126, y: 31 }, { x: 140, y: 31 }, { x: 140, y: 57 }], width: 5 },
    { id: 'e_park_in', kind: 'road', name: 'Parking entry', path: [{ x: 30, y: 96 }, { x: 30, y: 89 }], width: 6 },

    // Yards and aprons in front of every vehicle door.
    { id: 'e_truck_yard', kind: 'yard', name: 'Truck yard', polygon: rect(9, 9, 50, 27) },
    { id: 'e_kit_apron', kind: 'yard', name: 'Kit apron', polygon: rect(48, 27, 66, 46) },
    { id: 'e_asm_apron', kind: 'yard', name: 'Assembly apron', polygon: rect(104, 46, 126, 54) },
    { id: 'e_ws_yard', kind: 'yard', name: 'Workshop yard', polygon: rect(64, 77, 97.5, 93) },
    { id: 'e_paint_apron', kind: 'yard', name: 'Paint apron', polygon: rect(132, 59.5, 146, 66) },
    { id: 'e_jig_yard', kind: 'yard', name: 'Jig yard', polygon: rect(129, 10, 150, 27) },
    { id: 'e_dock1', kind: 'dock', name: 'Dock 1', position: { x: 17.5, y: 23 }, rotation: 0, size: { w: 3.5, d: 8, h: 1.2 } },
    { id: 'e_dock2', kind: 'dock', name: 'Dock 2', position: { x: 25.5, y: 23 }, rotation: 0, size: { w: 3.5, d: 8, h: 1.2 } },
    { id: 'e_dock3', kind: 'dock', name: 'Dock 3', position: { x: 33.5, y: 23 }, rotation: 0, size: { w: 3.5, d: 8, h: 1.2 } },
    { id: 'e_dock4', kind: 'dock', name: 'Dock 4', position: { x: 41.5, y: 23 }, rotation: 0, size: { w: 3.5, d: 8, h: 1.2 } },
    { id: 'e_parking', kind: 'parking', name: 'Staff parking', polygon: rect(12, 79, 50, 90) },

    // Containers.
    { id: 'e_jig_c1', kind: 'container', name: 'Jig spares', position: { x: 136, y: 14 }, rotation: 0, size: { w: 12.19, d: 2.44, h: 2.59 } },
    { id: 'e_jig_c2', kind: 'container', name: 'Jig spares', position: { x: 136, y: 18 }, rotation: 0, size: { w: 12.19, d: 2.44, h: 2.59 } },
    { id: 'e_jig_c3', kind: 'container', name: 'Tooling store', position: { x: 145, y: 16 }, rotation: 90, size: { w: 6.06, d: 2.44, h: 2.59 } },
    { id: 'e_skip', kind: 'container', name: 'Swarf skip', position: { x: 92, y: 89 }, rotation: 0, size: { w: 4, d: 2, h: 1.5 } },
    { id: 'e_gas', kind: 'container', name: 'Gas cage', position: { x: 68, y: 89.5 }, rotation: 0, size: { w: 3, d: 2, h: 2.2 } },

    // Walkways: parking to the office, office to the workshop, and the staff walkway that crosses the inner road.
    { id: 'e_walk_park', kind: 'walkway', name: 'Office path', path: [{ x: 28, y: 79 }, { x: 28, y: 74 }], width: 2.5 },
    { id: 'e_walk_ws', kind: 'walkway', name: 'Workshop path', path: [{ x: 38, y: 70.2 }, { x: 64, y: 70.2 }], width: 2 },
    { id: 'e_walk_link', kind: 'walkway', name: 'Office forecourt', path: [{ x: 28, y: 76.25 }, { x: 41, y: 76.25 }, { x: 41, y: 70.2 }], width: 2 },
    { id: 'e_walk_staff', kind: 'walkway', name: 'Staff walkway', path: [{ x: 60, y: 70.2 }, { x: 60, y: 51 }, { x: 72.5, y: 51 }, { x: 72.5, y: 46 }], width: 2 },

    // Expansion plot: open lawn south of the ring road, reached by a short access road.
    { id: 'e_lawn_plot', kind: 'lawn', name: 'Expansion plot', polygon: rect(42, 101, 110, 132) },

    // Lawns.
    { id: 'e_lawn_front_w', kind: 'lawn', name: 'Front lawn', polygon: rect(1.5, 100.5, 25.5, 133.5) },
    { id: 'e_lawn_front_e', kind: 'lawn', name: 'Front lawn', polygon: rect(112, 100.5, 158.5, 133.5) },
    { id: 'e_lawn_north', kind: 'lawn', polygon: rect(50.5, 10, 128, 15.5) },
    { id: 'e_lawn_kit', kind: 'lawn', polygon: rect(48.5, 46.5, 65.5, 53.5) },
    { id: 'e_lawn_asm', kind: 'lawn', polygon: rect(66, 46.5, 103.5, 53.5) },
    { id: 'e_lawn_office_w', kind: 'lawn', polygon: rect(10, 61, 17.5, 78) },
    { id: 'e_lawn_office_n', kind: 'lawn', polygon: rect(38.5, 60.5, 58.5, 69) },
    { id: 'e_lawn_office_s', kind: 'lawn', polygon: rect(39, 71.5, 63.5, 78) },
    { id: 'e_lawn_park_e', kind: 'lawn', polygon: rect(50.5, 78.5, 63.5, 92) },
    { id: 'e_lawn_se', kind: 'lawn', polygon: rect(103.5, 61, 117.5, 92) },
    { id: 'e_lawn_paint_s', kind: 'lawn', polygon: rect(118, 84.5, 150, 92) },
    { id: 'e_lawn_east', kind: 'lawn', polygon: rect(143, 34, 150, 53.5) },
    { id: 'e_lawn_ws_n', kind: 'lawn', polygon: rect(73.5, 60.5, 96.5, 63.5) },

    // Trees.
    ...row('e_t_front_w', { x: 4, y: 132 }, { x: 22, y: 132 }, 4),
    ...row('e_t_front_e', { x: 45, y: 132 }, { x: 155, y: 132 }, 12),
    ...row('e_t_north', { x: 54, y: 12.75 }, { x: 124, y: 12.75 }, 8, 8),
    ...row('e_t_office', { x: 13.75, y: 64 }, { x: 13.75, y: 75 }, 3, 6),
    ...row('e_t_park', { x: 54, y: 82 }, { x: 60, y: 89 }, 2, 6),
    ...row('e_t_se', { x: 110.5, y: 65 }, { x: 110.5, y: 88 }, 5, 8),
    ...row('e_t_paint', { x: 122, y: 88.25 }, { x: 146, y: 88.25 }, 5, 6),
    ...row('e_t_east', { x: 146.5, y: 37 }, { x: 146.5, y: 50 }, 3, 7),
    tree('e_t_lawn1', 44, 64.5, 6), tree('e_t_lawn2', 52, 64.5, 6), tree('e_t_lawn3', 54, 48.5, 6),
  ];

  const flows: SiteFlow[] = [
    { id: 'sf_truck', name: 'Inbound trucks', mover: 'truck', color: '#475569', tripsPerDay: 12, stops: [
      { elementId: 'e_gate', label: 'Main gate' },
      { buildingId: 'b_warehouse', openingId: 'o_dock2', label: 'Dock 2' },
    ] },
    { id: 'sf_fork', name: 'Stock to workshop', mover: 'forklift', color: '#f59e0b', tripsPerDay: 20, stops: [
      { buildingId: 'b_warehouse', openingId: 'o_yard', label: 'Warehouse' },
      { buildingId: 'b_workshop', openingId: 'o_gate', label: 'Workshop' },
    ] },
    { id: 'sf_agv', name: 'Parts to assembly', mover: 'agv', color: '#0b5fff', tripsPerDay: 16, stops: [
      { buildingId: 'b_workshop', openingId: 'o_gate', label: 'Workshop' },
      { buildingId: 'b_assembly', openingId: 'o_agv', label: 'Assembly' },
    ] },
    { id: 'sf_tugger', name: 'Kits to assembly', mover: 'tugger', color: '#7c3aed', tripsPerDay: 10, stops: [
      { buildingId: 'b_warehouse', openingId: 'o_east', label: 'Kit gate' },
      { buildingId: 'b_assembly', openingId: 'o_main', label: 'Assembly' },
    ] },
    { id: 'sf_paint', name: 'Sections to paint', mover: 'agv', color: '#db2777', tripsPerDay: 6, stops: [
      { buildingId: 'b_assembly', openingId: 'o_east', label: 'Assembly' },
      { buildingId: 'b_paint', openingId: 'o_gate', label: 'Paint shop' },
    ] },
    { id: 'sf_staff', name: 'Shift change', mover: 'person', color: '#16a34a', tripsPerDay: 60, stops: [
      { elementId: 'e_parking', label: 'Parking' },
      { buildingId: 'b_office', openingId: 'o_entry', label: 'Office' },
      { buildingId: 'b_workshop', openingId: 'o_exit', label: 'Workshop' },
      { buildingId: 'b_assembly', openingId: 'o_staff', label: 'Assembly' },
    ] },
  ];

  const { underlay: _u, ...rest } = ws;
  return {
    ...rest,
    id: freshId('site-aerostructures'), name: 'Aerostructures plant',
    underlay: ws.underlay,
    site: { width: 160, depth: 139, elements, flows, location: { lat: 58.3150, lon: 15.5000, name: 'Linköping', northDeg: 0 } },
    buildings: [workshop, assembly, warehouse, paint, office],
    activeBuildingId: 'b_workshop',
  };
}

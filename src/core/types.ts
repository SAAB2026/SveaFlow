// SveaFlow spatial model. One source of truth for every view.
// Units: metres. Plan coords: x to the right (east), y downward (south) as seen from above.
// 3D mapping: world X = plan x, world Z = plan y, world Y = up.
// rotation: degrees, counter-clockwise as seen from above (Three.js rotation.y = rad(rotation)).
// An item's position is the centre of its footprint on the floor.
// Local axes: w along local x, d along local y. The item's front is local +y.

export type Id = string;
export interface Vec2 { x: number; y: number }
export interface Size3 { w: number; d: number; h: number }

export type DimSource = 'drawing' | 'cad' | 'catalog' | 'user' | 'estimate';
export interface Provenance {
  source: DimSource;
  file?: string;
  note?: string;
}

export interface Clearance { front: number; back: number; left: number; right: number }

export type Category =
  | 'machine' | 'bench' | 'jig' | 'robot' | 'storage' | 'cabinet'
  | 'transport' | 'utility' | 'safety' | 'generic';

export type ModelRef =
  | { kind: 'procedural'; shape: string }
  | { kind: 'glb'; url: string };

export interface AssetDef {
  id: Id;
  name: string;
  category: Category;
  size: Size3;
  resizable: boolean;
  color: string;
  model: ModelRef;
  clearance: Clearance;
  provenance: Provenance;
}

export interface Item {
  id: Id;
  assetId: Id;
  label: string;          // short tag, e.g. "M1"
  name: string;           // e.g. "CNC mill"
  position: Vec2;
  rotation: number;       // degrees CCW from above
  elevation: number;      // metres above floor
  size: Size3;
  color?: string;
  locked?: boolean;
  groupId?: Id;
  props: { operators?: number; cycleMin?: number; notes?: string };
  provenance: Provenance;
}

export type ZoneKind = 'work' | 'corridor' | 'keepout' | 'storage' | 'loading' | 'room' | 'safety';
export interface Zone {
  id: Id;
  name: string;
  kind: ZoneKind;
  polygon: Vec2[];
  color: string;
  minClearWidth?: number; // corridors: required free width in metres
  hard?: boolean;         // planner may never place equipment inside
}

export interface Wall { id: Id; a: Vec2; b: Vec2; thickness: number; height: number }
export interface Opening {
  id: Id;
  kind: 'door' | 'gate' | 'emergency';
  name: string;
  a: Vec2; // opening span endpoints on a wall line
  b: Vec2;
  height: number;
}

export interface Hall {
  width: number;   // x extent
  depth: number;   // y extent
  height: number;
  walls: Wall[];
  openings: Opening[];
}

export interface Underlay {
  name: string;
  url: string;          // data URL or served path of a rendered image
  origin: Vec2;         // plan position of the image's top-left corner
  widthM: number;       // image width in metres after calibration
  heightM: number;
  opacity: number;
}

export interface FlowStep { itemId: Id; op: string; minutes: number }
export interface Flow { id: Id; name: string; color: string; batchesPerDay: number; steps: FlowStep[] }

export interface Comment { id: Id; position: Vec2; z: number; text: string; createdAt: number }

export interface Proposal {
  id: Id;
  name: string;
  createdAt: number;
  author: 'user' | 'assistant';
  note?: string;
  snapshot: DocCore;
}

export interface DocCore {
  hall: Hall;
  zones: Zone[];
  items: Item[];
  flows: Flow[];
}

export interface Project extends DocCore {
  schema: 'sveaflow/1';
  id: Id;
  name: string;
  underlay?: Underlay;
  library: AssetDef[];   // imported assets (CAD etc.); catalog defaults live in code
  comments: Comment[];
  proposals: Proposal[];
}

export type ViewMode = 'plan' | 'orbit' | 'walk';
export type Tool = 'select' | 'measure' | 'area' | 'comment' | 'route';

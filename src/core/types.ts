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
  | 'transport' | 'utility' | 'safety' | 'generic' | 'product';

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
  /** Decks stacked inside the building (1 when absent). Deck k's floor is at k × levelHeight. */
  levels?: number;
  /** Metres from one deck floor to the next (height / levels when absent). */
  levelHeight?: number;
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
export interface Flow { id: Id; name: string; color: string; batchesPerDay: number; steps: FlowStep[]; mover?: Mover }

export interface Comment { id: Id; position: Vec2; z: number; text: string; createdAt: number }

export interface Proposal {
  id: Id;
  name: string;
  createdAt: number;
  author: 'user' | 'assistant';
  note?: string;
  snapshot: DocCore;
  /** Building the snapshot belongs to (building-level versions). */
  buildingId?: Id;
  /** Whole-site snapshot (all buildings with live docs, site elements and flows) for site-level versions. */
  siteSnapshot?: { site: Site; buildings: Building[]; activeBuildingId: Id };
}

export interface DocCore {
  hall: Hall;
  zones: Zone[];
  items: Item[];
  flows: Flow[];
}

// ---- Site level: a compound holding several buildings ----
// Site coords: metres, x east, y south, same orientation as plan coords.
// A building's local plan coords map to site coords by its origin and rotation (degrees CCW, multiples of 90).

export type BuildingKind = 'workshop' | 'assembly' | 'warehouse' | 'office' | 'paint' | 'utility' | 'hangar' | 'composite' | 'parking';

export interface BuildingDoc extends DocCore { underlay?: Underlay }

export interface Building {
  id: Id;
  name: string;
  kind: BuildingKind;
  origin: Vec2;      // site position of the building's local (0,0) corner
  rotation: number;  // degrees CCW, 0 | 90 | 180 | 270
  color: string;     // facade accent
  doc: BuildingDoc;  // stale for the active building: its live copy is the project's top-level DocCore
}

export type SiteElementKind = 'road' | 'walkway' | 'parking' | 'gate' | 'dock' | 'fence' | 'tree' | 'lawn' | 'yard' | 'container'
  | 'runway' | 'taxiway' | 'apron' | 'compass' | 'pen';
export interface SiteElement {
  id: Id;
  kind: SiteElementKind;
  name?: string;
  polygon?: Vec2[];   // areas: parking, lawn, yard
  path?: Vec2[];      // lines: road, walkway, fence (centreline)
  width?: number;     // lines: metres
  position?: Vec2;    // points: gate, dock, tree, container
  rotation?: number;
  size?: Size3;
}

export type Mover = 'truck' | 'forklift' | 'agv' | 'tugger' | 'person' | 'aircraft';

/** A stop on a site-level route: a building opening (door/gate), a site element (gate, dock, parking), or a free point. */
export interface SiteStop { buildingId?: Id; openingId?: Id; elementId?: Id; point?: Vec2; label?: string }

export interface SiteFlow {
  id: Id;
  name: string;
  mover: Mover;
  color: string;
  tripsPerDay: number;
  stops: SiteStop[];
}

/** Climate summary cached with the project so a shared layout opens offline with the same values. */
export interface ClimateSummary {
  source: string;          // e.g. "Open-Meteo archive 2021-2025"
  fetched: string;         // ISO date
  tempMeanC: number;
  heatingDegreeDays: number;
  snowDays: number;
  stormDays: number;
  radiationKWhM2: number;  // annual global horizontal
  windRose: number[][];    // 16 sectors (from N clockwise) x 4 speed classes, fractions of hours
  coldWindRose?: number[]; // 16 sectors, share of cold (<5 C) hours with wind >= 5 m/s
  future?: { source: string; tempMeanC: number; snowDays: number; heatingDegreeDays: number };
}

export interface SiteLocation {
  lat: number;
  lon: number;
  name: string;
  northDeg: number;        // rotation of site +y (south) relative to true south; 0 = site axes aligned with compass
  elevationM?: number;
  timeZone?: string;
  climate?: ClimateSummary;
}

/**
 * Something standing on open ground: a parked aircraft, a car in a lot, a truck at a dock, a container in a yard.
 * Same footprint conventions as an Item, in site coordinates.
 */
export interface SiteObject {
  id: Id;
  assetId: Id;      // catalogue asset it shows
  position: Vec2;   // centre of the footprint
  rotation: number; // degrees CCW from above
  size: Size3;
  label?: string;   // short tag, e.g. "AC3"
  color?: string;
}

export interface Site {
  width: number;   // compound extent x
  depth: number;   // compound extent y
  elements: SiteElement[];
  flows: SiteFlow[];
  location?: SiteLocation;
  /** Things standing outdoors (absent in older files). */
  objects?: SiteObject[];
}

/** Working day used by the day simulation, minutes from midnight. */
export interface WorkDay { start: number; end: number; breaks: { start: number; end: number }[] }

export interface Project extends DocCore {
  schema: 'sveaflow/1';
  id: Id;
  name: string;
  underlay?: Underlay;
  library: AssetDef[];   // imported assets (CAD etc.); catalog defaults live in code
  comments: Comment[];
  proposals: Proposal[];
  site: Site;
  buildings: Building[];
  activeBuildingId: Id;  // its live content is the top-level hall/zones/items/flows/underlay
  day?: WorkDay;
}

export type ViewMode = 'world' | 'site' | 'plan' | 'orbit' | 'walk';
export type Tool = 'select' | 'measure' | 'area' | 'comment' | 'route';

// What passes between the app and the script sandbox: limits, the read-only site snapshot and the recorded changes.

export const LIMITS = {
  /** Run time of the pilot's program. */
  ms: 2000,
  /** The sandbox is stopped from outside after this, whatever it is doing (first run includes loading the engine). */
  hardMs: 8000,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 256 * 1024,
  codeChars: 20000,
  places: 5000,
  edits: 5000,
  buildings: 10,
  zones: 200,
  logChars: 2000,
  /** Floor to floor for new multi-level buildings when none is given. */
  levelHeight: 3.2,
  /** Highest floor to floor a saved building keeps. */
  maxLevelHeight: 20,
  /** Height of new single-level buildings when none is given. */
  hallHeight: 8,
};

export interface Box { x0: number; y0: number; x1: number; y1: number }

export interface SnapBuilding {
  id: string; name: string; kind: string;
  x: number; y: number; w: number; d: number; h: number; rotation: number;
  levels: number; levelHeight: number; clear: number; box: Box;
  /** Zones nothing may stand in (corridors, keep-outs), on every deck. */
  keepouts: Box[];
}
export interface SnapItem {
  id: string; tag: string; asset: string; name: string; building: string;
  x: number; y: number; level: number; z: number; rotation: number; w: number; d: number; h: number; locked: boolean;
}
export interface SnapZone extends Box { name: string; kind: string; building: string; hard: boolean }
export interface SnapElement extends Box { kind: string; name: string }
export interface SnapAsset { asset: string; name: string; category: string; w: number; d: number; h: number; keywords: string }

export interface Snapshot {
  site: {
    width: number; depth: number; active: string;
    buildings: SnapBuilding[]; items: SnapItem[]; zones: SnapZone[]; elements: SnapElement[]; catalogue: SnapAsset[];
  };
  limits: {
    places: number; edits: number; buildings: number; zones: number; logChars: number;
    minHall: number; maxHall: number; maxLevels: number; levelHeight: number; maxLevelHeight: number; slab: number; hallHeight: number;
  };
}

/** Recorded by the program; `b` is a building id or the ref of a building made in the same run ("new:1"). */
export interface NewBuilding { ref: string; name: string; kind: string; w: number; d: number; h: number; levels: number; levelHeight: number; x?: number; y?: number }
export interface Placement { a: string; b: string; x: number; y: number; level: number; z: number; r: number; name?: string }
export type Edit = { id: string; b: string; remove: true } | { id: string; b: string; x: number; y: number; level: number; z: number; r: number };
export interface NewZone extends Box { b: string; name: string; kind: string }

export interface Intents { buildings: NewBuilding[]; places: Placement[]; edits: Edit[]; zones: NewZone[]; logs: string[] }

export type SandboxFailure = 'error' | 'timeout' | 'memory' | 'engine' | 'cancelled';
export type SandboxResult =
  | { ok: true; intents: string; ms: number }
  | { ok: false; kind: SandboxFailure; message: string; line?: number; fn?: string; logs: string[]; ms: number };

// Types for the shared STEP conversion core (scripts/stepCore.mjs).
export interface Part {
  color: [number, number, number];
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}
export interface ConvertOptions {
  up?: 'y' | 'z';
  name?: string;
  maxTriangles?: number;
  maxBytes?: number;
  params?: Record<string, unknown>;
}
export interface ConvertResult {
  glb: Uint8Array;
  size: { w: number; d: number; h: number };
  sizeMm: { w: number; d: number; h: number };
  rawMm: [number, number, number];
  upAxis: 'y' | 'z';
  triangles: number;
  sourceTriangles: number;
  color: string;
}
export function loadOcct(): Promise<unknown>;
export function detectUp(size: [number, number, number]): 'y' | 'z';
export function headerUp(buffer: Uint8Array): 'y' | 'z' | null;
export function countTriangles(parts: Part[]): number;
export function writeGlb(parts: Part[], name?: string): Uint8Array;
export function convertStep(buffer: Uint8Array, opts?: ConvertOptions): Promise<ConvertResult>;
export function convertStepFile(file: string | URL, opts?: ConvertOptions): Promise<ConvertResult>;

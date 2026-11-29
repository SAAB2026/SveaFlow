import { describe, expect, it } from 'vitest';
import { decodeGeometry, readVectorTile } from './mvt';

// Tiny protobuf writer, just enough to build a vector tile by hand.
const varint = (n: number): number[] => { const out: number[] = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; out.push(b); } while (n); return out; };
const key = (field: number, wire: number) => varint(field * 8 + wire);
const bytes = (field: number, body: number[]) => [...key(field, 2), ...varint(body.length), ...body];
const str = (field: number, s: string) => bytes(field, [...new TextEncoder().encode(s)]);
const packed = (field: number, ns: number[]) => bytes(field, ns.flatMap(varint));
const uint = (field: number, n: number) => [...key(field, 0), ...varint(n)];

describe('decodeGeometry', () => {
  it('decodes the polygon example from the vector tile spec', () => {
    expect(decodeGeometry([9, 6, 12, 18, 10, 12, 24, 44, 15])).toEqual([[3, 6, 8, 12, 20, 34, 3, 6]]);
  });
  it('starts a new line at each MoveTo', () => {
    expect(decodeGeometry([9, 4, 4, 18, 0, 16, 16, 0, 9, 17, 17, 10, 4, 8])).toEqual([[2, 2, 2, 10, 10, 10], [1, 1, 3, 5]]);
  });
});

describe('readVectorTile', () => {
  it('reads layers, properties and geometry', () => {
    const feature = [...uint(1, 7), ...packed(2, [0, 0, 1, 1]), ...uint(3, 2), ...packed(4, [9, 4, 4, 18, 0, 16, 16, 0])];
    const layer = [
      ...uint(15, 2), ...str(1, 'transportation'), ...bytes(2, feature),
      ...str(3, 'class'), ...str(3, 'brunnel'),
      ...bytes(4, str(1, 'minor')), ...bytes(4, str(1, 'bridge')),
      ...uint(5, 4096),
    ];
    const other = [...uint(15, 2), ...str(1, 'water'), ...uint(5, 512)];
    const tile = readVectorTile(new Uint8Array([...bytes(3, layer), ...bytes(3, other)]));
    expect(Object.keys(tile)).toEqual(['transportation', 'water']);
    expect(tile.transportation.extent).toBe(4096);
    expect(tile.water).toEqual({ extent: 512, features: [] });
    expect(tile.transportation.features).toEqual([{ type: 2, props: { class: 'minor', brunnel: 'bridge' }, geom: [[2, 2, 2, 10, 10, 10]] }]);
  });
});

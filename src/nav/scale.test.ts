import { describe, expect, it } from 'vitest';
import {
  atLimit, crossing, drain, DRAIN_MS, EMPTY, HOLD_MS, isFull, isRoomScale, levelOf, nextLevel, notchAmount, prevLevel, push, segmentFill,
} from './scale';

describe('levels', () => {
  it('maps views to levels', () => {
    expect(levelOf('world')).toBe('world');
    expect(levelOf('site')).toBe('site');
    expect(levelOf('orbit')).toBe('building');
    expect(levelOf('plan', true)).toBe('room');
    expect(levelOf('walk', true)).toBe('room');
  });
  it('steps up and down the ladder', () => {
    expect(nextLevel('world')).toBe('site');
    expect(nextLevel('building')).toBe('room');
    expect(nextLevel('room')).toBeNull();
    expect(prevLevel('site')).toBe('world');
    expect(prevLevel('world')).toBeNull();
  });
  it('knows where each zoom edge leads', () => {
    expect(crossing('site', 'in')).toBe('building');
    expect(crossing('site', 'out')).toBe('world');
    expect(crossing('orbit', 'out')).toBe('site');
    expect(crossing('plan', 'out')).toBe('site');
    expect(crossing('orbit', 'in')).toBeNull();
    expect(crossing('world', 'out')).toBeNull();
    expect(crossing('walk', 'out')).toBeNull();
  });
});

describe('pressure', () => {
  it('fills after three mouse notches in quick succession', () => {
    let p = EMPTY;
    const n = notchAmount(100);
    p = push(p, n, 0);
    p = push(p, n, 60);
    expect(isFull(p)).toBe(false);
    p = push(p, n, 120);
    expect(isFull(p)).toBe(true);
  });
  it('holds, then drains over the drain time', () => {
    const p = push(EMPTY, 1, 0);
    expect(drain(p, HOLD_MS).value).toBe(1);
    expect(drain(p, HOLD_MS + DRAIN_MS / 2).value).toBeCloseTo(0.5, 5);
    expect(drain(p, HOLD_MS + DRAIN_MS + 1).value).toBe(0);
  });
  it('drains the same whether read often or once', () => {
    let a = push(EMPTY, 0.9, 0);
    for (let t = 0; t <= 500; t += 16) a = drain(a, t);
    a = drain(a, 500);
    const b = drain(push(EMPTY, 0.9, 0), 500);
    expect(a.value).toBeCloseTo(b.value, 5);
  });
  it('slow notches never fill', () => {
    let p = EMPTY;
    for (let i = 0; i < 20; i++) p = push(p, notchAmount(100), i * 900);
    expect(isFull(p)).toBe(false);
  });
  it('scales small trackpad deltas and pinches', () => {
    expect(notchAmount(4)).toBeLessThan(notchAmount(100));
    expect(notchAmount(10, 0, true)).toBeGreaterThan(notchAmount(10));
    expect(notchAmount(-3, 1)).toBeCloseTo(1 / 3, 5);
    expect(notchAmount(500)).toBeCloseTo(1 / 3, 5);
  });
});

describe('limits and rail', () => {
  it('detects the zoom limits with a tolerance', () => {
    expect(atLimit('in', 10.2, 10, 150)).toBe(true);
    expect(atLimit('in', 14, 10, 150)).toBe(false);
    expect(atLimit('out', 149, 10, 150)).toBe(true);
    expect(atLimit('out', 100, 10, 150)).toBe(false);
    expect(atLimit('out', 1e6, 10, Infinity)).toBe(false);
  });
  it('fills the segment toward the next stop', () => {
    expect(segmentFill('site', 'building', 0.5, 1)).toEqual({ fill: 0.5, up: false });
    expect(segmentFill('site', 'building', 0.5, 0).fill).toBe(0);
    expect(segmentFill('site', 'world', 0.25, 0)).toEqual({ fill: 0.25, up: true });
    expect(segmentFill('building', 'site', 1, 1).fill).toBe(1);
  });
  it('spreads a two-step pull over both segments in order', () => {
    expect(segmentFill('room', 'site', 0.5, 2).fill).toBeCloseTo(1, 5);
    expect(segmentFill('room', 'site', 0.5, 1).fill).toBeCloseTo(0, 5);
    expect(segmentFill('room', 'site', 0.75, 1).fill).toBeCloseTo(0.5, 5);
  });
  it('reads room scale from view span', () => {
    expect(isRoomScale(10, 8)).toBe(true);
    expect(isRoomScale(14, 8)).toBe(false);
    expect(isRoomScale(40, 8)).toBe(false);
    expect(isRoomScale(10, 0)).toBe(false);
  });
});

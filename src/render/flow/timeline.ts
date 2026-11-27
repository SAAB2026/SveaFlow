import type { Vec2 } from '../../core/types';
import { sampleInto, yaw, type Pose, type Track } from './path';

// A carrier's day in one loop: process at a station, travel the routed leg, process at the next...
// A blocked leg ends the loop where the carrier meets the obstruction.

export const SPEED = 1.2 * 4;         // m/s: walking/AGV pace 1.2 m/s, shown four times faster
export const SEC_PER_MIN = 0.15;      // s of preview per minute of process time
const STUCK_HOLD = 4;                 // s a carrier waits at an obstruction before the loop restarts
const FADE = 0.35;                    // s scale in/out at loop ends

export type Seg =
  | { kind: 'proc'; dur: number; at: Vec2; yaw: number; coin: number }
  | { kind: 'move'; dur: number; track: Track; s1: number }
  | { kind: 'stuck'; dur: number; at: Vec2; yaw: number };

export interface Plan { segs: Seg[]; cycle: number }

export interface LegIn { track: Track; blocked: boolean; stopS: number }

/**
 * @param minutes process minutes per step (steps that exist in the layout)
 * @param legs routed legs between consecutive steps (length = steps - 1)
 * @param coins coin index per step, for the progress ring position
 */
export function buildPlan(minutes: number[], legs: LegIn[], stationAt: Vec2[], coins: number[]): Plan {
  const segs: Seg[] = [];
  const tmp: Pose = { x: 0, y: 0, dx: 1, dy: 0 };
  let heading = 0;
  for (let i = 0; i < minutes.length; i++) {
    const leg = legs[i];
    if (leg && leg.track.total > 0.01) { sampleInto(leg.track, 0, tmp); heading = yaw(tmp.dx, tmp.dy); }
    segs.push({ kind: 'proc', dur: Math.max(0.4, minutes[i] * SEC_PER_MIN), at: stationAt[i], yaw: heading, coin: coins[i] });
    if (!leg) break;
    if (leg.blocked) {
      if (leg.stopS > 0.01) segs.push({ kind: 'move', dur: leg.stopS / SPEED, track: leg.track, s1: leg.stopS });
      sampleInto(leg.track, leg.stopS, tmp);
      segs.push({ kind: 'stuck', dur: STUCK_HOLD, at: { x: tmp.x, y: tmp.y }, yaw: yaw(tmp.dx, tmp.dy) });
      break;
    }
    if (leg.track.total > 0.01) {
      segs.push({ kind: 'move', dur: leg.track.total / SPEED, track: leg.track, s1: leg.track.total });
      sampleInto(leg.track, leg.track.total, tmp); heading = yaw(tmp.dx, tmp.dy);
    }
  }
  return { segs, cycle: segs.reduce((s, g) => s + g.dur, 0) };
}

export interface CarrierState {
  x: number; y: number; yaw: number; scale: number;
  moving: boolean; progress: number; coin: number; stuck: boolean; walk: number;
}

export function evalPlan(plan: Plan, time: number, out: CarrierState, pose: Pose): CarrierState {
  const t = ((time % plan.cycle) + plan.cycle) % plan.cycle;
  out.scale = Math.min(1, t / FADE, (plan.cycle - t) / FADE);
  out.moving = false; out.progress = -1; out.stuck = false; out.coin = -1;
  let acc = 0;
  for (const s of plan.segs) {
    if (t <= acc + s.dur || s === plan.segs[plan.segs.length - 1]) {
      const u = Math.min(1, (t - acc) / s.dur);
      if (s.kind === 'move') {
        sampleInto(s.track, u * s.s1, pose);
        out.x = pose.x; out.y = pose.y; out.yaw = yaw(pose.dx, pose.dy);
        out.moving = true; out.walk = u * s.s1;
      } else {
        out.x = s.at.x; out.y = s.at.y; out.yaw = s.yaw;
        if (s.kind === 'proc') { out.progress = u; out.coin = s.coin; } else out.stuck = true;
      }
      return out;
    }
    acc += s.dur;
  }
  return out;
}

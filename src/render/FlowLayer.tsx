import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStore } from '../core/store';
import { routeFlowsMemo, portPoint } from '../analysis/route';
import type { Vec2 } from '../core/types';
import { obstructionAt, offsetPolyline, ribbonGeometry, roundCorners, sample, track, type Track } from './flow/path';
import { RIBBON_W, TILE, blockedTexture, coneGeometry, flowTexture } from './flow/assets';
import { buildPlan, type LegIn } from './flow/timeline';
import Stations, { type Coin } from './flow/Stations';
import Movers, { type MoverFlow } from './flow/Movers';

const Y = 0.028;
const WARN = '#e11d48';
const LANE = 0.32;            // m between parallel flows sharing an aisle
const COIN_Y = 1.15;          // m, first station coin height
const COIN_STACK = 0.5;       // m between coins of flows sharing a station
const SCROLL = 1.2;           // m/s the ribbon pattern drifts along the flow
const STOP_BEFORE = 0.6;      // m a carrier stops short of an obstruction

interface LegView extends LegIn { path: Vec2[] }

const m4 = new THREE.Matrix4();
const v3 = new THREE.Vector3();
const s3 = new THREE.Vector3();
const qI = new THREE.Quaternion();

export default function FlowLayer() {
  const project = useStore(s => s.project);
  const showFlow = useStore(s => s.showFlow);
  const animate = useStore(s => s.animateFlow);
  const invalidate = useThree(s => s.invalidate);

  const routes = useMemo(() => (showFlow ? routeFlowsMemo(project) : []), [project, showFlow]);

  const data = useMemo(() => {
    const byId = new Map(project.items.map(i => [i.id, i]));
    const nF = project.flows.length;
    const visits = new Map<string, number>();
    const coins: Coin[] = [];
    const hits: Vec2[] = [];
    const blockedPaths: Vec2[][] = [];

    const flows = project.flows.map((flow, fi) => {
      const r = routes.find(x => x.flowId === flow.id);
      const lane = (fi - (nF - 1) / 2) * LANE;
      const legs: LegView[] = (r?.legs ?? []).map(l => {
        const path = offsetPolyline(l.blocked ? l.path : roundCorners(l.path), lane);
        const t: Track = track(path);
        if (!l.blocked) return { path, track: t, blocked: false, stopS: t.total };
        const hitS = Math.min(t.total, obstructionAt(l.path, project.items));
        const h = sample(t, hitS);
        hits.push({ x: h.x, y: h.y });
        blockedPaths.push(path);
        return { path, track: t, blocked: true, stopS: Math.max(0, hitS - STOP_BEFORE) };
      });

      const steps = flow.steps.filter(s => byId.has(s.itemId));
      const stationAt: Vec2[] = steps.map((s, i) => {
        if (legs[i]) return legs[i].path[0];
        if (legs[i - 1]) { const p = legs[i - 1].path; return p[p.length - 1]; }
        return portPoint(byId.get(s.itemId)!);
      });
      const coinIdx = steps.map((s, i) => {
        const level = visits.get(s.itemId) ?? 0;
        visits.set(s.itemId, level + 1);
        coins.push({ at: stationAt[i], y: COIN_Y + level * COIN_STACK, color: flow.color, n: i + 1 });
        return coins.length - 1;
      });

      const ok = legs.filter(l => !l.blocked && l.track.total > 0.01).map(l => l.path);
      const color = new THREE.Color(flow.color);
      const mat = new THREE.MeshLambertMaterial({
        color, emissive: color, emissiveIntensity: 0.45, map: flowTexture(), emissiveMap: flowTexture(),
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      const blocked = legs.some(l => l.blocked);
      const plan = buildPlan(steps.map(s => s.minutes), legs, stationAt, coinIdx);
      const mover: MoverFlow = {
        color: flow.color, plan,
        kind: fi % 2 === 0 ? 'agv' : 'walker',
        carriers: blocked ? 1 : Math.max(1, Math.min(3, Math.ceil(flow.batchesPerDay / 3))),
      };
      return { id: flow.id, geo: ribbonGeometry(ok, RIBBON_W, Y + fi * 0.002), mat, mover };
    });

    const warnGeo = ribbonGeometry(blockedPaths, RIBBON_W * 0.9, Y + 0.006);
    const warnMat = new THREE.MeshLambertMaterial({
      color: WARN, emissive: WARN, emissiveIntensity: 0.5, map: blockedTexture(), emissiveMap: blockedTexture(),
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    });
    return { flows, coins, hits, warnGeo, warnMat, movers: flows.map(f => f.mover) };
  }, [routes, project.items, project.flows]);

  useEffect(() => () => {
    data.flows.forEach(f => { f.geo.dispose(); f.mat.dispose(); });
    data.warnGeo.dispose();
    data.warnMat.dispose();
  }, [data]);

  // Warning cones at obstructions, with a pulse ring on the floor.
  const coneRef = useRef<THREE.InstancedMesh>(null);
  const pulseRef = useRef<THREE.InstancedMesh>(null);
  const coneMat = useMemo(() => new THREE.MeshLambertMaterial({ vertexColors: true, emissive: WARN, emissiveIntensity: 0.15 }), []);
  const pulseMat = useMemo(() => new THREE.MeshBasicMaterial({ color: WARN, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide }), []);
  const pulseGeo = useMemo(() => new THREE.RingGeometry(0.3, 0.38, 40).rotateX(-Math.PI / 2), []);
  const nHits = data.hits.length;

  const placeCones = (t: number) => {
    const c = coneRef.current, p = pulseRef.current;
    if (!c || !p) return;
    const k = (t * 0.9) % 1;
    const bounce = 1 + 0.07 * Math.max(0, Math.sin(t * 7));
    data.hits.forEach((h, i) => {
      c.setMatrixAt(i, m4.compose(v3.set(h.x, 0, h.y), qI, s3.set(1, bounce, 1)));
      p.setMatrixAt(i, m4.compose(v3.set(h.x, Y + 0.012, h.y), qI, s3.setScalar(0.8 + k * 1.6)));
    });
    pulseMat.opacity = 0.7 * (1 - k);
    c.instanceMatrix.needsUpdate = true;
    p.instanceMatrix.needsUpdate = true;
  };
  useLayoutEffect(() => { placeCones(0.35); invalidate(); });

  // One clock for ribbons, carriers and warnings; it only runs while parts are playing.
  const clock = useRef(0);
  useEffect(() => { if (animate && showFlow) invalidate(); }, [animate, showFlow, invalidate]);
  useFrame((_, delta) => {
    if (!animate || !showFlow) return;
    const dt = Math.min(delta, 0.1);
    clock.current += dt;
    const ft = flowTexture(), bt = blockedTexture();
    ft.offset.x = (ft.offset.x - (SCROLL * dt) / TILE) % 1;
    bt.offset.x = (bt.offset.x - (0.5 * SCROLL * dt) / TILE) % 1;
    if (nHits) placeCones(clock.current);
    invalidate();
  });

  if (!showFlow) return null;

  return (
    <group name="flow-layer">
      {data.flows.map((f, i) => <mesh key={f.id} geometry={f.geo} material={f.mat} renderOrder={2 + i * 0.01} />)}
      {nHits > 0 && <mesh geometry={data.warnGeo} material={data.warnMat} renderOrder={3} />}
      {nHits > 0 && (
        <>
          <instancedMesh key={`c${nHits}`} ref={coneRef} args={[coneGeometry(), coneMat, nHits]} frustumCulled={false} />
          <instancedMesh key={`p${nHits}`} ref={pulseRef} args={[pulseGeo, pulseMat, nHits]} frustumCulled={false} renderOrder={4} />
        </>
      )}
      <Stations coins={data.coins} />
      {animate && <Movers flows={data.movers} coins={data.coins} clock={clock} />}
    </group>
  );
}

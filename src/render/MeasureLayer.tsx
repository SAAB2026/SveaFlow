import { useEffect, useMemo, useState } from 'react';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { Billboard, Html, Line, Text } from '@react-three/drei';
import * as THREE from 'three';
import { useStore, uid } from '../core/store';
import { footprint, polygonArea, dist, fmtM } from '../core/geometry';
import type { Vec2 } from '../core/types';
import { Check, Trash2 } from 'lucide-react';
import { useNotesUi, inBuilding, isResolved, toggleResolved, noteId, ago } from '../ui/NotesList';
import CloseButton, { useEscClose } from '../ui/CloseButton';

const ACCENT = '#0b5fff';
const SNAP_R = 0.25;
const GRID = 0.05;
const v3 = (p: Vec2, y = 0.03): [number, number, number] => [p.x, y, p.y];

interface Dim { a: Vec2; b: Vec2 }
interface Area { pts: Vec2[] }

function perimeter(pts: Vec2[]) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) s += dist(pts[i], pts[(i + 1) % pts.length]);
  return s;
}

const bubble: React.CSSProperties = {
  display: 'flex', gap: 8, alignItems: 'flex-start', background: 'var(--panel, rgba(255,255,255,.92))',
  backdropFilter: 'blur(10px)', borderRadius: 14, padding: '8px 12px', fontSize: 13,
  boxShadow: '0 4px 16px rgba(0,0,0,.18)', color: 'var(--ink, #0f172a)', whiteSpace: 'nowrap',
};
const xBtn: React.CSSProperties = { border: 0, background: 'transparent', cursor: 'pointer', color: '#e11d48', padding: 0, width: 28, height: 28, display: 'grid', placeItems: 'center', borderRadius: 999, flex: 'none' };

function Label({ at, main, sub }: { at: Vec2; main: string; sub?: string }) {
  return (
    <Billboard position={[at.x, 0.35, at.y]} renderOrder={20}>
      <Text fontSize={0.24} color={ACCENT} outlineWidth={0.03} outlineColor="#ffffff" anchorY="bottom" material-depthTest={false}>{main}</Text>
      {sub && <Text fontSize={0.13} color="#475569" outlineWidth={0.02} outlineColor="#ffffff" anchorY="top" position={[0, -0.02, 0]} material-depthTest={false}>{sub}</Text>}
    </Billboard>
  );
}

function DimLine({ a, b }: Dim) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * 0.12, ny = (dx / len) * 0.12;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const tick = (p: Vec2): [number, number, number][] => [[p.x - nx, 0.03, p.y - ny], [p.x + nx, 0.03, p.y + ny]];
  return (
    <group>
      <Line points={[v3(a), v3(b)]} color={ACCENT} lineWidth={2} depthTest={false} renderOrder={19} />
      <Line points={tick(a)} color={ACCENT} lineWidth={2} depthTest={false} renderOrder={19} />
      <Line points={tick(b)} color={ACCENT} lineWidth={2} depthTest={false} renderOrder={19} />
      <Label at={mid} main={fmtM(len)} sub={`Δx ${Math.abs(dx).toFixed(2)}  Δy ${Math.abs(dy).toFixed(2)}`} />
    </group>
  );
}

function Marker({ p }: { p: Vec2 }) {
  return (
    <mesh position={v3(p, 0.04)} rotation={[-Math.PI / 2, 0, 0]} renderOrder={21}>
      <ringGeometry args={[0.07, 0.11, 24]} />
      <meshBasicMaterial color={ACCENT} depthTest={false} transparent />
    </mesh>
  );
}

function AreaShape({ pts, closed }: { pts: Vec2[]; closed: boolean }) {
  const geo = useMemo(() => {
    if (!closed || pts.length < 3) return null;
    return new THREE.ShapeGeometry(new THREE.Shape(pts.map(p => new THREE.Vector2(p.x, p.y))));
  }, [pts, closed]);
  const line = closed ? [...pts, pts[0]] : pts;
  const c = pts.reduce((s, p) => ({ x: s.x + p.x / pts.length, y: s.y + p.y / pts.length }), { x: 0, y: 0 });
  return (
    <group>
      {geo && (
        <mesh geometry={geo} rotation={[Math.PI / 2, 0, 0]} position={[0, 0.02, 0]} renderOrder={15}>
          <meshBasicMaterial color={ACCENT} transparent opacity={0.18} side={THREE.DoubleSide} depthWrite={false} />
        </mesh>
      )}
      {line.length > 1 && <Line points={line.map(p => v3(p))} color={ACCENT} lineWidth={2} depthTest={false} renderOrder={19} />}
      {pts.map((p, i) => <Marker key={i} p={p} />)}
      {closed && pts.length >= 3 && <Label at={c} main={`${polygonArea(pts).toFixed(1)} m²`} sub={`perimeter ${perimeter(pts).toFixed(2)} m`} />}
    </group>
  );
}

const PIN = '#f5c518';
// Sticky-note head: a square with its lower-right corner cut off, plus the folded flap.
const NOTE_SHAPE = (() => { const h = 0.14, c = 0.06, s = new THREE.Shape(); s.moveTo(-h, -h); s.lineTo(h - c, -h); s.lineTo(h, -h + c); s.lineTo(h, h); s.lineTo(-h, h); s.closePath(); return s; })();
const NOTE_FOLD = (() => { const h = 0.14, c = 0.06, s = new THREE.Shape(); s.moveTo(h - c, -h); s.lineTo(h - c, -h + c); s.lineTo(h, -h + c); s.closePath(); return s; })();
const PIN_DONE = '#94a3b8';

function CommentPins() {
  const comments = useStore(s => s.project.comments);
  const bid = useStore(s => s.project.activeBuildingId);
  const apply = useStore(s => s.apply);
  const showResolved = useNotesUi(s => s.showResolved);
  const [open, setOpen] = useState<string | null>(null);
  const [hov, setHov] = useState<string | null>(null);
  const invalidate = useThree(s => s.invalidate);
  useEffect(() => { invalidate(); }, [open, hov, comments, showResolved, invalidate]);
  const mine = comments.filter(c => inBuilding(c, bid));
  useEscClose(!!open || !!hov, () => { setOpen(null); setHov(null); });
  return (
    <>
      {mine.map((c, i) => {
        const done = isResolved(c);
        if (done && !showResolved) return null;
        const shown = open === c.id || hov === c.id;
        const col = done ? PIN_DONE : PIN;
        return (
          <group key={c.id} position={[c.position.x, c.z, c.position.y]}>
            <mesh position={[0, 0.3, 0]}>
              <cylinderGeometry args={[0.012, 0.012, 0.6, 6]} />
              <meshBasicMaterial color={col} />
            </mesh>
            <Billboard position={[0, 0.68, 0]}>
              <mesh
                onPointerOver={e => { e.stopPropagation(); setHov(c.id); }}
                onPointerOut={() => setHov(h => (h === c.id ? null : h))}
                onClick={e => { e.stopPropagation(); setOpen(o => (o === c.id ? null : c.id)); }}
              >
                <shapeGeometry args={[NOTE_SHAPE]} />
                <meshBasicMaterial color={col} side={THREE.DoubleSide} />
              </mesh>
              <mesh position={[0, 0, 0.002]}>
                <shapeGeometry args={[NOTE_FOLD]} />
                <meshBasicMaterial color={done ? '#64748b' : '#c99a06'} side={THREE.DoubleSide} />
              </mesh>
            </Billboard>
            {shown && (
              <Html position={[0, 0.95, 0]} center zIndexRange={[30, 20]} style={{ pointerEvents: 'auto' }}>
                <div style={bubble} onPointerEnter={() => setHov(c.id)} onPointerLeave={() => setHov(h => (h === c.id ? null : h))}>
                  <span style={{ display: 'flex', flexDirection: 'column', maxWidth: 200 }}>
                    <span style={{ whiteSpace: 'pre-wrap' }}>{c.text}</span>
                    <span style={{ fontSize: 11, color: '#64748b' }}>{ago(c.createdAt)}</span>
                  </span>
                  <button aria-label={done ? 'Reopen note' : 'Resolve note'} style={{ ...xBtn, color: '#16a34a' }}
                    title={done ? 'Reopen' : 'Resolve'}
                    onClick={() => apply({ t: 'setComments', comments: comments.map(x => (x.id === c.id ? toggleResolved(x) : x)) })}><Check size={15} strokeWidth={2.4} aria-hidden /></button>
                  <button aria-label="Delete note" title="Delete" style={xBtn}
                    onClick={() => apply({ t: 'setComments', comments: comments.filter(x => x.id !== c.id) })}><Trash2 size={14} aria-hidden /></button>
                  <CloseButton onClick={() => { setOpen(null); setHov(null); }} />
                </div>
              </Html>
            )}
          </group>
        );
      })}
    </>
  );
}

export default function MeasureLayer() {
  const tool = useStore(s => s.tool);
  const project = useStore(s => s.project);
  const apply = useStore(s => s.apply);
  const gl = useThree(s => s.gl);
  const invalidate = useThree(s => s.invalidate);

  const [hover, setHover] = useState<Vec2 | null>(null);
  const [dims, setDims] = useState<Dim[]>([]);
  const [pendA, setPendA] = useState<Vec2 | null>(null);
  const [areas, setAreas] = useState<Area[]>([]);
  const [poly, setPoly] = useState<Vec2[]>([]);
  const [draft, setDraft] = useState<{ p: Vec2; text: string } | null>(null);

  const active = tool === 'measure' || tool === 'area' || tool === 'comment';

  const snaps = useMemo(() => {
    const pts: Vec2[] = [];
    for (const it of project.items) {
      const fp = footprint(it);
      for (let i = 0; i < 4; i++) {
        const p = fp[i], q = fp[(i + 1) % 4];
        pts.push(p, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
      }
    }
    for (const w of project.hall.walls) pts.push(w.a, w.b);
    return pts;
  }, [project.items, project.hall.walls]);

  const snap = (raw: Vec2): Vec2 => {
    let best: Vec2 | null = null, bd = SNAP_R;
    for (const p of snaps) { const d = dist(p, raw); if (d <= bd) { bd = d; best = p; } }
    return best ?? { x: Math.round(raw.x / GRID) * GRID, y: Math.round(raw.y / GRID) * GRID };
  };

  useEffect(() => {
    setDims([]); setPendA(null); setAreas([]); setPoly([]); setDraft(null); setHover(null);
    invalidate();
  }, [tool, invalidate]);

  useEffect(() => {
    if (!active) return;
    const el = gl.domElement;
    const prev = el.style.cursor;
    el.style.cursor = 'crosshair';
    return () => { el.style.cursor = prev; };
  }, [active, gl]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (e.key === 'Escape') { setDims([]); setPendA(null); setAreas([]); setPoly([]); setDraft(null); }
      else if (e.key === 'Backspace') {
        if (tool === 'measure') { if (pendA) setPendA(null); else setDims(d => d.slice(0, -1)); }
        else if (tool === 'area') { if (poly.length) setPoly(p => p.slice(0, -1)); else setAreas(a => a.slice(0, -1)); }
      } else return;
      invalidate();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, tool, pendA, poly.length, invalidate]);

  const toPlanPt = (e: ThreeEvent<PointerEvent | MouseEvent>) => snap({ x: e.point.x, y: e.point.z });

  const closePoly = (pts: Vec2[]) => {
    if (pts.length >= 3) setAreas(a => [...a, { pts }]);
    setPoly([]);
  };

  const onMove = (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); setHover(toPlanPt(e)); invalidate(); };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const p = toPlanPt(e);
    if (tool === 'measure') {
      if (!pendA) setPendA(p);
      else { if (dist(pendA, p) > 0.001) setDims(d => [...d, { a: pendA, b: p }]); setPendA(null); }
    } else if (tool === 'area') {
      if (e.detail >= 2) closePoly(poly);
      else if (poly.length >= 3 && dist(poly[0], p) < SNAP_R) closePoly(poly);
      else setPoly(pl => [...pl, p]);
    } else if (tool === 'comment') {
      setDraft({ p, text: '' });
    }
    invalidate();
  };

  const saveComment = () => {
    if (!draft) return;
    const text = draft.text.trim();
    if (text) {
      apply({ t: 'setComments', comments: [...project.comments, { id: noteId(project.activeBuildingId, uid('c')), position: draft.p, z: 0, text, createdAt: Date.now() }] });
    }
    setDraft(null);
  };

  const { width, depth } = project.hall;
  const size = Math.max(width, depth) * 3 + 60;

  return (
    <group>
      <CommentPins />
      {active && (
        <mesh position={[width / 2, 0.001, depth / 2]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={10}
          onPointerMove={onMove} onClick={onClick} onPointerDown={e => e.stopPropagation()}
          onPointerOut={() => { setHover(null); invalidate(); }}>
          <planeGeometry args={[size, size]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      )}
      {active && tool === 'measure' && (
        <>
          {dims.map((d, i) => <DimLine key={i} {...d} />)}
          {pendA && hover && <DimLine a={pendA} b={hover} />}
          {pendA && <Marker p={pendA} />}
        </>
      )}
      {active && tool === 'area' && (
        <>
          {areas.map((a, i) => <AreaShape key={i} pts={a.pts} closed />)}
          {poly.length > 0 && <AreaShape pts={hover ? [...poly, hover] : poly} closed={false} />}
        </>
      )}
      {active && hover && (
        <group>
          <Marker p={hover} />
          <Line points={[[hover.x - 0.25, 0.04, hover.y], [hover.x + 0.25, 0.04, hover.y]]} color={ACCENT} lineWidth={1} depthTest={false} renderOrder={21} />
          <Line points={[[hover.x, 0.04, hover.y - 0.25], [hover.x, 0.04, hover.y + 0.25]]} color={ACCENT} lineWidth={1} depthTest={false} renderOrder={21} />
        </group>
      )}
      {active && tool === 'comment' && draft && (
        <Html position={[draft.p.x, 0.5, draft.p.y]} center zIndexRange={[40, 30]}>
          <div style={{ ...bubble, alignItems: 'center', padding: '4px 4px 4px 12px' }} onPointerDown={e => e.stopPropagation()}>
            <input
              autoFocus value={draft.text} placeholder="Add a note"
              onChange={e => setDraft({ ...draft, text: e.target.value })}
              onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') saveComment(); else if (e.key === 'Escape') setDraft(null); }}
              style={{ border: 0, outline: 'none', background: 'transparent', font: 'inherit', width: 180 }}
            />
            <CloseButton onClick={() => setDraft(null)} />
          </div>
        </Html>
      )}
    </group>
  );
}

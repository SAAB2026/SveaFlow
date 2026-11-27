import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { ArrowLeft, Check, FileText, LoaderCircle, Ruler, SquareDashed, Upload, X } from 'lucide-react';
import { useStore, uid, type Op } from '../core/store';
import type { Hall, Item, Project, Underlay, Vec2, Zone } from '../core/types';
import { rect } from '../core/geometry';
import { CATALOG } from '../catalog/catalog';
import type { Box } from '../import/detect';
import { loadDrawing, loadSample, type Drawing } from '../import/pdf';
import s from './ImportPlan.module.css';

type Tool = 'none' | 'measure' | 'hall';
type Equip = 'detected' | 'keep' | 'empty';
const STEPS = ['Drawing', 'Scale', 'Confirm'];

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const norm = (a: Vec2, b: Vec2): Box => ({ x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) });
const clip = (b: Box, c: Box): Box | null => {
  const r = { x0: Math.max(b.x0, c.x0), y0: Math.max(b.y0, c.y0), x1: Math.min(b.x1, c.x1), y1: Math.min(b.y1, c.y1) };
  return r.x1 - r.x0 > 0 && r.y1 - r.y0 > 0 ? r : null;
};

function buildHall(w: number, d: number, h: number): Hall {
  const wall = (id: string, ax: number, ay: number, bx: number, by: number) => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 0.2, height: h });
  return {
    width: r3(w), depth: r3(d), height: h, openings: [],
    walls: [wall('w_n', 0, 0, w, 0), wall('w_e', w, 0, w, d), wall('w_s', w, d, 0, d), wall('w_w', 0, d, 0, 0)].map(x => ({ ...x, a: { x: r3(x.a.x), y: r3(x.a.y) }, b: { x: r3(x.b.x), y: r3(x.b.y) } })),
  };
}

export default function ImportPlan() {
  const open = useStore(st => st.modal === 'import');
  const set = useStore(st => st.set);
  const close = () => set({ modal: 'none' });
  const [step, setStep] = useState(0);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mpu, setMpu] = useState<number | null>(null);
  const [hall, setHall] = useState<Box | null>(null);
  const [tool, setTool] = useState<Tool>('none');
  const [pts, setPts] = useState<Vec2[]>([]);
  const [dist, setDist] = useState('');
  const [drag, setDrag] = useState<{ a: Vec2; b: Vec2 } | null>(null);
  const [equip, setEquip] = useState<Equip>('keep');
  const [height, setHeight] = useState('6');
  const [over, setOver] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); useStore.getState().set({ modal: 'none' }); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  useEffect(() => {
    if (open) return;
    setStep(0); setDrawing(null); setBusy(false); setError(null); setMpu(null); setHall(null);
    setTool('none'); setPts([]); setDist(''); setDrag(null); setEquip('keep');
  }, [open]);

  if (!open) return null;

  const det = drawing?.detection ?? null;
  const unit = drawing?.kind === 'pdf' ? 'pt' : 'px';
  const W = drawing?.width ?? 1, H = drawing?.height ?? 1;
  const hallW = hall && mpu ? (hall.x1 - hall.x0) * mpu : 0;
  const hallD = hall && mpu ? (hall.y1 - hall.y0) * mpu : 0;
  const ready = !!(drawing && mpu && hall && hallW > 0.5 && hallD > 0.5);
  const nDet = det?.items.length ?? 0;

  const take = async (p: Promise<Drawing>) => {
    setBusy(true); setError(null);
    try {
      const d = await p;
      setDrawing(d);
      const dd = d.detection;
      setMpu(dd?.metresPerUnit ?? null);
      setHall(dd?.hall ?? null);
      setTool(dd?.metresPerUnit && dd.hall ? 'none' : 'measure');
      setEquip(dd && dd.items.length ? 'detected' : 'keep');
      setPts([]);
      setStep(1);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not read this file.');
    } finally {
      setBusy(false);
    }
  };

  const toUnits = (e: { clientX: number; clientY: number }): Vec2 => {
    const svg = svgRef.current!;
    const m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: Math.min(W, Math.max(0, p.x)), y: Math.min(H, Math.max(0, p.y)) };
  };

  const onDown = (e: RPointerEvent<SVGSVGElement>) => {
    if (tool === 'measure') {
      const p = toUnits(e);
      setPts(cur => (cur.length >= 2 ? [p] : [...cur, p]));
      if (pts.length === 1 && mpu) setDist((Math.hypot(p.x - pts[0].x, p.y - pts[0].y) * mpu).toFixed(2));
    } else if (tool === 'hall') {
      const p = toUnits(e);
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ a: p, b: p });
    }
  };
  const onMove = (e: RPointerEvent<SVGSVGElement>) => { if (drag) setDrag({ a: drag.a, b: toUnits(e) }); };
  const onUp = () => {
    if (!drag) return;
    const b = norm(drag.a, drag.b);
    if (b.x1 - b.x0 > W * 0.01 && b.y1 - b.y0 > H * 0.01) { setHall(b); setTool('none'); }
    setDrag(null);
  };

  const applyScale = () => {
    const m = parseFloat(dist.replace(',', '.'));
    if (pts.length < 2 || !(m > 0)) return;
    const len = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    if (len < 1) return;
    setMpu(m / len);
    setPts([]); setDist('');
    setTool(hall ? 'none' : 'hall');
  };

  const build = () => {
    if (!drawing || !mpu || !hall) return;
    const h = Math.min(30, Math.max(2, parseFloat(height.replace(',', '.')) || 6));
    const hb = hall;
    const toM = (b: Box) => ({ x0: (b.x0 - hb.x0) * mpu, y0: (b.y0 - hb.y0) * mpu, x1: (b.x1 - hb.x0) * mpu, y1: (b.y1 - hb.y0) * mpu });
    const hallM = buildHall(hallW, hallD, h);
    const underlay: Underlay = {
      name: drawing.name, url: drawing.url,
      origin: { x: r3(-hb.x0 * mpu), y: r3(-hb.y0 * mpu) },
      widthM: r3(W * mpu), heightM: r3(H * mpu), opacity: 0.55,
    };
    const st = useStore.getState();
    if (equip === 'keep') {
      const ops: Op[] = [{ t: 'setHall', hall: hallM }, { t: 'setUnderlay', underlay }];
      st.apply(ops, 'Import drawing');
    } else {
      const provenance = { source: 'drawing' as const, file: drawing.name, note: 'Footprint measured from drawing; height estimated' };
      const items: Item[] = equip === 'detected' && det ? det.items.flatMap(d => {
        const c = clip(d.box, hb);
        if (!c) return [];
        const b = toM(c);
        const asset = CATALOG.find(a => a.id === d.assetId) ?? CATALOG.find(a => a.id === 'box')!;
        return [{
          id: uid('it'), assetId: asset.id, label: d.label, name: d.name,
          position: { x: r3((b.x0 + b.x1) / 2), y: r3((b.y0 + b.y1) / 2) },
          rotation: 0, elevation: 0, size: { w: r3(b.x1 - b.x0), d: r3(b.y1 - b.y0), h: asset.size.h },
          color: asset.color, props: {}, provenance: { ...provenance },
        }];
      }) : [];
      const zones: Zone[] = equip === 'detected' && det ? det.zones.flatMap(z => {
        const c = clip(z.box, hb);
        if (!c) return [];
        const b = toM(c);
        const corridor = z.kind === 'corridor';
        return [{
          id: uid('z'), name: z.name, kind: z.kind, color: z.color,
          polygon: rect(r3(b.x0), r3(b.y0), r3(b.x1), r3(b.y1)),
          ...(corridor ? { minClearWidth: r3(Math.min(b.x1 - b.x0, b.y1 - b.y0)), hard: true } : {}),
        }];
      }) : [];
      const project: Project = {
        schema: 'sveaflow/1', id: uid('prj'), name: drawing.name.replace(/\.[^.]+$/, ''),
        hall: hallM, underlay, zones, items, flows: [],
        library: st.project.library, comments: [], proposals: [],
      };
      st.load(project);
    }
    set({ modal: 'none', started: true, intro: Date.now() });
  };

  const hint = tool === 'measure'
    ? pts.length === 0 ? 'Click one end of a distance you know, such as a dimension line.' : pts.length === 1 ? 'Now click the other end.' : null
    : tool === 'hall' ? 'Drag across the inside of the hall walls.' : null;
  const fs = Math.max(W, H) / 75;

  return (
    <div className={s.backdrop} onPointerDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div ref={dialogRef} className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="ip-title" tabIndex={-1}>
        <header className={s.head}>
          <h2 id="ip-title" className={s.title}>Import drawing</h2>
          <ol className={s.steps}>
            {STEPS.map((label, i) => (
              <li key={label}>
                <button className={s.step} data-state={i === step ? 'now' : i < step ? 'done' : 'todo'} disabled={i > step} onClick={() => setStep(i)} aria-current={i === step ? 'step' : undefined}>
                  <span className={s.num}>{i < step ? <Check size={11} strokeWidth={3} /> : i + 1}</span>{label}
                </button>
              </li>
            ))}
          </ol>
          <button className={s.close} onClick={close} aria-label="Close"><X size={18} /></button>
        </header>

        {step === 0 && (
          <div className={s.body}>
            <div
              className={s.drop} data-over={over || undefined}
              onDragOver={e => { e.preventDefault(); setOver(true); }}
              onDragLeave={() => setOver(false)}
              onDrop={e => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) void take(loadDrawing(f)); }}
            >
              {busy ? (
                <><LoaderCircle size={28} className={s.spin} /><p className={s.dropTitle}>Reading drawing…</p></>
              ) : (
                <>
                  <Upload size={28} strokeWidth={1.6} />
                  <p className={s.dropTitle}>Drop a floor plan here</p>
                  <p className={s.muted}>PDF, PNG or JPG. Vector PDFs are measured automatically.</p>
                  <div className={s.row}>
                    <button className={s.primary} onClick={() => fileRef.current?.click()}>Choose file</button>
                    <button className={s.ghost} onClick={() => void take(loadSample())}><FileText size={15} />Use sample drawing</button>
                  </div>
                </>
              )}
              <input ref={fileRef} type="file" hidden accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void take(loadDrawing(f)); }} />
            </div>
            {error && <p className={s.error} role="alert">{error}</p>}
          </div>
        )}

        {step === 1 && drawing && (
          <div className={s.body}>
            <div className={s.bar}>
              <div className={s.seg} role="group" aria-label="Calibration tool">
                <button aria-pressed={tool === 'measure'} onClick={() => { setTool(tool === 'measure' ? 'none' : 'measure'); setPts([]); }}><Ruler size={15} />Set scale</button>
                <button aria-pressed={tool === 'hall'} disabled={!mpu} onClick={() => setTool(tool === 'hall' ? 'none' : 'hall')}><SquareDashed size={15} />Draw hall</button>
              </div>
              <div className={s.readout} aria-live="polite">
                <span>{mpu ? `${(1 / mpu).toFixed(1)} ${unit}/m` : 'No scale'}</span>
                {ready && <><span className={s.dot} /><span>{hallW.toFixed(2)} × {hallD.toFixed(2)} m</span><span className={s.dot} /><span>{(hallW * hallD).toFixed(0)} m²</span></>}
              </div>
            </div>

            <div className={s.stageWrap}>
              <div className={s.stage} style={{ aspectRatio: `${W} / ${H}`, width: `min(100%, calc(52vh * ${W / H}))` }}>
                <img src={drawing.url} alt={`Drawing ${drawing.name}`} draggable={false} />
                <svg
                  ref={svgRef} viewBox={`0 0 ${W} ${H}`} className={s.overlay} data-tool={tool}
                  onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDrag(null)}
                >
                  {det && mpu && det.zones.map((z, i) => (
                    <rect key={`z${i}`} x={z.box.x0} y={z.box.y0} width={z.box.x1 - z.box.x0} height={z.box.y1 - z.box.y0} className={s.zone} />
                  ))}
                  {det && mpu && det.items.map((it, i) => (
                    <rect key={`i${i}`} x={it.box.x0} y={it.box.y0} width={it.box.x1 - it.box.x0} height={it.box.y1 - it.box.y0} className={s.item}><title>{`${it.label} · ${it.name}`}</title></rect>
                  ))}
                  {hall && !drag && (
                    <g>
                      <rect x={hall.x0} y={hall.y0} width={hall.x1 - hall.x0} height={hall.y1 - hall.y0} className={s.hall} />
                      {mpu && <>
                        <text x={(hall.x0 + hall.x1) / 2} y={hall.y0 - fs * 0.5} fontSize={fs} className={s.dim} textAnchor="middle">{hallW.toFixed(2)} m</text>
                        <text x={hall.x0 - fs * 0.5} y={(hall.y0 + hall.y1) / 2} fontSize={fs} className={s.dim} textAnchor="middle" transform={`rotate(-90 ${hall.x0 - fs * 0.5} ${(hall.y0 + hall.y1) / 2})`}>{hallD.toFixed(2)} m</text>
                      </>}
                    </g>
                  )}
                  {drag && (() => { const b = norm(drag.a, drag.b); return <rect x={b.x0} y={b.y0} width={b.x1 - b.x0} height={b.y1 - b.y0} className={s.hall} />; })()}
                  {pts.length === 2 && <line x1={pts[0].x} y1={pts[0].y} x2={pts[1].x} y2={pts[1].y} className={s.measure} />}
                  {pts.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={fs * 0.35} className={s.pt} />)}
                </svg>
              </div>
            </div>

            <div className={s.note}>
              {tool === 'measure' && pts.length === 2 ? (
                <form className={s.distForm} onSubmit={e => { e.preventDefault(); applyScale(); }}>
                  <label htmlFor="ip-dist">Real distance</label>
                  <span className={s.inputWrap}>
                    <input id="ip-dist" autoFocus inputMode="decimal" value={dist} onChange={e => setDist(e.target.value)} placeholder="e.g. 22" />
                    <em>m</em>
                  </span>
                  <button className={s.primary} type="submit" disabled={!(parseFloat(dist.replace(',', '.')) > 0)}>Set scale</button>
                </form>
              ) : hint ? (
                <p>{hint}</p>
              ) : det && det.hall && mpu ? (
                <>
                  <p className={s.found}>
                    <strong>Hall {hallW.toFixed(2)} × {hallD.toFixed(2)} m</strong> · {det.items.length} objects · {det.zones.length} zones
                  </p>
                  <p className={s.muted}><span className={s.conf} data-level={det.confidence}>{det.confidence === 'high' ? 'High confidence' : det.confidence === 'medium' ? 'Check scale' : 'Low confidence'}</span>{det.scaleNote}</p>
                </>
              ) : ready ? (
                <p>Scale and hall set. Use the tools above to adjust.</p>
              ) : (
                <p>{det?.scaleNote ?? 'Set the scale, then draw the hall outline.'}</p>
              )}
            </div>
          </div>
        )}

        {step === 2 && drawing && mpu && hall && (
          <div className={s.body}>
            <div className={s.summary}>
              <img src={drawing.url} alt="" className={s.thumb} />
              <dl className={s.facts}>
                <div><dt>Hall</dt><dd>{hallW.toFixed(2)} × {hallD.toFixed(2)} m · {(hallW * hallD).toFixed(0)} m²</dd></div>
                <div><dt>Scale</dt><dd>{(1 / mpu).toFixed(1)} {unit}/m</dd></div>
                <div>
                  <dt><label htmlFor="ip-h">Ceiling height</label></dt>
                  <dd><span className={s.inputWrap}><input id="ip-h" inputMode="decimal" value={height} onChange={e => setHeight(e.target.value)} /><em>m</em></span></dd>
                </div>
              </dl>
            </div>
            <fieldset className={s.choice}>
              <legend>Equipment</legend>
              {nDet > 0 && (
                <label><input type="radio" name="ip-eq" checked={equip === 'detected'} onChange={() => setEquip('detected')} />
                  <span><strong>Import detected equipment</strong><small>{nDet} objects and {det?.zones.length ?? 0} zones from the drawing</small></span></label>
              )}
              <label><input type="radio" name="ip-eq" checked={equip === 'keep'} onChange={() => setEquip('keep')} />
                <span><strong>Keep current equipment</strong><small>Only the hall and drawing change</small></span></label>
              <label><input type="radio" name="ip-eq" checked={equip === 'empty'} onChange={() => setEquip('empty')} />
                <span><strong>Empty hall</strong><small>Start from the outline only</small></span></label>
            </fieldset>
          </div>
        )}

        {step > 0 && (
          <footer className={s.foot}>
            <button className={s.ghost} onClick={() => setStep(step - 1)}><ArrowLeft size={15} />Back</button>
            {step === 1
              ? <button className={s.primary} disabled={!ready} onClick={() => { setTool('none'); setStep(2); }}>Continue</button>
              : <button className={s.primary} disabled={!ready} onClick={build}>Build 3D hall</button>}
          </footer>
        )}
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { Share } from 'lucide-react';
import LZString from 'lz-string';
import { useStore } from '../core/store';
import { commitActive } from '../core/site';
import { exportPlanPdf, exportPlanPng, exportSitePlanPdf, exportSitePlanSvg } from '../export/pdf';
import { exportGlb } from '../export/glb';
import { scheduleCsv } from '../export/schedule';
import { downloadText } from '../export/download';
import s from './ExportMenu.module.css';

const slug = (n: string) => n.trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'plan';

/** `folded`: the trigger is hidden (Share lives in the More menu) and only the menu it opens is shown. */
export default function ExportMenu({ folded = false }: { folded?: boolean } = {}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);

  const toast = (t: string) => useStore.getState().set({ toast: t });
  const run = (fn: () => void | Promise<void>) => async () => {
    setOpen(false);
    try { await fn(); } catch (e) { toast(e instanceof Error ? e.message : 'Export failed'); }
  };
  const project = () => useStore.getState().project;
  const view = useStore(st => st.view);
  const full = () => commitActive(project());

  const share = async () => {
    const p = full();
    const strip = !!p.underlay && p.underlay.url.length > 1_000_000;
    const q = strip ? { ...p, underlay: undefined } : p;
    const view = useStore.getState().view;
    // The link reopens the same building and view.
    const link = `${location.origin}/#p=${LZString.compressToEncodedURIComponent(JSON.stringify(q))}&v=${view}`;
    await navigator.clipboard.writeText(link);
    toast(strip ? 'Link copied (without the background drawing)' : 'Link copied');
  };

  const stepFile = async (scope: 'building' | 'site') => {
    const { layoutToStep } = await import('../export/step');
    downloadText(layoutToStep(full(), { scope }), `${slug(project().name)}.step`, 'model/step');
  };
  const projectFile = { label: 'Project file', cap: 'Re-opens fully', sep: true, fn: () => downloadText(JSON.stringify(full()), `${slug(project().name)}.json`, 'application/json') };
  const items: { label: string; cap?: string; primary?: boolean; sep?: boolean; fn: () => void | Promise<void> }[] = view === 'site' || view === 'world' ? [
    { label: 'Site plan PDF', primary: true, fn: () => exportSitePlanPdf(full()) },
    { label: 'Site plan SVG', fn: () => exportSitePlanSvg(full()) },
    { label: '3D scene (GLB)', fn: exportGlb },
    { label: 'Site model (STEP)', fn: () => stepFile('site') },
    projectFile,
    { label: 'Copy link', fn: share },
  ] : [
    { label: 'Copy link', primary: true, fn: share },
    { label: 'Plan PDF', fn: () => exportPlanPdf(project()) },
    { label: 'Plan image', fn: () => exportPlanPng(project()) },
    { label: '3D model', fn: exportGlb },
    { label: '3D model (STEP)', fn: () => stepFile('building') },
    { label: 'Equipment list', fn: () => downloadText(scheduleCsv(project()), `${slug(project().name)}-schedule.csv`, 'text/csv') },
    projectFile,
  ];


  return (
    <div className={s.wrap} ref={ref}>
      <button className={s.btn} aria-haspopup="menu" aria-expanded={open} aria-hidden={folded || undefined} tabIndex={folded ? -1 : undefined} onClick={() => setOpen(o => !o)}>
        <Share size={15} aria-hidden /> Share
      </button>
      {open && (
        <div className={s.menu} role="menu">
          {items.map(it => (
            <div key={it.label}>
              {it.sep && <div className={s.sep} />}
              <button role="menuitem" className={`${s.item} ${it.primary ? s.primary : ''}`} onClick={run(it.fn)}>
                <span>{it.label}</span>
                {it.cap && <span className={s.cap}>{it.cap}</span>}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

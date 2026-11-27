import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import LZString from 'lz-string';
import { useStore } from '../core/store';
import { planSvg } from '../export/planSvg';
import { exportPlanPdf, exportPlanPng } from '../export/pdf';
import { exportGlb } from '../export/glb';
import { scheduleCsv } from '../export/schedule';
import { downloadText } from '../export/download';
import s from './ExportMenu.module.css';

const slug = (n: string) => n.trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'plan';

export default function ExportMenu() {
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

  const share = async () => {
    const p = project();
    const strip = !!p.underlay && p.underlay.url.length > 1_000_000;
    const q = strip ? { ...p, underlay: undefined } : p;
    const link = `${location.origin}/#p=${LZString.compressToEncodedURIComponent(JSON.stringify(q))}`;
    await navigator.clipboard.writeText(link);
    toast(strip ? 'Share link copied (without the background drawing)' : 'Share link copied');
  };

  const items: { label: string; cap: string; ok?: boolean; fn: () => void | Promise<void> }[] = [
    { label: 'Plan PDF (A3)', cap: 'Presentation only', fn: () => exportPlanPdf(project()) },
    { label: 'Plan image (PNG)', cap: 'Presentation only', fn: () => exportPlanPng(project()) },
    { label: 'Plan drawing (SVG)', cap: 'Presentation only', fn: () => downloadText(planSvg(project()), `${slug(project().name)}-plan.svg`, 'image/svg+xml') },
    { label: '3D model (GLB)', cap: 'Presentation only', fn: exportGlb },
    { label: 'Equipment schedule (CSV)', cap: 'Presentation only', fn: () => downloadText(scheduleCsv(project()), `${slug(project().name)}-schedule.csv`, 'text/csv') },
    { label: 'Project file (.json)', cap: 'Re-opens fully', ok: true, fn: () => downloadText(JSON.stringify(project()), `${slug(project().name)}.json`, 'application/json') },
    { label: 'Copy share link', cap: 'Re-opens fully', ok: true, fn: share },
  ];

  return (
    <div className={s.wrap} ref={ref}>
      <button className={s.btn} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Download size={16} aria-hidden /> Export
      </button>
      {open && (
        <div className={s.menu} role="menu">
          {items.map(it => (
            <button key={it.label} role="menuitem" className={s.item} onClick={run(it.fn)}>
              <span>{it.label}</span>
              <span className={`${s.cap} ${it.ok ? s.ok : ''}`}>{it.cap}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

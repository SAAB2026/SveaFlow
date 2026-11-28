import type { jsPDF as JsPdf } from 'jspdf';
import type { Project } from '../core/types';
import { planSvg, type PlanSvgOpts } from './planSvg';
import { scheduleRows, siteScheduleRows } from './schedule';
import { sitePlanSvg } from './sitePlanSvg';
import { resolvedBuildings } from '../core/site';
import { downloadBlob } from './download';

const slug = (s: string) => s.trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'plan';

async function svgToCanvas(svg: string): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('Could not render the plan')); img.src = url; });
    const c = document.createElement('canvas');
    c.width = 3 * 1587; c.height = Math.round(c.width * 297 / 420); // A3 at 3x of 96 dpi
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

export async function exportPlanPng(project: Project, opts?: PlanSvgOpts) {
  const c = await svgToCanvas(planSvg(project, opts));
  const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/png'));
  if (blob) downloadBlob(blob, `${slug(project.name)}-plan.png`);
}

export async function exportPlanPdf(project: Project, opts?: PlanSvgOpts) {
  const c = await svgToCanvas(planSvg(project, opts));
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });
  doc.addImage(c.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 420, 297);
  doc.addPage('a3', 'landscape');
  doc.setFontSize(16); doc.setFont('helvetica', 'bold');
  doc.text(`${project.name} - equipment schedule`, 15, 20);
  const cols: [string, number][] = [['Label', 15], ['Name', 40], ['W x D x H (m)', 120], ['X (m)', 190], ['Y (m)', 215], ['Rot.', 240], ['Source', 260]];
  let y = 32;
  const head = () => {
    doc.setFontSize(10); doc.setFont('helvetica', 'bold');
    cols.forEach(([t, x]) => doc.text(t, x, y));
    doc.line(15, y + 1.5, 405, y + 1.5);
    y += 7; doc.setFont('helvetica', 'normal');
  };
  head();
  for (const r of scheduleRows(project)) {
    if (y > 282) { doc.addPage('a3', 'landscape'); y = 20; head(); }
    const cells = [r.label, r.name, `${r.w.toFixed(2)} x ${r.d.toFixed(2)} x ${r.h.toFixed(2)}`, r.x.toFixed(2), r.y.toFixed(2), `${Math.round(r.rotation)} deg`, r.source];
    cols.forEach(([, x], i) => doc.text(String(cells[i]).slice(0, i === 1 ? 40 : 60), x, y));
    y += 6;
  }
  downloadBlob(doc.output('blob'), `${slug(project.name)}-plan.pdf`);
}

export async function exportSitePlanSvg(project: Project) {
  downloadBlob(new Blob([sitePlanSvg(project)], { type: 'image/svg+xml;charset=utf-8' }), `${slug(project.name)}-site-plan.svg`);
}

function scheduleTable(doc: JsPdf, title: string, cols: [string, number][], rows: string[][]) {
  doc.setFontSize(16); doc.setFont('helvetica', 'bold');
  doc.text(title, 15, 20);
  let y = 32;
  const head = () => {
    doc.setFontSize(10); doc.setFont('helvetica', 'bold');
    cols.forEach(([t, x]) => doc.text(t, x, y));
    doc.line(15, y + 1.5, 405, y + 1.5);
    y += 7; doc.setFont('helvetica', 'normal');
  };
  head();
  for (const r of rows) {
    if (y > 282) { doc.addPage('a3', 'landscape'); y = 20; head(); }
    cols.forEach(([, x], i) => doc.text(String(r[i]).slice(0, 36), x, y));
    y += 6;
  }
}

export async function exportSitePlanPdf(project: Project) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });
  const page = async (svg: string) => doc.addImage((await svgToCanvas(svg)).toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 420, 297);
  await page(sitePlanSvg(project));
  for (const b of resolvedBuildings(project)) {
    doc.addPage('a3', 'landscape');
    await page(planSvg({ ...project, name: `${project.name} - ${b.name}`, ...b.doc }));
  }
  doc.addPage('a3', 'landscape');
  const cols: [string, number][] = [['Building', 15], ['Label', 65], ['Name', 100], ['W x D x H (m)', 170], ['X (m)', 230], ['Y (m)', 255], ['Rot.', 280], ['Source', 300]];
  scheduleTable(doc, `${project.name} - equipment schedule`, cols, siteScheduleRows(project).map(r =>
    [r.building, r.label, r.name, `${r.w.toFixed(2)} x ${r.d.toFixed(2)} x ${r.h.toFixed(2)}`, r.x.toFixed(2), r.y.toFixed(2), `${Math.round(r.rotation)} deg`, r.source]));
  downloadBlob(doc.output('blob'), `${slug(project.name)}-site-plan.pdf`);
}

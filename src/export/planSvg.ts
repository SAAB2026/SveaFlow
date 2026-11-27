import type { Project, Vec2 } from '../core/types';
import { footprint } from '../core/geometry';

export interface PlanSvgOpts {
  routes?: { flowId: string; legs: { path: Vec2[] }[] }[];
  date?: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const mm = (m: number) => Math.round(m * 1000).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const f = (n: number) => (Math.round(n * 1000) / 1000).toString();

/** Engineering plan on an A3 landscape sheet (420 x 297 units = mm), drawn at 1:100 so 1 m = 10 units. */
export function planSvg(project: Project, opts: PlanSvgOpts = {}): string {
  const { hall } = project;
  const SW = 420, SH = 297, S = 10;
  const ox = 40, oy = 45;
  const X = (x: number) => f(ox + x * S), Y = (y: number) => f(oy + y * S);
  const pts = (poly: Vec2[]) => poly.map(p => `${X(p.x)},${Y(p.y)}`).join(' ');
  const o: string[] = [];
  o.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SW} ${SH}" width="${SW}mm" height="${SH}mm" font-family="Inter, Arial, sans-serif">`);
  o.push(`<rect width="${SW}" height="${SH}" fill="#fff"/><rect x="8" y="8" width="${SW - 16}" height="${SH - 16}" fill="none" stroke="#0f172a" stroke-width="0.5"/>`);

  for (const z of project.zones) {
    o.push(`<polygon points="${pts(z.polygon)}" fill="${esc(z.color)}" fill-opacity="0.16" stroke="${esc(z.color)}" stroke-opacity="0.5" stroke-width="0.25" stroke-dasharray="2 1.5"/>`);
    const cx = z.polygon.reduce((a, p) => a + p.x, 0) / z.polygon.length, ymin = Math.min(...z.polygon.map(p => p.y));
    o.push(`<text x="${X(cx)}" y="${f(oy + ymin * S + 3.2)}" font-size="2.6" fill="#475569" text-anchor="middle" font-style="italic">${esc(z.name)}</text>`);
  }
  o.push(`<rect x="${X(0)}" y="${Y(0)}" width="${f(hall.width * S)}" height="${f(hall.depth * S)}" fill="none" stroke="#94a3b8" stroke-width="0.2"/>`);
  for (const w of hall.walls) {
    o.push(`<line x1="${X(w.a.x)}" y1="${Y(w.a.y)}" x2="${X(w.b.x)}" y2="${Y(w.b.y)}" stroke="#0f172a" stroke-width="${f(Math.max(w.thickness * S, 0.6))}" stroke-linecap="square"/>`);
  }
  for (const op of hall.openings) {
    const col = op.kind === 'emergency' ? '#16a34a' : '#0b5fff';
    o.push(`<line x1="${X(op.a.x)}" y1="${Y(op.a.y)}" x2="${X(op.b.x)}" y2="${Y(op.b.y)}" stroke="#fff" stroke-width="1.2"/>`);
    o.push(`<line x1="${X(op.a.x)}" y1="${Y(op.a.y)}" x2="${X(op.b.x)}" y2="${Y(op.b.y)}" stroke="${col}" stroke-width="0.35" stroke-dasharray="1.2 0.8"/>`);
    const mx = (op.a.x + op.b.x) / 2, my = (op.a.y + op.b.y) / 2;
    const horizontal = Math.abs(op.a.y - op.b.y) < Math.abs(op.a.x - op.b.x);
    const left = mx < hall.width / 2, top = my < hall.depth / 2;
    const tx = ox + mx * S + (horizontal ? 0 : left ? -2 : 2);
    const ty = oy + my * S + (horizontal ? (top ? -2.2 : 4.2) : 0.8);
    o.push(`<text x="${f(tx)}" y="${f(ty)}" font-size="2.4" fill="${col}" text-anchor="${horizontal ? 'middle' : left ? 'end' : 'start'}">${esc(op.name)}</text>`);
  }

  for (const it of project.items) {
    o.push(`<polygon points="${pts(footprint(it))}" fill="${esc(it.color ?? '#cbd5e1')}" fill-opacity="0.35" stroke="#0f172a" stroke-width="0.25"/>`);
    const fs = Math.max(1.6, Math.min(2.8, Math.min(it.size.w, it.size.d) * S * 0.45));
    o.push(`<text x="${X(it.position.x)}" y="${f(oy + it.position.y * S + fs * 0.35)}" font-size="${f(fs)}" fill="#0f172a" text-anchor="middle" font-weight="600">${esc(it.label)}</text>`);
  }

  for (const r of opts.routes ?? []) {
    const flow = project.flows.find(fl => fl.id === r.flowId);
    for (const leg of r.legs) {
      if (leg.path.length < 2) continue;
      o.push(`<polyline points="${pts(leg.path)}" fill="none" stroke="${esc(flow?.color ?? '#0b5fff')}" stroke-width="0.5" stroke-opacity="0.8"/>`);
    }
  }

  const tick = (x: number, y: number) => `<line x1="${f(x - 1)}" y1="${f(y + 1)}" x2="${f(x + 1)}" y2="${f(y - 1)}" stroke="#0f172a" stroke-width="0.3"/>`;
  const hx0 = ox, hx1 = ox + hall.width * S, dy = oy - 8;
  o.push(`<line x1="${f(hx0)}" y1="${f(dy)}" x2="${f(hx1)}" y2="${f(dy)}" stroke="#0f172a" stroke-width="0.25"/>${tick(hx0, dy)}${tick(hx1, dy)}`);
  o.push(`<line x1="${f(hx0)}" y1="${f(dy - 2)}" x2="${f(hx0)}" y2="${f(oy)}" stroke="#0f172a" stroke-width="0.15"/><line x1="${f(hx1)}" y1="${f(dy - 2)}" x2="${f(hx1)}" y2="${f(oy)}" stroke="#0f172a" stroke-width="0.15"/>`);
  o.push(`<text x="${f((hx0 + hx1) / 2)}" y="${f(dy - 1.5)}" font-size="3" text-anchor="middle" fill="#0f172a">${mm(hall.width)} mm</text>`);
  const vx = ox - 8, vy0 = oy, vy1 = oy + hall.depth * S;
  o.push(`<line x1="${f(vx)}" y1="${f(vy0)}" x2="${f(vx)}" y2="${f(vy1)}" stroke="#0f172a" stroke-width="0.25"/>${tick(vx, vy0)}${tick(vx, vy1)}`);
  o.push(`<line x1="${f(vx - 2)}" y1="${f(vy0)}" x2="${f(ox)}" y2="${f(vy0)}" stroke="#0f172a" stroke-width="0.15"/><line x1="${f(vx - 2)}" y1="${f(vy1)}" x2="${f(ox)}" y2="${f(vy1)}" stroke="#0f172a" stroke-width="0.15"/>`);
  o.push(`<text transform="translate(${f(vx - 1.5)} ${f((vy0 + vy1) / 2)}) rotate(-90)" font-size="3" text-anchor="middle" fill="#0f172a">${mm(hall.depth)} mm</text>`);

  const tx = 300, ty = 215;
  const area = hall.width * hall.depth;
  const date = opts.date ?? new Date().toISOString().slice(0, 10);
  o.push(`<rect x="${tx}" y="${ty}" width="104" height="${SH - 12 - ty}" fill="none" stroke="#0f172a" stroke-width="0.4"/>`);
  o.push(`<text x="${tx + 4}" y="${ty + 10}" font-size="6" font-weight="700" fill="#0f172a">${esc(project.name)}</text>`);
  const lines = ['Floor plan', `Date ${date}`, 'Scale 1:100 on A3', `Hall area ${area.toFixed(1)} m², ${project.items.length} items`, 'Dimensions in mm'];
  lines.forEach((t, i) => o.push(`<text x="${tx + 4}" y="${ty + 18 + i * 6}" font-size="3.2" fill="#334155">${esc(t)}</text>`));

  const sx = tx + 4, sy = ty - 12;
  o.push(`<rect x="${sx}" y="${sy}" width="${S}" height="1.6" fill="#0f172a"/><rect x="${sx + S / 2}" y="${sy}" width="${S / 2}" height="1.6" fill="#fff" stroke="#0f172a" stroke-width="0.2"/><text x="${sx}" y="${sy - 1.5}" font-size="2.6" fill="#0f172a">0</text><text x="${sx + S}" y="${sy - 1.5}" font-size="2.6" fill="#0f172a" text-anchor="middle">1 m</text>`);
  const nx = tx + 90, ny = ty - 6;
  o.push(`<polygon points="${nx},${ny - 9} ${nx + 3},${ny + 2} ${nx},${ny} ${nx - 3},${ny + 2}" fill="#0f172a"/><text x="${nx}" y="${ny + 7}" font-size="3.4" text-anchor="middle" font-weight="700" fill="#0f172a">N</text>`);
  o.push('</svg>');
  return o.join('\n');
}

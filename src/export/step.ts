import type { Hall, Item, Project, Vec2, AssetDef } from '../core/types';
import { activeBuilding, resolvedBuildings } from '../core/site';
import { getAsset } from '../catalog/catalog';

// STEP AP214 (ISO 10303-21) writer for the layout as solids a CAD tool can open.
// Frame: millimetres, X east, Y north, Z up. Plan y points south, so plan (x, y) maps to (x, -y).
// Each item is its own part (a box in its local frame) placed in its building by position, rotation and
// elevation; every building is an assembly of its items, floor slab and walls. Site scope nests the
// buildings in a site assembly, placed by each building's origin and rotation.

export interface StepOptions {
  scope: 'building' | 'site';
}

type V3 = [number, number, number];
type Ref = string;

const MM = 1000;
const FLOOR_MM = 100;
const FLOOR_COLOR = '#d6d3cd';
const WALL_COLOR = '#ebe8e2';
const ITEM_FALLBACK = '#9aa3ad';

/** STEP REAL: always has a decimal point, exponents as E. */
function real(v: number): string {
  let r = Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : 0;
  if (Math.abs(r) < 1e-9) r = 0;
  const s = String(r);
  if (s.includes('e')) {
    const [m, e] = s.split('e');
    return `${m.includes('.') ? m : `${m}.`}E${e}`;
  }
  return s.includes('.') ? s : `${s}.`;
}

/** STEP string literal: quotes doubled, non-ASCII as \X2\ code units. */
function str(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i], c = s.charCodeAt(i);
    if (ch === "'") out += "''";
    else if (ch === '\\') out += '\\\\';
    else if (c < 32) out += ' ';
    else if (c <= 126) out += ch;
    else out += `\\X2\\${c.toString(16).toUpperCase().padStart(4, '0')}\\X0\\`;
  }
  return `'${out}'`;
}

function rgb(hex: string | undefined): V3 | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((hex ?? '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, c => c + c) : m[1];
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255) as V3;
}

const list = (refs: Ref[]) => `(${refs.join(',')})`;

/** A placed node in the product tree: its definition, shape representation and that representation's origin. */
interface Node { name: string; pd: Ref; rep: Ref; origin: Ref }
interface Placement { o: V3; x: V3 }
const IDENTITY: Placement = { o: [0, 0, 0], x: [1, 0, 0] };

class StepBuilder {
  private lines: string[] = [];
  private dirs = new Map<string, Ref>();
  private styles = new Map<string, Ref>();
  private styled: Ref[] = [];
  private products: Ref[] = [];
  private nauo = 0;
  readonly pc: Ref;
  readonly pdc: Ref;
  readonly ctx: Ref;

  constructor() {
    const app = this.add("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
    this.add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${app})`);
    this.pc = this.add(`PRODUCT_CONTEXT('',${app},'mechanical')`);
    this.pdc = this.add(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`);
    const len = this.add('(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))');
    const ang = this.add('(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))');
    const sol = this.add('(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())');
    const unc = this.add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-03),${len},'distance_accuracy_value','confusion accuracy')`);
    this.ctx = this.add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${len},${ang},${sol})) REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`);
  }

  add(entity: string): Ref {
    this.lines.push(`#${this.lines.length + 1}=${entity};`);
    return `#${this.lines.length}`;
  }

  point(v: V3): Ref { return this.add(`CARTESIAN_POINT('',(${v.map(real).join(',')}))`); }

  dir(v: V3): Ref {
    const l = Math.hypot(...v) || 1;
    const key = v.map(c => real(c / l)).join(',');
    let r = this.dirs.get(key);
    if (!r) { r = this.add(`DIRECTION('',(${key}))`); this.dirs.set(key, r); }
    return r;
  }

  axis(o: V3 | Ref, z: V3, x: V3): Ref {
    const p = typeof o === 'string' ? o : this.point(o);
    return this.add(`AXIS2_PLACEMENT_3D('',${p},${this.dir(z)},${this.dir(x)})`);
  }

  /** Closed box-like prism: a convex footprint (any winding) extruded from z0 to z1, as a B-rep solid. */
  prism(name: string, footprint: [number, number][], z0: number, z1: number): Ref {
    let f = footprint;
    let area = 0;
    for (let i = 0; i < f.length; i++) { const a = f[i], b = f[(i + 1) % f.length]; area += a[0] * b[1] - b[0] * a[1]; }
    if (area < 0) f = [...f].reverse();
    const n = f.length;
    const bot: V3[] = f.map(([x, y]) => [x, y, z0]);
    const top: V3[] = f.map(([x, y]) => [x, y, z1]);
    const P = [...bot, ...top].map(v => this.point(v));
    const V = P.map(p => this.add(`VERTEX_POINT('',${p})`));
    const all = [...bot, ...top];
    const edge = (i: number, j: number) => {
      const a = all[i], b = all[j];
      const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const vec = this.add(`VECTOR('',${this.dir(d)},${real(Math.hypot(...d))})`);
      const line = this.add(`LINE('',${P[i]},${vec})`);
      return this.add(`EDGE_CURVE('',${V[i]},${V[j]},${line},.T.)`);
    };
    const eb = f.map((_, i) => edge(i, (i + 1) % n));
    const et = f.map((_, i) => edge(n + i, n + (i + 1) % n));
    const ev = f.map((_, i) => edge(i, n + i));
    const oe = (e: Ref, fwd: boolean) => this.add(`ORIENTED_EDGE('',*,*,${e},${fwd ? '.T.' : '.F.'})`);
    const face = (edges: Ref[], origin: Ref, normal: V3, ref: V3) => {
      const loop = this.add(`EDGE_LOOP('',${list(edges)})`);
      const bound = this.add(`FACE_OUTER_BOUND('',${loop},.T.)`);
      const plane = this.add(`PLANE('',${this.axis(origin, normal, ref)})`);
      return this.add(`ADVANCED_FACE('',(${bound}),${plane},.T.)`);
    };
    const faces: Ref[] = [];
    // Bottom, seen from below: reverse the counter-clockwise footprint.
    faces.push(face(eb.map((_, k) => oe(eb[n - 1 - k], false)), P[0], [0, 0, -1], [1, 0, 0]));
    faces.push(face(et.map(e => oe(e, true)), P[n], [0, 0, 1], [1, 0, 0]));
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const d: V3 = [f[j][0] - f[i][0], f[j][1] - f[i][1], 0];
      faces.push(face([oe(eb[i], true), oe(ev[j], true), oe(et[i], false), oe(ev[i], false)], P[i], [d[1], -d[0], 0], d));
    }
    const shell = this.add(`CLOSED_SHELL('',${list(faces)})`);
    return this.add(`MANIFOLD_SOLID_BREP(${str(name)},${shell})`);
  }

  colour(item: Ref, hex: string | undefined) {
    const c = rgb(hex);
    if (!c) return;
    const key = c.map(real).join(',');
    let psa = this.styles.get(key);
    if (!psa) {
      const col = this.add(`COLOUR_RGB('',${key})`);
      const fasc = this.add(`FILL_AREA_STYLE_COLOUR('',${col})`);
      const fas = this.add(`FILL_AREA_STYLE('',(${fasc}))`);
      const ssfa = this.add(`SURFACE_STYLE_FILL_AREA(${fas})`);
      const sss = this.add(`SURFACE_SIDE_STYLE('',(${ssfa}))`);
      const ssu = this.add(`SURFACE_STYLE_USAGE(.BOTH.,${sss})`);
      psa = this.add(`PRESENTATION_STYLE_ASSIGNMENT((${ssu}))`);
      this.styles.set(key, psa);
    }
    this.styled.push(this.add(`STYLED_ITEM('color',(${psa}),${item})`));
  }

  private product(name: string): { pd: Ref; pds: Ref } {
    const prod = this.add(`PRODUCT(${str(name)},${str(name)},'',(${this.pc}))`);
    this.products.push(prod);
    const pdf = this.add(`PRODUCT_DEFINITION_FORMATION('','',${prod})`);
    const pd = this.add(`PRODUCT_DEFINITION('design','',${pdf},${this.pdc})`);
    const pds = this.add(`PRODUCT_DEFINITION_SHAPE('','',${pd})`);
    return { pd, pds };
  }

  /** A part made of one or more coloured solids, in its own frame. */
  part(name: string, solids: { brep: Ref; color?: string }[]): Node {
    const { pd, pds } = this.product(name);
    const origin = this.axis([0, 0, 0], [0, 0, 1], [1, 0, 0]);
    const rep = this.add(`ADVANCED_BREP_SHAPE_REPRESENTATION(${str(name)},${list([origin, ...solids.map(s => s.brep)])},${this.ctx})`);
    this.add(`SHAPE_DEFINITION_REPRESENTATION(${pds},${rep})`);
    for (const s of solids) this.colour(s.brep, s.color);
    return { name, pd, rep, origin };
  }

  /** An assembly whose children keep their own frames and are placed by a rigid transformation. */
  assembly(name: string, children: { node: Node; at: Placement }[]): Node {
    const { pd, pds } = this.product(name);
    const origin = this.axis([0, 0, 0], [0, 0, 1], [1, 0, 0]);
    const places = children.map(c => this.axis(c.at.o, [0, 0, 1], c.at.x));
    const rep = this.add(`SHAPE_REPRESENTATION(${str(name)},${list([origin, ...places])},${this.ctx})`);
    this.add(`SHAPE_DEFINITION_REPRESENTATION(${pds},${rep})`);
    children.forEach(({ node }, i) => {
      const idt = this.add(`ITEM_DEFINED_TRANSFORMATION('','',${node.origin},${places[i]})`);
      const rr = this.add(`(REPRESENTATION_RELATIONSHIP('','',${node.rep},${rep}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${idt}) SHAPE_REPRESENTATION_RELATIONSHIP())`);
      const use = this.add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE(${str(String(++this.nauo))},${str(node.name)},'',${pd},${node.pd},$)`);
      const ppds = this.add(`PRODUCT_DEFINITION_SHAPE('Placement','Placement of an item',${use})`);
      this.add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${rr},${ppds})`);
    });
    return { name, pd, rep, origin };
  }

  finish(fileName: string): string {
    if (this.products.length) this.add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,${list(this.products)})`);
    if (this.styled.length) this.add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',${list(this.styled)},${this.ctx})`);
    const stamp = new Date().toISOString().slice(0, 19);
    return [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('Factory layout'),'2;1');",
      `FILE_NAME(${str(fileName)},'${stamp}',('SveaFlow'),(''),'SveaFlow','SveaFlow','');`,
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
      'ENDSEC;',
      'DATA;',
      ...this.lines,
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');
  }
}

/** Plan point (metres, y south) to STEP plane coordinates (millimetres, Y north). */
const mm = (p: Vec2): [number, number] => [p.x * MM, -p.y * MM];
/** Rotation (degrees CCW from above) as the X axis of a STEP placement. */
const xAxis = (deg: number): V3 => { const t = (deg * Math.PI) / 180; return [Math.cos(t), Math.sin(t), 0]; };

export interface WallBox { corners: Vec2[]; z0: number; z1: number }

/** Every wall as boxes split around its openings, with headers above them (metres, plan coordinates). */
export function wallBoxes(hall: Hall): WallBox[] {
  const out: WallBox[] = [];
  for (const w of hall.walls) {
    const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, L = Math.hypot(dx, dy);
    if (L < 0.01 || w.height <= 0 || w.thickness <= 0) continue;
    const H = w.height, ux = dx / L, uy = dy / L, ext = w.thickness / 2, tol = w.thickness / 2 + 0.05;
    const along = (p: Vec2) => (p.x - w.a.x) * ux + (p.y - w.a.y) * uy;
    const off = (p: Vec2) => (p.x - w.a.x) * uy - (p.y - w.a.y) * ux;
    const at = (s: number, o: number): Vec2 => ({ x: w.a.x + ux * s + uy * o, y: w.a.y + uy * s - ux * o });
    const box = (s0: number, s1: number, z0: number, z1: number) => {
      if (s1 - s0 < 0.005 || z1 - z0 < 0.005) return;
      out.push({ corners: [at(s0, -ext), at(s1, -ext), at(s1, ext), at(s0, ext)], z0, z1 });
    };
    const cuts: { s0: number; s1: number; h: number }[] = [];
    for (const o of hall.openings) {
      if (Math.abs(off(o.a)) > tol || Math.abs(off(o.b)) > tol) continue;
      const sa = along(o.a), sb = along(o.b);
      const s0 = Math.max(-ext, Math.min(sa, sb)), s1 = Math.min(L + ext, Math.max(sa, sb));
      if (s1 - s0 < 0.05) continue;
      cuts.push({ s0, s1, h: Math.min(o.height, H) });
    }
    cuts.sort((p, q) => p.s0 - q.s0);
    let s = -ext;
    for (const c of cuts) {
      if (c.s0 > s) box(s, c.s0, 0, H);
      box(Math.max(s, c.s0), c.s1, c.h, H);
      s = Math.max(s, c.s1);
    }
    box(s, L + ext, 0, H);
  }
  return out;
}

export const itemPartName = (it: Pick<Item, 'label' | 'name'>) => [it.label, it.name].filter(Boolean).join(' ').trim() || 'Item';

function buildingNode(b: StepBuilder, name: string, hall: Hall, items: Item[], library: AssetDef[]): Node {
  const children: { node: Node; at: Placement }[] = [];
  for (const it of items) {
    const w = Math.max(it.size.w, 0.001) * MM, d = Math.max(it.size.d, 0.001) * MM, h = Math.max(it.size.h, 0.001) * MM;
    const label = itemPartName(it);
    const brep = b.prism(label, [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]], 0, h);
    const node = b.part(label, [{ brep, color: it.color ?? getAsset(it.assetId, library)?.color ?? ITEM_FALLBACK }]);
    const [x, y] = mm(it.position);
    children.push({ node, at: { o: [x, y, (it.elevation || 0) * MM], x: xAxis(it.rotation || 0) } });
  }
  const floor = b.prism('Floor', [[0, 0], [hall.width * MM, 0], [hall.width * MM, -hall.depth * MM], [0, -hall.depth * MM]], -FLOOR_MM, 0);
  children.push({ node: b.part('Floor', [{ brep: floor, color: FLOOR_COLOR }]), at: IDENTITY });
  const walls = wallBoxes(hall).map((wb, i) => ({ brep: b.prism(`Wall ${i + 1}`, wb.corners.map(mm), wb.z0 * MM, wb.z1 * MM), color: WALL_COLOR }));
  if (walls.length) children.push({ node: b.part('Walls', walls), at: IDENTITY });
  return b.assembly(name, children);
}

/**
 * The layout as a STEP AP214 file. Building scope writes the open building; site scope writes every
 * building placed on the site as a separate product in one assembly.
 */
export function layoutToStep(project: Project, opts: StepOptions): string {
  const b = new StepBuilder();
  if (opts.scope === 'site') {
    const buildings = resolvedBuildings(project).map(bd => ({
      node: buildingNode(b, bd.name, bd.doc.hall, bd.doc.items, project.library),
      at: { o: [bd.origin.x * MM, -bd.origin.y * MM, 0] as V3, x: xAxis(bd.rotation || 0) },
    }));
    b.assembly(project.name || 'Site', buildings);
  } else {
    buildingNode(b, activeBuilding(project)?.name ?? project.name ?? 'Building', project.hall, project.items, project.library);
  }
  return b.finish(project.name || 'Layout');
}

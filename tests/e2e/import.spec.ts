import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SHOTS = 'tests/e2e/__shots__';
const CAD = (f: string) => path.resolve('cad-source', f);
const S = <T = unknown>(p: Page, fn: string) => p.evaluate(`(${fn})(window.__svea.getState())`) as Promise<T>;
const count = (p: Page) => S<number>(p, 's => s.project.items.length');

/** Sorted dimensions in mm, so orientation does not matter. */
const sorted = (v: number[]) => [...v].sort((a, b) => a - b);
function expectDims(got: number[], want: number[], tol = 0.02) {
  const g = sorted(got), w = sorted(want);
  for (let i = 0; i < 3; i++) expect(Math.abs(g[i] - w[i]) / w[i], `dims ${g.join('×')} vs ${w.join('×')}`).toBeLessThan(tol);
}

async function fresh(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    localStorage.clear();
    const dbs = (await indexedDB.databases?.()) ?? [];
    await Promise.all(dbs.map(d => new Promise(r => { if (!d.name) return r(0); const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = () => r(0); })));
  });
  await page.reload();
}

async function enterWorkshop(page: Page) {
  await page.getByRole('button', { name: 'Start building' }).click();
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => S(page, 's => s.view'), { timeout: 20_000 }).toBe('site');
  await page.evaluate(() => { const w = window as any; w.__svea.getState().apply({ t: 'enterBuilding', id: 'b_workshop' }); w.__svea.getState().set({ view: 'orbit' }); });
  await expect(page.getByRole('tab', { name: /In building/ })).toBeVisible();
  await page.waitForTimeout(1500);
  await page.keyboard.press('1');
  await page.getByRole('tab', { name: 'Library' }).click();
  await page.waitForTimeout(800);
}

/** Records the longest gap between 50 ms timer ticks: a frozen main thread shows up as a long gap. */
async function startProbe(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    clearInterval(w.__probe);
    w.__gap = 0;
    let last = performance.now();
    w.__probe = setInterval(() => { const n = performance.now(); w.__gap = Math.max(w.__gap, n - last); last = n; }, 50);
  });
}
const maxGap = (page: Page) => page.evaluate(() => Math.round((window as any).__gap as number));

interface Lib { id: string; name: string; size: { w: number; d: number; h: number }; file?: string; source: string; url: string }
const library = (p: Page) => S<Lib[]>(p, 's => s.project.library.map(a => ({ id: a.id, name: a.name, size: a.size, file: a.provenance.file, source: a.provenance.source, url: a.model.url || "" }))');

async function importCad(page: Page, file: string, timeout: number) {
  const before = (await library(page)).length;
  await startProbe(page);
  const t0 = Date.now();
  await page.locator('input[type=file][accept*=".stp"]').setInputFiles(file);
  const status = page.locator('[data-cad-status]');
  await expect(status, 'busy state is shown while reading').toBeVisible({ timeout: 5_000 });
  await expect.poll(async () => (await library(page)).length > before || (await page.locator('[role=alert]').count()) > 0, { timeout }).toBe(true);
  const ms = Date.now() - t0;
  const gap = await maxGap(page);
  const lib = await library(page);
  return { asset: lib.length > before ? lib[lib.length - 1] : null, ms, gap };
}

async function placeHeld(page: Page) {
  const n0 = await count(page);
  const box = (await page.locator('canvas').first().boundingBox())!;
  for (const [fx, fy] of [[0.55, 0.5], [0.6, 0.35], [0.5, 0.65], [0.7, 0.55], [0.45, 0.4]]) {
    const x = box.x + box.width * fx, y = box.y + box.height * fy;
    await page.mouse.move(x - 20, y - 20);
    await page.mouse.move(x, y, { steps: 4 });
    await page.waitForTimeout(250);
    await page.mouse.click(x, y);
    await page.waitForTimeout(400);
    if ((await count(page)) === n0 + 1) return true;
  }
  return false;
}

/** Large machines need open floor: clear the hall so placement is not refused for overlaps. */
const clearHall = (page: Page) => page.evaluate(() => {
  const st = (window as any).__svea.getState();
  st.apply([{ t: 'removeItems', ids: st.project.items.map((i: { id: string }) => i.id) }, { t: 'setZones', zones: [] }]);
});

async function checkCard(page: Page, assetId: string) {
  const item = await S<{ id: string; source: string } | null>(page, `s => { const i = s.project.items.find(i => i.assetId === ${JSON.stringify(assetId)}); return i ? { id: i.id, source: i.provenance.source } : null; }`);
  expect(item?.source).toBe('cad');
  await page.keyboard.press('Escape');
  await page.evaluate((id) => (window as any).__svea.setState({ selection: [id] }), item!.id);
  const card = page.locator('aside').filter({ hasText: 'Details' }).last();
  await expect(card).toBeVisible();
  await expect(card.getByText('CAD', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: /Details/ }).click();
  await expect(card.getByText(/ × .* m ·/)).toBeVisible();
  await expect(card.getByLabel('W', { exact: true }), 'CAD dimensions are locked').toHaveCount(0);
}

test.describe.configure({ mode: 'serial' });

test('CAD import: STEP and GLB become placeable assets with measured size', async ({ page }) => {
  // cad-source/ is local sample data (not in git); every step here reads it.
  test.skip(!fs.existsSync(CAD('Bench Vise.stp')), 'cad-source/ is not present');
  test.setTimeout(600_000);
  const pageErrors: string[] = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await fresh(page);
  await enterWorkshop(page);

  // Bench vise STEP
  const vise = await importCad(page, CAD('Bench Vise.stp'), 120_000);
  console.log(`bench vise: ${vise.ms} ms, longest main-thread gap ${vise.gap} ms`);
  expect(vise.asset, 'bench vise imported').not.toBeNull();
  expect(vise.asset!.source).toBe('cad');
  expectDims([vise.asset!.size.w, vise.asset!.size.d, vise.asset!.size.h].map(v => v * 1000), [104, 188, 59]);
  expect(await S(page, 's => s.placing && s.placing.id')).toBe(vise.asset!.id);
  await expect(page.locator(`[data-asset="${vise.asset!.id}"]`)).toBeVisible();
  expect(await placeHeld(page), 'bench vise placed by clicking the floor').toBe(true);
  await page.screenshot({ path: `${SHOTS}/imp1-vise.png` });
  await checkCard(page, vise.asset!.id);

  // CNC machine STEP (5 MB): reading must stay off the main thread
  await page.keyboard.press('Escape');
  await clearHall(page);
  const cnc = await importCad(page, CAD('CNC Machine VCS-530-C.stp'), 240_000);
  console.log(`cnc: ${cnc.ms} ms, longest main-thread gap ${cnc.gap} ms`);
  expect(cnc.asset, 'cnc imported').not.toBeNull();
  expectDims([cnc.asset!.size.w, cnc.asset!.size.d, cnc.asset!.size.h].map(v => v * 1000), [4624, 2788, 2925]);
  expect(cnc.gap, 'UI stays responsive during import').toBeLessThan(2500);
  expect(await S(page, 's => s.placing && s.placing.id')).toBe(cnc.asset!.id);
  expect(await placeHeld(page), 'cnc placed').toBe(true);
  await page.screenshot({ path: `${SHOTS}/imp2-cnc.png` });

  // GLB
  await page.keyboard.press('Escape');
  await clearHall(page);
  const glb = await importCad(page, path.resolve('public/models/bench-vise.glb'), 60_000);
  console.log(`glb: ${glb.ms} ms, gap ${glb.gap} ms`);
  expect(glb.asset, 'glb imported').not.toBeNull();
  expectDims([glb.asset!.size.w, glb.asset!.size.d, glb.asset!.size.h].map(v => v * 1000), [104, 188, 59], 0.03);
  expect(await placeHeld(page), 'glb placed').toBe(true);

  // A broken file explains itself and leaves the sidebar usable
  await page.keyboard.press('Escape');
  await page.locator('input[type=file][accept*=".stp"]').setInputFiles({ name: 'broken.stp', mimeType: 'application/octet-stream', buffer: Buffer.from('not a model') });
  const bad = page.locator('[role=alert]').filter({ hasText: 'Could not import "broken.stp"' });
  await expect(bad).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Import CAD' })).toBeEnabled();
  await bad.click();
  await expect(bad).toHaveCount(0);

  // Robot STEP (12 MB)
  const robot = await importCad(page, CAD('irb 120.STEP'), 240_000);
  console.log(`irb 120: ${robot.ms} ms, gap ${robot.gap} ms, ${robot.asset ? JSON.stringify(robot.asset.size) : 'failed'}`);
  expect(robot.asset, 'robot imported').not.toBeNull();
  expect(robot.gap).toBeLessThan(2500);

  // Very large STEP (21 MB): either succeeds or says why, and the page stays alive.
  // cad-source/ is local sample data (not in git), so this step runs only when the file is there.
  await page.keyboard.press('Escape');
  const weldFile = CAD('WELDING WORK BENCH.STEP');
  if (fs.existsSync(weldFile)) {
    const weld = await importCad(page, weldFile, 400_000);
    const alert = await page.locator('[role=alert]').allTextContents();
    console.log(`welding bench: ${weld.ms} ms, gap ${weld.gap} ms, ${weld.asset ? `ok ${JSON.stringify(weld.asset.size)}` : `error: ${alert.join(' | ')}`}`);
    expect(weld.asset || alert.some(t => /Could not import/.test(t)), 'result or a clear message').toBeTruthy();
    expect(weld.gap, 'no freeze during the large import').toBeLessThan(5000);
    expect(await page.evaluate(() => 1 + 1)).toBe(2);
    await page.screenshot({ path: `${SHOTS}/imp3-weld.png` });
  } else console.log('welding bench: skipped, cad-source/WELDING WORK BENCH.STEP not present');

  // A reload starts fresh at the start screen
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForFunction(() => (window as any).__svea, null, { timeout: 60_000 });
  expect(await page.evaluate(() => (window as any).__svea.getState().started)).toBe(false);

  expect(pageErrors).toEqual([]);
});

/** A 1000 × 500 mm B-spline surface patch (IGES entity 128), written column by column. */
function igesPatch(): string {
  const line = (data: string, section: string, n: number) => data.padEnd(72) + section + String(n).padStart(7);
  const S = [line('Surface patch', 'S', 1)];
  const G = ['1H,,1H;,4HTEST,8Hpatch.igs,4HTEST,4HTEST,32,38,6,308,15,4HTEST,1.,2,', '2HMM,1,1.,15H20260101.000000,1.E-06,1000.,4HTEST,4HTEST,11,0,', '15H20260101.000000;']
    .map((l, i) => line(l, 'G', i + 1));
  const P = ['128,1,1,1,1,0,0,1,0,0,0.,0.,1.,1.,0.,0.,1.,1.,1.,1.,1.,1.,0.,0.,', '0.,1000.,0.,0.,0.,500.,0.,1000.,500.,0.,0.,1.,0.,1.;']
    .map((l, i) => line(l.padEnd(64) + '1'.padStart(8), 'P', i + 1));
  const f8 = (v: (string | number)[]) => v.map(x => String(x).padStart(8)).join('');
  const D = [line(f8([128, 1, 0, 0, 0, 0, 0, 0, '00000000']), 'D', 1), line(f8([128, 0, 0, P.length, 0, '', '', '', 0]), 'D', 2)];
  const count = (c: string, n: number) => c + String(n).padStart(7, '0');
  const T = [line(count('S', S.length) + count('G', G.length) + count('D', D.length) + count('P', P.length), 'T', 1)];
  return [...S, ...G, ...D, ...P, ...T].join('\n') + '\n';
}

test('CAD import: IGES is read and a broken IGES explains itself', async ({ page }) => {
  test.setTimeout(180_000);
  await fresh(page);
  await enterWorkshop(page);
  const input = page.locator('input[type=file][accept*=".igs"]');
  const before = (await library(page)).length;
  await input.setInputFiles({ name: 'surface patch.igs', mimeType: 'application/octet-stream', buffer: Buffer.from(igesPatch()) });
  await expect.poll(async () => (await library(page)).length, { timeout: 120_000 }).toBe(before + 1);
  const asset = (await library(page)).at(-1)!;
  const mm = sorted([asset.size.w, asset.size.d, asset.size.h].map(v => v * 1000));
  expect(Math.abs(mm[2] - 1000)).toBeLessThan(5);
  expect(Math.abs(mm[1] - 500)).toBeLessThan(5);
  expect(asset.file).toBe('surface patch.igs');

  await page.keyboard.press('Escape');
  await input.setInputFiles({ name: 'broken.iges', mimeType: 'application/octet-stream', buffer: Buffer.from('not a model') });
  const bad = page.locator('[role=alert]').filter({ hasText: 'Could not import "broken.iges". This does not look like an IGES file.' });
  await expect(bad).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Import CAD' })).toBeEnabled();
});

test('Drawing import: PDF auto-detects the hall and equipment', async ({ page }) => {
  test.setTimeout(240_000);
  await fresh(page);
  await enterWorkshop(page);
  await page.getByRole('button', { name: 'Import drawing' }).click();
  const dlg = page.getByRole('dialog', { name: 'Import drawing' });
  await expect(dlg).toBeVisible();
  const t0 = Date.now();
  await dlg.locator('input[type=file]').setInputFiles(path.resolve('public/samples/workshop-layout.pdf'));
  await expect(dlg.getByText('Hall 22.00 × 13.00 m')).toBeVisible({ timeout: 60_000 });
  console.log(`pdf detection: ${Date.now() - t0} ms; ${await dlg.locator('p').first().textContent()}`);
  await page.screenshot({ path: `${SHOTS}/imp4-pdf.png` });
  await dlg.getByRole('button', { name: 'Continue' }).click();
  await expect(dlg.getByRole('radio', { name: /Import detected equipment/ })).toBeChecked();
  await dlg.getByRole('button', { name: 'Build hall' }).click();
  await expect(dlg).toHaveCount(0);
  expect(await S(page, 's => s.view'), 'lands inside the new hall').toBe('orbit');
  const hall = await S<{ w: number; d: number; n: number; drawing: number }>(page, 's => ({ w: s.project.hall.width, d: s.project.hall.depth, n: s.project.items.length, drawing: s.project.items.filter(i => i.provenance.source === "drawing").length })');
  console.log(`built hall ${hall.w} × ${hall.d}, ${hall.n} items (${hall.drawing} from drawing)`);
  expect(Math.abs(hall.w - 22)).toBeLessThan(0.05);
  expect(Math.abs(hall.d - 13)).toBeLessThan(0.05);
  expect(hall.drawing).toBeGreaterThanOrEqual(30);
  expect(hall.drawing).toBe(hall.n);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/imp5-pdf-built.png` });
});

test('Drawing import: PNG with two-point scale and a drawn hall', async ({ page }) => {
  test.setTimeout(180_000);
  await fresh(page);
  await enterWorkshop(page);
  await page.getByRole('button', { name: 'Import drawing' }).click();
  const dlg = page.getByRole('dialog', { name: 'Import drawing' });
  await dlg.locator('input[type=file]').setInputFiles(path.resolve('public/samples/workshop-plan.png'));
  await expect(dlg.getByText('Click one end of a known length.')).toBeVisible({ timeout: 30_000 });
  const svg = dlg.locator('svg[data-tool]');
  const b = (await svg.boundingBox())!;
  // Fractions of the image: the 22 m dimension line and the hall's outer walls.
  const at = (fx: number, fy: number) => ({ x: b.x + b.width * fx, y: b.y + b.height * fy });
  const d0 = at(168 / 2000, 180 / 1414), d1 = at(1831 / 2000, 180 / 1414);
  await page.mouse.click(d0.x, d0.y);
  await page.mouse.click(d1.x, d1.y);
  await dlg.getByLabel('Length').fill('22');
  await dlg.getByRole('button', { name: 'Apply' }).click();
  await expect(dlg.getByText('Drag across the hall.')).toBeVisible();
  const h0 = at(167 / 2000, 226 / 1414), h1 = at(1832 / 2000, 1210 / 1414);
  await page.mouse.move(h0.x, h0.y);
  await page.mouse.down();
  await page.mouse.move((h0.x + h1.x) / 2, (h0.y + h1.y) / 2, { steps: 5 });
  await page.mouse.move(h1.x, h1.y, { steps: 5 });
  await page.mouse.up();
  await page.screenshot({ path: `${SHOTS}/imp6-png.png` });
  await dlg.getByRole('button', { name: 'Continue' }).click();
  await dlg.getByRole('radio', { name: /Empty hall/ }).check();
  await dlg.getByRole('button', { name: 'Build hall' }).click();
  await expect(dlg).toHaveCount(0);
  const hall = await S<{ w: number; d: number; n: number; u: boolean }>(page, 's => ({ w: s.project.hall.width, d: s.project.hall.depth, n: s.project.items.length, u: !!s.project.underlay })');
  console.log(`png hall ${hall.w} × ${hall.d}`);
  expect(Math.abs(hall.w - 22) / 22).toBeLessThan(0.02);
  expect(Math.abs(hall.d - 13) / 13).toBeLessThan(0.02);
  expect(hall.u).toBe(true);
  expect(hall.n).toBe(0);
});

import { chromium } from 'playwright';
const OUT = 'C:/Users/shafe/AppData/Local/Temp/claude/fab129c6516b3d23/1eb68b6d-e63a-4c6b-bc0c-4cf30953d8d7/scratchpad/critic/';
const URL = 'http://127.0.0.1:5197';
const wait = ms => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
for (const [w, h] of [[1366, 768], [1920, 1080]]) {
  const tag = `${w}`;
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('pageerror', e.message));
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle' });
  await wait(2500);
  await page.screenshot({ path: OUT + tag + '-01start.png' });
  // blank hall form
  await page.getByRole('button', { name: 'Blank hall' }).click();
  await wait(400);
  await page.screenshot({ path: OUT + tag + '-01bblank.png' });
  await page.getByRole('button', { name: 'Open sample workshop' }).click();
  await wait(5000);
  await page.screenshot({ path: OUT + tag + '-02editor.png' });
  // hover library row
  await page.locator('[data-asset]').nth(5).hover();
  await wait(800);
  await page.screenshot({ path: OUT + tag + '-02bpeek.png' });
  await page.mouse.move(w * 0.6, h * 0.5);
  // overflow menu
  await page.getByRole('button', { name: 'More' }).click();
  await wait(400);
  await page.screenshot({ path: OUT + tag + '-03more.png' });
  await page.getByRole('menuitem', { name: 'Shortcuts' }).click();
  await wait(400);
  await page.screenshot({ path: OUT + tag + '-03bkeys.png' });
  await page.keyboard.press('Escape');
  await wait(300);
  // share
  await page.getByRole('button', { name: 'Share' }).click();
  await wait(400);
  await page.screenshot({ path: OUT + tag + '-04share.png' });
  await page.keyboard.press('Escape');
  await wait(300);
  // score
  await page.getByRole('button', { name: /Layout score/ }).click();
  await wait(500);
  await page.screenshot({ path: OUT + tag + '-05score.png' });
  await page.keyboard.press('Escape');
  await wait(300);
  // assistant
  await page.mouse.click(w * 0.97, h * 0.5);
  await wait(200);
  await page.keyboard.press('/');
  await wait(600);
  await page.screenshot({ path: OUT + tag + '-06ask.png' });
  await page.keyboard.type('Move M4 next to M3');
  await page.keyboard.press('Enter');
  await wait(2500);
  await page.screenshot({ path: OUT + tag + '-06bask-result.png' });
  await page.keyboard.press('Escape');
  await wait(400);
  // select
  await page.evaluate(() => window.__svea.getState().select(['it_m1']));
  await wait(900);
  await page.screenshot({ path: OUT + tag + '-07select.png' });
  await page.getByRole('button', { name: 'Details' }).click().catch(e => console.log('no details', e.message));
  await wait(600);
  await page.screenshot({ path: OUT + tag + '-07bdetails.png' });
  // multi select
  await page.evaluate(() => window.__svea.getState().select(['it_m1', 'it_m2', 'it_m3']));
  await wait(700);
  await page.screenshot({ path: OUT + tag + '-07cmulti.png' });
  await page.evaluate(() => window.__svea.getState().select([]));
  // in hall tab
  await page.getByRole('tab', { name: /In hall/ }).click();
  await wait(500);
  await page.screenshot({ path: OUT + tag + '-08inhall.png' });
  await page.getByRole('tab', { name: 'Library' }).click();
  // plan
  await page.getByRole('tab', { name: 'Plan' }).click();
  await wait(2500);
  await page.screenshot({ path: OUT + tag + '-09plan.png' });
  // walk
  await page.getByRole('tab', { name: 'Walk' }).click();
  await wait(3000);
  await page.screenshot({ path: OUT + tag + '-10walk.png' });
  await page.getByRole('tab', { name: '3D' }).click().catch(() => {});
  await wait(1500);
  // xray + flow
  await page.keyboard.press('x');
  await wait(1200);
  await page.screenshot({ path: OUT + tag + '-11xray.png' });
  await page.keyboard.press('x');
  // measure tool
  await page.keyboard.press('m');
  await wait(600);
  await page.screenshot({ path: OUT + tag + '-12measure.png' });
  await page.keyboard.press('v');
  // pick an asset (placing state)
  await page.locator('[data-asset]').nth(5).click();
  await page.mouse.move(w * 0.6, h * 0.6);
  await wait(1200);
  await page.screenshot({ path: OUT + tag + '-13placing.png' });
  await page.keyboard.press('Escape');
  // flow panel via menu
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Flow details' }).click();
  await wait(1200);
  await page.screenshot({ path: OUT + tag + '-14flowpanel.png' });
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Versions' }).click();
  await wait(1200);
  await page.screenshot({ path: OUT + tag + '-15versions.png' });
  // dark
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /Dark/ }).click();
  await wait(1500);
  await page.screenshot({ path: OUT + tag + '-16dark.png' });
  await ctx.close();
}
await browser.close();
console.log('done');

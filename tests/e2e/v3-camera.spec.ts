// v3-camera: the 3D town's outdoor camera follows the player on the square and off it, with no jump at its edge
// (it used to rest on the square's middle and recentre when the player crossed the edge). Project `v3` only.
import { expect, test } from '@playwright/test';
import { makeBots } from '../support/bot';
import { FrameTap, setE2eWorld, v3Context, v3Shot, waitV3Ready } from './helpers';

test.beforeAll(() => setE2eWorld('v3'));
test.afterAll(() => setE2eWorld('v2'));

test('v3 camera: walking across and off the square, the view follows without jumping', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const url = baseURL!;
  const [hostBot] = await makeBots(1, 'Cam ', url, url.replace(/^http/, 'ws'));
  const id = await hostBot!.createLobby('v3 camera', 15, true, { world: 'v3' });
  await hostBot!.join(id, 'storyteller');
  const ctx = await v3Context(browser);
  const page = await ctx.newPage();
  const tap = new FrameTap('cam', page);
  try {
    expect((await page.request.post(`${url}/api/auth/create`, { data: { displayName: 'Walker' } })).ok()).toBe(true);
    await page.goto(`${url}/lobby/${id}`);
    await tap.until(() => tap.last('lobby:view')?.youPid, 30_000, 'lobby:view');
    await waitV3Ready(page, 240_000, 'cam');
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      const w = window as any;
      (document.activeElement as HTMLElement | null)?.blur();
      w.__walk = [];
      w.__walkTimer = setInterval(() => {
        const c = w.__ctCamera.camera3d();
        const me = w.__ctCamera.me();
        w.__walk.push({ t: Math.round(performance.now()), cx: c.X, cz: c.Z, mx: me.x / 16, mz: (me.y - 10) / 16, mode: c.mode });
      }, 50);
    });
    await v3Shot(page, 'v3-camera-start.png');
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(6000);
    await page.keyboard.up('ArrowRight');
    await page.waitForTimeout(1500);
    await v3Shot(page, 'v3-camera-end.png');
    const rows = (await page.evaluate(() => (clearInterval((window as any).__walkTimer), (window as any).__walk))) as { t: number; cx: number; cz: number; mx: number; mz: number; mode: string }[];
    const first = rows[0]!;
    const last = rows.at(-1)!;
    let maxStep = 0;
    for (let i = 1; i < rows.length; i++) {
      const ms = Math.max(50, rows[i]!.t - rows[i - 1]!.t);
      maxStep = Math.max(maxStep, (Math.hypot(rows[i]!.cx - rows[i - 1]!.cx, rows[i]!.cz - rows[i - 1]!.cz) / ms) * 1000);
    }
    const lag = Math.max(...rows.map((r) => Math.abs(r.cx - r.mx)));
    const walk = Math.abs(last.mx - first.mx);
    console.log(`[v3-camera] ${JSON.stringify({ first, last, walkedM: +walk.toFixed(2), maxCameraMps: +maxStep.toFixed(2), maxLagM: +lag.toFixed(2), n: rows.length })}`);
    // the square: PLAZA (22.5, 19.5) m, radius 9 m x 1.08 (input/camera.ts onSquare)
    const fromMiddle = (r: { mx: number; mz: number }) => Math.hypot(r.mx - 22.5, r.mz + 0.125 - 19.5);
    expect(fromMiddle(first), 'starts on the square').toBeLessThan(9.72);
    expect(fromMiddle(last), 'walked off the square').toBeGreaterThan(9.72);
    expect(Math.abs(last.cx - last.mx), 'ends centred on the player').toBeLessThan(0.5);
    expect(lag, 'never far from the player on the way').toBeLessThan(3);
  } finally {
    await ctx.close();
    await hostBot!.leave();
  }
});

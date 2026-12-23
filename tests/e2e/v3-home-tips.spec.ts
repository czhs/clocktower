// v3-home-tips: a player waiting at home gets tips (what is happening, their character, how things work), on a
// computer and on a phone. They step aside for the Storyteller's visit, and stay hidden once hidden.
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Bot, makeBots } from '../support/bot';
import { FrameTap, setE2eWorld, v3Context, waitV3Ready } from './helpers';

test.beforeAll(() => setE2eWorld('v3'));
test.afterAll(() => setE2eWorld('v2'));

const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.resolve(`test-results/v3-grimoire/${name}.png`) });
};

for (const phone of [false, true])
  test(`v3 home tips (${phone ? 'phone' : 'computer'})`, async ({ browser, baseURL }) => {
    test.setTimeout(240_000);
    const url = baseURL!;
    const ws = url.replace(/^http/, 'ws');
    const ctx = await v3Context(browser, phone ? { viewport: { width: 390, height: 844 }, phone: true } : { viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const tap = new FrameTap('alice', page);
    let bots: Bot[] = [];
    try {
      expect((await page.request.post(`${url}/api/auth/create`, { data: { displayName: 'Alice' } })).ok()).toBe(true);
      bots = await makeBots(5, phone ? 'Pip ' : 'Vil ', url, ws);
      const st = bots[0]!;
      const id = await st.createLobby('Tips town', 10, true, { world: 'v3' });
      await st.join(id, 'storyteller');
      for (const b of bots.slice(1)) {
        await b.join(id);
        b.send('lobby:ready', { ready: true });
      }
      await page.goto(`${url}/lobby/${id}`);
      await waitV3Ready(page, 200_000, 'alice');
      if (phone) await shot(page, 'tips-lobby-phone');
      await page.getByRole('button', { name: "I'm ready" }).click();
      st.send('st:command', { type: 'prepare', prepare: { story: { storyId: 'tb-lantern', playerCount: 5 } } });
      await tap.until(() => (tap.last('lobby:view') as any)?.startBlockers?.length === 0, 10_000, 'can start');
      st.send('lobby:start', {});
      const gv = () => tap.last('game:view') as any;
      await tap.until(() => gv()?.phase === 'setup', 10_000, 'started');
      st.send('st:command', { type: 'begin_first_night' });
      await tap.until(() => gv()?.phase === 'first_night' && gv().you.role, 15_000, 'first night');

      const tips = page.getByRole('group', { name: 'Tips' });
      await expect(tips).toContainText('It is night', { timeout: 15_000 });
      await tips.getByRole('button', { name: 'Next' }).click();
      await expect(tips).toContainText('You are the');
      await expect(tips).toContainText(/Tip 2 of \d+/);
      if (!phone) await expect(tips.getByRole('button', { name: 'Hide tips' })).toBeInViewport();
      await shot(page, `tips-night${phone ? '-phone' : ''}`);

      // every toolbar button has its word; a phone folds them into Menu
      if (phone) await page.getByRole('button', { name: 'Menu' }).click();
      for (const t of ['Rules', 'Settings', 'How to play', 'Leave']) await expect(page.locator('.ct-toolbar').getByText(t, { exact: true })).toBeVisible();
      if (phone) await page.locator('.ct-tb-menu').click();

      // the Storyteller comes in: the tips make room, and come back after
      st.send('st:command', { type: 'visit_home', seat: gv().you.seat });
      await tap.until(() => gv().storytellerVisitingYou, 10_000, 'visited');
      await expect(tips).toBeHidden();
      st.send('st:command', { type: 'leave_home' });
      await expect(tips).toBeVisible({ timeout: 10_000 });
      await tips.getByRole('button', { name: 'Hide tips' }).click();
      await expect(tips).toBeHidden();
      await page.getByRole('button', { name: 'Show tips' }).click();
      await expect(tips).toBeVisible();
    } finally {
      await ctx.close();
      for (const b of bots) await b.leave().catch(() => undefined);
    }
  });

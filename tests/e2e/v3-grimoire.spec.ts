// v3-grimoire: the Storyteller's Grimoire online. A browser Storyteller sets the story in the lobby (the start
// waits for exactly that many players), then runs the first night from the Grimoire: the middle button always
// holds the next step, Visit teleports into the right house, tokens and states land on seats. Players are bots.
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Bot, makeBots } from '../support/bot';
import { FrameTap, setE2eWorld, v3Context, waitV3Ready } from './helpers';

test.beforeAll(() => setE2eWorld('v3'));
test.afterAll(() => setE2eWorld('v2'));

const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.resolve(`test-results/v3-grimoire/${name}.png`) });
};

test('v3 grimoire: story in the lobby, exact count, night guide with visits', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const url = baseURL!;
  const ctx = await v3Context(browser, { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const tap = new FrameTap('st', page);
  let bots: Bot[] = [];
  try {
    expect((await page.request.post(`${url}/api/auth/create`, { data: { displayName: 'Teller' } })).ok()).toBe(true);
    const lr = await page.request.post(`${url}/api/lobbies`, { data: { name: 'Grimoire town', maxPlayers: 15, takeStoryteller: true, world: 'v3' } });
    const id = ((await lr.json()) as { lobby: { id: string } }).lobby.id;
    await page.goto(`${url}/lobby/${id}`);
    await waitV3Ready(page, 240_000, 'st');
    bots = await makeBots(7, 'Villager ', url, url.replace(/^http/, 'ws'));
    for (const b of bots.slice(0, 6)) {
      await b.join(id);
      b.send('lobby:ready', { ready: true });
    }

    // ---- the lobby: a clearly labelled button, a story, an exact count
    await page.getByRole('button', { name: 'Open Grimoire' }).click();
    const book = page.getByRole('dialog', { name: 'Grimoire' });
    await shot(page, '01-lobby-empty');
    await book.getByRole('radio', { name: /Lantern Lit/ }).click();
    await tap.until(() => (tap.last('lobby:view') as any)?.stPrepare?.story, 10_000, 'story set');
    await book.getByRole('slider').fill('7');
    await expect(book.getByRole('status')).toContainText('1 more needed');
    await shot(page, '02-lobby-story');
    // practice: the real panel on a pretend deal, then back to the story
    await book.getByText('Timers, table rules and practice').click();
    await shot(page, '02b-lobby-extras');
    await book.getByRole('button', { name: /practi[cs]e/i }).first().click();
    await expect(page.locator('.cts-practice')).toBeVisible();
    await shot(page, '02c-practice');
    await page.locator('.cts-practice-banner').getByRole('button').first().click();
    await book.getByRole('button', { name: 'Done' }).click();
    const start = page.getByRole('button', { name: 'Start game' });
    await expect(start).toBeDisabled();
    await expect(page.getByText('The story needs exactly 7 players (have 6)').first()).toBeVisible();
    await shot(page, '03-lobby-blocked');
    await bots[6]!.join(id);
    bots[6]!.send('lobby:ready', { ready: true });
    await expect(start).toBeEnabled({ timeout: 10_000 });
    await start.click();

    // ---- the game opens with the Grimoire: everyone is dealt
    await expect(book).toBeVisible({ timeout: 20_000 });
    const gv = () => tap.last('game:view') as any;
    await tap.until(() => gv()?.charactersAssigned, 10_000, 'dealt');
    await expect(book.locator('[data-seat]')).toHaveCount(7);
    await shot(page, '04-setup');

    // drag a state token onto a seat, tap-tap a reminder
    const seat = (n: number) => book.locator(`[data-seat="${n}"]`);
    const from = (await book.locator('.ctg-tray').getByRole('button', { name: 'Poisoned' }).boundingBox())!;
    const to = (await seat(2).boundingBox())!;
    await page.mouse.move(from.x + 20, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + 40, { steps: 8 });
    await page.mouse.up();
    await tap.until(() => gv().grimoire.find((g: any) => g.seat === 2).poisoned, 5000, 'poisoned by drag');
    await book.locator('.ctg-tray').getByRole('button', { name: 'Mad' }).click();
    await seat(3).locator('.tb-token-main').click();
    await tap.until(() => gv().grimoire.find((g: any) => g.seat === 3).reminders.includes('Mad'), 5000, 'reminder by tap');

    // swap two characters: nobody is dealt twice
    const before = gv().grimoire.map((g: any) => g.character).sort();
    const other = gv().grimoire.find((g: any) => g.seat === 1).character;
    await seat(0).locator('.tb-token-main').click();
    await book.locator('.ctg-card select').selectOption(other);
    await shot(page, '05-seat-card');
    await book.getByRole('button', { name: /^Swap with/ }).click();
    await tap.until(() => gv().grimoire.find((g: any) => g.seat === 0).character === other, 5000, 'swapped');
    await tap.until(() => JSON.stringify(gv().grimoire.map((g: any) => g.character).sort()) === JSON.stringify(before), 5000, 'same cast');
    await tap.until(() => gv().grimoire.find((g: any) => g.seat === 3).reminders.includes('Mad'), 5000, 'tokens survive a swap');
    await page.keyboard.press('Escape');

    // ---- the first night, from the middle button
    await book.locator('.ctg-middle').getByRole('button', { name: /bedtime bell/ }).click();
    await tap.until(() => gv().phase === 'bedtime', 10_000, 'bedtime');
    const middle = book.locator('.ctg-middle');
    await middle.getByRole('button', { name: /first night|the night/i }).click();
    const yes = middle.getByRole('button', { name: 'Yes' });
    if (await yes.isVisible().catch(() => false)) await yes.click();
    await tap.until(() => gv().phase === 'first_night', 20_000, 'first night');
    while (await middle.getByRole('button', { name: /^Next, no visit needed/ }).count()) {
      const open = gv().nightQueue.filter((s: any) => s.seat === null && s.status !== 'resolved').length;
      await middle.getByRole('button').click();
      await tap.until(() => gv().nightQueue.filter((s: any) => s.seat === null && s.status !== 'resolved').length < open, 5000, 'info given');
    }
    await shot(page, '06-night');
    const next = middle.getByRole('button', { name: /Visit/ });
    const name = /Visit (.+)$/.exec((await next.innerText()).trim())![1]!;
    const seatNo = gv().players.find((p: any) => p.name === name).seat;
    await expect(seat(seatNo)).toHaveClass(/ctg-next/);
    await next.click();
    await tap.until(() => gv().visitingSeat === seatNo, 10_000, 'in their house');
    await expect(book).toBeHidden(); // the town and the guide, on this visit
    await expect(page.locator('.cts-visit.here')).toBeVisible();
    await page.waitForTimeout(2500);
    await shot(page, '07-visit');

    // the shortcut brings it back; any other seat can be visited too, in any order
    await page.keyboard.press('g');
    await expect(book).toBeVisible();
    const any = (seatNo + 3) % 7;
    await seat(any).getByRole('button', { name: 'Visit' }).click();
    await tap.until(() => gv().visitingSeat === any, 10_000, 'visited another seat');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.keyboard.press('g');
    await expect(book).toBeVisible();
    await shot(page, '08-phone');
    await expect(middle).toBeInViewport();
    expect(await page.evaluate(() => document.querySelector('.ctg')!.scrollWidth <= innerWidth), 'no sideways scroll on a phone').toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
    for (const b of bots) await b.leave().catch(() => undefined);
  }
});

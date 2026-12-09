// Table mode (in-person companion): create, join, claim, flip; secrecy of the per-viewer views.
import { Client, type Room } from 'colyseus.js';
import { afterAll, describe, expect, it } from 'vitest';
import type { TablePlayerView, TableStView } from '../../packages/protocol/src/index.js';
import { makeBots } from '../support/bot.js';
import { eventually, suiteServer } from '../support/suite.js';

const { server } = await suiteServer();
const rooms: Room[] = [];
afterAll(async () => {
  await Promise.all(rooms.map((r) => r.leave(true).catch(() => undefined)));
});

describe('table mode', () => {
  it('deals a random coin on seat claim, flips once, and the Storyteller sees who flipped what', async () => {
    const [st, a, b] = await makeBots(3, 'tbl', server.url, server.wsUrl);
    const created = await st!.api.req<{ code: string }>('POST', '/api/tables', { script: 'bad-moon-rising', playerCount: 5, storyId: 'bmr-plague' });
    expect(created.status).toBe(201);
    const code = created.body.code;
    const views = new Map<string, any>();
    const join = async (bot: typeof st, key: string) => {
      const t = await bot!.api.req<{ roomId: string; ticket: string }>('POST', `/api/tables/${code.toLowerCase()}/ticket`, {});
      expect(t.status).toBe(200);
      const room = await new Client(server.wsUrl).joinById(t.body.roomId, { ticket: t.body.ticket });
      room.onMessage('table:view', (v) => views.set(key, v));
      room.onMessage('table:error', () => undefined);
      rooms.push(room);
      return room;
    };
    const rs = await join(st, 'st');
    const ra = await join(a, 'a');
    const rb = await join(b, 'b');
    await eventually(() => views.get('st')?.role === 'storyteller' && views.get('a')?.role === 'player' && views.get('b'));
    ra.send('table:claim', { seat: 2 }); // no name yet: refused
    await new Promise((r) => setTimeout(r, 300));
    expect((views.get('a') as TablePlayerView).seat).toBeNull();
    ra.send('table:name', { name: 'Alice Real' });
    rb.send('table:name', { name: 'Bob Real' });
    await eventually(() => (views.get('a') as TablePlayerView).name === 'Alice Real' && (views.get('b') as TablePlayerView).name === 'Bob Real');
    ra.send('table:claim', { seat: 2 });
    rb.send('table:claim', { seat: 2 }); // taken: refused
    await eventually(() => (views.get('a') as TablePlayerView).seat === 2);
    rb.send('table:claim', { seat: 4 });
    await eventually(() => (views.get('b') as TablePlayerView).seat === 4);
    const pa = views.get('a') as TablePlayerView;
    expect(pa.character).toBeNull(); // not flipped yet: nothing revealed
    ra.send('table:flip', {});
    await eventually(() => (views.get('a') as TablePlayerView).character !== null);
    const after = views.get('a') as TablePlayerView;
    expect(after.flipped).toBe(true);
    // B never learns A's character
    expect(JSON.stringify(views.get('b'))).not.toContain(after.character!);
    const sv = await eventually(() => {
      const v = views.get('st') as TableStView;
      return v.seats[1]!.flipped ? v : null;
    });
    expect(sv!.seats[1]!.shown).toBe(after.character);
    expect(sv!.seats[1]!.name).toBe('Alice Real');
    expect(sv!.seats[3]!.flipped).toBe(false);
    expect(sv!.bag.length).toBe(5);
    // notes are Storyteller-only
    rs.send('table:st', { op: 'note_add', x: 0.5, y: 0.5, text: 'poisoned' });
    await eventually(() => (views.get('st') as TableStView).notes.length === 1);
    ra.send('table:st', { op: 'note_add', x: 0.1, y: 0.1, text: 'hack' });
    await new Promise((r) => setTimeout(r, 300));
    expect((views.get('st') as TableStView).notes.length).toBe(1);
    expect(JSON.stringify(views.get('a'))).not.toContain('poisoned');
  });

  it('rejects unknown codes', async () => {
    const [x] = await makeBots(1, 'tbl2', server.url, server.wsUrl);
    const t = await x!.api.req('POST', '/api/tables/ZZZZ/ticket', {});
    expect(t.status).toBe(404);
  });
});

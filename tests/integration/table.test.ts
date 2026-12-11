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
    // flip back face down: the character leaves A's view, the Storyteller still knows A has seen it
    ra.send('table:flip', { up: false });
    await eventually(() => (views.get('a') as TablePlayerView).character === null && (views.get('a') as TablePlayerView).seen);
    await eventually(() => (views.get('st') as TableStView).seats[1]!.flipped === false && (views.get('st') as TableStView).seats[1]!.seen);
    // poisoned is a Storyteller-only marker
    rs.send('table:st', { op: 'poison', seat: 2, poisoned: true });
    await eventually(() => (views.get('st') as TableStView).seats[1]!.poisoned);
    expect(JSON.stringify(views.get('a'))).not.toContain('poison');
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

describe('table mode: the Storyteller sets the table', () => {
  it('custom bag, set a seat character (seated and empty), move seats', async () => {
    const [st, a] = await makeBots(2, 'tbl3', server.url, server.wsUrl);
    const bad = await st!.api.req('POST', '/api/tables', { script: 'trouble-brewing', playerCount: 5, storyId: 'custom', characters: ['imp', 'chef'] });
    expect(bad.status).toBe(400);
    const characters = ['imp', 'poisoner', 'chef', 'empath', 'monk'];
    const created = await st!.api.req<{ code: string }>('POST', '/api/tables', { script: 'trouble-brewing', playerCount: 5, storyId: 'custom', characters });
    expect(created.status).toBe(201);
    const views = new Map<string, any>();
    const join = async (bot: typeof st, key: string) => {
      const t = await bot!.api.req<{ roomId: string; ticket: string }>('POST', `/api/tables/${created.body.code}/ticket`, {});
      const room = await new Client(server.wsUrl).joinById(t.body.roomId, { ticket: t.body.ticket });
      room.onMessage('table:view', (v) => views.set(key, v));
      room.onMessage('table:error', () => undefined);
      rooms.push(room);
      return room;
    };
    const rs = await join(st, 'st');
    const ra = await join(a, 'a');
    await eventually(() => views.get('st') && views.get('a'));
    expect([...(views.get('st') as TableStView).bag].sort()).toEqual([...characters].sort());
    // empty seat 3 set to Monk: whoever sits there gets the Monk
    rs.send('table:st', { op: 'set_char', seat: 3, character: 'monk' });
    await eventually(() => (views.get('st') as TableStView).seats[2]!.planned);
    ra.send('table:name', { name: 'Ann' });
    ra.send('table:claim', { seat: 3 });
    ra.send('table:flip', {});
    await eventually(() => (views.get('a') as TablePlayerView).character === 'monk');
    // seated + flipped: set to Empath -> face-down again, then flips to Empath
    rs.send('table:st', { op: 'set_char', seat: 3, character: 'empath' });
    await eventually(() => (views.get('a') as TablePlayerView).flipped === false);
    ra.send('table:flip', {});
    await eventually(() => (views.get('a') as TablePlayerView).character === 'empath');
    expect((views.get('st') as TableStView).bag.filter((c) => c === 'empath').length).toBe(1);
    // empty seat 4: a random character from the bag, then unassigned again
    rs.send('table:st', { op: 'plan_random', seat: 4 });
    await eventually(() => (views.get('st') as TableStView).seats[3]!.planned);
    const drawn = (views.get('st') as TableStView).seats[3]!.character!;
    expect((views.get('st') as TableStView).undealt).toContain(drawn);
    rs.send('table:st', { op: 'unplan', seat: 4 });
    await eventually(() => !(views.get('st') as TableStView).seats[3]!.planned);
    // a player without a phone, added by the Storyteller in seat 1, then a reminder token
    rs.send('table:st', { op: 'add_player', seat: 1, name: 'Grandpa' });
    await eventually(() => (views.get('st') as TableStView).seats[0]!.local && (views.get('st') as TableStView).seats[0]!.character !== null);
    expect(JSON.stringify(views.get('st'))).not.toContain(a!.name); // no account ids / bot names in the ST view
    rs.send('table:st', { op: 'note_add', kind: 'token', text: 'Poisoned', character: 'poisoner', x: 0.2, y: 0.2 });
    await eventually(() => (views.get('st') as TableStView).notes.some((n) => n.kind === 'token' && n.character === 'poisoner'));
    // the bag: add a character mid-game, then take it out again
    const undealt0 = (views.get('st') as TableStView).undealt.length;
    rs.send('table:st', { op: 'bag_add', character: 'soldier' });
    await eventually(() => (views.get('st') as TableStView).undealt.length === undealt0 + 1);
    rs.send('table:st', { op: 'bag_remove', character: 'soldier' });
    await eventually(() => (views.get('st') as TableStView).undealt.length === undealt0);
    // a Traveller added mid-game gets a new seat
    const before = (views.get('st') as TableStView).seats.length;
    rs.send('table:st', { op: 'add_traveller', character: 'beggar', name: 'Visitor' });
    await eventually(() => (views.get('st') as TableStView).seats.length === before + 1);
    expect((views.get('st') as TableStView).seats[before]!.character).toBe('beggar');
    // players can move after looking (their coin goes with them)
    ra.send('table:claim', { seat: 2 });
    await eventually(() => (views.get('a') as TablePlayerView).seat === 2);
    expect((views.get('a') as TablePlayerView).seen).toBe(true);
    ra.send('table:claim', { seat: 3 });
    await eventually(() => (views.get('a') as TablePlayerView).seat === 3);
    // the Storyteller seats someone into an empty seat
    const aid = (views.get('st') as TableStView).seats[2]!.id!;
    rs.send('table:st', { op: 'place', seat: 4, id: aid });
    await eventually(() => (views.get('a') as TablePlayerView).seat === 4);
    rs.send('table:st', { op: 'place', seat: 3, id: aid });
    await eventually(() => (views.get('a') as TablePlayerView).seat === 3);
    // move seat 3 -> 5
    rs.send('table:st', { op: 'move', from: 3, to: 5 });
    await eventually(() => (views.get('a') as TablePlayerView).seat === 5);
    expect((views.get('st') as TableStView).seats[4]!.name).toBe('Ann');
  });
});

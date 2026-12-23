// (online grimoire) The story the Storyteller sets in the lobby, through the REAL server: only the count is
// public, the game starts with exactly that many players, and they are dealt exactly those characters.
import type { LobbySummary, StorytellerGameView } from '@ct/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, makeAccount, startTestServer, TestClient, waitFor, type TestServer } from '../src/rooms/testkit.js';
import { startBlockers } from '../src/rooms/memberUtil.js';
import { resolveStory } from '../src/game/index.js';

const PORT = 3319; // rules-storyteller range
let srv: TestServer;
const clients: TestClient[] = [];

beforeAll(async () => {
  srv = await startTestServer(PORT, { rateLimits: { ticket: { capacity: 200, refillPerSec: 200 }, createLobby: { capacity: 50, refillPerSec: 50 } }, env: { REQUIRE_STORY: 'true' } });
}, 30_000);
afterAll(async () => {
  await Promise.all(clients.map((c) => c.leave(true)));
  await srv?.close();
}, 30_000);

async function join(lobbyId: string, label: string, cookie?: string, intent: 'player' | 'storyteller' = 'player') {
  const acct = cookie ? { cookie } : await makeAccount(srv, label);
  const c = await TestClient.join(srv, acct.cookie, lobbyId, intent, label);
  clients.push(c);
  await c.view();
  return c;
}

describe('start rule', () => {
  const players = (n: number) => Array.from({ length: n }, () => ({ connected: true, ready: true }));
  const base = { waiting: true, maxPlayers: 15, storyteller: { connected: true } };
  it('exactly as many players as the story has characters', () => {
    expect(startBlockers({ ...base, players: players(8), storyPlayers: 9 })).toEqual(['The story needs exactly 9 players (have 8)']);
    expect(startBlockers({ ...base, players: players(10), storyPlayers: 9 })).toEqual(['The story needs exactly 9 players (have 10)']);
    expect(startBlockers({ ...base, players: players(9), storyPlayers: 9 })).toEqual([]);
  });
  it('no story yet blocks a human game; automatic games have no story rule', () => {
    expect(startBlockers({ ...base, players: players(7), storyPlayers: null }).join()).toMatch(/has not set the story/);
    expect(startBlockers({ ...base, players: players(7) })).toEqual([]);
  });
});

describe('resolveStory', () => {
  it('every size of preset, random and custom; refuses bad picks', () => {
    for (let n = 5; n <= 15; n++) {
      for (const storyId of ['tb-lantern', 'tb-chalice', 'random']) expect(new Set(resolveStory('trouble-brewing', { storyId, playerCount: n }).characters).size).toBe(n);
    }
    expect(() => resolveStory('bad-moon-rising', { storyId: 'tb-lantern', playerCount: 7 })).toThrow(/not on this script/);
    expect(() => resolveStory('custom', { storyId: 'random', playerCount: 7 })).toThrow(/custom script/);
    expect(() => resolveStory('trouble-brewing', { storyId: 'custom', playerCount: 6, characters: ['imp', 'poisoner', 'chef', 'empath', 'monk'] })).toThrow(/exactly 6/);
    expect(resolveStory('custom', { storyId: 'custom', playerCount: 5, characters: ['po', 'poisoner', 'chef', 'oracle', 'sailor'] }).characters).toHaveLength(5);
  });
});

describe('the story of a lobby (real server)', () => {
  it('blocks until the count matches, stays secret, then deals exactly those characters', async () => {
    const host = await makeAccount(srv, 'Host');
    const r = await api<{ lobby: LobbySummary }>(srv, 'POST', '/api/lobbies', { cookie: host.cookie, body: { name: 'Story town', maxPlayers: 10 } });
    const id = r.body.lobby.id;
    const h = await join(id, 'Host', host.cookie); // the host plays; someone else tells the story
    const st = await join(id, 'Teller', undefined, 'storyteller');
    const ps = [h];
    for (let i = 1; i < 5; i++) ps.push(await join(id, `P${i}`));
    for (const p of ps) p.send('lobby:ready', { ready: true });
    const none = await h.view((v) => v.members.filter((m) => m.ready).length === 5, 5000);
    expect(none.canStart).toBe(false);
    expect(none.startBlockers.join()).toMatch(/has not set the story/);

    // the Storyteller (not the host) may switch the script, and nothing else
    st.send('lobby:settings', { name: 'Hijacked' });
    expect((await waitFor(() => st.of('error').find((e) => e.for === 'lobby:settings'), 3000, 'settings refused')).code).toBe('forbidden');
    st.send('lobby:settings', { script: 'bad-moon-rising' });
    await st.view((v) => v.lobby.script === 'bad-moon-rising');
    st.send('lobby:settings', { script: 'trouble-brewing' });
    await st.view((v) => v.lobby.script === 'trouble-brewing');

    st.send('st:command', { type: 'prepare', prepare: { story: { storyId: 'tb-chalice', playerCount: 6 } } });
    const sv = await st.view((v) => v.stPrepare?.story?.characters.length === 6);
    const pv = await h.view((v) => v.storyPlayers === 6);
    expect(pv.startBlockers).toEqual(['The story needs exactly 6 players (have 5)']);
    h.send('lobby:start', {});
    expect((await waitFor(() => h.of('error').find((e) => e.for === 'lobby:start'), 3000, 'start refused')).message).toMatch(/exactly 6/);

    ps.push(await join(id, 'P5'));
    ps[5]!.send('lobby:ready', { ready: true });
    await h.view((v) => v.canStart, 5000);
    // a script change unsets the story until the Storyteller picks again
    st.send('lobby:settings', { script: 'sects-and-violets' });
    expect((await h.view((v) => !v.canStart)).startBlockers.join()).toMatch(/has not set the story/);
    st.send('lobby:settings', { script: 'trouble-brewing' });
    await h.view((v) => v.canStart, 5000);

    h.send('lobby:start', {});
    const g = await waitFor(() => {
      const v = st.last('game:view') as StorytellerGameView | undefined;
      return v?.charactersAssigned ? v : undefined;
    }, 5000, 'dealt at start');
    expect(g.grimoire.map((x) => x.character).sort()).toEqual([...sv.stPrepare!.story!.characters].sort());
    await new Promise((res) => setTimeout(res, 300));
    for (const p of ps) expect(JSON.stringify(p.messages)).not.toMatch(/tb-chalice|Poisoned Chalice|stPrepare|"baron"/);
  }, 60_000);
});

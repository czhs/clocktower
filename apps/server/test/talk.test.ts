// Talk modes (normal / whispering): the server-side rules (apps/server/src/talk). Unit level, with a fake host.
import { describe, expect, it } from 'vitest';
import { TALK } from '@ct/protocol';
import { createTalkModule } from '../src/talk/index.js';
import type { RoomHost } from '../src/rooms/modules.js';

const TILE = 16;
const R = TALK.whisperRadiusTiles * TILE;

interface P {
  x: number;
  y: number;
  loc: string;
  role?: 'player' | 'storyteller';
  connected?: boolean;
}

function setup(people: Record<string, P>, opts: { phase?: string; hidden?: [viewer: string, target: string][] } = {}) {
  const sent: { pid: string; type: string; payload: any }[] = [];
  let phase = opts.phase ?? 'day';
  let now = 1000;
  const member = (pid: string) => (people[pid] ? { pid, role: people[pid]!.role ?? 'player', connected: people[pid]!.connected ?? true } : undefined);
  const host = {
    layout: () => ({ tileSize: TILE }),
    now: () => now,
    members: () => Object.keys(people).map((p) => member(p)!),
    member,
    storytellerPid: () => Object.keys(people).find((p) => people[p]!.role === 'storyteller') ?? null,
    send: (pid: string, type: string, payload: unknown) => sent.push({ pid, type, payload }),
    game: { phase: () => phase },
    world: {
      locationOf: (pid: string) => people[pid]?.loc ?? null,
      positionOf: (pid: string) => (people[pid] ? { x: people[pid]!.x, y: people[pid]!.y } : null),
    },
  } as unknown as RoomHost;
  const hidden = new Set((opts.hidden ?? []).map(([v, t]) => `${v}>${t}`));
  const zoneAudience = (pid: string) => {
    const loc = people[pid]!.loc;
    return Object.keys(people).filter((p) => people[p]!.loc === loc);
  };
  const canSee = (v: string, t: string) => people[v]!.loc === people[t]!.loc && !hidden.has(`${v}>${t}`);
  const talk = createTalkModule(host, { zoneAudience, canSee });
  return {
    talk,
    sent,
    people,
    setPhase: (p: string) => (phase = p),
    advance: (ms: number) => (now += ms),
    now: () => now,
    last: (pid: string, type: string) => [...sent].reverse().find((m) => m.pid === pid && m.type === type)?.payload,
  };
}

const town = () => ({
  a: { x: 100, y: 100, loc: 'outdoors' },
  near: { x: 100 + R - 4, y: 100, loc: 'outdoors' },
  far: { x: 400, y: 100, loc: 'outdoors' },
  inside: { x: 100, y: 100, loc: 'tavern' },
  st: { x: 500, y: 300, loc: 'outdoors', role: 'storyteller' as const },
});

describe('talk modes: normal', () => {
  it('normal talk reaches the whole zone; nobody gets a "…"', () => {
    const t = setup(town());
    const r = t.talk.route('a');
    expect(r.whisper).toBe(false);
    expect(r.audience.sort()).toEqual(['a', 'far', 'near', 'st']);
    expect(r.hiddenTo).toEqual([]);
  });
});

describe('talk modes: whispering outdoors', () => {
  it('every switch is answered with the member\'s own state (in range list included)', () => {
    const t = setup(town());
    t.talk.handle('a', 'talk:mode', { whisper: true });
    expect(t.last('a', 'talk:state')).toEqual({ whisper: true, active: true, near: ['near'] });
    expect(t.sent.every((m) => m.type !== 'talk:state' || m.pid === 'a')).toBe(true);
    t.talk.handle('a', 'talk:mode', { whisper: false });
    expect(t.last('a', 'talk:state')).toEqual({ whisper: false, active: false, near: [] });
  });

  it('only people within range read the line; others who see the speaker get a text-free "…"', () => {
    const t = setup(town());
    t.talk.handle('a', 'talk:mode', { whisper: true });
    const r = t.talk.route('a');
    expect(r.whisper).toBe(true);
    expect(r.audience.sort()).toEqual(['a', 'near']);
    expect(r.hiddenTo.sort()).toEqual(['far', 'st']); // the Storyteller outdoors out of range too
    // indoors people cannot see the street: nothing at all
    expect(r.hiddenTo).not.toContain('inside');
  });

  it('someone who cannot see the speaker learns nothing', () => {
    const t = setup(town(), { hidden: [['far', 'a']] });
    t.talk.handle('a', 'talk:mode', { whisper: true });
    expect(t.talk.route('a').hiddenTo).toEqual(['st']);
  });

  it('range has a small hysteresis at the edge', () => {
    const t = setup(town());
    t.talk.handle('a', 'talk:mode', { whisper: true });
    t.people.near!.x = 100 + R + TALK.whisperMarginPx - 1; // just outside the radius, inside the margin
    t.advance(100);
    t.talk.tick(t.now());
    expect(t.talk.route('a').audience.sort()).toEqual(['a', 'near']);
    t.people.near!.x = 100 + R + TALK.whisperMarginPx + 2;
    t.advance(100);
    t.talk.tick(t.now());
    expect(t.last('a', 'talk:state')).toEqual({ whisper: true, active: true, near: [] });
    expect(t.talk.route('a').audience).toEqual(['a']);
    // coming back needs the real radius
    t.people.near!.x = 100 + R + 2;
    expect(t.talk.route('a').audience).toEqual(['a']);
  });

  it('whispering indoors is normal talk (the whole room)', () => {
    const t = setup({ ...town(), b: { x: 300, y: 300, loc: 'tavern' } });
    t.talk.handle('inside', 'talk:mode', { whisper: true });
    expect(t.last('inside', 'talk:state')).toEqual({ whisper: true, active: false, near: [] });
    const r = t.talk.route('inside');
    expect(r.whisper).toBe(false);
    expect(r.audience.sort()).toEqual(['b', 'inside']);
    expect(r.hiddenTo).toEqual([]);
  });

  it('is not in effect at night', () => {
    const t = setup(town(), { phase: 'night' });
    t.talk.handle('a', 'talk:mode', { whisper: true });
    expect(t.talk.active('a')).toBe(false);
    expect(t.talk.route('a').whisper).toBe(false);
    t.setPhase('day');
    expect(t.talk.active('a')).toBe(true);
  });
});

describe('talk modes: who sees someone talk (outlines, voice joined or not)', () => {
  it('normal talk: everyone in the zone who sees the talker gets them in `heard` (green)', () => {
    const t = setup(town(), { hidden: [['far', 'a']] });
    t.talk.handle('a', 'talk:speaking', { on: true });
    t.advance(100);
    t.talk.tick(t.now());
    expect(t.last('near', 'talk:whisperers')).toEqual({ talking: [], heard: ['a'] });
    expect(t.last('st', 'talk:whisperers')).toEqual({ talking: [], heard: ['a'] });
    expect(t.last('far', 'talk:whisperers')).toBeUndefined(); // cannot see them: learns nothing
    expect(t.last('inside', 'talk:whisperers')).toBeUndefined(); // another zone, cannot see the street
    expect(t.last('a', 'talk:whisperers')).toBeUndefined(); // never about yourself
    t.talk.handle('a', 'talk:speaking', { on: false });
    t.advance(100);
    t.talk.tick(t.now());
    expect(t.last('near', 'talk:whisperers')).toEqual({ talking: [], heard: [] });
  });

  it('whispering: in range is `heard` (green), seen out of range is `talking` (yellow)', () => {
    const t = setup(town());
    t.talk.handle('a', 'talk:mode', { whisper: true });
    t.talk.handle('a', 'talk:speaking', { on: true });
    t.advance(100);
    t.talk.tick(t.now());
    expect(t.last('far', 'talk:whisperers')).toEqual({ talking: ['a'], heard: [] });
    expect(t.last('st', 'talk:whisperers')).toEqual({ talking: ['a'], heard: [] });
    expect(t.last('near', 'talk:whisperers')).toEqual({ talking: [], heard: ['a'] });
    expect(t.last('inside', 'talk:whisperers')).toBeUndefined(); // cannot see the street
    expect(t.last('a', 'talk:whisperers')).toBeUndefined();
    // walking into range moves them to `heard` at once
    t.people.far!.x = 100;
    t.people.far!.y = 110;
    t.advance(100);
    t.talk.tick(t.now());
    expect(t.last('far', 'talk:whisperers')).toEqual({ talking: [], heard: ['a'] });
    // stops talking
    t.talk.handle('a', 'talk:speaking', { on: false });
    t.advance(100);
    t.talk.tick(t.now());
    expect(t.last('st', 'talk:whisperers')).toEqual({ talking: [], heard: [] });
  });

  it('a whisperer indoors is normal talk: the room hears them', () => {
    const t = setup({ ...town(), b: { x: 300, y: 300, loc: 'tavern' } });
    t.talk.handle('inside', 'talk:mode', { whisper: true });
    t.talk.handle('inside', 'talk:speaking', { on: true });
    t.advance(100);
    t.talk.tick(t.now());
    expect(t.last('b', 'talk:whisperers')).toEqual({ talking: [], heard: ['inside'] });
    expect(t.last('a', 'talk:whisperers')).toBeUndefined();
  });

  it('expires a stale report (no refresh)', () => {
    const t = setup(town());
    t.talk.handle('a', 'talk:speaking', { on: true });
    t.advance(100);
    t.talk.tick(t.now());
    expect(t.last('near', 'talk:whisperers')).toEqual({ talking: [], heard: ['a'] });
    t.advance(TALK.speakingTtlMs + 1);
    t.talk.tick(t.now());
    expect(t.last('near', 'talk:whisperers')).toEqual({ talking: [], heard: [] });
  });

  it('forgets a member who left', () => {
    const t = setup(town());
    t.talk.handle('a', 'talk:mode', { whisper: true });
    t.talk.onEvent({ type: 'member_left', pid: 'a' } as never);
    expect(t.talk.whispering('a')).toBe(false);
  });
});

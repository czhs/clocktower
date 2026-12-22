// Talk modes: normal / whispering (docs/architecture.md change log "talk modes", protocol talk.ts).
//
// One per GameRoom (kept across rematches: a member's choice survives a new game). Server-authoritative:
//   - `talk:mode {whisper}` switches whispering; every call is answered with the member's `talk:state`.
//   - Whispering is IN EFFECT only outdoors outside the night phases (indoors it is normal talk). While
//     in effect, the members within whisper range (TALK.whisperRadiusTiles, centre to centre, among the
//     sender's acoustic zone = everyone outdoors) are the only ones who:
//       * read the sender's chat lines (`chat:message` with `whisper: true`), and
//       * may subscribe to the sender's microphone: the whisperer's own voice client receives the list in
//         `talk:state.near` and sets LiveKit publisher permissions to exactly these identities, which the
//         LiveKit server enforces (a listener cannot override another participant's permissions).
//     Range has a small hysteresis (TALK.whisperMarginPx) so the edge does not flicker; chat uses the same
//     live set, so whoever hears the voice also reads the text.
//   - Everyone else who can see the sender (world visibility, social canSee) gets `chat:hidden` per line
//     ("…" bubble, never the text) and, while the whisperer talks (`talk:speaking`), the whisperer's pid
//     in `talk:whisperers.talking` (yellow outline). Members who can't see the sender learn nothing.
//   - `talk:speaking` comes from every talker, whispering or not: `talk:whisperers.heard` lists, per viewer,
//     the visible talkers it may hear (normal talk in its acoustic zone, or a whisperer with it in range), so
//     the green outline and talking glyph show even for viewers who have not joined voice.
// Secrecy: `talk:state` goes only to the member it describes; `talk:whisperers` only lists people the
// viewer can see; `chat:hidden` carries no text. The Storyteller's own lines (scope 'storyteller') never
// bubble, so no "…" is sent for them.
import type { C2SParsed, GamePhase } from '@ct/protocol';
import { TALK, whisperRadiusPx } from '@ct/protocol';
import { distancePx, isNightLike } from '@ct/voice';
import type { RoomEvent, RoomHost } from '../rooms/modules.js';

export interface TalkDeps {
  /** pids that share the sender's acoustic zone right now (VoiceModule.audienceOf, sender included). */
  zoneAudience(pid: string): string[];
  /** World visibility: does `viewer` currently see `target` (SocialModule.canSee = WorldModule.snapshotFor). */
  canSee(viewer: string, target: string): boolean;
}

/** Who gets a chat line sent now. */
export interface ChatRoute {
  /** Receive the text (sender included). */
  audience: string[];
  /** Whispering was in effect: the line is marked `whisper: true`. */
  whisper: boolean;
  /** Can see the sender but not read the line: get `chat:hidden`. */
  hiddenTo: string[];
}

export interface TalkModule {
  onEvent(e: RoomEvent): void;
  handle(pid: string, type: 'talk:mode' | 'talk:speaking', msg: C2SParsed<'talk:mode'> | C2SParsed<'talk:speaking'>): void;
  /** The audience of a chat line `pid` sends now (`zone` = the voice audience the room computed). */
  route(pid: string): ChatRoute;
  tick(now: number): void;
  /** Whispering switched on (tests / debug). */
  whispering(pid: string): boolean;
  /** Whispering in effect right now (tests / debug). */
  active(pid: string): boolean;
}

interface State {
  whisper: boolean;
  /** Talking (`talk:speaking`, any mode) until this time. */
  speakingUntil: number;
  /** Current in-range set (while active), for the hysteresis. */
  near: Set<string>;
  /** Last `talk:state` sent (null = send again). */
  sent: string | null;
}

/** Recompute ranges / outlines at most this often (the room ticks at 24 Hz). */
const TICK_MS = 80;

export function createTalkModule(host: RoomHost, deps: TalkDeps): TalkModule {
  const states = new Map<string, State>();
  /** Last `talk:whisperers` key sent to each viewer. */
  const viewerSent = new Map<string, string>();
  const radius = whisperRadiusPx(host.layout().tileSize);
  const outer = radius + TALK.whisperMarginPx;
  let lastTick = 0;

  const phase = (): GamePhase | null => {
    try {
      return host.game.phase();
    } catch {
      return null;
    }
  };
  const isST = (pid: string) => host.member(pid)?.role === 'storyteller' || host.storytellerPid() === pid;

  function state(pid: string): State {
    let s = states.get(pid);
    if (!s) {
      s = { whisper: false, speakingUntil: 0, near: new Set(), sent: null };
      states.set(pid, s);
    }
    return s;
  }

  function isActive(pid: string): boolean {
    const s = states.get(pid);
    if (!s?.whisper || !host.member(pid)) return false;
    if (isNightLike(phase())) return false;
    return host.world.locationOf(pid) === 'outdoors';
  }

  /** Members within range of `pid` among its acoustic zone (outdoors), with hysteresis against `prev`. */
  function nearOf(pid: string, prev: ReadonlySet<string>): Set<string> {
    const out = new Set<string>();
    const me = host.world.positionOf(pid);
    if (!me) return out;
    for (const p of deps.zoneAudience(pid)) {
      if (p === pid || !host.member(p) || host.world.locationOf(p) !== 'outdoors') continue;
      const pos = host.world.positionOf(p);
      if (!pos) continue;
      const d = distancePx(me, pos);
      if (d <= radius || (prev.has(p) && d <= outer)) out.add(p);
    }
    return out;
  }

  /** Refresh one member's range and send its `talk:state` if it changed (or `force`). */
  function refresh(pid: string, force = false) {
    const s = states.get(pid);
    if (!s) return;
    const active = isActive(pid);
    s.near = active ? nearOf(pid, s.near) : new Set();
    const near = [...s.near].sort();
    const key = `${s.whisper ? 1 : 0}|${active ? 1 : 0}|${near.join(',')}`;
    if (!force && key === s.sent) return;
    s.sent = key;
    host.send(pid, 'talk:state', { whisper: s.whisper, active, near });
  }

  /** Send every viewer the talkers it can see right now, split into heard / whispering out of range (on change). */
  function sendWhisperers(now: number) {
    /** talker -> who may hear them now (whisper range while whispering, else the acoustic zone) */
    const talkers = new Map<string, ReadonlySet<string>>();
    for (const [pid, s] of states) {
      if (s.speakingUntil <= now || !host.member(pid)?.connected) continue;
      talkers.set(pid, isActive(pid) ? s.near : new Set(deps.zoneAudience(pid)));
    }
    for (const v of host.members()) {
      if (!v.connected) continue;
      const talking: string[] = [];
      const heard: string[] = [];
      for (const [t, hearers] of talkers) {
        if (t === v.pid || !deps.canSee(v.pid, t)) continue;
        if (hearers.has(v.pid)) heard.push(t);
        else if (isActive(t)) talking.push(t); // a whisperer out of range: yellow
        // normal talk out of earshot (e.g. the Storyteller seeing into another room): nothing
      }
      talking.sort();
      heard.sort();
      const key = `${talking.join(',')}|${heard.join(',')}`;
      if ((viewerSent.get(v.pid) ?? '|') === key) continue;
      viewerSent.set(v.pid, key);
      host.send(v.pid, 'talk:whisperers', { talking, heard });
    }
  }

  return {
    onEvent(e) {
      switch (e.type) {
        case 'member_left':
          states.delete(e.pid);
          viewerSent.delete(e.pid);
          break;
        case 'member_connection': {
          const s = states.get(e.pid);
          if (s) {
            s.speakingUntil = 0;
            s.sent = null; // answer the rejoined client with its state
          }
          viewerSent.delete(e.pid); // and resend its view of the whisperers
          break;
        }
        default:
          break;
      }
    },

    handle(pid, type, msg) {
      if (!host.member(pid)) return;
      if (type === 'talk:mode') {
        const s = state(pid);
        s.whisper = (msg as C2SParsed<'talk:mode'>).whisper;
        refresh(pid, true);
        return;
      }
      const s = state(pid);
      s.speakingUntil = (msg as C2SParsed<'talk:speaking'>).on ? host.now() + TALK.speakingTtlMs : 0;
    },

    route(pid) {
      const zone = new Set(deps.zoneAudience(pid));
      zone.add(pid);
      let audience: Set<string>;
      let whisper = false;
      if (isActive(pid)) {
        const s = state(pid);
        s.near = nearOf(pid, s.near);
        audience = new Set(s.near);
        audience.add(pid);
        whisper = true;
      } else audience = zone;
      const hiddenTo: string[] = [];
      if (!isST(pid))
        for (const v of host.members()) {
          if (audience.has(v.pid) || !v.connected) continue;
          if (deps.canSee(v.pid, pid)) hiddenTo.push(v.pid);
        }
      return { audience: [...audience], whisper, hiddenTo };
    },

    tick(now) {
      if (now - lastTick < TICK_MS) return;
      lastTick = now;
      for (const pid of states.keys()) refresh(pid);
      sendWhisperers(now);
    },

    whispering: (pid) => !!states.get(pid)?.whisper,
    active: (pid) => isActive(pid),
  };
}

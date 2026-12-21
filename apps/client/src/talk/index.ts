// Talk modes on the client: normal / whispering (T). The server decides everything (apps/server/src/talk);
// this module keeps the player's choice, mirrors the server's answer for the UI and the voice client, and
// tells the server when you talk, so everyone who can see you gets the talking outline: green for those who
// may hear you (even if they have not joined voice), yellow for those out of whisper range.
//
//   talkStore.whisper / active / near  <- `talk:state` (only ever about yourself)
//   talkStore.whisperTalking           <- `talk:whisperers.talking` (whisperers you can see but not hear: yellow)
//   talkStore.heardTalking             <- `talk:whisperers.heard` (talkers you may hear: green, merged with voice)
//   `talk:mode`      -> on every (re)connect with the stored choice, and on every toggle
//   `talk:speaking`  -> own talking on / off (any mode; 'off' held SPEAKING_HOLD_MS), refreshed every few seconds
// The choice is kept per tab (sessionStorage), so a reload keeps whispering on.
import { TALK } from '@ct/protocol';
import { createStore } from '../net/store';
import type { RoomConnection } from '../net/room';
import { voicePresence } from '../voice/VoiceClient';

export interface TalkView {
  /** Whispering is switched on (optimistic until the server answers). */
  whisper: boolean;
  /** Whispering is in effect right now (outdoors, not at night). */
  active: boolean;
  /** While active: who is within whisper range (they hear and read you). */
  near: string[];
  /** A switch is waiting for the server's answer. */
  pending: boolean;
  /** Whisperers you can see who are talking now, out of your range (yellow). */
  whisperTalking: string[];
  /** Talkers you can see and may hear, as the server relays them (green even without voice joined). */
  heardTalking: string[];
}

/** Who is talking for the outlines and glyphs: the voice connection's speakers plus the server's relayed ones. */
export function speakingNow(voice: readonly string[], heard: readonly string[]): readonly string[] {
  if (!heard.length) return voice;
  if (!voice.length) return heard;
  const out = [...voice];
  for (const pid of heard) if (!out.includes(pid)) out.push(pid);
  return out;
}

/** Keep reporting 'talking' this long after the voice stops, so word gaps do not flicker the outline. */
const SPEAKING_HOLD_MS = 700;

const KEY = 'ct.whisper';
const EMPTY: readonly string[] = [];

function readPref(): boolean {
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function writePref(on: boolean) {
  try {
    sessionStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    // private mode: the choice lasts until reload
  }
}

export const talkStore = createStore<TalkView>({ whisper: readPref(), active: false, near: [], pending: false, whisperTalking: [], heardTalking: [] });

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Am I talking (transmitting and heard speaking) right now? */
function selfTalking(): boolean {
  const p = voicePresence.get();
  return p.selfTransmitting && !!p.selfPid && p.speaking.includes(p.selfPid);
}

/** Switch whispering on / off (T key, the chat chip). */
export function toggleWhisper(conn: RoomConnection) {
  const next = !talkStore.get().whisper;
  writePref(next);
  talkStore.set((s) => ({ ...s, whisper: next, pending: true, ...(next ? {} : { active: false, near: [] }) }));
  conn.send('talk:mode', { whisper: next });
}

/** Wire one room connection. Returns the cleanup. */
export function attachTalk(conn: RoomConnection): () => void {
  const offs: (() => void)[] = [];
  let talking = false;
  let refresh: ReturnType<typeof setInterval> | null = null;
  let hold: ReturnType<typeof setTimeout> | null = null;

  const stopRefresh = () => {
    if (refresh) clearInterval(refresh);
    refresh = null;
  };
  const clearHold = () => {
    if (hold) clearTimeout(hold);
    hold = null;
  };
  const send = (on: boolean) => {
    talking = on;
    stopRefresh();
    if (conn.status.get() !== 'open') return;
    conn.send('talk:speaking', { on });
    if (on) refresh = setInterval(() => conn.status.get() === 'open' && conn.send('talk:speaking', { on: true }), TALK.speakingRefreshMs);
  };
  const wantTalking = () => conn.status.get() === 'open' && selfTalking();
  /** Tell the server whether you talk (either mode): it relays it to everyone who can see you. 'off' waits a beat. */
  const syncSpeaking = () => {
    if (wantTalking()) {
      clearHold();
      if (!talking) send(true);
      return;
    }
    if (!talking || hold) return;
    hold = setTimeout(() => {
      hold = null;
      if (talking && !wantTalking()) send(false);
    }, SPEAKING_HOLD_MS);
  };

  const hello = () => {
    talking = false;
    stopRefresh();
    clearHold();
    conn.send('talk:mode', { whisper: readPref() });
  };
  if (conn.status.get() === 'open') hello();
  let lastStatus = conn.status.get();
  offs.push(
    conn.status.subscribe((st) => {
      if (st === 'open' && lastStatus !== 'open') hello();
      if (st !== 'open') {
        talking = false;
        stopRefresh();
        clearHold();
        talkStore.set((s) => ({ ...s, active: false, near: [], whisperTalking: [], heardTalking: [] }));
      }
      lastStatus = st;
    }),
  );
  offs.push(
    conn.events.on('talk:state', (m) => {
      writePref(m.whisper);
      const s = talkStore.get();
      if (s.whisper === m.whisper && s.active === m.active && !s.pending && sameList(s.near, m.near)) return;
      talkStore.set({ ...s, whisper: m.whisper, active: m.active, near: m.near, pending: false });
      syncSpeaking();
    }),
  );
  offs.push(
    conn.events.on('talk:whisperers', (m) => {
      const s = talkStore.get();
      const heard = m.heard ?? (EMPTY as string[]);
      if (!sameList(s.whisperTalking, m.talking) || !sameList(s.heardTalking, heard))
        talkStore.set({ ...s, whisperTalking: m.talking.length ? m.talking : (EMPTY as string[]), heardTalking: heard.length ? heard : (EMPTY as string[]) });
    }),
  );
  offs.push(voicePresence.subscribe(syncSpeaking));
  return () => {
    for (const off of offs) off();
    stopRefresh();
    clearHold();
    if (talking && conn.status.get() === 'open') conn.send('talk:speaking', { on: false });
    talking = false;
    talkStore.set((s) => ({ ...s, active: false, near: [], pending: false, whisperTalking: [], heardTalking: [] }));
  };
}

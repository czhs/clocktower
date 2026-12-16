// Talk modes on the client: normal / whispering (T). The server decides everything (apps/server/src/talk);
// this module keeps the player's choice, mirrors the server's answer for the UI and the voice client, and
// tells the server when a whisperer talks (so people who see but can't hear them get a yellow outline).
//
//   talkStore.whisper / active / near  <- `talk:state` (only ever about yourself)
//   talkStore.whisperTalking           <- `talk:whisperers` (people you can see; outline colour)
//   `talk:mode`      -> on every (re)connect with the stored choice, and on every toggle
//   `talk:speaking`  -> while whispering in effect: own talking on / off, refreshed every few seconds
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
  /** Whisperers you can see who are talking now. */
  whisperTalking: string[];
}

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

export const talkStore = createStore<TalkView>({ whisper: readPref(), active: false, near: [], pending: false, whisperTalking: [] });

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

  const stopRefresh = () => {
    if (refresh) clearInterval(refresh);
    refresh = null;
  };
  /** Tell the server whether this whisperer talks (only while whispering is in effect). */
  const syncSpeaking = () => {
    const s = talkStore.get();
    const want = s.whisper && s.active && conn.status.get() === 'open' && selfTalking();
    if (want === talking) return;
    talking = want;
    conn.send('talk:speaking', { on: want });
    stopRefresh();
    if (want) refresh = setInterval(() => conn.status.get() === 'open' && conn.send('talk:speaking', { on: true }), TALK.speakingRefreshMs);
  };

  const hello = () => {
    talking = false;
    stopRefresh();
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
        talkStore.set((s) => ({ ...s, active: false, near: [], whisperTalking: [] }));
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
      if (!sameList(s.whisperTalking, m.talking)) talkStore.set({ ...s, whisperTalking: m.talking.length ? m.talking : (EMPTY as string[]) });
    }),
  );
  offs.push(voicePresence.subscribe(syncSpeaking));
  return () => {
    for (const off of offs) off();
    stopRefresh();
    if (talking && conn.status.get() === 'open') conn.send('talk:speaking', { on: false });
    talking = false;
    talkStore.set((s) => ({ ...s, active: false, near: [], pending: false, whisperTalking: [] }));
  };
}

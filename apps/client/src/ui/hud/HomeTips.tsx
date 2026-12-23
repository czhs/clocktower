// Tips for a player waiting in their own home. They turn by themselves until the player takes over, step aside
// while the Storyteller is visiting or a question is open, and can be hidden for good (and shown again).
import { useEffect, useState } from 'preact/hooks';
import type { RoomConnection } from '../../net/room';
import { useStore } from '../../net/store';
import { homeOf } from './hints';
import { homeTips } from './tips';

const HIDE_KEY = 'ct.homeTips.hidden';
const TURN_MS = 14_000;

const readHidden = () => {
  try {
    return localStorage.getItem(HIDE_KEY) === '1';
  } catch {
    return false;
  }
};

export function HomeTips({ conn, touch, buildingId }: { conn: RoomConnection; touch: boolean; buildingId: string }) {
  const view = useStore(conn.gameView);
  const [hidden, setHiddenState] = useState(readHidden);
  const [i, setI] = useState(0);
  const [manual, setManual] = useState(false);
  const me = view?.kind === 'player' ? view : null;
  const busy = !me || me.phase === 'finished' || me.storytellerVisitingYou || me.prompts.length > 0 || homeOf(me.you.seat)?.id !== buildingId;
  // A new phase starts again at what is happening now.
  useEffect(() => setI(0), [me?.phase]);
  useEffect(() => {
    if (hidden || busy || manual) return;
    const t = setInterval(() => setI((x) => x + 1), TURN_MS);
    return () => clearInterval(t);
  }, [hidden, busy, manual]);
  if (!me || busy) return null;
  const setHidden = (h: boolean) => {
    setHiddenState(h);
    try {
      localStorage.setItem(HIDE_KEY, h ? '1' : '0');
    } catch {
      // storage blocked: hidden until the next reload
    }
  };
  if (hidden)
    return (
      <button class="ct-link ct-home-tips-show" onClick={() => setHidden(false)}>
        Show tips
      </button>
    );
  const tips = homeTips(me, touch);
  const n = i % tips.length;
  const tip = tips[n]!;
  const go = (d: number) => {
    setManual(true);
    setI((n + d + tips.length) % tips.length);
  };
  return (
    // aria-live off: the panel around it is a live region, and tips turning would keep interrupting
    <div class="ct-home-tips" role="group" aria-label="Tips" aria-live="off">
      <b>{tip.title}</b>
      <p>{tip.text}</p>
      <div class="ct-home-tips-row">
        <span>
          Tip {n + 1} of {tips.length}
        </span>
        <button onClick={() => setHidden(true)}>Hide tips</button>
        <button onClick={() => go(-1)}>Back</button>
        <button onClick={() => go(1)}>Next</button>
      </div>
    </div>
  );
}

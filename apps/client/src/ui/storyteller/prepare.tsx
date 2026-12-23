// OWNED BY rules-storyteller. (v2.2) "Prepare" mode: the seated Storyteller's tools in the waiting
// room, so they can get used to the panel before the game.
//   * The story is set in the lobby's Grimoire (lobbyGrimoire.tsx); this file holds its extras.
//   * Real pre-game settings (StCommand 'prepare', stored server-side for this lobby, applied when the
//     game starts): bedtime countdown, vote clock speed, door tags, daily pamphlets. Only the
//     Storyteller's own lobby view carries them (LobbyRoomView.stPrepare).
//   * PRACTICE: the real Storyteller panel over a fake deal built locally from the lobby members'
//     public names (dealLogic.ts). Never sent, never stored; banner "Practice — nothing here is sent".
import { useMemo, useState } from 'preact/hooks';
import { MIN_PLAYERS, type StPreparePatch } from '@ct/protocol';
import type { RoomConnection } from '../../net/room';
import { useStore } from '../../net/store';
import { practiceNames, practiceReduce, practiceStart, practiceView, type PracticeState } from './dealLogic';
import { StPanel } from './index';
import { Toggle } from './stage';
import './storyteller.css';

function Stepper({ label, value, unit, onStep, min, max }: { label: string; value: number; unit: string; onStep: (dir: 1 | -1) => void; min: number; max: number }) {
  return (
    <div class="cts-prep-step">
      <span class="cts-prep-label">{label}</span>
      <button aria-label={`Less ${label}`} disabled={value <= min} onClick={() => onStep(-1)}>
        −
      </button>
      <span class="cts-prep-val">
        {value}
        {unit}
      </span>
      <button aria-label={`More ${label}`} disabled={value >= max} onClick={() => onStep(1)}>
        +
      </button>
    </div>
  );
}

export function PrepareExtras({ conn, onPractice }: { conn: RoomConnection; onPractice: (on: boolean) => void }) {
  const view = useStore(conn.lobbyView);
  const [practice, setPracticeState] = useState<PracticeState | null>(null);
  const setPractice = (p: PracticeState | null) => {
    setPracticeState(p);
    onPractice(!!p);
  };
  const prep = view?.stPrepare;
  const memberNames = useMemo(() => (view?.members ?? []).filter((m) => m.role === 'player').map((m) => m.displayName), [view?.members]);
  if (!view || !prep) return null;
  const n = memberNames.length;
  const send = (p: StPreparePatch) => conn.send('st:command', { type: 'prepare', prepare: p });

  if (practice) {
    const names = practiceNames(memberNames);
    return (
      <StPanel
        view={practiceView(names, practice)}
        conn={conn}
        practice={{ send: (c) => setPracticeState((ps) => (ps ? practiceReduce(ps, names, c) : ps)), note: practice.note, onExit: () => setPractice(null) }}
      />
    );
  }

  const bed = prep.bedtimeSeconds;
  const vote = prep.settings.voteSeconds;
  return (
    <>
        <h3 class="cts-script-h">Timers & table rules</h3>
        <Stepper label="Bedtime" unit=" s" value={bed} min={10} max={300} onStep={(d) => send({ bedtimeSeconds: Math.max(10, Math.min(300, bed + d * 15)) })} />
        <Stepper label="Vote clock" unit=" s / seat" value={vote} min={0.5} max={15} onStep={(d) => send({ settings: { voteSeconds: Math.max(0.5, Math.min(15, vote + d * 0.5)) } })} />
        <div class="cts-bigrow">
          <Toggle on={prep.settings.doorTags} label="Door tags" onClick={() => send({ settings: { doorTags: !prep.settings.doorTags } })} />
          <Toggle on={!!prep.settings.pamphlets} label="Daily pamphlets" onClick={() => send({ settings: { pamphlets: !prep.settings.pamphlets } })} />
        </div>
        <p class="muted cts-script-note">Door tags: players' icons hang on the door of the building they are in (by day). Pamphlets: you may release a public summary of each day.</p>

        <h3 class="cts-script-h">Practise the panel</h3>
        <p class="cts-script-note">
          Try the real Storyteller panel on a pretend deal of this lobby{n < MIN_PLAYERS ? ' (sample townsfolk fill the empty seats)' : ''}. Nothing is sent to anyone.
        </p>
        <button class="cts-big cts-wide" onClick={() => setPractice(practiceStart((Math.random() * 0xffffffff) >>> 0))}>
          ▶ Practice
        </button>
    </>
  );
}

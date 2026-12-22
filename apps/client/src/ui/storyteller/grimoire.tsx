// (online grimoire) The Storyteller's Grimoire during a game: the table-mode ring of seats over the town.
//   * every seat shows its character, state and reminders, and a Visit button (teleports into the house)
//   * the middle always holds the ONE next thing to do (tonight's next visit, the next phase)
//   * left: tokens to drag (or tap, then tap a seat); right: the running guide (script.tsx)
// Visiting closes the Grimoire, so the Storyteller sees the house; the docked guide stays open there.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CHARACTER_INFO, type CharacterId, type GrimoireEntry, type LobbyRoomView, type StorytellerGameView } from '@ct/protocol';
import { ROLES, tableStoryBag, tableStoriesFor, tableStoryById, randomTableStory, tableBagProblems } from '@ct/rules';
import { RoleIcon } from '../common/RoleIcon';
import { charName, CharacterSelect, Countdown, phaseTitle } from '../hud/shared';
import { CharacterPicker, Circle, EXTRA_REMINDERS, StoryList } from '../table/parts';
import { deathEffects, EVERYONE, ConfirmButton, only, Toggle, type Send } from './stage';
import { CueButton, FINISHED, goTo, houseOf, nextVisit, PhaseStageBar, roleName, ScriptView, suggestedCue, visitSteps, type CastOf, type Cue, type OpenTools } from './script';
import { swapCommand } from './swap';
import './grimoire.css';

type Token = { label: string; character?: CharacterId; state?: 'poisoned' | 'drunk' | 'protected' | 'dead' };

const STATES: Token[] = [
  { label: 'Poisoned', state: 'poisoned' },
  { label: 'Drunk', state: 'drunk' },
  { label: 'Protected', state: 'protected' },
  { label: 'Dead', state: 'dead' },
];
const GENERIC: Token[] = ['Mad', 'No ability', 'Used'].map((label) => ({ label }));
/** Reminders the engine owns (removing them here would not undo what they mean). */
const FIXED_REMINDER = /^(Exiled$|Traveller \(|Is the )/;

const isNight = (p: StorytellerGameView['phase']) => p === 'first_night' || p === 'night';

export interface GrimoireProps {
  view: StorytellerGameView;
  lobby: LobbyRoomView | null | undefined;
  send: Send;
  castOf: CastOf;
  openTools: OpenTools;
  error: string | null;
  practice?: boolean;
  onClose: () => void;
  /** The Storyteller went into a house: show the town and the docked guide. */
  onVisit: () => void;
}

export function Grimoire(props: GrimoireProps) {
  const { view, lobby, send, onClose } = props;
  const [seat, setSeat] = useState<number | null>(null);
  const [armed, setArmed] = useState<Token | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const visit = (s: number) => {
    goTo(send, s);
    props.onVisit();
  };
  // Every Visit in the guide also teleports: get out of the way then, too.
  const guideSend: Send = (c) => {
    send(c);
    if (c.type === 'teleport_self' || c.type === 'visit_home') props.onVisit();
  };
  const openTools: OpenTools = (t, s) => {
    props.openTools(t, s);
    onClose();
  };
  const apply = (t: Token, s: number) => {
    setArmed(null);
    const g = view.grimoire.find((x) => x.seat === s);
    if (!g) return;
    if (t.state === 'dead') return setSeat(s); // deaths have consequences: confirmed in the seat card
    if (t.state === 'protected') return send({ type: 'set_status', seat: s, protectedTonight: true });
    if (t.state) return send({ type: 'set_status', seat: s, [t.state]: true });
    send({ type: 'add_reminder', seat: s, token: (t.character ? `${charName(t.character)}: ${t.label}` : t.label).slice(0, 40) });
  };
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
    rootRef.current?.scrollTo(0, 0); // the guide scrolls to tonight's visit; start at the next step
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation(); // not also "leave the building"
      if (armed) setArmed(null);
      else if (seat !== null) setSeat(null);
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [armed, seat, onClose]);
  const dealt = !!view.charactersAssigned;
  return (
    <div class="ctg" ref={rootRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Grimoire">
      <header class="ctg-head">
        <h2>📖 Grimoire</h2>
        <span class="ctg-phase">
          {phaseTitle(view.phase, view.dayNumber)} {view.phaseEndsAt !== null && <Countdown endsAt={view.phaseEndsAt} />}
        </span>
        <span class="cts-spacer" />
        <button disabled={!view.canUndo} onClick={() => send({ type: 'undo_last' })} title={view.canUndo ? `Undo: ${view.undoLabel ?? 'the last action'}` : 'Nothing to undo'}>
          ↶ Undo
        </button>
        <button class="primary" onClick={onClose}>
          Back to town
        </button>
      </header>
      {props.error && (
        <p class="cts-error" role="alert">
          {props.error}
        </p>
      )}
      <div class="cts ctg-embed">
        <PhaseStageBar view={view} send={send} />
      </div>
      <div class="ctg-main">
        <TokenTray view={view} armed={armed} setArmed={setArmed} apply={apply} />
        <div class="ctg-ring tb-st">
          <Circle n={view.players.length}>
            {(n) => <Seat seat={n - 1} view={view} send={send} armed={!!armed} onVisit={visit} onPick={(s) => (armed ? apply(armed, s) : setSeat(s))} />}
          </Circle>
          <div class="cts ctg-embed ctg-middle">
            <NextStep view={view} send={send} onVisit={visit} onTown={onClose} />
          </div>
          <p class="ctg-tip muted">{armed ? <b>Tap a seat to place “{armed.label}” (Esc cancels).</b> : 'Tap a seat to change it. Visit takes you into that player’s house.'}</p>
        </div>
        <aside class="cts ctg-embed ctg-guide" aria-label="Guide">
          {dealt && view.demonBluffs.length > 0 && (
            <p class="cts-script-note muted">
              Demon’s bluffs: <b>{view.demonBluffs.map(charName).join(', ')}</b>
            </p>
          )}
          {view.phase === 'setup' && !props.practice ? <SetupGuide view={view} lobby={lobby} send={send} /> : <ScriptView view={view} send={guideSend} castOf={props.castOf} openTools={openTools} />}
        </aside>
      </div>
      {seat !== null && <SeatCard key={seat} seat={seat} view={view} send={send} onVisit={visit} onClose={() => setSeat(null)} onMore={() => openTools('stage', seat)} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------ the ring

function Seat({ seat, view, send, armed, onVisit, onPick }: { seat: number; view: StorytellerGameView; send: Send; armed: boolean; onVisit: (s: number) => void; onPick: (s: number) => void }) {
  const p = view.players.find((x) => x.seat === seat);
  if (!p) return null;
  const g = view.phase === 'setup' && !view.charactersAssigned ? undefined : view.grimoire.find((x) => x.seat === seat);
  const night = isNight(view.phase);
  const visits = visitSteps(view);
  const order = night ? visits.findIndex((s) => s.seat === seat && !FINISHED(s)) : -1;
  const next = night && nextVisit(view)?.seat === seat;
  const here = view.visitingSeat === seat;
  const dead = !(g?.alive ?? p.alive);
  const drunk = !!g && (g.drunk || g.character === 'drunk');
  const cls = ['tb-token', dead && 'tb-token--dead', g?.poisoned && 'tb-token--poisoned', g?.alignment === 'evil' && 'tb-token--evil', next && !here && 'ctg-next', here && 'ctg-here', armed && 'ctg-target'].filter(Boolean).join(' ');
  return (
    <div class={cls} data-seat={seat}>
      <button type="button" class="tb-token-main" title={`Change ${p.name}`} onClick={() => onPick(seat)}>
        <span class="tb-token-seat">{seat + 1}</span>
        {dead && <span class="tb-token-mark">☠</span>}
        {order >= 0 && (
          <span class="ctg-order" title={`Wakes ${order + 1} of ${visits.length} tonight`}>
            ☾{order + 1}
          </span>
        )}
        {g ? <RoleIcon id={g.character} size={40} label={false} /> : <span class="tb-token-empty">—</span>}
        <b class="tb-token-char">{g ? charName(g.character) : 'not dealt'}</b>
        {g && g.believedCharacter !== g.character && <small class="tb-token-believes">thinks: {charName(g.believedCharacter)}</small>}
        {g?.isRedHerring && <small class="tb-token-believes">red herring</small>}
        <span class="tb-token-name">
          {p.name}
          {p.connected ? '' : ' (offline)'}
        </span>
        {(g?.poisoned || drunk || g?.protectedTonight) && (
          <small class="ctg-states">{[g?.poisoned && '☣ poisoned', drunk && '🍺 drunk', g?.protectedTonight && '🛡 safe'].filter(Boolean).join(' · ')}</small>
        )}
      </button>
      {!!g?.reminders.length && (
        <span class="ctg-rems">
          {g.reminders.map((r) =>
            FIXED_REMINDER.test(r) ? (
              <span key={r} class="ctg-rem">
                {r}
              </span>
            ) : (
              <button key={r} type="button" class="ctg-rem" title={`Remove “${r}”`} onClick={() => send({ type: 'remove_reminder', seat, token: r })}>
                {r} ✕
              </button>
            ),
          )}
        </span>
      )}
      <button type="button" class={`ctg-visit${next && !here ? ' primary' : ''}`} title={`Teleport into ${houseOf(seat)?.name ?? `${p.name}’s house`}`} onClick={() => onVisit(seat)}>
        {here ? 'You are here' : 'Visit'}
      </button>
    </div>
  );
}

const CUE_TEXT: Partial<Record<Cue, string>> = {
  bedtime: '♫ Ring the bedtime bell',
  first_night: '☾ Start the first night',
  night: '☾ Start the night',
  dawn: '☀ End the night',
  day: '☼ Start the day',
  gather: '◎ Gather for nominations',
};

/** The middle of the ring: the one next thing to do. */
function NextStep({ view, send, onVisit, onTown }: { view: StorytellerGameView; send: Send; onVisit: (s: number) => void; onTown: () => void }) {
  const name = (s: number) => view.players.find((p) => p.seat === s)?.name ?? `Seat ${s + 1}`;
  if (view.pendingResult) return <p class="ctg-next-note">The game may be over: confirm it on the right.</p>;
  if (view.phase === 'finished') return <p class="ctg-next-note">The game is over.</p>;
  if (view.phase === 'setup' && !view.charactersAssigned) return <p class="ctg-next-note">Deal a story first, on the right.</p>;
  if (isNight(view.phase)) {
    const here = visitSteps(view).find((s) => s.seat === view.visitingSeat && !FINISHED(s));
    if (here)
      return (
        <button class="ctg-do primary" onClick={onTown}>
          <small>You are with {name(here.seat!)}</small>
          Finish {roleName(here)}
        </button>
      );
    // The evil team is told first: one click each, no visit needed.
    const group = view.nightQueue.find((s) => (s.character === 'minion_info' || s.character === 'demon_info') && !FINISHED(s));
    if (group)
      return (
        <button class="ctg-do primary" title={group.suggestion} onClick={() => send({ type: 'resolve_step', stepId: group.id })}>
          <small>Next, no visit needed</small>
          Give {roleName(group)}
        </button>
      );
    const next = nextVisit(view);
    if (next)
      return (
        <button class="ctg-do primary" onClick={() => onVisit(next.seat!)}>
          <small>Next: {roleName(next)}</small>▶ Visit {name(next.seat!)}
        </button>
      );
  }
  const cue = suggestedCue(view);
  const text = cue && CUE_TEXT[cue];
  if (!cue || !text) return null;
  return (
    <>
      <small class="muted">Next</small>
      <CueButton view={view} send={send} cue={cue} primary>
        {text}
      </CueButton>
    </>
  );
}

// ---------------------------------------------------------------------------------- the tokens

function TokenTray({ view, armed, setArmed, apply }: { view: StorytellerGameView; armed: Token | null; setArmed: (t: Token | null) => void; apply: (t: Token, seat: number) => void }) {
  const [drag, setDrag] = useState<{ t: Token; x: number; y: number } | null>(null);
  const [custom, setCustom] = useState('');
  const inPlay = [...new Set(view.grimoire.flatMap((g) => [g.character, g.believedCharacter]))].sort().join();
  const chars = useMemo(() => {
    if (!view.charactersAssigned) return [];
    return (inPlay.split(',') as CharacterId[]).flatMap((c) =>
      // Poisoned / Drunk / Dead are states above: a reminder with that name would change nothing.
      [...new Set([...(ROLES[c]?.reminders ?? []), ...(EXTRA_REMINDERS[c] ?? [])])].filter((l) => !STATES.some((s) => s.label === l)).map((label) => ({ label, character: c }) as Token),
    );
  }, [inPlay, view.charactersAssigned]);
  const start = (t: Token, e: PointerEvent) => {
    if (e.button !== 0) return;
    const { clientX: x0, clientY: y0 } = e;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      moved = true;
      setDrag({ t, x: ev.clientX, y: ev.clientY });
    };
    const end = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      setDrag(null);
      if (!moved || ev.type === 'pointercancel') return;
      const at = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('.ctg [data-seat]');
      if (at) apply(t, Number(at.dataset.seat));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const same = (a: Token | null, b: Token) => !!a && a.label === b.label && a.character === b.character;
  const chip = (t: Token) => (
    <button key={`${t.character ?? ''}${t.label}`} type="button" class={`tb-rem tb-rem--bank${same(armed, t) ? ' ctg-armed' : ''}`} aria-pressed={same(armed, t)} onPointerDown={(e) => start(t, e)} onClick={() => setArmed(same(armed, t) ? null : t)}>
      {t.character && <RoleIcon id={t.character} size={22} label={false} />}
      <span>{t.label}</span>
    </button>
  );
  return (
    <aside class="tb-bank ctg-tray" aria-label="Tokens">
      <h3>Tokens</h3>
      <p class="tb-small muted">Drag onto a seat, or tap one and then a seat</p>
      <div class="tb-bank-list">
        {STATES.map(chip)}
        {chars.map(chip)}
        {GENERIC.map(chip)}
        {custom.trim() && chip({ label: custom.trim() })}
      </div>
      <input class="tb-bank-custom" value={custom} maxLength={40} placeholder="Custom token…" aria-label="Custom token text" onInput={(e) => setCustom(e.currentTarget.value)} />
      {drag && (
        <div class="tb-rem tb-rem--ghost" style={{ left: `${drag.x}px`, top: `${drag.y}px` }}>
          {drag.t.character && <RoleIcon id={drag.t.character} size={22} label={false} />}
          <span>{drag.t.label}</span>
        </div>
      )}
    </aside>
  );
}

// -------------------------------------------------------------------------------- one seat

function SeatCard({ seat, view, send, onVisit, onClose, onMore }: { seat: number; view: StorytellerGameView; send: Send; onVisit: (s: number) => void; onClose: () => void; onMore: () => void }) {
  const p = view.players.find((x) => x.seat === seat);
  const g: GrimoireEntry | undefined = view.charactersAssigned ? view.grimoire.find((x) => x.seat === seat) : undefined;
  const [pick, setPick] = useState<CharacterId | ''>('');
  const [tell, setTell] = useState(true);
  const [text, setText] = useState('');
  if (!p) return null;
  const setup = view.phase === 'setup';
  const night = isNight(view.phase) || view.phase === 'dawn';
  const over = view.phase === 'finished';
  // In setup a character someone else holds is swapped, so no character is ever dealt twice.
  const holder = pick ? view.grimoire.find((x) => x.seat !== seat && x.character === pick) : undefined;
  const swap = setup && !!holder && !!g;
  const change = () => {
    if (!pick || !g) return;
    if (swap) {
      send(swapCommand(view, seat, holder!.seat));
      // Assigning clears every token: put the Storyteller's own ones back on their seats.
      for (const x of view.grimoire) for (const r of x.reminders) if (!FIXED_REMINDER.test(r)) send({ type: 'add_reminder', seat: x.seat, token: r });
    } else send({ type: 'change_character', seat, character: pick, notify: setup || tell });
    setPick('');
  };
  return (
    <div class="tb-modal" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="panel ctg-card" role="dialog" aria-label={`Seat ${seat + 1}: ${p.name}`}>
        <header>
          {g && <RoleIcon id={g.character} size={56} label={false} />}
          <div>
            <h3>
              {seat + 1}. {p.name}
            </h3>
            {g && (
              <p>
                <b class={`cts-${g.alignment}`}>{charName(g.character)}</b>
                {g.believedCharacter !== g.character && <span class="muted"> · thinks they are the {charName(g.believedCharacter)}</span>}
              </p>
            )}
          </div>
          <button class="cts-icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        {g && <p class="muted ct-small">{CHARACTER_INFO[g.character].ability}</p>}
        <button class="primary ctg-wide" onClick={() => onVisit(seat)}>
          Visit {p.name} · {houseOf(seat)?.name ?? 'their house'}
        </button>
        {g && !over && (
          <>
            <div class="ctg-row">
              <Toggle on={g.poisoned} label="Poisoned" onClick={() => send({ type: 'set_status', seat, poisoned: !g.poisoned })} />
              <Toggle on={g.drunk || g.character === 'drunk'} label="Drunk" disabled={g.character === 'drunk'} onClick={() => send({ type: 'set_status', seat, drunk: !g.drunk })} />
              <Toggle on={g.protectedTonight} label="Protected" onClick={() => send({ type: 'set_status', seat, protectedTonight: !g.protectedTonight })} />
              {!setup &&
                (g.alive ? (
                  <ConfirmButton class="danger" ask={`Kill ${p.name}?`} audience={night ? 'Announced when the day starts.' : EVERYONE} effects={deathEffects(view, seat, 'kill')} undo="yes" onConfirm={() => send({ type: 'kill', seat, announce: !night })}>
                    ☠ Kill
                  </ConfirmButton>
                ) : (
                  <button onClick={() => send({ type: 'set_alive', seat, alive: true })}>Bring back to life</button>
                ))}
            </div>
            <label class="ctg-field">
              Change character
              <span class="ctg-row">
                <CharacterSelect value={pick} onChange={setPick} allowEmpty />
                <button disabled={!pick || pick === g.character} onClick={change}>
                  {swap ? `Swap with ${holder!.name}` : 'Change'}
                </button>
              </span>
            </label>
            {!setup && (
              <label class="cts-check">
                <input type="checkbox" checked={tell} onChange={(e) => setTell(e.currentTarget.checked)} /> Tell {p.name} their new character
              </label>
            )}
            {!setup && (
              <form
                class="ctg-field"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!text.trim()) return;
                  send({ type: 'send_info', seat, info: { text: text.trim() } });
                  setText('');
                }}
              >
                Private message
                <span class="ctg-row">
                  <input value={text} maxLength={500} placeholder={only(view.players, seat)} onInput={(e) => setText(e.currentTarget.value)} />
                  <button disabled={!text.trim()}>Send</button>
                </span>
              </form>
            )}
          </>
        )}
        <button class="ct-link" onClick={onMore}>
          More options (nominate, move, Traveller…)
        </button>
      </div>
    </div>
  );
}

// -------------------------------------------------------------------------------- setup guide

const rnd = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;

/** After the start, before the first night: the dealt cast, or another story for the same players. */
function SetupGuide({ view, lobby, send }: { view: StorytellerGameView; lobby: LobbyRoomView | null | undefined; send: Send }) {
  const script = lobby?.lobby.script ?? 'trouble-brewing';
  const travellers = new Set((view.travellers ?? []).map((t) => t.seat));
  const seats = view.players.map((p) => p.seat).filter((s) => !travellers.has(s));
  const n = seats.length;
  const [open, setOpen] = useState(false);
  const [storyId, setStoryId] = useState(script === 'custom' ? 'custom' : tableStoriesFor(script)[0]!.id);
  const [picked, setPicked] = useState<CharacterId[]>([]);
  const dealt = !!view.charactersAssigned;
  const story = lobby?.stPrepare?.deal === 'story' ? lobby.stPrepare.story : undefined;
  const sameCast = (cs: CharacterId[]) => [...cs].sort().join() === view.grimoire.filter((g) => !travellers.has(g.seat)).map((g) => g.character).sort().join();
  const bad = storyId === 'custom' ? tableBagProblems(picked, script, n).errors[0] : undefined;
  const deal = () => {
    const def = script === 'custom' ? undefined : storyId === 'random' ? randomTableStory(script, rnd) : tableStoryById(storyId);
    const characters = storyId === 'custom' ? picked : def ? tableStoryBag(def, n) : null;
    if (!characters) return;
    send({ type: 'deal_bag', characters, allowNonstandard: true, ...(characters.includes('drunk') ? { drunkSeat: seats[Math.floor(rnd() * n)]! } : {}) });
    setOpen(false);
  };
  return (
    <section class="cts-sec-block" aria-label="Setup">
      {dealt && (
        <>
          <h3 class="cts-script-h">The cast is dealt</h3>
          {story && sameCast(story.characters) && <p class="cts-script-note">Story: {story.name}</p>}
          <p class="cts-script-note">Nobody knows their character yet: everyone learns it when the first night falls. Tap a seat to swap characters.</p>
          <CueButton view={view} send={send} cue="bedtime" primary>
            ♫ Ring the bell → first night
          </CueButton>
        </>
      )}
      {dealt && !open ? (
        <button onClick={() => setOpen(true)}>Deal a different story…</button>
      ) : (
        <>
          <h3 class="cts-script-h">Choose a story for {n} players</h3>
          <StoryList script={script} value={storyId} onChange={setStoryId} />
          {storyId === 'custom' && <CharacterPicker script={script} n={n} picked={picked} onChange={setPicked} />}
          <button class="primary ctg-wide" disabled={!!bad} title={bad} onClick={deal}>
            {dealt ? 'Deal again' : 'Deal'}
          </button>
        </>
      )}
    </section>
  );
}

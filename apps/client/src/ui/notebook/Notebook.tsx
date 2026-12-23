// OWNED BY notebook. Private per-game notebook (HUD). Mounted by GameScreen with {conn, touch}.
//
// A book button sits at the bottom of the screen, left of Point & pins (N toggles it, except while
// typing). It opens a compact drawer over the right edge of the town (a bottom sheet on phones):
// every seat with their name + character portrait, a one-line note, a quick trust marker
// (★ / ? / ✗) and a role guess; below that a free-text page. Everything autosaves (no save
// button) to the server, which only ever sends it back to you. Nothing notifies, nothing is unread.
// On top, a sideways strip of the players (not the Storyteller): portrait, name and a role guess
// from the lobby's script. In the waiting room the guesses only say "the game hasn't started yet".
// In the waiting room (no game yet) the same button opens a scratchpad kept on this device, per
// lobby; once the game starts it stays available under the game's notes ("Waiting-room notes").
import type { JSX } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  CHARACTER_IDS,
  CHARACTER_INFO,
  SCRIPT_INFO,
  NOTEBOOK_NOTE_MAX,
  NOTEBOOK_TEXT_MAX,
  type CharacterId,
  type CharacterType,
  type NotebookMark,
  type PublicPlayerView,
  type ScriptId,
} from '@ct/protocol';
import type { RoomConnection } from '../../net/room';
import { useStore } from '../../net/store';
import { CastPortrait } from '../common/castPortrait';
import { RoleIcon } from '../common/RoleIcon';
import { reducedMotion } from '../../game/fx/motion';
import { notebookFor } from './controller';
import { saveStatus, seatNote, usage, type SaveStatus } from './model';
import './notebook.css';

const MARKS: { id: NotebookMark; glyph: string; label: string }[] = [
  { id: 'trust', glyph: '★', label: 'Trust' },
  { id: 'unsure', glyph: '?', label: 'Unsure' },
  { id: 'distrust', glyph: '✗', label: 'Suspect' },
];

const GROUPS: { type: CharacterType; label: string }[] = [
  { type: 'townsfolk', label: 'Townsfolk' },
  { type: 'outsider', label: 'Outsiders' },
  { type: 'minion', label: 'Minions' },
  { type: 'demon', label: 'Demon' },
];

const STATUS_TEXT: Record<SaveStatus, string> = {
  loading: 'Opening…',
  saved: 'Saved',
  unsaved: 'Saving…',
  saving: 'Saving…',
  retrying: 'Saving soon…',
  offline: 'Offline — saves when you reconnect',
  closed: '',
};

function isTypingTarget(el: EventTarget | null): boolean {
  const n = el as HTMLElement | null;
  if (!n || !n.tagName) return false;
  const tag = n.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || n.isContentEditable;
}

export function Notebook({ conn, touch }: { conn: RoomConnection; touch: boolean }) {
  const game = useStore(conn.gameView);
  const lobby = useStore(conn.lobbyView);
  const ctl = useMemo(() => notebookFor(conn), [conn]);
  const nb = useStore(ctl.state);
  const [open, setOpen] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const hasGame = !!game && !!nb.matchId;
  const lobbyId = lobby?.lobby.id ?? null;
  const lobbyMode = !game && !!lobbyId;
  const shown = hasGame || lobbyMode;
  const [lobbyText, setLobbyText] = useLobbyNotes(lobbyId);
  const pool = useMemo(() => guessPool(lobby?.lobby.script ?? 'trouble-brewing'), [lobby?.lobby.script]);
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => setHint(null), 2500);
    return () => clearTimeout(t);
  }, [hint]);

  // Ask for the notebook once mounted (it may have been pushed before this UI existed).
  useEffect(() => {
    if (game && !nb.loaded) ctl.load();
  }, [ctl, !!game, nb.loaded]);
  // Game starts or ends: close (the drawer switches between the scratchpad and the game notebook).
  useEffect(() => {
    setOpen(false);
  }, [!!game]);

  const close = () => {
    setOpen(false);
    ctl.flush();
    // Hand the keyboard back to the town (Enter = chat, WASD = walk).
    const a = document.activeElement as HTMLElement | null;
    if (a && drawerRef.current?.contains(a)) a.blur();
  };

  // N toggles (never while typing / with modifiers / under a modal); Escape closes.
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && open) {
        const inside = drawerRef.current?.contains(document.activeElement);
        if (!inside && isTypingTarget(document.activeElement)) return; // e.g. the chat box owns Escape
        e.preventDefault();
        e.stopImmediatePropagation(); // don't also "leave the building"
        close();
        return;
      }
      if (e.code !== 'KeyN' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      if (open) close();
      else setOpen(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [shown, open]);

  // Opening moves focus into the drawer (not into a field: walking keys keep working).
  useEffect(() => {
    if (open) drawerRef.current?.focus({ preventScroll: true });
  }, [open]);

  useBottomDock(btnRef, shown);
  useVoiceClearance(drawerRef, open && !touch);

  if (!shown) return null;
  const toggleButton = (
    <button
      ref={btnRef}
      class={`ctn-book${open ? ' on' : ''}`}
      aria-label={open ? 'Close your notebook' : 'Open your private notebook'}
      aria-expanded={open}
      aria-controls="ctn-drawer"
      title={touch ? 'Notebook (private)' : 'Notebook (private) · N'}
      onClick={() => (open ? close() : setOpen(true))}
    >
      <BookGlyph /> Notebook
    </button>
  );
  const head = (status: SaveStatus | null) => (
    <header class="ctn-head">
      <span class="ctn-title">Notebook</span>
      {status ? (
        <span class={`ctn-status ctn-status-${status}`} role="status" aria-live="polite">
          {status === 'saved' && <span aria-hidden="true">✓ </span>}
          {STATUS_TEXT[status]}
        </span>
      ) : (
        <span class="ctn-status" />
      )}
      <button class="ctn-close" onClick={close} aria-label="Close notebook" title={touch ? 'Close' : 'Close · N or Esc'}>
        ✕
      </button>
    </header>
  );
  const lobbyPage = (label: string) => (
    <label class="ctn-page">
      <span class="ctn-page-label">{label}</span>
      <textarea
        class="ctn-text"
        value={lobbyText}
        maxLength={NOTEBOOK_TEXT_MAX}
        placeholder="Anything while you wait — who you know, plans, what to try this game…"
        spellcheck={false}
        onInput={(e) => setLobbyText((e.currentTarget as HTMLTextAreaElement).value)}
      />
    </label>
  );
  if (lobbyMode) {
    return (
      <>
        {toggleButton}
        {open && (
          <aside
            id="ctn-drawer"
            ref={drawerRef}
            class={`ctn ctn-lobby${touch ? ' ctn-touch' : ''}${reducedMotion() ? ' ctn-still' : ''}`}
            tabIndex={-1}
            role="complementary"
            aria-label="Your private notebook"
          >
            {head(null)}
            <p class="ctn-private">
              <span aria-hidden="true">🔒</span> Only you can see this. It is saved on this device. When the game starts you also get a
              row for every seat.
            </p>
            <div class="ctn-body">
              <GuessStrip
                people={(lobby?.members ?? [])
                  .filter((m) => m.role === 'player')
                  .map((m) => ({ key: m.pid, name: m.displayName, preset: m.cosmetics.preset ?? null, me: m.pid === lobby?.youPid, dead: false, guess: null }))}
                pool={pool}
                onGuess={() => setHint("The game hasn't started yet: guess roles once characters are dealt.")}
                locked
                hint={hint}
              />
              {lobbyPage('Notes')}
            </div>
          </aside>
        )}
      </>
    );
  }
  if (!game) return null;
  const players = [...(game.players ?? [])].sort((a, b) => a.seat - b.seat);
  const mySeat = game.kind === 'player' ? game.you.seat : null;
  const presetOf = (pid: string) => lobby?.members.find((m) => m.pid === pid)?.cosmetics.preset ?? null;
  const status = saveStatus(nb, Date.now());
  const full = usage(nb.data);
  const isSt = game.kind === 'storyteller';

  return (
    <>
      {toggleButton}
      {open && (
        <aside
          id="ctn-drawer"
          ref={drawerRef}
          class={`ctn${touch ? ' ctn-touch' : ''}${reducedMotion() ? ' ctn-still' : ''}`}
          tabIndex={-1}
          role="complementary"
          aria-label="Your private notebook"
        >
          {head(status)}
          <p class="ctn-private">
            <span aria-hidden="true">🔒</span> {isSt ? 'Your scratchpad — players never see it.' : 'Only you can see this — not even the Storyteller.'}
          </p>
          {nb.notice && (
            <div class="ctn-notice" role="alert">
              <span>Newer notes from your other device were loaded.</span>
              <span class="ctn-notice-actions">
                <button onClick={() => ctl.keepMine()}>Keep this device's</button>
                <button class="primary" onClick={() => ctl.dismissNotice()}>
                  OK
                </button>
              </span>
            </div>
          )}
          {!nb.loaded ? (
            <div class="ctn-loading">
              <span class="ct-spinner" aria-hidden="true" /> Opening your notebook…
            </div>
          ) : (
            <div class="ctn-body">
              <GuessStrip
                people={players.map((p) => ({
                  key: String(p.seat),
                  name: p.name,
                  preset: presetOf(p.pid),
                  me: p.seat === mySeat,
                  dead: !p.alive,
                  guess: seatNote(nb.data, p.seat).guess ?? null,
                  seat: p.seat,
                }))}
                pool={pool}
                onGuess={(person, guess) => person.seat !== undefined && ctl.edit({ kind: 'guess', seat: person.seat, guess })}
                hint={hint}
              />
              <ul class="ctn-seats" aria-label="Players">
                {players.map((p) => (
                  <SeatRow key={p.seat} player={p} preset={presetOf(p.pid)} me={p.seat === mySeat} note={seatNote(nb.data, p.seat)} ctl={ctl} />
                ))}
              </ul>
              <label class="ctn-page">
                <span class="ctn-page-label">Notes</span>
                <textarea
                  class="ctn-text"
                  value={nb.data.text}
                  maxLength={NOTEBOOK_TEXT_MAX}
                  placeholder="Anything — who claimed what, how people voted, your theory…"
                  spellcheck={false}
                  onInput={(e) => ctl.edit({ kind: 'text', text: (e.currentTarget as HTMLTextAreaElement).value })}
                />
              </label>
              {lobbyText && (
                <details class="ctn-lobby-notes">
                  <summary>Waiting-room notes (this device)</summary>
                  {lobbyPage('Waiting-room notes')}
                </details>
              )}
              {full > 0.8 && <p class="ctn-full">Notebook {Math.min(100, Math.round(full * 100))}% full</p>}
            </div>
          )}
        </aside>
      )}
    </>
  );
}

function SeatRow({
  player,
  preset,
  me,
  note,
  ctl,
}: {
  player: PublicPlayerView;
  preset: string | null;
  me: boolean;
  note: { note: string; guess?: CharacterId | null; mark?: NotebookMark | null };
  ctl: ReturnType<typeof notebookFor>;
}) {
  const seat = player.seat;
  const ghost = player.alive ? undefined : player.ghostVoteAvailable ? true : ('spent' as const);
  const guess = note.guess ?? null;
  return (
    <li class={`ctn-seat${player.alive ? '' : ' dead'}${me ? ' me' : ''}${note.mark ? ` mark-${note.mark}` : ''}`}>
      <span class="ctn-portrait">
        {preset ? <CastPortrait id={preset} size={36} crop="bust" ghost={ghost} /> : <span class="ctn-portrait-empty" aria-hidden="true" />}
      </span>
      <span class="ctn-who">
        <span class="ctn-name" title={player.name}>
          {guess && <RoleIcon id={guess} size={16} label={false} class="ctn-name-guess" />}
          {player.name}
          {me && <small> (you)</small>}
        </span>
        <small class="ctn-seatno">
          Seat {seat + 1}
          {!player.alive && ' · dead'}
        </small>
      </span>
      <span class="ctn-marks" role="group" aria-label={`Trust marker for ${player.name}`}>
        {MARKS.map((m) => (
          <button
            key={m.id}
            class={`ctn-mark ctn-mark-${m.id}`}
            aria-pressed={note.mark === m.id}
            aria-label={m.label}
            title={m.label}
            onClick={() => ctl.edit({ kind: 'mark', seat, mark: note.mark === m.id ? null : m.id })}
          >
            {m.glyph}
          </button>
        ))}
      </span>
      <input
        class="ctn-note"
        type="text"
        value={note.note}
        maxLength={NOTEBOOK_NOTE_MAX}
        placeholder={me ? 'What you told people…' : 'Claims, votes, suspicions…'}
        aria-label={`Note about ${player.name}`}
        enterKeyHint="next"
        spellcheck={false}
        onInput={(e) => ctl.edit({ kind: 'note', seat, note: (e.currentTarget as HTMLInputElement).value })}
        onKeyDown={(e) => {
          // Enter = next note (a one-line field never submits anything).
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const all = [...((e.currentTarget as HTMLElement).closest('.ctn-body')?.querySelectorAll<HTMLInputElement>('.ctn-note, .ctn-text') ?? [])];
          all[all.indexOf(e.currentTarget as HTMLInputElement) + 1]?.focus();
        }}
      />
    </li>
  );
}

/** The roles one may guess: the lobby script's characters ('custom' has no fixed list: every regular character). */
function guessPool(script: ScriptId): CharacterId[] {
  const own = SCRIPT_INFO[script]?.characters ?? [];
  const ids = (own.length ? own : CHARACTER_IDS) as readonly string[];
  return ids.filter((id) => id in CHARACTER_INFO && GROUPS.some((g) => g.type === CHARACTER_INFO[id as CharacterId].type)) as CharacterId[];
}

interface GuessPerson {
  key: string;
  name: string;
  preset: string | null;
  me: boolean;
  dead: boolean;
  guess: CharacterId | null;
  seat?: number;
}

/** Sideways strip: one card per player (portrait, name, role guess). `locked` = waiting room. */
function GuessStrip({
  people,
  pool,
  onGuess,
  locked = false,
  hint,
}: {
  people: GuessPerson[];
  pool: CharacterId[];
  onGuess: (p: GuessPerson, guess: CharacterId | null) => void;
  locked?: boolean;
  hint: string | null;
}) {
  const stripRef = useRef<HTMLUListElement>(null);
  // A mouse wheel scrolls the strip sideways (it has no vertical room to scroll).
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  return (
    <section class="ctn-guesses" aria-label="Role guesses">
      <span class="ctn-page-label">Role guesses</span>
      {people.length === 0 ? (
        <p class="ctn-strip-empty">No players yet.</p>
      ) : (
        <ul class="ctn-strip" ref={stripRef}>
          {people.map((p) => (
            <li key={p.key} class={`ctn-card${p.me ? ' me' : ''}${p.dead ? ' dead' : ''}${p.guess ? ' set' : ''}`}>
              <span class="ctn-card-face">
                {p.preset ? <CastPortrait id={p.preset} size={40} crop="bust" ghost={p.dead ? true : undefined} /> : <span class="ctn-portrait-empty" aria-hidden="true" />}
                {p.guess && <RoleIcon id={p.guess} size={20} label={false} class="ctn-card-role" />}
              </span>
              <span class="ctn-card-name" title={p.name}>
                {p.me ? 'You' : p.name}
              </span>
              <select
                aria-label={`Role guess for ${p.me ? 'yourself' : p.name}`}
                value={p.guess ?? ''}
                class={p.guess ? 'set' : ''}
                onMouseDown={(e) => {
                  if (!locked) return;
                  e.preventDefault(); // no list to pick from before the game
                  onGuess(p, null);
                }}
                onChange={(e) => {
                  const sel = e.currentTarget as HTMLSelectElement;
                  if (locked) {
                    sel.value = '';
                    onGuess(p, null);
                    return;
                  }
                  onGuess(p, sel.value ? (sel.value as CharacterId) : null);
                }}
              >
                <option value="">Role?</option>
                {GROUPS.map((g) => {
                  const ids = pool.filter((id) => CHARACTER_INFO[id].type === g.type);
                  return ids.length ? (
                    <optgroup key={g.type} label={g.label}>
                      {ids.map((id) => (
                        <option key={id} value={id}>
                          {CHARACTER_INFO[id].name}
                        </option>
                      ))}
                    </optgroup>
                  ) : null;
                })}
                {p.guess && !pool.includes(p.guess) && <option value={p.guess}>{CHARACTER_INFO[p.guess].name}</option>}
              </select>
            </li>
          ))}
        </ul>
      )}
      {hint && (
        <div class="ctn-hint" role="alert">
          {hint}
        </div>
      )}
    </section>
  );
}

/** Waiting-room scratchpad: kept in this browser per lobby (never sent anywhere), saved as you type. */
const LOBBY_NOTES_PREFIX = 'ct.notebook.lobby.';
function useLobbyNotes(lobbyId: string | null): [string, (t: string) => void] {
  const key = lobbyId ? LOBBY_NOTES_PREFIX + lobbyId : null;
  const [text, setText] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<{ key: string; text: string } | null>(null);
  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    try {
      if (p.text) localStorage.setItem(p.key, p.text);
      else localStorage.removeItem(p.key);
    } catch {
      /* storage full or blocked: the notes stay for this page only */
    }
  };
  useEffect(() => {
    let v = '';
    try {
      v = key ? (localStorage.getItem(key) ?? '') : '';
    } catch {
      v = '';
    }
    setText(v.slice(0, NOTEBOOK_TEXT_MAX));
    return flush;
  }, [key]);
  const set = (t: string) => {
    const v = t.slice(0, NOTEBOOK_TEXT_MAX);
    setText(v);
    if (!key) return;
    pending.current = { key, text: v };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 400);
  };
  return [text, set];
}

function BookGlyph(): JSX.Element {
  // A tiny pixel-ish closed book with a clasp (inherits the toolbar's accent colour).
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" shape-rendering="crispEdges">
      <path d="M3 2h10l2 2v12H5l-2-2z" fill="currentColor" opacity="0.25" />
      <path d="M3 2h10v12H3z M3 14l2 2h10V4l-2-2" fill="none" stroke="currentColor" stroke-width="1.5" />
      <path d="M6 5h5M6 7.5h5" stroke="currentColor" stroke-width="1.2" />
      <rect x="12" y="7" width="3" height="3" fill="currentColor" />
    </svg>
  );
}

/**
 * Sit at the bottom of the screen, just left of the Point & pins button (bottom-right dock),
 * bottom edges aligned. The dock moves on its own (voice panel, touch layout), so follow it.
 * Falls back to the CSS position if there is no dock.
 */
function useBottomDock(ref: { current: HTMLElement | null }, active: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const place = () => {
      const pins = document.querySelector<HTMLElement>('.cts-dock > button.cts-toggle:not(.cts-char)');
      const r = pins?.getBoundingClientRect();
      if (!r || !r.width) {
        el.style.right = '';
        el.style.bottom = '';
        return;
      }
      el.style.right = `${Math.max(8, Math.round(window.innerWidth - r.left + 8))}px`;
      el.style.bottom = `${Math.max(8, Math.round(window.innerHeight - r.bottom + (r.height - el.offsetHeight) / 2))}px`;
    };
    place();
    const t = setInterval(place, 500); // the dock mounts late and moves with the voice panel
    window.addEventListener('resize', place);
    return () => {
      clearInterval(t);
      window.removeEventListener('resize', place);
    };
  }, [active]);
}

/** Desktop: stop the drawer above the voice panel (bottom-right) so "am I muted" stays visible. */
function useVoiceClearance(ref: { current: HTMLElement | null }, active: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    let ro: ResizeObserver | null = null;
    let watched: Element | null = null;
    const place = () => {
      const v = document.querySelector<HTMLElement>('.ctv');
      if (v !== watched) {
        ro?.disconnect();
        ro = v ? new ResizeObserver(place) : null;
        if (v) ro!.observe(v);
        watched = v;
      }
      const r = v?.getBoundingClientRect();
      const onRight = r && r.width > 0 && r.left > window.innerWidth / 2;
      const gap = onRight ? Math.max(12, Math.round(window.innerHeight - r.top + 8)) : 12;
      // Never squeeze the drawer below ~280px: then it may overlap a tall, expanded voice panel.
      const maxGap = Math.max(12, window.innerHeight - el.getBoundingClientRect().top - 280);
      el.style.bottom = `${Math.min(gap, maxGap)}px`;
    };
    place();
    const t = setInterval(place, 1000); // the voice panel mounts/unmounts on its own
    window.addEventListener('resize', place);
    return () => {
      clearInterval(t);
      ro?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [active]);
}

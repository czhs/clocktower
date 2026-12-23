import { useEffect, useRef, useState } from 'preact/hooks';
import {
  LOBBY_DESCRIPTION_MAX,
  LOBBY_NAME_MAX,
  MAX_PLAYERS,
  MIN_PLAYERS,
  SCRIPTS,
  type AccountView,
  type LobbyRoomView,
  type MemberView,
  type ScriptId,
  type StorytellerMode,
  type WorldId,
  WORD_LOBBY_ID_RE,
} from '@ct/protocol';
import { useStore } from '../../net/store';
import type { RoomConnection } from '../../net/room';
import { helpSeen, openHelp } from '../common/HowToPlay';
import { openRulebook } from '../rulebook';
import { CastPortrait } from '../common/castPortrait';
import { VoiceIcon } from '../voice/VoiceIcons';
import { CharacterPicker, characterOf, takenBy } from './CharacterPicker';
import { copyText, SCRIPT_LABEL, shareUrl, worldOfLobby } from './finder';
import { MODE_COPY, modeOf, timingsOf, timingsSummary } from '../clock/logic';
import { AutoTimingsEditor, useTimingsDraft, WorldBadge } from './ModeSettings';
import { useV3Skin } from '../common/v3skinLobby'; // (v3 WP6) a v3 lobby wears the v3 DOM skin
import { StPrepareButton } from '../storyteller/prepareSlot'; // (v2.2) the Storyteller's tools before the game
import { AutoStorylineSetting } from '../common/lazyTown'; // (v2.2) automatic games: storyline (v2.4: lazy chunk)
import { ChatFilterSetting, MemberModTools, MutedBadge, RemovedList } from './moderation'; // (v2.3 OPS-6)
import { shortcutAllowed, storedPttCode } from '../hud/logic';
import { lobbyDialog } from './lobbyUi';
import '../auth/auth.css';
import './lobby.css';

// Waiting room: a compact sheet over the town (top-left on desktop, where the HUD lives once the game
// starts; a top sheet on phones) so players can walk around while they wait: the lobby name, Leave and the
// primary actions (Ready / Start / Storyteller / Invite). Everything else lives in its own place:
//   * Share (code + link) and Lobby settings (name, script, seats, mode, chat filter): centred dialogs opened
//     from the top-right toolbar (GameScreen Toolbar -> lobbyUi.ts);
//   * the player list (Storyteller, players, moderation, removed, your character): a right-side panel (P).
// Both side panels hide to a framed stripe at the screen edge (Tab / P, or click the stripe).
// (Nearby chat is ChatPanel, docked bottom-left; this sheet stops above it via --ct-chat-h.)
const narrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches;

// The whole sheet slides away to a thin framed stripe at the screen edge (Tab, or click the stripe); the
// stripe sits inside the sheet's right edge while it is open. Kept per tab, so a reload keeps it hidden.
function readHidden(key: string, fallback: boolean): boolean {
  try {
    const v = sessionStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}
function writeHidden(key: string, on: boolean) {
  try {
    sessionStorage.setItem(key, on ? '1' : '0');
  } catch {
    // private mode: lasts until reload
  }
}

/** A side panel's hidden state (kept per tab) and its key: `code` toggles it (not while typing / in a dialog). */
function useSidePanel(key: string, code: string, fallback: boolean, extra?: (e: KeyboardEvent) => boolean) {
  const [hidden, setState] = useState(() => readHidden(key, fallback));
  const set = (next: boolean | ((h: boolean) => boolean)) =>
    setState((h) => {
      const v = typeof next === 'function' ? next(h) : next;
      writeHidden(key, v);
      return v;
    });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== code || (extra && !extra(e))) return;
      const active = document.activeElement as HTMLElement | null;
      const modalOpen = !!document.querySelector('[aria-modal="true"]');
      if (!shortcutAllowed(e, active, { modalOpen, pttCode: storedPttCode() })) return;
      e.preventDefault();
      set((h) => !h);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return [hidden, set] as const;
}

export function WaitingRoom({ conn, onLeave }: { conn: RoomConnection; account: AccountView; onLeave: () => void }) {
  const view = useStore(conn.lobbyView);
  const status = useStore(conn.status);
  useV3Skin(conn);
  const [notice, setNotice] = useState<string | null>(null);
  // Tab hides / shows the sheet (Shift+Tab still moves focus); P the player list (hidden at first on phones).
  const [hidden, setHidden] = useSidePanel('ct.waiting.hidden', 'Tab', false, (e) => !e.shiftKey);
  const [listHidden, setListHidden] = useSidePanel('ct.players.hidden', 'KeyP', narrow());
  const dialog = useStore(lobbyDialog);
  const closeCharacter = () => (lobbyDialog.set(null), setPickError(null));
  const [pickError, setPickError] = useState<string | null>(null);

  useEffect(
    () =>
      conn.events.on('error', (e) => {
        if (e.for === 'lobby:cosmetics') {
          // Lost a race for a character (or similar): explain it inside the picker.
          setPickError(/taken|already|in use/i.test(e.message) ? 'Someone just picked that character. Choose another one.' : e.message);
          lobbyDialog.set('character');
          return;
        }
        if (!e.for || e.for.startsWith('lobby:')) setNotice(e.message);
      }),
    [conn],
  );
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  if (!view)
    return (
      <div class="ct-waiting panel" role="status">
        <span class="ct-spinner" aria-hidden="true" />
        Joining lobby…
      </div>
    );
  const me = view.members.find((m) => m.pid === view.youPid);
  // The host (lobby creator) runs the waiting room: settings, removals, Start. The Storyteller runs
  // the game once it starts.
  const isHost = !!me?.isHost;
  const isSt = me?.role === 'storyteller';
  const st = view.members.find((m) => m.role === 'storyteller') ?? null;
  const players = view.members.filter((m) => m.role === 'player');
  const readyCount = players.filter((m) => m.ready).length;
  const notReady = players.filter((m) => !m.ready);
  const auto = isAuto(view);
  const host = view.members.find((m) => m.isHost) ?? null;
  const canStartHere = isHost;

  return (
    <>
    <div class={`ct-waiting panel${hidden ? ' ct-waiting-hidden' : ''}`} role="dialog" aria-label="Waiting room" aria-modal="false">
      <div class="ct-waiting-main" id="ct-waiting-main" hidden={hidden}>
      <header class="ct-waiting-head">
        <div class="ct-waiting-title">
          <h2 class="ct-waiting-name">{view.lobby.name}</h2>
          {/* (v3 WP6) the town badge leads the meta line, so the name keeps the whole title width */}
          <div class="muted ct-small ct-waiting-meta">
            <WorldBadge world={worldOfLobby(view)} />{' '}
            {players.length}/{view.storyPlayers ?? view.lobby.maxPlayers} players · {readyCount} ready
            {' · '}
            <button class="ct-link ct-waiting-script" onClick={openRulebook} title="Open the rulebook on this script">
              {SCRIPT_LABEL[view.lobby.script]}
            </button>
            {auto && <> · Automatic</>}
            {status === 'reconnecting' && <span class="ct-error"> · {navigator.onLine === false ? 'offline, waiting for network…' : 'reconnecting…'}</span>}
          </div>
        </div>
        <button class="ct-waiting-leave" onClick={onLeave}>
          Leave
        </button>
      </header>

      <div class="ct-waiting-actions">
        {me?.role === 'player' && <ReadyButton conn={conn} ready={me.ready} lastOne={!me.ready && notReady.length === 1 && players.length >= MIN_PLAYERS} />}
        {canStartHere && (
          <button class="primary ct-start" disabled={!view.canStart} onClick={() => conn.send('lobby:start', {})}>
            Start game
          </button>
        )}
        {isSt && !auto && <StPrepareButton conn={conn} /> /* (v2.2, rules-storyteller) prepare + practice */}
        {!st && !isSt && !auto && (
          <button onClick={() => conn.send('lobby:claimStoryteller', {})} title="Run the game as the Storyteller (not counted as a player)">
            Be the Storyteller
          </button>
        )}
        {st && !isSt && !auto &&
          (view.youRequestedSt ? (
            <button onClick={() => conn.send('lobby:cancelStoryteller', {})} title={`Waiting for ${st.displayName} to answer`}>
              Cancel Storyteller request
            </button>
          ) : (
            <button onClick={() => conn.send('lobby:claimStoryteller', {})} title={`Ask ${st.displayName} to hand you the Storyteller seat`}>
              Ask to be Storyteller
            </button>
          ))}
        {isSt && <StRequests view={view} conn={conn} />}
        {players.length < (view.storyPlayers ?? MIN_PLAYERS) && <InviteButton lobbyId={view.lobby.id} lobbyName={view.lobby.name} world={worldOfLobby(view)} />}
        {notReady.length > 0 && players.length >= MIN_PLAYERS && (isSt || isHost || me?.ready) ? (
          <p class="ct-waiting-status muted ct-small" aria-live="polite">
            Waiting for {listNames(notReady.map((m) => m.displayName))} to press Ready
            {notReady.some((m) => !m.connected) && ' (some are disconnected)'}
          </p>
        ) : view.startBlockers.length > 0 ? (
          <p class="ct-waiting-status muted ct-small" aria-live="polite">
            {view.startBlockers.join(' · ')}
          </p>
        ) : (
          <p class="ct-waiting-status ct-ok ct-small" aria-live="polite">
            {canStartHere
              ? 'Everyone is ready — start when you like.'
              : auto
                ? `Everyone is ready. Waiting for ${host?.displayName ?? 'the host'} to start.`
                : `Everyone is ready. Waiting for ${host?.displayName ?? 'the host'} to start.`}
          </p>
        )}
      </div>

      {!helpSeen() && (
        <button class="ct-waiting-newbie" onClick={openHelp}>
          <span aria-hidden="true">?</span> First time here? <u>How to play</u> — one minute
        </button>
      )}
      {notice && (
        <p class="ct-error ct-notice" role="alert">
          {notice}
        </p>
      )}

      </div>
      <button
        class="ct-waiting-stripe"
        aria-controls="ct-waiting-main"
        aria-expanded={!hidden}
        title={hidden ? 'Show the waiting room (Tab)' : 'Hide the waiting room (Tab)'}
        aria-label={hidden ? 'Show the waiting room' : 'Hide the waiting room'}
        onClick={() => setHidden((h) => !h)}
      >
        <StripeArrow right={hidden} />
        <span class="ct-stripe-label">{hidden ? 'Show lobby' : 'Hide'}</span>
      </button>
    </div>

    {/* ctp-skin: the v3 vendor skin (v3/assets/ui/panels.css) frames buttons under .ct-waiting but not .ct-players */}
    <div class={`ct-players panel ctp-skin${listHidden ? ' ct-players-hidden' : ''}`} role="region" aria-label="Players">
      <button
        class="ct-waiting-stripe"
        aria-controls="ct-players-main"
        aria-expanded={!listHidden}
        title={listHidden ? 'Show the player list (P)' : 'Hide the player list (P)'}
        aria-label={listHidden ? 'Show the player list' : 'Hide the player list'}
        onClick={() => setListHidden((h) => !h)}
      >
        <StripeArrow right={!listHidden} />
        <span class="ct-stripe-label">{listHidden ? 'Show players' : 'Hide'}</span>
      </button>
      <div class="ct-players-main" id="ct-players-main" hidden={listHidden}>
        <h2 class="ct-players-title">
          Players <span class="muted">({players.length}/{view.storyPlayers ?? view.lobby.maxPlayers})</span>
        </h2>
        <div class="ct-players-body">
          {auto ? (
            <p class="muted ct-small ct-players-auto">Automatic game: no Storyteller.</p>
          ) : st ? (
            <>
              <h3>Storyteller</h3>
              <MemberRow m={st} view={view} me={me} conn={conn} />
            </>
          ) : (
            <div class="ct-member ct-member-empty">
              <span class="muted">Storyteller seat open — someone must take it to start.</span>
            </div>
          )}
          {isSt && (
            <button class="ct-link ct-players-giveup" onClick={() => conn.send('lobby:releaseStoryteller', {})}>
              Give up Storyteller seat
            </button>
          )}
          <h3>Players</h3>
          <ul class="ct-members">
            {players.map((m) => (
              <li key={m.pid}>
                <MemberRow m={m} view={view} me={me} conn={conn} />
              </li>
            ))}
            {players.length === 0 && <li class="muted ct-small">No players yet — use Share (top right) to invite friends.</li>}
          </ul>
          <RemovedList view={view} conn={conn} />
        </div>
      </div>
    </div>

    {dialog === 'share' && <ShareDialog view={view} onClose={() => lobbyDialog.set(null)} />}
    {dialog === 'character' && me && (
      <LobbyModal title="Change character" onClose={closeCharacter} wide>
        <LobbyCharacter conn={conn} view={view} me={me} onDone={closeCharacter} error={pickError} setError={setPickError} />
      </LobbyModal>
    )}
    {dialog === 'settings' && <LobbySettingsDialog view={view} conn={conn} isHost={isHost} st={st} auto={auto} onClose={() => lobbyDialog.set(null)} />}
    </>
  );
}

/** A centred dialog over the town (Escape or a click outside closes it). */
function LobbyModal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: preact.ComponentChildren; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const id = `ct-lobby-modal-${title.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div class="ct-modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class={`panel ct-modal ct-lobby-modal${wide ? ' ct-lobby-modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={id}>
        <div class="ct-lobby-modal-head">
          <h2 id={id}>{title}</h2>
          <button class="ct-lobby-modal-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Share: the lobby code and the link, each with its own Copy button. */
function ShareDialog({ view, onClose }: { view: LobbyRoomView; onClose: () => void }) {
  const world = worldOfLobby(view);
  const id = view.lobby.id;
  const url = shareUrl(id, world); // (v3 URL paths) inside the lobby's own app: /lobby/x or /v2/lobby/x
  return (
    <LobbyModal title="Share this lobby" onClose={onClose}>
      <p class="muted ct-small">Send friends the link, or have them type the code after /lobby/ in the address bar.</p>
      {WORD_LOBBY_ID_RE.test(id) && <CopyRow label="Lobby code" value={id} mono />}
      <CopyRow label="Link" value={url} />
    </LobbyModal>
  );
}

function CopyRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const t = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div class="ct-field ct-copy-row">
      <span>{label}</span>
      <div class="ct-share">
        <input readOnly value={value} class={mono ? 'ct-copy-mono' : ''} aria-label={label} onFocus={(e) => (e.currentTarget as HTMLInputElement).select()} />
        <button onClick={async () => setCopied(await copyText(value))}>{copied === null ? 'Copy' : copied ? 'Copied' : 'Copy failed'}</button>
      </div>
    </div>
  );
}

/** Lobby settings: name, description, script, seats (host edits; others read), who runs the game, chat filter. */
function LobbySettingsDialog({
  view,
  conn,
  isHost,
  st,
  auto,
  onClose,
}: {
  view: LobbyRoomView;
  conn: RoomConnection;
  isHost: boolean;
  st: MemberView | null;
  auto: boolean;
  onClose: () => void;
}) {
  return (
    <LobbyModal title="Lobby settings" onClose={onClose} wide>
      {isHost ? (
        <HostSettings view={view} conn={conn} onDone={onClose} />
      ) : (
        <dl class="ct-lobby-facts">
          <dt>Name</dt>
          <dd>{view.lobby.name}</dd>
          {view.lobby.description && (
            <>
              <dt>Description</dt>
              <dd class="ct-waiting-desc">{view.lobby.description}</dd>
            </>
          )}
          <dt>Script</dt>
          <dd>{SCRIPT_LABEL[view.lobby.script]}</dd>
          <dt>Player seats</dt>
          <dd>{view.lobby.maxPlayers}</dd>
        </dl>
      )}
      <GameMode view={view} conn={conn} isHost={isHost} st={st} auto={auto} />
      <ChatFilterSetting view={view} conn={conn} isHost={isHost} />
      {!isHost && <p class="muted ct-small">Only the host can change these.</p>}
    </LobbyModal>
  );
}

/**
 * The stripe's arrow: a tall, narrow pixel-art triangle (3 × 13 art pixels, drawn 2 CSS px each) in the theme's gold,
 * lit on top, shaded below, with a dark outline. Points left (hide) or right (show).
 */
const ARROW_W = 3;
const ARROW_H = 13;
function StripeArrow({ right }: { right: boolean }) {
  const mid = (ARROW_H - 1) / 2;
  const fill: preact.JSX.Element[] = [];
  const edge: preact.JSX.Element[] = [];
  for (let y = 0; y < ARROW_H; y++) {
    const x0 = Math.round(Math.abs(y - mid) * ((ARROW_W - 1) / mid)); // tip at x = 0 on the middle row
    const w = ARROW_W - x0;
    const color = y < mid - 1 ? '#f0d48a' : y <= mid ? '#d5b56a' : '#b0843c';
    fill.push(<rect key={`f${y}`} x={x0 + 1} y={y + 1} width={w} height={1} fill={color} />);
    edge.push(<rect key={`e${y}`} x={x0} y={y} width={w + 2} height={3} fill="#1e1608" />);
  }
  return (
    <svg
      class="ct-waiting-arrow"
      aria-hidden="true"
      viewBox={`0 0 ${ARROW_W + 2} ${ARROW_H + 2}`}
      width={(ARROW_W + 2) * 2}
      height={(ARROW_H + 2) * 2}
      shape-rendering="crispEdges"
      style={right ? { transform: 'scaleX(-1)' } : undefined}
    >
      {edge}
      {fill}
    </svg>
  );
}

/**
 * Ready toggle. Optimistic: the label flips on click, and the latest server view confirms it. If the
 * server hasn't confirmed within 2.5 s the request is re-sent once (lost click / dropped frame),
 * then the button falls back to the server's state with a hint. The click handler reads the
 * desired state from a ref, never from a stale render.
 */
function listNames(names: string[]): string {
  if (names.length <= 3) return names.join(', ').replace(/, ([^,]*)$/, ' and $1');
  return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
}

function ReadyButton({ conn, ready, lastOne }: { conn: RoomConnection; ready: boolean; lastOne?: boolean }) {
  const [pending, setPending] = useState<boolean | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const serverReady = useRef(ready);
  serverReady.current = ready;
  const pendingRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (pendingRef.current !== null && pendingRef.current === ready) {
      pendingRef.current = null;
      setPending(null);
      setHint(null);
    }
  }, [ready]);
  useEffect(() => {
    if (pending === null) return;
    const want = pending;
    const retry = setTimeout(() => {
      if (pendingRef.current === want && serverReady.current !== want) conn.send('lobby:ready', { ready: want });
    }, 2500);
    const giveUp = setTimeout(() => {
      if (pendingRef.current === want && serverReady.current !== want) {
        pendingRef.current = null;
        setPending(null);
        setHint('The server did not confirm — check your connection and try again.');
      }
    }, 6000);
    return () => {
      clearTimeout(retry);
      clearTimeout(giveUp);
    };
  }, [pending, conn]);
  const shown = pending ?? ready;
  return (
    <>
      <button
        class={shown ? 'ct-ready-on' : `primary${lastOne ? ' ct-nudge' : ''}`}
        title={lastOne && !shown ? 'Everyone else is ready' : undefined}
        aria-pressed={shown}
        onClick={() => {
          const want = !(pendingRef.current ?? serverReady.current);
          pendingRef.current = want;
          setPending(want);
          setHint(null);
          conn.send('lobby:ready', { ready: want });
        }}
      >
        {shown ? 'Not ready' : "I'm ready"}
      </button>
      {hint && (
        <p class="ct-error ct-small ct-waiting-status" role="alert">
          {hint}
        </p>
      )}
    </>
  );
}

/** (mic / speaker toggles) Their mic and speaker as they switched them (both off = voice off). */
function MemberVoice({ voice, name }: { voice: MemberView['voice']; name: string }) {
  const mic = !!voice?.mic;
  const speaker = !!voice?.speaker;
  const text = `${name}: mic ${mic ? 'on' : 'off'}, speaker ${speaker ? 'on' : 'off'}`;
  return (
    <span class="ct-member-voice" title={text} aria-label={text} role="img">
      <VoiceIcon kind="mic" on={mic} scale={1} />
      <VoiceIcon kind="speaker" on={speaker} scale={1} />
    </span>
  );
}

/** Someone's row: a lone Report stays a link; the host's and Storyteller's actions fold behind one Manage button. */
function MemberTools({ many, name, children }: { many: boolean; name: string; children: preact.ComponentChildren }) {
  const [open, setOpen] = useState(false);
  if (!many) return <span class="ct-member-tools">{children}</span>;
  return (
    <>
      <button class="ct-link ct-small" aria-expanded={open} aria-label={`Manage ${name}`} onClick={() => setOpen(!open)}>
        {open ? 'Close' : 'Manage'}
      </button>
      {open && <span class="ct-member-tools ct-member-tools-open">{children}</span>}
    </>
  );
}

function MemberRow({ m, view, me, conn }: { m: MemberView; view: LobbyRoomView; me: MemberView | undefined; conn?: RoomConnection }) {
  const you = m.pid === view.youPid;
  // The host or the Storyteller moves the Storyteller seat; the host removes players.
  const canTransferSt = !!me && (me.isHost || me.role === 'storyteller') && m.role === 'player' && !isAuto(view);
  const hostTools = !!me?.isHost && !you;
  const face = m.role === 'storyteller' ? 'storyteller' : characterOf(m.cosmetics)?.id;
  return (
    <div class={`ct-member ${m.connected ? '' : 'ct-member-away'}`}>
      <span class="ct-member-name">
        {face && <CastPortrait id={face} size={28} crop="bust" class="ct-member-face" />}
        {m.displayName}
        <MemberVoice voice={m.voice} name={m.displayName} />
        {you && <span class="ct-badge">you</span>}
        {m.role === 'storyteller' && (
          <span class="ct-badge ct-badge-st">
            <img class="ct-icon" src="/art/ui/storyteller.png" alt="" /> Storyteller
          </span>
        )}
        {m.isHost && (
          <span class="ct-badge ct-badge-host">
            <img class="ct-icon" src="/art/ui/host.png" alt="" /> Host
          </span>
        )}
        {m.role === 'player' && (m.ready ? <span class="ct-badge ct-badge-ready">Ready</span> : <span class="ct-badge ct-badge-wait">Not ready</span>)}
        {!m.connected && <span class="ct-badge ct-badge-away">reconnecting</span>}
        <MutedBadge m={m} />
      </span>
      {conn && !you && (
        <MemberTools many={canTransferSt || hostTools} name={m.displayName}>
          {canTransferSt && (
            <button class="ct-link" onClick={() => conn.send('lobby:transferStoryteller', { pid: m.pid })}>
              Make Storyteller
            </button>
          )}
          {hostTools && (
            <>
              <button class="ct-link" onClick={() => conn.send('lobby:transferHost', { pid: m.pid })}>
                Make host
              </button>
              <button
                class="ct-link ct-danger"
                onClick={() => {
                  if (confirm(`Remove ${m.displayName} from this lobby?`)) conn.send('lobby:kick', { pid: m.pid });
                }}
              >
                Kick
              </button>
            </>
          )}
          <MemberModTools m={m} view={view} me={me} conn={conn} />
        </MemberTools>
      )}
    </div>
  );
}

/** (v2.1) The lobby's mode (read defensively: the summary or the room view may carry it). */
function isAuto(view: LobbyRoomView): boolean {
  return modeOf(view.lobby) === 'auto' || modeOf(view) === 'auto';
}

/**
 * (v2.1) "Storyteller" heading, or the automatic game's line + timings. The host switches the mode
 * with a two-way toggle and steps the automatic timings in place (sent as lobby:settings).
 */
function GameMode({ view, conn, isHost, st, auto }: { view: LobbyRoomView; conn: RoomConnection; isHost: boolean; st: MemberView | null; auto: boolean }) {
  const server = timingsOf(view.lobby, view);
  const { value, step } = useTimingsDraft(server, (patch) => conn.send('lobby:settings', { autoTimings: patch }));
  const setMode = (m: StorytellerMode) => {
    if (m === (auto ? 'auto' : 'human')) return;
    if (m === 'auto' && st && !confirm(`Play without a Storyteller? ${st.displayName} becomes a player.`)) return;
    conn.send('lobby:settings', { storytellerMode: m });
  };
  return (
    <>
      <div class="ct-mode-head">
        <h3>{auto ? 'Automatic game' : 'Storyteller'}</h3>
        {isHost && (
          <div class="ct-mode-seg" role="radiogroup" aria-label="Who runs the game">
            {(['human', 'auto'] as const).map((m) => (
              <button
                key={m}
                role="radio"
                aria-checked={(m === 'auto') === auto}
                class={(m === 'auto') === auto ? 'on' : ''}
                title={MODE_COPY[m].line}
                onClick={() => setMode(m)}
              >
                {MODE_COPY[m].title}
              </button>
            ))}
          </div>
        )}
      </div>
      {auto && (
        <div class="ct-auto-box">
          <p class="ct-small">No Storyteller: the town clock on the tower paces the day, and night choices come to you at home. Anyone can ask the town for more time.</p>
          {isHost ? <AutoTimingsEditor value={value} onStep={step} /> : <p class="muted ct-small">{timingsSummary(value)}</p>}
          <AutoStorylineSetting view={view} conn={conn} isHost={isHost} /> {/* (v2.2) the storyline fate deals */}
        </div>
      )}
    </>
  );
}

function HostSettings({ view, conn, onDone }: { view: LobbyRoomView; conn: RoomConnection; onDone: () => void }) {
  const [name, setName] = useState(view.lobby.name);
  const [description, setDescription] = useState(view.lobby.description);
  const [maxPlayers, setMaxPlayers] = useState(view.lobby.maxPlayers);
  const [script, setScript] = useState<ScriptId>(view.lobby.script);
  const seated = view.members.filter((m) => m.role === 'player').length;
  return (
    <form
      class="ct-host-settings"
      onSubmit={(e) => {
        e.preventDefault();
        conn.send('lobby:settings', { name: name.trim(), description: description.trim(), maxPlayers, ...(script !== view.lobby.script ? { script } : {}) });
        onDone();
      }}
    >
      <label class="ct-field">
        <span>Name</span>
        <input value={name} maxLength={LOBBY_NAME_MAX} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} />
      </label>
      <label class="ct-field">
        <span>Description</span>
        <textarea rows={2} value={description} maxLength={LOBBY_DESCRIPTION_MAX} onInput={(e) => setDescription((e.currentTarget as HTMLTextAreaElement).value)} />
      </label>
      <label class="ct-field">
        <span>Script</span>
        <select value={script} onChange={(e) => setScript((e.currentTarget as HTMLSelectElement).value as ScriptId)}>
          {SCRIPTS.map((s) => (
            <option key={s} value={s}>
              {SCRIPT_LABEL[s]}
            </option>
          ))}
        </select>
        {script !== 'trouble-brewing' && <small class="muted">Storylines are Trouble Brewing only; a custom script is dealt by hand.</small>}
      </label>
      <label class="ct-field">
        <span>Player seats</span>
        <select value={String(maxPlayers)} onChange={(e) => setMaxPlayers(Number((e.currentTarget as HTMLSelectElement).value))}>
          {Array.from({ length: MAX_PLAYERS - MIN_PLAYERS + 1 }, (_, i) => MIN_PLAYERS + i).map((n) => (
            <option key={n} value={n} disabled={n < seated}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <div class="ct-row">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" class="primary">
          Apply
        </button>
      </div>
    </form>
  );
}

/**
 * "Change character" in the waiting room: the roster with everyone else's picks greyed out. A pick
 * is sent straight away; the tile shows it as pending until the lobby view confirms it. Losing a
 * race (someone else got it first) comes back as an error and is explained in the picker.
 */
function LobbyCharacter({
  conn,
  view,
  me,
  onDone,
  error,
  setError,
}: {
  conn: RoomConnection;
  view: LobbyRoomView;
  me: MemberView;
  onDone: () => void;
  error: string | null;
  setError: (e: string | null) => void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const taken = takenBy(view.members, view.youPid);
  const mine = characterOf(me.cosmetics);
  const holder = pending ? taken.get(pending) : undefined;

  useEffect(() => {
    if (!pending) return;
    if (me.cosmetics.preset === pending) {
      setPending(null);
      setOk(`You are ${mine?.name ?? 'them'} now.`);
    } else if (holder) {
      setPending(null);
      setError(`${holder} just picked that one. Choose another.`);
    }
  }, [pending, me.cosmetics.preset, holder]);
  useEffect(() => {
    if (error) setPending(null);
  }, [error]);
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => {
      setPending(null);
      setError('The server did not confirm. Check your connection and try again.');
    }, 6000);
    return () => clearTimeout(t);
  }, [pending]);

  return (
    <div class="ct-lobby-appearance">
      <CharacterPicker
        value={me.cosmetics.preset}
        pending={pending}
        taken={taken}
        compact
        label="Choose your character for this lobby"
        status={error ? { text: error, tone: 'error' } : ok ? { text: ok, tone: 'ok' } : null}
        onPick={(id) => {
          setError(null);
          setOk(null);
          setPending(id);
          conn.send('lobby:cosmetics', { cosmetics: { ...me.cosmetics, preset: id } });
        }}
      />
      <div class="ct-row">
        <button onClick={onDone}>Done</button>
      </div>
    </div>
  );
}

/**
 * "Invite friends" in the always-visible action row while the lobby is short of players (the code and the
 * link are also in the toolbar's Share dialog). Phones get the system share
 * sheet (Messages, WhatsApp, …); elsewhere, or if sharing is unavailable, the link is copied.
 */
function InviteButton({ lobbyId, lobbyName, world }: { lobbyId: string; lobbyName: string; world: WorldId }) {
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 2500);
    return () => clearTimeout(t);
  }, [done]);
  const invite = async () => {
    const url = shareUrl(lobbyId, world);
    const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string; url?: string }) => Promise<void> };
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    if (coarse && typeof nav.share === 'function') {
      try {
        await nav.share({ title: 'Clocktower Town', text: `Join "${lobbyName}" in Clocktower Town`, url });
        return;
      } catch (e) {
        if ((e as { name?: string })?.name === 'AbortError') return; // the player closed the sheet
      }
    }
    setDone((await copyText(url)) ? 'Link copied: send it to your friends' : 'Copy failed: use Share (top right) to copy the link');
  };
  return (
    <>
      <button class="ct-invite" onClick={() => void invite()} title="Share this lobby's link">
        Invite friends
      </button>
      {done && (
        <p class="ct-waiting-status ct-ok ct-small" role="status">
          {done}
        </p>
      )}
    </>
  );
}

/** The seated Storyteller: who is asking for the seat. Hand it over, or keep it. */
function StRequests({ view, conn }: { view: LobbyRoomView; conn: RoomConnection }) {
  const askers = (view.stRequests ?? []).map((pid) => view.members.find((m) => m.pid === pid)).filter((m): m is MemberView => !!m);
  if (!askers.length) return null;
  return (
    <ul class="ct-st-requests" aria-live="polite">
      {askers.map((m) => (
        <li key={m.pid}>
          <span>
            <b>{m.displayName}</b> asks to be the Storyteller
          </span>
          <button class="primary" onClick={() => conn.send('lobby:answerStoryteller', { pid: m.pid, accept: true })}>
            Hand over
          </button>
          <button onClick={() => conn.send('lobby:answerStoryteller', { pid: m.pid, accept: false })}>Keep</button>
        </li>
      ))}
    </ul>
  );
}

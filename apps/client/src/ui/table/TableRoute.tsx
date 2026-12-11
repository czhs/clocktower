// Table mode (in-person companion): create a table, join it, claim a seat, flip your coin.
// The Storyteller sees every coin, who flipped what, a Grimoire with free text notes and the
// night order for the characters in play. Server: apps/server/src/table/.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Client, type Room } from 'colyseus.js';
import { CHARACTER_INFO, SCRIPT_INFO, charactersOfScript, type AccountView, type CharacterId, type TablePlayerView, type TableScript, type TableStView, type TableView } from '@ct/protocol';
import { ROLES, TABLE_STORIES, tableBagProblems, tableNightSheet, tableStoryBag, tableStoriesFor, type TableScriptId } from '@ct/rules';
import { RoleIcon } from '../common/RoleIcon';
import { navigate } from '../common/route';
import { wsEndpoint } from '../../net/room';
import { openRulebook, RulebookHost } from '../rulebook';
import { encode as encodeQr } from 'uqr';
import './table.css';

const SCRIPTS: TableScript[] = ['trouble-brewing', 'bad-moon-rising', 'sects-and-violets'];
const TYPES = ['townsfolk', 'outsider', 'minion', 'demon'] as const;
const TYPE_LABEL = { townsfolk: 'Townsfolk', outsider: 'Outsiders', minion: 'Minions', demon: 'Demons' } as const;

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) throw new Error(data.message ?? `Request failed (${res.status})`);
  return data;
}

export function TableRoute({ code, account }: { code: string; account: AccountView }) {
  if (code === 'new') return <CreateTable />;
  return <TableConn code={code} account={account} />;
}

// ------------------------------------------------------------------ create

function CreateTable() {
  return (
    <div class="tb-screen">
      <header class="tb-top">
        <button class="ct-link" onClick={() => navigate({ name: 'home' })}>
          ← Home
        </button>
        <h1>Host a table</h1>
      </header>
      <TableCreateForm />
    </div>
  );
}

/** The "host a table" form (also shown inline on the home screen). */
export function TableCreateForm({ onCancel }: { onCancel?: () => void }) {
  const [script, setScript] = useState<TableScript>('trouble-brewing');
  const [count, setCount] = useState(7);
  const [storyId, setStoryId] = useState('tb-lantern');
  const [picked, setPicked] = useState<CharacterId[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stories = tableStoriesFor(script);
  const story = stories.find((s) => s.id === storyId);
  const pickScript = (s: TableScript) => {
    setScript(s);
    setStoryId(tableStoriesFor(s)[0]!.id);
    setPicked([]);
  };
  const customErrors = storyId === 'custom' ? tableBagProblems(picked, script, count).errors : [];
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ code: string }>('/api/tables', { script, playerCount: count, storyId, ...(storyId === 'custom' ? { characters: picked } : {}) });
      navigate({ name: 'table', code: r.code });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
      <div class="panel tb-create">
        <label>
          Game mode
          <div class="tb-seg">
            {SCRIPTS.map((s) => (
              <button key={s} class={s === script ? 'primary' : ''} onClick={() => pickScript(s)}>
                {SCRIPT_INFO[s].name}
              </button>
            ))}
          </div>
        </label>
        <p class="muted tb-small">{SCRIPT_INFO[script].blurb}</p>
        <label>
          Players: <b>{count}</b>
          <input type="range" min={5} max={15} value={count} onInput={(e) => setCount(Number((e.target as HTMLInputElement).value))} />
        </label>
        <div class="tb-field">
          Story
          <StoryList script={script} value={storyId} onChange={setStoryId} />
        </div>
        {storyId === 'custom' ? (
          <CharacterPicker script={script} n={count} picked={picked} onChange={setPicked} />
        ) : story ? (
          <>
            <BagPreview bag={tableStoryBag(story, count)} />
          </>
        ) : (
          <p class="muted tb-small">A random legal setup from the whole script, drawn when the table opens.</p>
        )}
        {error && <p class="tb-error">{error}</p>}
        <button class="primary tb-big" disabled={busy || customErrors.length > 0} onClick={create}>
          {busy ? 'Opening…' : 'Open the table'}
        </button>
        {onCancel && (
          <button type="button" class="ct-link" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
  );
}

/** The Storyteller picks the exact characters in the bag. Nonstandard counts are allowed (flagged). */
function CharacterPicker({ script, n, picked, onChange }: { script: TableScript; n: number; picked: CharacterId[]; onChange: (p: CharacterId[]) => void }) {
  const chars = charactersOfScript(script);
  const { errors, warnings } = tableBagProblems(picked, script, n);
  const toggle = (c: CharacterId) => onChange(picked.includes(c) ? picked.filter((x) => x !== c) : [...picked, c]);
  return (
    <div class="tb-picker">
      <p class={`tb-small ${picked.length === n ? 'tb-ok' : ''}`}>
        <b>
          {picked.length}/{n}
        </b>{' '}
        picked. {picked.length === n ? (errors.length ? errors[0] : (warnings[0] ?? 'Standard setup.')) : (warnings[0] ?? '')}
      </p>
      {TYPES.map((t) => (
        <div key={t} class="tb-bag-row">
          <span class="tb-bag-type">
            {TYPE_LABEL[t]} ({picked.filter((c) => CHARACTER_INFO[c].type === t).length})
          </span>
          {chars
            .filter((c) => CHARACTER_INFO[c].type === t)
            .map((c) => (
              <button key={c} type="button" class={`tb-chip tb-pick${picked.includes(c) ? ' tb-pick--on' : ''}`} aria-pressed={picked.includes(c)} title={CHARACTER_INFO[c].ability} onClick={() => toggle(c)}>
                <RoleIcon id={c} size={32} label={false} /> {CHARACTER_INFO[c].name}
              </button>
            ))}
        </div>
      ))}
    </div>
  );
}

/** The stories of a script as a list; the chosen one is highlighted. */
function StoryList({ script, value, onChange }: { script: TableScript; value: string; onChange: (id: string) => void }) {
  const items = [
    ...tableStoriesFor(script).map((s) => ({ id: s.id, name: s.name, blurb: s.blurb })),
    { id: 'random', name: 'Random setup', blurb: 'A random legal setup from the whole script.' },
    { id: 'custom', name: 'Choose the characters myself', blurb: 'Pick exactly which characters are in the bag.' },
  ];
  return (
    <div class="tb-story-list" role="radiogroup" aria-label="Story">
      {items.map((it) => (
        <button key={it.id} type="button" role="radio" aria-checked={value === it.id} class={`tb-story${value === it.id ? ' tb-story--on' : ''}`} onClick={() => onChange(it.id)}>
          <b>{it.name}</b>
          <span>{it.blurb}</span>
        </button>
      ))}
    </div>
  );
}

function BagPreview({ bag }: { bag: readonly CharacterId[] }) {
  return (
    <div class="tb-bag">
      {TYPES.map((t) => {
        const of = bag.filter((c) => CHARACTER_INFO[c].type === t);
        if (!of.length) return null;
        return (
          <div key={t} class="tb-bag-row">
            <span class="tb-bag-type">
              {TYPE_LABEL[t]} ({of.length})
            </span>
            {of.map((c) => (
              <span key={c} class="tb-chip">
                <RoleIcon id={c} size={32} label={false} /> {CHARACTER_INFO[c].name}
              </span>
            ))}
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ connection

function useTable(code: string) {
  const [view, setView] = useState<TableView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const roomRef = useRef<Room | null>(null);
  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const client = new Client(wsEndpoint());
    const connect = async (attempt: number) => {
      try {
        const t = await post<{ roomId: string; ticket: string }>(`/api/tables/${code}/ticket`, {});
        if (closed) return;
        const room = await client.joinById(t.roomId, { ticket: t.ticket });
        if (closed) {
          void room.leave(true);
          return;
        }
        roomRef.current = room;
        setFatal(null);
        room.onMessage('table:view', (v: TableView) => setView(v));
        room.onMessage('table:error', (e: { message: string }) => {
          setError(e.message);
          setTimeout(() => setError(null), 4000);
        });
        room.onLeave((c) => {
          roomRef.current = null;
          if (closed) return;
          if (c === 4100) return setFatal('This table is open in another tab or device.');
          retry = setTimeout(() => void connect(1), 1500);
        });
        room.send('table:hello', {});
      } catch (e) {
        if (closed) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (/No table/.test(msg)) return setFatal('No table with that code. It may have closed.');
        if (attempt > 6) return setFatal(msg);
        retry = setTimeout(() => void connect(attempt + 1), 1500 * attempt);
      }
    };
    void connect(1);
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      void roomRef.current?.leave(true).catch(() => undefined);
    };
  }, [code]);
  const send = (type: string, payload: object = {}) => roomRef.current?.send(type, payload);
  return { view, error, fatal, send };
}

function TableConn({ code }: { code: string; account: AccountView }) {
  const { view, error, fatal, send } = useTable(code);
  if (fatal)
    return (
      <div class="tb-screen">
        <div class="panel tb-create">
          <p>{fatal}</p>
          <button class="primary" onClick={() => navigate({ name: 'home' })}>
            Home
          </button>
        </div>
      </div>
    );
  if (!view) return <div class="tb-screen tb-center">Joining table {code}…</div>;
  return (
    <>
      {view.role === 'storyteller' ? <StScreen v={view} send={send} /> : <PlayerScreen v={view} send={send} />}
      {error && <div class="tb-toast">{error}</div>}
      <RulebookHost script={view.script} />
    </>
  );
}

type Send = (type: string, payload?: object) => void;

function TopBar({ v, children }: { v: TableView; children?: preact.ComponentChildren }) {
  return (
    <header class="tb-top">
      <button class="ct-link" onClick={() => navigate({ name: 'home' })}>
        ← Home
      </button>
      <div class="tb-title">
        <h1>
          Table <span class="tb-code">{v.code}</span>
        </h1>
        <span class="muted tb-small">
          {SCRIPT_INFO[v.script].name} · {v.playerCount} players · Storyteller {v.storyteller}
        </span>
      </div>
      {children}
    </header>
  );
}

// ------------------------------------------------------------------ circle

function Circle({ n, children, onBackground, innerRef }: { n: number; children: (seat: number) => preact.ComponentChildren; onBackground?: (x: number, y: number) => void; innerRef?: preact.RefObject<HTMLDivElement> }) {
  return (
    <div
      class="tb-circle"
      ref={innerRef}
      onClick={(e) => {
        if (!onBackground || e.target !== e.currentTarget) return;
        const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
        onBackground((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      }}
    >
      {Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2 - Math.PI / 2;
        const style = { left: `${50 + 40 * Math.cos(a)}%`, top: `${50 + 40 * Math.sin(a)}%` };
        return (
          <div key={i} class="tb-slot" style={style}>
            {children(i + 1)}
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ player

const NAME_KEY = 'ct.table.realName';

function NameGate({ v, send, onDone }: { v: TablePlayerView; send: Send; onDone?: () => void }) {
  const [name, setName] = useState(() => v.name ?? localStorage.getItem(NAME_KEY) ?? '');
  const ok = name.trim().length > 0;
  return (
    <div class="tb-screen">
      <TopBar v={v} />
      <form
        class="panel tb-create"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          const n = name.trim().slice(0, 40);
          try {
            localStorage.setItem(NAME_KEY, n);
          } catch {
            /* private mode */
          }
          send('table:name', { name: n });
          onDone?.();
        }}
      >
        <h2>What's your name?</h2>
        <p class="muted">Please type your real name. The Storyteller needs this to run the game properly.</p>
        <input value={name} maxLength={40} autoFocus autoComplete="name" placeholder="Your name" aria-label="Your name" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <button type="submit" class="primary tb-big" disabled={!ok}>
          {v.name ? 'Save' : 'Join the table'}
        </button>
      </form>
    </div>
  );
}

function PlayerScreen({ v, send }: { v: TablePlayerView; send: Send }) {
  const [sheet, setSheet] = useState(false);
  const [rename, setRename] = useState(false);
  const mine = v.character;
  if (!v.name || rename) return <NameGate v={v} send={send} onDone={() => setRename(false)} />;
  return (
    <div class="tb-screen">
      <TopBar v={v}>
        <button onClick={() => setSheet(true)}>Rule sheet</button>
      </TopBar>
      <p class="tb-hint">
        {v.seat === null
          ? 'Tap a free number to claim your seat. You are dealt a random face-down coin.'
          : !v.flipped
            ? v.seen
              ? 'Your coin is face down. Tap it to look again.'
              : 'Tap your coin to flip it. Keep your screen private!'
            : 'This is your character. Tap the coin to turn it face down again.'}
      </p>
      <Circle n={v.seats.length}>
        {(seat) => {
          const s = v.seats[seat - 1]!;
          if (s.mine)
            return (
              <button class={`tb-coin tb-coin--mine${v.flipped ? ' tb-coin--flipped' : ''}`} onClick={() => send('table:flip', { up: !v.flipped })} aria-label={v.flipped ? 'Turn your coin face down' : 'Flip your coin face up'}>
                <span class="tb-coin-inner">
                  <span class="tb-coin-face tb-coin-back">
                    <b>{seat}</b>
                    <small>{v.seen ? 'tap to look' : 'tap to flip'}</small>
                  </span>
                  <span class="tb-coin-face tb-coin-front">{mine && <RoleIcon id={mine} size={64} label={false} />}</span>
                </span>
              </button>
            );
          if (s.name)
            return (
              <div class={`tb-coin tb-coin--other${s.dead ? ' tb-dead' : ''}`} title={s.name}>
                <b>{seat}</b>
                <small>{s.name}</small>
                {s.flipped && <i class="tb-flag">flipped</i>}
              </div>
            );
          return (
            <button class="tb-coin tb-coin--free" onClick={() => send('table:claim', { seat })}>
              <b>{seat}</b>
              {<small>{v.seat === null ? 'claim' : 'move here'}</small>}
            </button>
          );
        }}
      </Circle>
      {mine && (
        <div class="panel tb-card">
          <RoleIcon id={mine} size={64} />
          <div>
            <h2>{CHARACTER_INFO[mine].name}</h2>
            <p class={`tb-team tb-team--${CHARACTER_INFO[mine].alignment}`}>
              {TYPE_LABEL[CHARACTER_INFO[mine].type as keyof typeof TYPE_LABEL] ?? CHARACTER_INFO[mine].type} · {CHARACTER_INFO[mine].alignment === 'evil' ? 'Evil team' : 'Good team'}
            </p>
            <p>{CHARACTER_INFO[mine].ability}</p>
          </div>
        </div>
      )}
      <button type="button" class="tb-namecard" onClick={() => setRename(true)}>
        <span class="tb-namecard-label">Your name, as the Storyteller sees it</span>
        <b class="tb-namecard-name">{v.name}</b>
        <span class="tb-namecard-edit">✎ Tap here to edit your name</span>
      </button>
      {v.seat !== null && !v.flipped && (
        <button class="ct-link tb-small" onClick={() => send('table:unclaim')}>
          Leave seat {v.seat}
        </button>
      )}
      {sheet && <RuleSheet script={v.script} mine={mine} onClose={() => setSheet(false)} />}
    </div>
  );
}

function RuleSheet({ script, mine, onClose }: { script: TableScript; mine: CharacterId | null; onClose: () => void }) {
  const chars = charactersOfScript(script);
  return (
    <div class="tb-modal" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="panel tb-sheet" role="dialog" aria-label="Rule sheet">
        <header>
          <h2>{SCRIPT_INFO[script].name}</h2>
          <button onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <section class="tb-rules">
          <h3>How to play</h3>
          <ul>
            <li>The good team (Townsfolk and Outsiders) wins if the Demon dies. The evil team (Minions and Demon) wins when only two players are alive.</li>
            <li>At night everyone closes their eyes; the Storyteller wakes characters one by one. By day, talk freely — evil players lie, and even good players may be wrong.</li>
            <li>Each day players may nominate once and be nominated once. Everyone alive may vote for each nomination. The player with the most votes (at least half the living players) is executed at the end of the day.</li>
            <li>Dead players keep talking and keep one vote for the rest of the game, but have no ability and cannot nominate.</li>
            <li>The Storyteller may give drunk or poisoned players wrong information. Never show your screen to anyone.</li>
          </ul>
          <button class="ct-link" onClick={() => openRulebook({ book: script })}>
            Open the full rulebook
          </button>
        </section>
        {TYPES.map((t) => (
          <section key={t} class="tb-rules">
            <h3>{TYPE_LABEL[t]}</h3>
            {chars
              .filter((c) => CHARACTER_INFO[c].type === t)
              .map((c) => (
                <div key={c} class={`tb-rule-char${c === mine ? ' tb-rule-char--mine' : ''}`}>
                  <RoleIcon id={c} size={32} label={false} />
                  <div>
                    <b>{CHARACTER_INFO[c].name}</b>
                    <p>{CHARACTER_INFO[c].ability}</p>
                  </div>
                </div>
              ))}
          </section>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ storyteller

function StScreen({ v, send }: { v: TableStView; send: Send }) {
  const [tab, setTab] = useState<'first' | 'other' | 'table' | 'log'>('first');
  const [sheet, setSheet] = useState(false);
  const [qr, setQr] = useState(false);
  const [traveller, setTraveller] = useState(false);
  const inPlay = useMemo(() => v.seats.map((s) => s.character).filter((c): c is CharacterId => !!c).concat(v.undealt), [v]);
  const flipped = v.seats.filter((s) => s.seen).length;
  const seated = v.seats.filter((s) => s.name).length;
  const link = `${location.origin}/table/${v.code}`;
  return (
    <div class="tb-screen tb-st">
      <TopBar v={v}>
        <button class="primary" onClick={() => setQr(true)}>
          Show join QR
        </button>
        <button onClick={() => setSheet(true)}>Rule sheet</button>
      </TopBar>
      {traveller && <AddTraveller v={v} send={send} onClose={() => setTraveller(false)} />}
      {qr && <JoinQr v={v} link={link} onClose={() => setQr(false)} />}
      <div class="tb-st-grid">
        <div>
          <p class="tb-hint">
            {seated}/{v.seats.length} seated · {flipped} flipped · <b>Click empty space to add a note</b>; drag notes by their top bar.{' '}
            <button type="button" class="ct-link" onClick={() => setTraveller(true)}>
              + Add a Traveller
            </button>
          </p>
          <Grimoire v={v} send={send} />
        </div>
        <aside class="panel tb-side">
          <div class="tb-tabs">
            {(
              [
                ['first', 'First night'],
                ['other', 'Other nights'],
                ['table', 'Setup'],
                ['log', 'Log'],
              ] as const
            ).map(([k, l]) => (
              <button key={k} class={tab === k ? 'primary' : ''} onClick={() => setTab(k)}>
                {l}
              </button>
            ))}
          </div>
          {(tab === 'first' || tab === 'other') && <NightSheet v={v} inPlay={inPlay} first={tab === 'first'} />}
          {tab === 'table' && <StSetup v={v} send={send} link={link} />}
          {tab === 'log' && (
            <ol class="tb-log">
              {[...v.log].reverse().map((l, i) => (
                <li key={i}>
                  <span class="muted">{new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span> {prettyLog(l.text)}
                </li>
              ))}
            </ol>
          )}
        </aside>
      </div>
      {sheet && <RuleSheet script={v.script} mine={null} onClose={() => setSheet(false)} />}
    </div>
  );
}

/**
 * Full-screen join card for the players: QR + code + instructions + which seats are taken. It covers
 * the whole Storyteller screen (opaque), so it can be shown around the table without leaking anything.
 */
function JoinQr({ v, link, onClose }: { v: TableStView; link: string; onClose: () => void }) {
  const matrix = useMemo(() => encodeQr(link, { ecc: 'M', border: 2 }).data, [link]);
  const n = matrix.length;
  const cells: preact.JSX.Element[] = [];
  matrix.forEach((row, y) => row.forEach((on, x) => on && cells.push(<rect key={`${x}.${y}`} x={x} y={y} width={1.02} height={1.02} />)));
  const taken = v.seats.filter((s) => s.name).length;
  return (
    <div class="tb-qr" role="dialog" aria-label="Join this table">
      <div class="tb-qr-main">
        <svg class="tb-qr-code" viewBox={`0 0 ${n} ${n}`} shape-rendering="crispEdges" role="img" aria-label={`QR code for ${link}`}>
          <rect width={n} height={n} fill="#fff" />
          <g fill="#000">{cells}</g>
        </svg>
        <div class="tb-qr-text">
          <h2>Join the table</h2>
          <p class="tb-qr-link">{link.replace(/^https?:\/\//, '')}</p>
          <p class="tb-qr-code-text">
            Code <b>{v.code}</b>
          </p>
          <ol>
            <li>
              Scan the QR code with your phone camera, or type the link above into your browser (or go to {location.host} and enter the code {v.code}).
            </li>
            <li>Sign in or make an account, then type your real name.</li>
            <li>Tap the number of the seat you are actually sitting in.</li>
            <li>Tap your coin to see your character. Keep it secret! Tap it again to turn it face down.</li>
          </ol>
          <h3>
            Seats taken: {taken}/{v.seats.length}
          </h3>
          <ul class="tb-qr-seats">
            {v.seats.map((s) => (
              <li key={s.seat} class={s.name ? 'tb-qr-taken' : ''}>
                <b>{s.seat}</b> {s.name ?? 'free'}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <button class="primary tb-big" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

/** Log lines carry character ids; show names. */
function prettyLog(t: string): string {
  return t.replace(/\b[a-z_]{3,}\b/g, (w) => (w in CHARACTER_INFO ? CHARACTER_INFO[w as CharacterId].name : w));
}

/** When a note last lost focus (a click on the grimoire right after only finishes that note). */
let noteBlurAt = -1e9;

function Grimoire({ v, send }: { v: TableStView; send: Send }) {
  const ref = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  return (
    <>
    <div class="tb-grim-row">
    <TokenBank v={v} send={send} area={ref} />
    <div class="tb-grim-wrap">
      <Circle
        n={v.seats.length}
        innerRef={ref}
        onBackground={(x, y) => {
          // Clicking away from a note you were typing in just finishes it (no new note). The note
          // has already lost focus by the time the click arrives, so look at when that happened.
          if (performance.now() - noteBlurAt < 400) return;
          const w = ref.current?.getBoundingClientRect().width ?? 600;
          send('table:st', { op: 'note_add', x: Math.min(x, Math.max(0, 1 - 156 / w)), y: Math.min(y, 0.9), text: '' });
        }}
      >
        {(seat) => {
          const s = v.seats[seat - 1]!;
          const c = s.character;
          return (
            <div class={`tb-token${s.dead ? ' tb-token--dead' : ''}${s.poisoned ? ' tb-token--poisoned' : ''}${s.planned ? ' tb-token--planned' : ''}${c && CHARACTER_INFO[c].alignment === 'evil' ? ' tb-token--evil' : ''}`}>
              <button type="button" class="tb-token-main" title="Set this seat" onClick={() => setEditing(seat)}>
              <span class="tb-token-seat">{seat}</span>
              {s.dead && <span class="tb-token-mark">☠</span>}
              {c ? <RoleIcon id={c} size={48} /> : <span class="tb-token-empty">—</span>}
              <b class="tb-token-char">{c ? CHARACTER_INFO[c].name : 'empty'}</b>
              {s.planned && <small class="tb-token-believes">set for this seat</small>}
              {s.shown && s.shown !== c && <small class="tb-token-believes">thinks: {CHARACTER_INFO[s.shown].name}</small>}
              {s.redHerring && <small class="tb-token-believes">red herring</small>}
              <span class="tb-token-name">
                {s.name ?? 'free seat'}
                {s.local ? ' (no phone)' : s.name && !s.connected ? ' (offline)' : ''}
              </span>
              {s.name && !s.local && <span class={`tb-flip ${s.seen ? 'tb-flip--yes' : ''}`}>{s.flipped ? '👁 face up' : s.seen ? '✓ seen' : 'not flipped'}</span>}
              </button>
              {(s.name || c) && (
                <span class="tb-toggles">
                  <button type="button" aria-pressed={s.dead} class={s.dead ? 'tb-on-dead' : ''} onClick={() => send('table:st', { op: 'dead', seat, dead: !s.dead })}>
                    {s.dead ? '☠ Dead' : 'Dead'}
                  </button>
                  <button type="button" aria-pressed={s.poisoned} class={s.poisoned ? 'tb-on-poison' : ''} onClick={() => send('table:st', { op: 'poison', seat, poisoned: !s.poisoned })}>
                    {s.poisoned ? '☣ Poisoned' : 'Poison'}
                  </button>
                </span>
              )}
            </div>
          );
        }}
      </Circle>
      {v.notes.map((n) => (n.kind === 'token' ? <Reminder key={n.id} note={n} send={send} area={ref} /> : <Note key={n.id} note={n} send={send} area={ref} />))}
      {editing !== null && v.seats[editing - 1] && <SeatEditor v={v} seat={editing} send={send} onClose={() => setEditing(null)} />}
    </div>
    </div>
    <p class="tb-small muted tb-center-text tb-grim-tip">
      Tip: tap a seat, then <b>Show full screen</b> to fill the screen with that character, so you can turn your device round and show a player their role.
    </p>
    </>
  );
}

/** Full-screen character card, for the Storyteller to turn round and show a player. */
function ShowCharacter({ c, onClose }: { c: CharacterId; onClose: () => void }) {
  const info = CHARACTER_INFO[c];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div class={`tb-show tb-show--${info.alignment}`} role="dialog" aria-label={`Showing ${info.name}`} onClick={onClose}>
      <p class="tb-show-label">You are</p>
      <div class="tb-show-icon">
        <RoleIcon id={c} size={240} label={false} />
      </div>
      <h1 class="tb-show-name">{info.name}</h1>
      <p class="tb-show-type">{TYPE_NAME[info.type] ?? info.type}</p>
      <p class="tb-show-ability">{info.ability}</p>
      <p class="tb-show-close">Tap anywhere to close</p>
    </div>
  );
}

const TYPE_NAME: Record<string, string> = { townsfolk: 'Townsfolk', outsider: 'Outsider', minion: 'Minion', demon: 'Demon', traveller: 'Traveller', fabled: 'Fabled' };

const GENERIC_REMINDERS = ['Poisoned', 'Drunk', 'Protected', 'Dead', 'Mad', 'No ability', 'Used', 'Safe', 'Executed', 'Nominated', 'Voted'];
/** Reminders for characters whose rules table lists none (as on the physical tokens; our own wording). */
const EXTRA_REMINDERS: Partial<Record<CharacterId, string[]>> = {
  washerwoman: ['Townsfolk', 'Wrong'],
  librarian: ['Outsider', 'Wrong'],
  investigator: ['Minion', 'Wrong'],
  undertaker: ['Executed'],
  monk: ['Safe'],
  butler: ['Master'],
  poisoner: ['Poisoned'],
  scarlet_woman: ['Is the Demon'],
  imp: ['Dead'],
  virgin: ['No ability'],
  slayer: ['No ability'],
  ravenkeeper: ['Woken'],
  zombuul: ['Died today'],
  shabaloth: ['Dead'],
  po: ['Dead', '3 attacks'],
  assassin: ['Dead'],
  gambler: ['Dead'],
  gossip: ['Dead'],
  fang_gu: ['Dead'],
  no_dashii: ['Dead'],
  vortox: ['Dead'],
  vigormortis: ['Dead'],
  witch: ['Cursed'],
  cerenovus: ['Mad'],
};

type BankItem = { label: string; character?: CharacterId };

/** The Storyteller's token tray: reminders for the characters in play and generic ones. Drag onto the grimoire. */
/** What is still in the bag (not on anyone's coin), and adding / removing characters mid-game. */
function BagPanel({ v, send }: { v: TableStView; send: Send }) {
  const chars = charactersOfScript(v.script);
  const planned = new Set(v.seats.filter((s) => s.planned && s.character).map((s) => s.character));
  return (
    <div class="tb-bagpanel">
      <h3>
        In the bag <small class="muted">({v.undealt.length})</small>
      </h3>
      <div class="tb-bank-list">
        {v.undealt.length === 0 && <p class="tb-small muted">Empty: every coin is dealt.</p>}
        {v.undealt.map((c, i) => (
          <div key={`${c}${i}`} class={`tb-bagitem${CHARACTER_INFO[c].alignment === 'evil' ? ' tb-bagitem--evil' : ''}`} title={CHARACTER_INFO[c].ability}>
            <RoleIcon id={c} size={22} label={false} />
            <span>{CHARACTER_INFO[c].name}</span>
            {!planned.has(c) && (
              <button type="button" aria-label={`Take ${CHARACTER_INFO[c].name} out of the bag`} onClick={() => send('table:st', { op: 'bag_remove', character: c })}>
                ✕
              </button>
            )}
          </div>
        ))}
      </div>
      <select
        class="tb-bank-custom"
        value=""
        aria-label="Add a character to the bag"
        onChange={(e) => {
          const c = (e.target as HTMLSelectElement).value;
          if (c) send('table:st', { op: 'bag_add', character: c });
        }}
      >
        <option value="">+ Add to the bag…</option>
        {TYPES.map((t) => (
          <optgroup key={t} label={TYPE_LABEL[t]}>
            {chars
              .filter((c) => CHARACTER_INFO[c].type === t)
              .map((c) => (
                <option key={c} value={c}>
                  {CHARACTER_INFO[c].name}
                  {v.bag.includes(c) ? ' (already in play)' : ''}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

function TokenBank({ v, send, area }: { v: TableStView; send: Send; area: preact.RefObject<HTMLDivElement> }) {
  const [drag, setDrag] = useState<{ item: BankItem; x: number; y: number } | null>(null);
  const [custom, setCustom] = useState('');
  const items = useMemo(() => {
    const inPlay = new Set<CharacterId>([...v.bag, ...(v.believes ? [v.believes] : [])]);
    const out: BankItem[] = [];
    for (const c of inPlay) {
      const labels = new Set([...(ROLES[c]?.reminders ?? []), ...(EXTRA_REMINDERS[c] ?? [])]);
      for (const label of labels) out.push({ label, character: c });
    }
    return out;
  }, [v.bag, v.believes]);
  const start = (item: BankItem, e: PointerEvent) => {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      moved = true;
      ev.preventDefault();
      setDrag({ item, x: ev.clientX, y: ev.clientY });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      setDrag(null);
      const el = area.current;
      if (!moved || !el) return;
      const r = el.getBoundingClientRect();
      const x = (ev.clientX - r.left) / r.width;
      const y = (ev.clientY - r.top) / r.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return; // dropped outside the grimoire
      const half = 30 / r.width;
      send('table:st', { op: 'note_add', kind: 'token', text: item.label, ...(item.character ? { character: item.character } : {}), x: Math.min(Math.max(0, x - half), 0.97), y: Math.min(Math.max(0, y - half), 0.97) });
    };
    const cancel = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      setDrag(null);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };
  const chip = (it: BankItem, key: string) => (
    <div key={key} class="tb-rem tb-rem--bank" onPointerDown={(e) => start(it, e)} title={`Drag "${it.label}" onto the grimoire`}>
      {it.character && <RoleIcon id={it.character} size={24} label={false} />}
      <span>{it.label}</span>
    </div>
  );
  return (
    <aside class="tb-bank" aria-label="Token bank">
      <BagPanel v={v} send={send} />
      <h3>Tokens</h3>
      <p class="tb-small muted">Drag onto the grimoire</p>
      <div class="tb-bank-list">
        {items.map((it, i) => chip(it, `c${i}`))}
        {GENERIC_REMINDERS.map((l) => chip({ label: l }, `g${l}`))}
        {custom.trim() && chip({ label: custom.trim().slice(0, 30) }, 'custom')}
      </div>
      <input class="tb-bank-custom" value={custom} maxLength={30} placeholder="Custom token…" aria-label="Custom token text" onInput={(e) => setCustom((e.target as HTMLInputElement).value)} />
      {drag && (
        <div class="tb-rem tb-rem--ghost" style={{ left: `${drag.x}px`, top: `${drag.y}px` }}>
          {drag.item.character && <RoleIcon id={drag.item.character} size={24} label={false} />}
          <span>{drag.item.label}</span>
        </div>
      )}
    </aside>
  );
}

/** A reminder token on the grimoire: drag to move, tap to show its remove button. */
function Reminder({ note, send, area }: { note: TableStView['notes'][number]; send: Send; area: preact.RefObject<HTMLDivElement> }) {
  const [pos, setPos] = useState({ x: note.x, y: note.y });
  const [armed, setArmed] = useState(false);
  const dragging = useRef(false);
  useEffect(() => {
    if (!dragging.current) setPos({ x: note.x, y: note.y });
  }, [note.x, note.y]);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  const onDown = (e: PointerEvent) => {
    const el = area.current;
    if (!el || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const start = pos;
    let moved = false;
    let last = pos;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      moved = true;
      dragging.current = true;
      last = { x: Math.min(0.97, Math.max(0, start.x + (ev.clientX - x0) / r.width)), y: Math.min(0.97, Math.max(0, start.y + (ev.clientY - y0) / r.height)) };
      setPos(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      dragging.current = false;
      if (moved) send('table:st', { op: 'note_set', id: note.id, x: last.x, y: last.y });
      else setArmed((a) => !a);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div class="tb-rem tb-rem--placed" style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }} onPointerDown={onDown} title={note.text}>
      {note.character && <RoleIcon id={note.character} size={24} label={false} />}
      <span>{note.text}</span>
      {armed && (
        <button type="button" class="tb-rem-del" aria-label={`Remove ${note.text}`} onClick={() => send('table:st', { op: 'note_del', id: note.id })}>
          ✕
        </button>
      )}
    </div>
  );
}

/** Storyteller: set a seat's character, move / swap players, mark dead, clear the seat. */
const TRAVELLERS = (Object.keys(CHARACTER_INFO) as CharacterId[]).filter((c) => CHARACTER_INFO[c].type === 'traveller');

/** Storyteller: add a Traveller in a new seat at any point in the game. */
function AddTraveller({ v, send, onClose }: { v: TableStView; send: Send; onClose: () => void }) {
  const [pick, setPick] = useState<CharacterId | null>(null);
  const [name, setName] = useState('');
  const n = v.seats.length - v.playerCount;
  return (
    <div class="tb-modal" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="panel tb-sheet tb-seat-editor" role="dialog" aria-label="Add a Traveller">
        <header>
          <h2>Add a Traveller</h2>
          <button onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <p class="muted tb-small">
          Adds seat {v.seats.length + 1} with this Traveller. Type a name to seat someone without a phone, or leave it empty: whoever claims that seat gets the Traveller.
          {n > 0 && ` (${n} Traveller${n === 1 ? '' : 's'} so far, at most 5.)`}
        </p>
        <div class="tb-chips">
          {TRAVELLERS.map((c) => (
            <button key={c} type="button" class={`tb-chip${pick === c ? ' tb-chip--on' : ''}`} aria-pressed={pick === c} title={CHARACTER_INFO[c].ability} onClick={() => setPick(c)}>
              <RoleIcon id={c} size={24} label={false} />
              {CHARACTER_INFO[c].name}
            </button>
          ))}
        </div>
        {pick && <p class="tb-small">{CHARACTER_INFO[pick].ability}</p>}
        <label class="tb-field">
          Player name (optional)
          <input value={name} maxLength={40} placeholder="Leave empty to let them claim it" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </label>
        <button
          class="primary tb-big"
          disabled={!pick || n >= 5}
          onClick={() => {
            send('table:st', { op: 'add_traveller', character: pick, ...(name.trim() ? { name: name.trim() } : {}) });
            onClose();
          }}
        >
          Add Traveller
        </button>
      </div>
    </div>
  );
}

function AddPlayer({ seat, send }: { seat: number; send: Send }) {
  const [name, setName] = useState('');
  return (
    <form
      class="tb-field"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) send('table:st', { op: 'add_player', seat, name: name.trim() });
        setName('');
      }}
    >
      Add a player here (no phone needed)
      <div class="tb-row">
        <input value={name} maxLength={40} placeholder="Their name" aria-label="New player's name" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <button type="submit" class="primary" disabled={!name.trim()}>
          Add
        </button>
      </div>
    </form>
  );
}

function SeatEditor({ v, seat, send, onClose }: { v: TableStView; seat: number; send: Send; onClose: () => void }) {
  const s = v.seats[seat - 1]!;
  const [show, setShow] = useState<CharacterId | null>(null);
  if (show) return <ShowCharacter c={show} onClose={() => setShow(null)} />;
  const believed = s.shown ?? s.character;
  const chars = charactersOfScript(v.script);
  return (
    <div class="tb-modal" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="panel tb-sheet tb-seat-editor" role="dialog" aria-label={`Seat ${seat}`}>
        <header>
          <h2>
            Seat {seat}
            {s.name ? ` · ${s.name}` : ' · empty'}
          </h2>
          <button onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        {believed && (
          <div class="tb-show-btns">
            <button type="button" class="primary tb-big" onClick={() => setShow(believed)}>
              ⛶ Show full screen: {CHARACTER_INFO[believed].name}
            </button>
            {s.character && believed !== s.character && (
              <>
                <p class="tb-small muted">That is what they think they are. Their real character:</p>
                <button type="button" onClick={() => setShow(s.character!)}>
                  Show {CHARACTER_INFO[s.character].name} instead
                </button>
              </>
            )}
          </div>
        )}
        <p class="muted tb-small">
          {s.name
            ? s.seen
              ? 'Changing the character turns their coin face-down again: they flip to see the new one.'
              : 'Changing the character swaps their face-down coin.'
            : 'Empty seat. Add a player without a phone, seat someone who joined, or set the character whoever sits here gets.'}
        </p>
        {s.local && <p class="tb-small">Added by you (no phone): show them their character yourself.</p>}
        {!s.name && <AddPlayer seat={seat} send={send} />}
        {!s.name && (
          <label class="tb-field">
            Seat someone here
            <select
              value=""
              onChange={(e) => {
                const id = (e.target as HTMLSelectElement).value;
                if (id) {
                  send('table:st', { op: 'place', seat, id });
                  onClose();
                }
              }}
            >
              <option value="">Choose a player…</option>
              {v.watchers.length > 0 && (
                <optgroup label="Joined, no seat yet">
                  {v.watchers.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Move from another seat">
                {v.seats
                  .filter((x) => x.id && x.seat !== seat)
                  .map((x) => (
                    <option key={x.id!} value={x.id!}>
                      {x.seat}. {x.name}
                    </option>
                  ))}
              </optgroup>
            </select>
          </label>
        )}
        <label class="tb-field">
          Character
          <select
            value={s.character ?? ''}
            onChange={(e) => {
              const c = (e.target as HTMLSelectElement).value;
              if (c) send('table:st', { op: 'set_char', seat, character: c });
            }}
          >
            <option value="" disabled>
              {s.character ? '' : 'Random (from the bag)'}
            </option>
            {seat > v.playerCount && (
              <optgroup label="Travellers">
                {TRAVELLERS.map((c) => (
                  <option key={c} value={c}>
                    {CHARACTER_INFO[c].name}
                  </option>
                ))}
              </optgroup>
            )}
            {TYPES.map((t) => (
              <optgroup key={t} label={TYPE_LABEL[t]}>
                {chars
                  .filter((c) => CHARACTER_INFO[c].type === t)
                  .map((c) => (
                    <option key={c} value={c}>
                      {CHARACTER_INFO[c].name}
                      {v.seats.some((x) => x.seat !== seat && x.character === c) ? ' (also at another seat)' : ''}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        {!s.name && (
          <div class="tb-seg">
            <button class="primary" onClick={() => send('table:st', { op: 'plan_random', seat })}>
              {s.planned ? 'Draw another from the bag' : 'Assign a random one from the bag'}
            </button>
            {s.planned && <button onClick={() => send('table:st', { op: 'unplan', seat })}>Unassign</button>}
          </div>
        )}
        {s.name && (
        <label class="tb-field">
          Move to seat (swaps with whoever is there)
          <select
            value=""
            onChange={(e) => {
              const to = Number((e.target as HTMLSelectElement).value);
              if (to) {
                send('table:st', { op: 'move', from: seat, to });
                onClose();
              }
            }}
          >
            <option value="">Choose a seat…</option>
            {v.seats
              .filter((x) => x.seat !== seat)
              .map((x) => (
                <option key={x.seat} value={x.seat}>
                  {x.seat}. {x.name ?? 'empty'}
                </option>
              ))}
          </select>
        </label>
        )}
        {s.name && (
          <div class="tb-seg">
            <button onClick={() => send('table:st', { op: 'dead', seat, dead: !s.dead })}>{s.dead ? 'Mark alive' : 'Mark dead'}</button>
            <button
              onClick={() => {
                if (confirm(`Clear seat ${seat} (${s.name})? Their coin goes back in the bag.`)) {
                  send('table:st', { op: 'kick', seat });
                  onClose();
                }
              }}
            >
              Clear seat
            </button>
          </div>
        )}
        <button class="primary" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}

function Note({ note, send, area }: { note: TableStView['notes'][number]; send: Send; area: preact.RefObject<HTMLDivElement> }) {
  const [text, setText] = useState(note.text);
  const [pos, setPos] = useState({ x: note.x, y: note.y });
  const editing = useRef(false);
  const dragging = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  // A freshly added (empty) note takes the keyboard (autoFocus only works on page load).
  useEffect(() => {
    if (!note.text) ta.current?.focus();
  }, []);
  useEffect(() => {
    if (!editing.current) setText(note.text);
    if (!dragging.current) setPos({ x: note.x, y: note.y });
  }, [note.text, note.x, note.y]);
  const save = (t: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => send('table:st', { op: 'note_set', id: note.id, text: t }), 400);
  };
  const onDown = (e: PointerEvent) => {
    const el = area.current;
    if (!el || (e.target as HTMLElement).closest('button')) return; // the ✕ is a click, not a drag
    e.preventDefault();
    dragging.current = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    let last = pos;
    const move = (ev: PointerEvent) => {
      last = { x: Math.min(0.98, Math.max(0, (ev.clientX - r.left) / r.width)), y: Math.min(0.98, Math.max(0, (ev.clientY - r.top) / r.height)) };
      setPos(last);
    };
    const up = () => {
      dragging.current = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      send('table:st', { op: 'note_set', id: note.id, x: last.x, y: last.y });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div class="tb-note" style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}>
      <div class="tb-note-bar" onPointerDown={onDown}>
        <span>⠿</span>
        <button onClick={() => send('table:st', { op: 'note_del', id: note.id })} aria-label="Delete note">
          ✕
        </button>
      </div>
      <textarea
        ref={ta}
        value={text}
        maxLength={500}
        placeholder="Note…"
        onFocus={() => (editing.current = true)}
        onBlur={(e) => {
          editing.current = false;
          noteBlurAt = performance.now();
          // An empty note left behind is removed.
          if (!(e.target as HTMLTextAreaElement).value.trim()) {
            if (timer.current) clearTimeout(timer.current);
            send('table:st', { op: 'note_del', id: note.id });
          }
        }}
        onInput={(e) => {
          const t = (e.target as HTMLTextAreaElement).value;
          setText(t);
          save(t);
        }}
      />
    </div>
  );
}

function NightSheet({ v, inPlay, first }: { v: TableStView; inPlay: CharacterId[]; first: boolean }) {
  const steps = tableNightSheet(v.script as TableScriptId, inPlay, v.believes, first, v.playerCount);
  const [done, setDone] = useState<Set<string>>(new Set());
  useEffect(() => setDone(new Set()), [first]);
  const who = (c: CharacterId | null) => {
    if (!c) return null;
    const seats = v.seats.filter((s) => s.character === c || (s.shown === c && s.character !== c));
    if (!seats.length) return v.undealt.includes(c) ? 'not dealt yet' : null;
    return seats.map((s) => `${s.seat}. ${s.name ?? '?'}`).join(', ');
  };
  return (
    <ol class="tb-night">
      {steps.map((st) => (
        <li key={st.key} class={done.has(st.key) ? 'tb-done' : ''}>
          <label>
            <input
              type="checkbox"
              checked={done.has(st.key)}
              onChange={() =>
                setDone((d) => {
                  const n = new Set(d);
                  if (n.has(st.key)) n.delete(st.key);
                  else n.add(st.key);
                  return n;
                })
              }
            />
            {st.character && <RoleIcon id={st.character} size={32} label={false} />}
            <b>{st.title}</b>
            {who(st.character) && <span class="muted tb-small"> — {who(st.character)}</span>}
          </label>
          <p>{st.text}</p>
          {st.key === 'demon-info' && v.bluffs.length > 0 && <p class="tb-small">Bluffs: {v.bluffs.map((b) => CHARACTER_INFO[b].name).join(', ')}</p>}
        </li>
      ))}
    </ol>
  );
}

function StSetup({ v, send, link }: { v: TableStView; send: Send; link: string }) {
  const [script, setScript] = useState<TableScript>(v.script);
  const [count, setCount] = useState(v.playerCount);
  const [storyId, setStoryId] = useState(v.storyId);
  const [picked, setPicked] = useState<CharacterId[]>(v.storyId === 'custom' ? [...v.bag] : []);
  const customErrors = storyId === 'custom' ? tableBagProblems(picked, script, count).errors : [];
  return (
    <div class="tb-setup">
      <p>
        Share: <b class="tb-code">{v.code}</b>{' '}
        <button class="ct-link" onClick={() => void navigator.clipboard?.writeText(link)}>
          copy link
        </button>
      </p>
      <p class="tb-small">
        Story: <b>{v.storyName}</b>
      </p>
      <BagPreview bag={v.bag} />
      <p class="tb-small">
        Still in the bag: {v.undealt.length ? v.undealt.map((c) => CHARACTER_INFO[c].name).join(', ') : 'none'}
      </p>
      {v.believes && <p class="tb-small">Drunk / Lunatic believes: {CHARACTER_INFO[v.believes].name}</p>}
      <p class="tb-small">Demon bluffs: {v.bluffs.map((c) => CHARACTER_INFO[c].name).join(', ')}</p>
      {v.watchers.length > 0 && <p class="tb-small">Joined, no seat yet: {v.watchers.map((w) => w.name).join(', ')}</p>}
      <h3>Re-deal</h3>
      <div class="tb-seg">
        {SCRIPTS.map((s) => (
          <button
            key={s}
            class={s === script ? 'primary' : ''}
            onClick={() => {
              setScript(s);
              setPicked([]);
              setStoryId(TABLE_STORIES.find((x) => x.script === s)!.id);
            }}
          >
            {SCRIPT_INFO[s].name}
          </button>
        ))}
      </div>
      <label>
        Players: <b>{count}</b>
        <input type="range" min={5} max={15} value={count} onInput={(e) => setCount(Number((e.target as HTMLInputElement).value))} />
      </label>
      <StoryList script={script} value={storyId} onChange={setStoryId} />
      {storyId === 'custom' && <CharacterPicker script={script} n={count} picked={picked} onChange={setPicked} />}
      <button
        class="primary"
        disabled={customErrors.length > 0}
        onClick={() => {
          if (confirm('Re-deal? Every seated player gets a new face-down coin and must flip again.')) send('table:st', { op: 'redeal', script, playerCount: count, storyId, ...(storyId === 'custom' ? { characters: picked } : {}) });
        }}
      >
        Re-deal coins
      </button>
    </div>
  );
}

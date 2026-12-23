// (online grimoire) The Storyteller's Grimoire in the waiting room: set the story, exactly like hosting a
// table. The story fixes the player count (the server starts the game with exactly that many) and is dealt at
// random when the game starts. Only the Storyteller sees it; the players see the count.
import { useEffect, useState } from 'preact/hooks';
import { MAX_PLAYERS, MIN_PLAYERS, SCRIPT_INFO, type CharacterId, type ScriptId } from '@ct/protocol';
import { tableBagProblems } from '@ct/rules';
import type { RoomConnection } from '../../net/room';
import { useStore } from '../../net/store';
import { BagPreview, CharacterPicker, SCRIPTS, StoryList } from '../table/parts';
import { PrepareExtras } from './prepare';
import './storyteller.css';
import './grimoire.css';

export function LobbyGrimoire({ conn, onClose }: { conn: RoomConnection; onClose: () => void }) {
  const view = useStore(conn.lobbyView);
  const script: ScriptId = view?.lobby.script ?? 'trouble-brewing';
  const story = view?.stPrepare?.story?.script === script ? view.stPrepare.story : undefined;
  const players = (view?.members ?? []).filter((m) => m.role === 'player').length;
  const max = Math.min(MAX_PLAYERS, view?.lobby.maxPlayers ?? MAX_PLAYERS);
  const [count, setCount] = useState(story?.characters.length ?? Math.max(MIN_PLAYERS, Math.min(max, players)));
  // 'custom' stays open while the characters are being picked (the server only gets a complete bag)
  const [custom, setCustom] = useState(story?.storyId === 'custom');
  const [picked, setPicked] = useState<CharacterId[]>(story?.storyId === 'custom' ? story.characters : []);
  const [error, setError] = useState<string | null>(null);
  const [practising, setPractising] = useState(false);
  useEffect(() => conn.events.on('error', (e) => (e.for === 'st:command' || e.for === 'lobby:settings') && setError(e.message)), [conn]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || practising) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, practising]);
  // The seat was handed to someone else while this was open.
  if (!view?.stPrepare) return null;

  const set = (storyId: string, n: number, characters?: CharacterId[]) => {
    setError(null);
    conn.send('st:command', { type: 'prepare', prepare: { story: { storyId, playerCount: n, ...(characters ? { characters } : {}) } } });
  };
  const clear = () => conn.send('st:command', { type: 'prepare', prepare: { story: null } });
  const pickCustom = (chars: CharacterId[], n: number) => {
    setPicked(chars);
    if (!tableBagProblems(chars, script, n).errors.length) set('custom', n, chars);
    else if (story) clear(); // an incomplete pick must not leave the old story standing
  };
  const pickStory = (id: string) => {
    setCustom(id === 'custom');
    if (id === 'custom') pickCustom(picked, count);
    else set(id, count);
  };
  const resize = (n: number) => {
    setCount(n);
    if (custom) pickCustom(picked, n);
    else if (story) set(story.storyId, n);
  };
  const pickScript = (s: ScriptId) => {
    setError(null);
    setCustom(false);
    setPicked([]);
    conn.send('lobby:settings', { script: s });
  };
  const fit = Math.max(MIN_PLAYERS, Math.min(max, players));
  const off = story ? story.characters.length - players : 0;
  return (
    <div class={`ctg ctg-lobby${practising ? ' ctg-hidden' : ''}`} role="dialog" aria-modal="true" aria-label="Grimoire">
      <header class="ctg-head">
        <h2>📖 Grimoire</h2>
        <span class="ctg-phase">Set the story</span>
        <span class="cts-spacer" />
        <button class="primary" onClick={onClose}>
          {story ? 'Done' : 'Close'}
        </button>
      </header>
      {error && (
        <p class="cts-error" role="alert">
          {error}
        </p>
      )}
      <p class={`ctg-count ${story && off === 0 ? 'ok' : ''}`} role="status">
        {!story ? (
          <>Choose a story. The game starts once exactly that many players have joined.</>
        ) : off === 0 ? (
          <>
            ✓ <b>{story.name}</b> has {story.characters.length} characters and {players} players are here.
          </>
        ) : (
          <>
            <b>{story.name}</b> has {story.characters.length} characters, and {players === 1 ? '1 player is' : `${players} players are`} here: {off > 0 ? `${off} more needed.` : `${-off} too many.`}{' '}
            {fit === players && (
              <button onClick={() => resize(fit)}>Change the story to {fit} players</button>
            )}
          </>
        )}
      </p>
      <div class="ctg-setup">
        <section class="tb-create">
          <div class="tb-field">
            Game mode
            <div class="tb-seg">
              {([...SCRIPTS, 'custom'] as ScriptId[]).map((s) => (
                <button key={s} class={s === script ? 'primary' : ''} aria-pressed={s === script} onClick={() => s !== script && pickScript(s)}>
                  {SCRIPT_INFO[s].name}
                </button>
              ))}
            </div>
            <p class="muted tb-small">{SCRIPT_INFO[script].blurb}</p>
          </div>
          <label>
            <span>
              Players: <b>{count}</b>
            </span>
            <input type="range" min={MIN_PLAYERS} max={max} value={count} onInput={(e) => setCount(Number(e.currentTarget.value))} onChange={(e) => resize(Number(e.currentTarget.value))} />
          </label>
          <div class="tb-field">
            Story
            <StoryList script={script} value={custom ? 'custom' : (story?.storyId ?? '')} onChange={pickStory} />
          </div>
        </section>
        <section class="ctg-cast">
          {custom ? (
            <CharacterPicker script={script} n={count} picked={picked} onChange={(p) => pickCustom(p, count)} />
          ) : story ? (
            <>
              <h3>In the bag</h3>
              <BagPreview bag={story.characters} />
              {story.storyId === 'random' && <button onClick={() => set('random', count)}>Draw another random setup</button>}
              <p class="muted tb-small">Dealt at random when the game starts. You can swap characters before the first night.</p>
            </>
          ) : (
            <p class="muted">The characters of the story you choose appear here. Players never see this.</p>
          )}
          <details>
            <summary>Timers, table rules and practice</summary>
            <div class={practising ? '' : 'cts ctg-embed'}>
              <PrepareExtras conn={conn} onPractice={setPractising} />
            </div>
          </details>
        </section>
      </div>
    </div>
  );
}

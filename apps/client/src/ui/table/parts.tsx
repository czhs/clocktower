// Pieces shared by table mode (TableRoute) and the online Storyteller's Grimoire (ui/storyteller):
// the ring of seats, the story list, the character picker and the reminder tokens.
import { CHARACTER_INFO, type CharacterId, type ScriptId, type TableScript } from '@ct/protocol';
import { tableBagPool, tableBagProblems, tableStoriesFor } from '@ct/rules';
import { RoleIcon } from '../common/RoleIcon';
import './table.css';

export const SCRIPTS: TableScript[] = ['trouble-brewing', 'bad-moon-rising', 'sects-and-violets'];
export const TYPES = ['townsfolk', 'outsider', 'minion', 'demon'] as const;
export const TYPE_LABEL = { townsfolk: 'Townsfolk', outsider: 'Outsiders', minion: 'Minions', demon: 'Demons' } as const;

/** The Storyteller picks the exact characters in the bag. Nonstandard counts are allowed (flagged). */
export function CharacterPicker({ script, n, picked, onChange }: { script: ScriptId; n: number; picked: CharacterId[]; onChange: (p: CharacterId[]) => void }) {
  const chars = tableBagPool(script);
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
export function StoryList({ script, value, onChange }: { script: ScriptId; value: string; onChange: (id: string) => void }) {
  const items = [
    ...(script === 'custom'
      ? [] // a custom script has nothing to deal at random
      : [...tableStoriesFor(script).map((s) => ({ id: s.id, name: s.name, blurb: s.blurb })), { id: 'random', name: 'Random setup', blurb: 'A random legal setup from the whole script.' }]),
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

export function BagPreview({ bag }: { bag: readonly CharacterId[] }) {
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

export function Circle({ n, children, onBackground, innerRef }: { n: number; children: (seat: number) => preact.ComponentChildren; onBackground?: (x: number, y: number) => void; innerRef?: preact.RefObject<HTMLDivElement> }) {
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

/** Reminders for characters whose rules table lists none (as on the physical tokens; our own wording). */
export const EXTRA_REMINDERS: Partial<Record<CharacterId, string[]>> = {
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

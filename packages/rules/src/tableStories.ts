// Table mode (in-person companion): preset stories for the three official scripts and the
// Storyteller's night sheet. Pure; randomness from the injected RNG.
//
// A story is a priority list per character type: at n players it takes the Demon, the first
// `minions` Minions, then (after every in-play setup modifier, e.g. Baron +2 Outsiders) the first
// `outsiders` Outsiders and the first `townsfolk` Townsfolk. So every story is legal at 5-15.
import { CHARACTER_INFO, charactersOfScript, type CharacterId, type ScriptId } from '@ct/protocol';
import { ROLES, firstNightOrder, otherNightOrder } from './roles.js';
import { completeAssignment, setupCounts } from './setup.js';
import { RuleError, type Rng } from './types.js';
import { shuffle } from './util.js';

export type TableScriptId = Exclude<ScriptId, 'custom'>;

export interface TableStory {
  id: string;
  script: TableScriptId;
  name: string;
  blurb: string;
  demon: CharacterId;
  minions: readonly CharacterId[];
  outsiders: readonly CharacterId[];
  townsfolk: readonly CharacterId[];
}

const s = (x: TableStory) => x;

export const TABLE_STORIES: readonly TableStory[] = [
  // ---------------------------------------------------------------- Trouble Brewing
  s({
    id: 'tb-lantern',
    script: 'trouble-brewing',
    name: 'Lantern Lit',
    blurb: 'Friendly first game: strong information, one honest Demon, few tricks.',
    demon: 'imp',
    minions: ['poisoner', 'scarlet_woman', 'spy'],
    outsiders: ['saint', 'butler', 'recluse', 'drunk'],
    townsfolk: ['empath', 'chef', 'slayer', 'washerwoman', 'monk', 'investigator', 'fortune_teller', 'virgin', 'undertaker', 'librarian', 'ravenkeeper', 'soldier', 'mayor'],
  }),
  s({
    id: 'tb-chalice',
    script: 'trouble-brewing',
    name: 'Poisoned Chalice',
    blurb: 'The Baron brings Outsiders; a Drunk and a Recluse muddy every clue.',
    demon: 'imp',
    minions: ['baron', 'poisoner', 'spy'],
    outsiders: ['drunk', 'recluse', 'saint', 'butler'],
    townsfolk: ['fortune_teller', 'undertaker', 'investigator', 'librarian', 'empath', 'mayor', 'soldier', 'ravenkeeper', 'virgin', 'washerwoman', 'chef', 'monk', 'slayer'],
  }),
  s({
    id: 'tb-belltower',
    script: 'trouble-brewing',
    name: 'Bell Tower Saints',
    blurb: 'Executions are dangerous: Saint, Virgin and Mayor make every vote count.',
    demon: 'imp',
    minions: ['scarlet_woman', 'baron', 'poisoner'],
    outsiders: ['saint', 'recluse', 'butler', 'drunk'],
    townsfolk: ['virgin', 'slayer', 'mayor', 'soldier', 'ravenkeeper', 'washerwoman', 'empath', 'undertaker', 'librarian', 'chef', 'monk', 'investigator', 'fortune_teller'],
  }),
  // ---------------------------------------------------------------- Bad Moon Rising
  s({
    id: 'bmr-plague',
    script: 'bad-moon-rising',
    name: 'Plague Moon',
    blurb: 'The Pukka poisons as it kills; protection is everything.',
    demon: 'pukka',
    minions: ['devils_advocate', 'assassin', 'godfather'],
    outsiders: ['moonchild', 'goon', 'tinker', 'lunatic'],
    townsfolk: ['innkeeper', 'grandmother', 'sailor', 'exorcist', 'chambermaid', 'professor', 'tea_lady', 'gossip', 'courtier', 'gambler', 'minstrel', 'pacifist', 'fool'],
  }),
  s({
    id: 'bmr-longnight',
    script: 'bad-moon-rising',
    name: 'The Long Night',
    blurb: 'A Shabaloth eats two a night; a Lunatic thinks they lead the evil team.',
    demon: 'shabaloth',
    minions: ['godfather', 'mastermind', 'assassin'],
    outsiders: ['lunatic', 'tinker', 'goon', 'moonchild'],
    townsfolk: ['exorcist', 'fool', 'sailor', 'gambler', 'courtier', 'minstrel', 'grandmother', 'chambermaid', 'innkeeper', 'tea_lady', 'professor', 'pacifist', 'gossip'],
  }),
  s({
    id: 'bmr-deadhand',
    script: 'bad-moon-rising',
    name: "Dead Man's Hand",
    blurb: 'The Po saves up its kills; gamblers and gossips push their luck.',
    demon: 'po',
    minions: ['assassin', 'mastermind', 'devils_advocate'],
    outsiders: ['goon', 'moonchild', 'tinker', 'lunatic'],
    townsfolk: ['gambler', 'gossip', 'chambermaid', 'pacifist', 'fool', 'sailor', 'professor', 'innkeeper', 'courtier', 'grandmother', 'exorcist', 'tea_lady', 'minstrel'],
  }),
  // ---------------------------------------------------------------- Sects & Violets
  s({
    id: 'snv-violet',
    script: 'sects-and-violets',
    name: 'Violet Hour',
    blurb: 'The No Dashii poisons its neighbours; madness keeps tongues tied.',
    demon: 'no_dashii',
    minions: ['cerenovus', 'witch', 'evil_twin'],
    outsiders: ['sweetheart', 'klutz', 'mutant', 'barber'],
    townsfolk: ['clockmaker', 'dreamer', 'seamstress', 'flowergirl', 'town_crier', 'savant', 'oracle', 'artist', 'juggler', 'sage', 'mathematician', 'snake_charmer', 'philosopher'],
  }),
  s({
    id: 'snv-twins',
    script: 'sects-and-violets',
    name: 'Twin Flames',
    blurb: 'A Fang Gu leaps between bodies while an Evil Twin mirrors a good player.',
    demon: 'fang_gu',
    minions: ['evil_twin', 'pit_hag', 'cerenovus'],
    outsiders: ['barber', 'mutant', 'klutz', 'sweetheart'],
    townsfolk: ['snake_charmer', 'mathematician', 'dreamer', 'savant', 'artist', 'sage', 'juggler', 'clockmaker', 'oracle', 'seamstress', 'philosopher', 'flowergirl', 'town_crier'],
  }),
  s({
    id: 'snv-vortex',
    script: 'sects-and-violets',
    name: 'Into the Vortex',
    blurb: 'Under the Vortox every piece of information is false. Trust nothing.',
    demon: 'vortox',
    minions: ['witch', 'cerenovus', 'pit_hag'],
    outsiders: ['klutz', 'sweetheart', 'barber', 'mutant'],
    townsfolk: ['savant', 'oracle', 'juggler', 'town_crier', 'flowergirl', 'clockmaker', 'dreamer', 'seamstress', 'mathematician', 'artist', 'sage', 'philosopher', 'snake_charmer'],
  }),
];

export const tableStoriesFor = (script: TableScriptId): TableStory[] => TABLE_STORIES.filter((x) => x.script === script);
export const tableStoryById = (id: string): TableStory | undefined => TABLE_STORIES.find((x) => x.id === id);

const ofType = (script: TableScriptId, t: 'townsfolk' | 'outsider' | 'minion' | 'demon') =>
  charactersOfScript(script).filter((c) => CHARACTER_INFO[c].type === t);

/** A story drawn at random from the script's pools (still a legal distribution). */
export function randomTableStory(script: TableScriptId, rng: Rng): TableStory {
  return {
    id: 'random',
    script,
    name: 'Random',
    blurb: 'A random legal setup from the whole script.',
    demon: shuffle(rng, ofType(script, 'demon'))[0]!,
    minions: shuffle(rng, ofType(script, 'minion')),
    outsiders: shuffle(rng, ofType(script, 'outsider')),
    townsfolk: shuffle(rng, ofType(script, 'townsfolk')),
  };
}

/** The characters of `story` at `n` players (in story order, not shuffled). */
export function tableStoryBag(story: TableStory, n: number): CharacterId[] {
  const base = setupCounts(n, []);
  const evil = [story.demon, ...story.minions.slice(0, base.minions)];
  const counts = setupCounts(n, evil);
  const outsiders = story.outsiders.slice(0, counts.outsiders);
  // Not enough Outsiders on the list: the rest become Townsfolk.
  const townsfolk = story.townsfolk.slice(0, n - evil.length - outsiders.length);
  const bag = [...evil, ...outsiders, ...townsfolk];
  if (bag.length !== n) throw new RuleError('invalid', `Story ${story.id} cannot seat ${n} players`);
  return bag;
}

export interface TableDeal {
  /** Shuffled coins: index = coin. */
  coins: CharacterId[];
  /** What each coin shows its holder (the Drunk / Lunatic see their belief). */
  shown: CharacterId[];
  /** Coin index of the Fortune Teller's red herring (null = none). */
  redHerring: number | null;
  believes: CharacterId | null;
  bluffs: CharacterId[];
}

/** Shuffle the story's bag into coins and settle the Drunk's belief, red herring and bluffs. */
export function dealTable(story: TableStory, n: number, rng: Rng): TableDeal {
  return dealTableBag(tableStoryBag(story, n), story.script, rng);
}

/** Deal an explicit bag (the Storyteller's own pick). */
export function dealTableBag(bag: readonly CharacterId[], script: TableScriptId, rng: Rng): TableDeal {
  const coins = shuffle(rng, bag);
  const bySeat = new Map<number, CharacterId>(coins.map((c, i) => [i, c]));
  const a = completeAssignment({ bySeat, drunkBelieves: null, redHerringSeat: null, demonBluffs: [], script }, rng);
  const { shown, believes } = tableShown(coins, a.drunkBelieves, script, rng);
  return { coins, shown, redHerring: a.redHerringSeat, believes, bluffs: a.demonBluffs };
}

/**
 * What each coin shows its holder. A `believesOther` character (Drunk: a Townsfolk, Lunatic: a
 * Demon) shows `believes`; a missing or no-longer-valid belief is re-picked from the script.
 */
export function tableShown(coins: readonly CharacterId[], believes: CharacterId | null, script: TableScriptId, rng: Rng): { shown: CharacterId[]; believes: CharacterId | null } {
  const believer = coins.find((c) => ROLES[c]?.believesOther);
  let b: CharacterId | null = null;
  if (believer) {
    const t = ROLES[believer]!.believesOther!;
    const ok = (c: CharacterId | null): c is CharacterId => !!c && CHARACTER_INFO[c].type === t && !coins.includes(c);
    b = ok(believes) ? believes : (shuffle(rng, charactersOfScript(script).filter((c) => ok(c)))[0] ?? null);
  }
  return { shown: coins.map((c) => (ROLES[c]?.believesOther && b ? b : c)), believes: b };
}

/** Characters a bag may hold: the script's, or (custom script) any that takes a seat. */
export const tableBagPool = (script: ScriptId): CharacterId[] =>
  script === 'custom' ? (Object.keys(CHARACTER_INFO) as CharacterId[]).filter((c) => ['townsfolk', 'outsider', 'minion', 'demon'].includes(CHARACTER_INFO[c].type)) : [...charactersOfScript(script)];

/** Problems with a hand-picked bag (empty = fine). Nonstandard counts are allowed, only flagged. */
export function tableBagProblems(bag: readonly CharacterId[], script: ScriptId, n: number): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pool = new Set(tableBagPool(script));
  if (bag.length !== n) errors.push(`Pick exactly ${n} characters (${bag.length} picked)`);
  if (new Set(bag).size !== bag.length) errors.push('A character is picked twice');
  if (bag.some((c) => !pool.has(c))) errors.push('A character is not on this script');
  const count = (t: string) => bag.filter((c) => CHARACTER_INFO[c].type === t).length;
  if (count('demon') < 1) errors.push('Pick a Demon');
  if (!errors.length && n >= 5 && n <= 15) {
    const want = setupCounts(n, bag);
    const got = { townsfolk: count('townsfolk'), outsiders: count('outsider'), minions: count('minion'), demons: count('demon') };
    if (got.townsfolk !== want.townsfolk || got.outsiders !== want.outsiders || got.minions !== want.minions || got.demons !== want.demons)
      warnings.push(`Standard for ${n}: ${want.townsfolk} Townsfolk, ${want.outsiders} Outsiders, ${want.minions} Minions, ${want.demons} Demon`);
  }
  return { errors, warnings };
}

// ------------------------------------------------------------------------------ night sheet

/** What the Storyteller does when a character wakes (our own short paraphrases). */
export const NIGHT_TEXT: Partial<Record<CharacterId, string>> = {
  // Trouble Brewing
  washerwoman: 'Show a Townsfolk token and point to two players, one of whom is that character.',
  librarian: 'Show an Outsider token and point to two players, one of whom is that character (or show 0 if none in play).',
  investigator: 'Show a Minion token and point to two players, one of whom is that character.',
  chef: 'Show with fingers how many pairs of evil players sit next to each other.',
  empath: 'Show with fingers how many of their two alive neighbours are evil (0, 1 or 2).',
  fortune_teller: 'They point to two players. Nod if either is the Demon (or the red herring), shake otherwise.',
  undertaker: 'If someone was executed today, show that player’s character token.',
  monk: 'They point to another player. That player is safe from the Demon tonight.',
  ravenkeeper: 'If they died tonight: they point to a player; show that player’s character token.',
  butler: 'They point to another player: their master. They may only vote if the master votes too.',
  poisoner: 'They point to a player. That player is poisoned tonight and tomorrow.',
  spy: 'Show them the Grimoire for as long as they need.',
  imp: 'They point to a player, who dies. If they pick themselves, a Minion becomes the Imp (wake them and show the Imp token).',
  // Bad Moon Rising
  grandmother: 'Point to a good player and show their character token: their grandchild.',
  sailor: 'They point to a living player. Either the Sailor or that player is drunk until dusk.',
  chambermaid: 'They point to two other living players. Show with fingers how many of them woke tonight because of their ability.',
  exorcist: 'They point to a player (not last night’s pick). If it is the Demon, wake the Demon and show them the Exorcist; the Demon does not act tonight.',
  innkeeper: 'They point to two players. Both are safe tonight; one of them is drunk until dusk.',
  gambler: 'They point to a player and pick a character. If wrong, the Gambler dies.',
  gossip: 'If the Gossip’s public statement today was true, a player dies tonight (you choose).',
  courtier: 'Once per game: they pick a character, which is drunk for 3 nights and 3 days.',
  professor: 'Once per game: they point to a dead player. If Townsfolk, that player comes back to life.',
  moonchild: 'If they just died: they point to a living player. If good, that player dies tonight.',
  lunatic: 'Wake them as the Demon: let them pick their kill(s). Then tell the real Demon who the Lunatic chose.',
  godfather: 'First night: show which Outsiders are in play. Later: if an Outsider died today, they point to a player, who dies.',
  devils_advocate: 'They point to a living player (not last night’s pick). If executed tomorrow, that player does not die.',
  assassin: 'Once per game: they point to a player, who dies even if protected.',
  zombuul: 'If nobody died today, they point to a player, who dies.',
  pukka: 'They point to a player, who is poisoned. The player poisoned last night dies and becomes healthy.',
  shabaloth: 'They point to two players, who die. A player killed last night may be brought back.',
  po: 'They may point to nobody. If they did last night, they now point to three players, who die.',
  // Sects & Violets
  clockmaker: 'Show with fingers how many steps the Demon sits from the nearest Minion.',
  dreamer: 'They point to a player. Show one good and one evil character token; one of them is that player’s.',
  snake_charmer: 'They point to a living player. If it is the Demon, they swap characters and alignments; the new Snake Charmer is poisoned.',
  mathematician: 'Show with fingers how many players’ abilities worked abnormally since dawn because of another character.',
  flowergirl: 'Nod if the Demon voted today, shake otherwise.',
  town_crier: 'Nod if a Minion nominated today, shake otherwise.',
  oracle: 'Show with fingers how many dead players are evil.',
  seamstress: 'Once per game: they point to two players. Nod if they share an alignment.',
  philosopher: 'Once per game: they pick a good character and gain its ability. If it is in play, that player is drunk.',
  juggler: 'If they made guesses on their first day, show with fingers how many were correct.',
  sage: 'If the Demon killed them: point to two players, one of whom is the Demon.',
  evil_twin: 'Wake the Evil Twin and their good twin; show them to each other and each the other’s character.',
  witch: 'They point to a player. If that player nominates tomorrow, they die.',
  cerenovus: 'They point to a player and a good character. Wake that player: they must be "mad" that they are that character tomorrow.',
  pit_hag: 'They point to a player and a character. That player becomes that character (a new Demon may cause arbitrary deaths).',
  fang_gu: 'They point to a player, who dies. The first time they pick an Outsider, the Fang Gu jumps: that player becomes the evil Fang Gu instead.',
  vigormortis: 'They point to a player, who dies. A killed Minion keeps their ability and poisons a Townsfolk neighbour.',
  no_dashii: 'They point to a player, who dies. (Their closest Townsfolk neighbours are poisoned.)',
  vortox: 'They point to a player, who dies. Remember: all Townsfolk information must be false.',
};

export interface TableNightStep {
  key: string;
  title: string;
  text: string;
  character: CharacterId | null;
}

/**
 * The Storyteller's night sheet for the characters in play. `inPlay` = true characters;
 * `believes` = the Drunk / Lunatic belief (that character also wakes, with false information).
 */
export function tableNightSheet(script: TableScriptId, inPlay: readonly CharacterId[], believes: CharacterId | null, first: boolean, playerCount: number): TableNightStep[] {
  const set = new Set<CharacterId>(inPlay);
  const order = first ? firstNightOrder(script) : otherNightOrder(script);
  const steps: TableNightStep[] = [{ key: 'dusk', title: 'Dusk', text: 'Everyone closes their eyes. Check the Grimoire for poison, protection and reminders.', character: null }];
  const evilInfo = first && playerCount >= 7;
  let infoAdded = !evilInfo;
  const addInfo = () => {
    if (infoAdded) return;
    infoAdded = true;
    steps.push({ key: 'minion-info', title: 'Minion info', text: 'Wake all Minions. Show them THIS IS THE DEMON and point to the Demon, then show each other.', character: null });
    steps.push({ key: 'demon-info', title: 'Demon info', text: 'Wake the Demon. Show THESE ARE YOUR MINIONS and point to them, then show three not-in-play good characters as bluffs.', character: null });
  };
  for (const c of order) {
    const pos = first ? ROLES[c].firstNight : (ROLES[c].otherNight ?? ROLES[c].dynamicOrder ?? 0);
    if ((pos ?? 0) >= 19) addInfo();
    const believed = believes === c && !set.has(c);
    if (!set.has(c) && !believed) continue;
    const name = CHARACTER_INFO[c].name;
    const base = NIGHT_TEXT[c] ?? CHARACTER_INFO[c].ability;
    steps.push({
      key: c,
      title: believed ? `${name} (Drunk / Lunatic)` : name,
      text: believed ? `${base} This player is not really the ${name}: give them false or harmless information.` : base,
      character: c,
    });
  }
  addInfo();
  steps.push({ key: 'dawn', title: 'Dawn', text: 'Wake everyone. Announce who died tonight, if anyone.', character: null });
  return steps;
}

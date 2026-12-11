// Table mode (in-person companion): the Storyteller opens a table, players join on their own
// phones, claim a seat number and are dealt a random face-down coin which they tap to flip.
// Types only (zod-free); the server validates C2S payloads with its own schemas.
import type { ScriptId } from './characters/types.js';
import type { CharacterId } from './characters/index.js';

export type TableScript = Exclude<ScriptId, 'custom'>;

export interface TableSeatPublic {
  seat: number;
  /** Display name of whoever claimed it (null = free). */
  name: string | null;
  mine: boolean;
  /** The holder has looked at their coin. */
  flipped: boolean;
  dead: boolean;
}

export interface TablePlayerView {
  role: 'player';
  code: string;
  script: TableScript;
  storyName: string;
  playerCount: number;
  storyteller: string;
  seats: TableSeatPublic[];
  /** Your seat (null = not seated yet). */
  seat: number | null;
  /** The real name you typed in (null = not given yet: ask before seating). */
  name: string | null;
  /** Your character, only once you flipped your coin (the Drunk sees their believed character). */
  character: CharacterId | null;
  /** Your coin is face up now. */
  flipped: boolean;
  /** You have looked at your coin (your seat is locked). */
  seen: boolean;
}

export interface TableSeatSt {
  seat: number;
  name: string | null;
  /** Opaque per-table player id (null = free seat). */
  id: string | null;
  connected: boolean;
  /** Added by the Storyteller (no phone): the Storyteller shows them their character. */
  local: boolean;
  /** The Storyteller set this EMPTY seat's character: whoever sits there gets it. */
  planned: boolean;
  /** The true character dealt to this seat (or planned for it; null = free seat, no coin yet). */
  character: CharacterId | null;
  /** What the coin shows its holder (differs for the Drunk / Lunatic). */
  shown: CharacterId | null;
  /** Face up right now. */
  flipped: boolean;
  /** Has looked at their coin at least once. */
  seen: boolean;
  flippedAt: number | null;
  dead: boolean;
  /** Storyteller's marker (never shown to players). */
  poisoned: boolean;
  redHerring: boolean;
}

export interface TableNote {
  id: string;
  /** Position in the grimoire, 0..1 of its width / height. */
  x: number;
  y: number;
  text: string;
  /** 'token' = a reminder token dragged from the token bank (default: a free text note). */
  kind?: 'note' | 'token';
  /** The character a reminder token belongs to (its icon). */
  character?: CharacterId;
}

export interface TableStView {
  role: 'storyteller';
  code: string;
  script: TableScript;
  storyId: string;
  storyName: string;
  playerCount: number;
  storyteller: string;
  seats: TableSeatSt[];
  /** Every character in the deal (dealt or still in the bag). */
  bag: CharacterId[];
  /** Characters still face-down in the bag (not yet dealt to a seat). */
  undealt: CharacterId[];
  bluffs: CharacterId[];
  /** What the Drunk / Lunatic believes they are (null = none in play). */
  believes: CharacterId | null;
  /** Joined but not seated (id = what the Storyteller sends to seat them). */
  watchers: { id: string; name: string }[];
  notes: TableNote[];
  log: { at: number; text: string }[];
}

export type TableView = TablePlayerView | TableStView;

export interface CreateTableRequest {
  script: TableScript;
  playerCount: number;
  /** A preset story id, 'random', or 'custom' (then `characters` is the exact bag). */
  storyId: string;
  characters?: CharacterId[];
}

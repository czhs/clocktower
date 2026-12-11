// Table mode (in-person companion). One Colyseus room per table. Identity = account (from a
// single-use join ticket); a newer connection of the same account replaces the older one.
// Secrecy: players get only their own character (after they flip); the Storyteller gets everything.
import { randomBytes } from 'node:crypto';
import { Room, ServerError, type Client } from '@colyseus/core';
import { z } from 'zod';
import { CHARACTER_INFO, charactersOfScript } from '@ct/protocol';
import type { CharacterId, TableNote, TablePlayerView, TableScript, TableStView } from '@ct/protocol';
import { dealTable, dealTableBag, randomTableStory, tableBagProblems, tableShown, tableStoryById, type TableDeal, type TableStory } from '@ct/rules';
import { getServices, type Services } from '../services.js';
import { tables } from './registry.js';

const IDLE_DISPOSE_MS = 45 * 60_000;
const MAX_NOTES = 200;

export const TableCreateOptions = z.object({
  code: z.string().regex(/^[A-Z]{4}$/),
  script: z.enum(['trouble-brewing', 'bad-moon-rising', 'sects-and-violets']),
  playerCount: z.number().int().min(5).max(15),
  storyId: z.string().max(40),
  stAccountId: z.string().max(80),
  stName: z.string().max(80),
  /** storyId 'custom': the Storyteller's own pick. */
  characters: z.array(z.string().max(40)).max(15).optional(),
});

const Msg = {
  claim: z.object({ seat: z.number().int().min(1).max(20) }),
  name: z.object({ name: z.string().max(80) }),
  unclaim: z.object({}).passthrough(),
  /** up: true = face up (default), false = face down again. */
  flip: z.object({ up: z.boolean().optional() }).passthrough(),
  st: z.discriminatedUnion('op', [
    z.object({ op: z.literal('redeal'), script: TableCreateOptions.shape.script, playerCount: TableCreateOptions.shape.playerCount, storyId: z.string().max(40), characters: TableCreateOptions.shape.characters }),
    z.object({ op: z.literal('set_char'), seat: z.number().int().min(1).max(20), character: z.string().max(40) }),
    z.object({ op: z.literal('plan_random'), seat: z.number().int().min(1).max(20) }),
    z.object({ op: z.literal('unplan'), seat: z.number().int().min(1).max(20) }),
    z.object({ op: z.literal('add_player'), seat: z.number().int().min(1).max(20), name: z.string().max(80) }),
    z.object({ op: z.literal('place'), seat: z.number().int().min(1).max(20), id: z.string().max(120) }),
    z.object({ op: z.literal('bag_add'), character: z.string().max(40) }),
    z.object({ op: z.literal('bag_remove'), character: z.string().max(40) }),
    z.object({ op: z.literal('add_traveller'), character: z.string().max(40), name: z.string().max(80).optional() }),
    z.object({ op: z.literal('move'), from: z.number().int().min(1).max(20), to: z.number().int().min(1).max(20) }),
    z.object({ op: z.literal('kick'), seat: z.number().int().min(1).max(20) }),
    z.object({ op: z.literal('dead'), seat: z.number().int().min(1).max(20), dead: z.boolean() }),
    z.object({ op: z.literal('poison'), seat: z.number().int().min(1).max(20), poisoned: z.boolean() }),
    z.object({ op: z.literal('note_add'), x: z.number().min(0).max(1), y: z.number().min(0).max(1), text: z.string().max(500), kind: z.enum(['note', 'token']).optional(), character: z.string().max(40).optional() }),
    z.object({ op: z.literal('note_set'), id: z.string().max(20), x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional(), text: z.string().max(500).optional() }),
    z.object({ op: z.literal('note_del'), id: z.string().max(20) }),
  ]),
};

interface Auth {
  accountId: string;
  name: string;
}

interface Member {
  /** Opaque per-table id (what the Storyteller's view carries; never the account id). */
  id: string;
  /** Added by the Storyteller for someone without a phone (no account, never connects). */
  local?: boolean;
  accountId: string;
  name: string;
  /** Real name typed in on joining (null = not given yet). */
  realName: string | null;
  client: Client | null;
  seat: number | null;
  /** Coin index dealt to this member (null = none yet). */
  coin: number | null;
  /** Coin currently face up. */
  flipped: boolean;
  /** Has looked at their coin at least once (locks the seat). */
  seen: boolean;
  flippedAt: number | null;
}

export class TableRoom extends Room {
  private services!: Services;
  private code = '';
  private script: TableScript = 'trouble-brewing';
  private playerCount = 5;
  private story!: TableStory;
  private deal!: TableDeal;
  private stAccountId = '';
  private stName = '';
  private members = new Map<string, Member>();
  /** Traveller seats added after the deal (seats playerCount+1 .. playerCount+travellers). */
  private travellers = 0;
  private dead = new Set<number>();
  private poisoned = new Set<number>();
  /** Characters the Storyteller set for EMPTY seats: whoever sits there gets it. */
  private planned = new Map<number, CharacterId>();
  private notes: TableNote[] = [];
  private log: { at: number; text: string }[] = [];
  private lastActive = Date.now();

  override onCreate(options: unknown) {
    this.services = getServices();
    const o = TableCreateOptions.parse(options);
    this.code = o.code;
    this.stAccountId = o.stAccountId;
    this.stName = o.stName;
    this.autoDispose = false;
    this.patchRate = 0;
    this.maxClients = 40;
    this.redeal(o.script, o.playerCount, o.storyId, o.characters);
    this.onMessage('*', (client, type, message) => {
      try {
        this.handle(client, String(type), message);
      } catch (e) {
        client.send('table:error', { message: e instanceof Error ? e.message : 'Invalid request' });
      }
      this.lastActive = Date.now();
      this.broadcastViews();
    });
    this.clock.setInterval(() => {
      const anyone = [...this.members.values()].some((m) => m.client);
      if (!anyone && Date.now() - this.lastActive > IDLE_DISPOSE_MS) void this.disconnect();
    }, 60_000);
  }

  override onAuth(_client: Client, options: unknown): Auth {
    const ticket = z.object({ ticket: z.string().max(2000) }).safeParse(options);
    if (!ticket.success) throw new ServerError(4401, 'Invalid join options');
    const check = this.services.tickets.verify(ticket.data.ticket, `table:${this.code}`);
    if (!check.ok) throw new ServerError(4401, `Join ticket rejected (${check.reason})`);
    const account = this.services.accounts.findById(check.claims.accountId);
    if (!account) throw new ServerError(4401, 'Unknown account');
    return { accountId: account.id, name: account.displayName };
  }

  override onJoin(client: Client, _options: unknown, auth: Auth) {
    client.userData = { accountId: auth.accountId };
    let m = this.members.get(auth.accountId);
    if (!m) {
      m = { id: randomBytes(6).toString('base64url'), accountId: auth.accountId, name: auth.name, realName: null, client: null, seat: null, coin: null, flipped: false, seen: false, flippedAt: null };
      this.members.set(auth.accountId, m);
    }
    const old = m.client;
    m.client = client;
    if (auth.accountId === this.stAccountId) m.realName ??= auth.name;
    if (old && old !== client) {
      try {
        old.leave(4100);
      } catch {
        /* gone */
      }
    }
    this.lastActive = Date.now();
    this.broadcastViews();
  }

  override onLeave(client: Client) {
    const id = (client.userData as { accountId?: string } | undefined)?.accountId;
    const m = id ? this.members.get(id) : undefined;
    if (m && m.client === client) m.client = null;
    this.lastActive = Date.now();
    this.broadcastViews();
  }

  override onDispose() {
    tables.remove(this.code);
  }

  // ------------------------------------------------------------------ actions

  private isSt(client: Client) {
    return (client.userData as { accountId?: string }).accountId === this.stAccountId;
  }

  private me(client: Client): Member {
    const m = this.members.get((client.userData as { accountId: string }).accountId);
    if (!m) throw new Error('Not at this table');
    return m;
  }

  private note(text: string) {
    this.log.push({ at: Date.now(), text });
    if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
  }

  private seatHolder(seat: number): Member | undefined {
    for (const m of this.members.values()) if (m.seat === seat) return m;
    return undefined;
  }

  private takenCoins(): Set<number> {
    const s = new Set<number>();
    for (const m of this.members.values()) if (m.coin !== null) s.add(m.coin);
    return s;
  }

  /** A random coin not yet dealt to anyone (null = bag empty); `want` = the coin with that character if it is free. */
  private drawCoin(want?: CharacterId): number | null {
    const taken = this.takenCoins();
    // Traveller coins only go to the seat they were added for.
    const free = this.deal.coins.map((_, i) => i).filter((i) => !taken.has(i) && (CHARACTER_INFO[this.deal.coins[i]!].type !== 'traveller' || this.deal.coins[i] === want));
    if (!free.length) return null;
    if (want) {
      const exact = free.find((i) => this.deal.coins[i] === want);
      if (exact !== undefined) return exact;
    }
    // Never hand out a coin reserved for another (empty) seat, unless nothing else is left.
    const reserved = new Set(this.planned.values());
    const open = free.filter((i) => !reserved.has(this.deal.coins[i]!));
    const pool = open.length ? open : free;
    const i = pool[Math.floor(this.rng() * pool.length)]!;
    if (want) this.deal.coins[i] = want;
    return i;
  }

  /** Put `c` on coin `i`: swap with a free coin that already has it, else overwrite. */
  private setCoin(i: number, c: CharacterId) {
    const taken = this.takenCoins();
    const j = this.deal.coins.findIndex((x, k) => x === c && k !== i && !taken.has(k));
    if (j >= 0) [this.deal.coins[i], this.deal.coins[j]] = [this.deal.coins[j]!, this.deal.coins[i]!];
    else this.deal.coins[i] = c;
    this.refreshShown();
  }

  private seatTotal() {
    return this.playerCount + this.travellers;
  }

  /** Dead / poisoned markers follow a player who moves to an empty seat. */
  private moveMarks(from: number, to: number) {
    for (const set of [this.dead, this.poisoned]) {
      const had = set.delete(from);
      set.delete(to);
      if (had) set.add(to);
    }
  }

  private cleanName(raw: string): string {
    return raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  }

  private refreshShown() {
    const r = tableShown(this.deal.coins, this.deal.believes, this.script, this.rng);
    this.deal.shown = r.shown;
    this.deal.believes = r.believes;
  }

  private rng = () => randomBytes(4).readUInt32BE(0) / 2 ** 32;

  private redeal(script: TableScript, playerCount: number, storyId: string, characters?: readonly string[]) {
    const rng = this.rng;
    if (storyId === 'custom') {
      const bag = (characters ?? []) as CharacterId[];
      const { errors } = tableBagProblems(bag.filter((c) => c in CHARACTER_INFO), script, playerCount);
      if (bag.some((c) => !(c in CHARACTER_INFO))) errors.push('Unknown character');
      if (errors.length) throw new Error(errors.join('; '));
      this.story = { id: 'custom', script, name: "Storyteller's choice", blurb: '', demon: bag.find((c) => CHARACTER_INFO[c].type === 'demon')!, minions: [], outsiders: [], townsfolk: [] };
      this.deal = dealTableBag(bag, script, rng);
    } else {
      const preset = tableStoryById(storyId);
      this.story = preset && preset.script === script ? preset : randomTableStory(script, rng);
      this.deal = dealTable(this.story, playerCount, rng);
    }
    this.script = script;
    this.playerCount = playerCount;
    this.travellers = 0;
    this.dead.clear();
    this.poisoned.clear();
    this.planned.clear();
    // Seated players keep their seat (if it still exists) and get a fresh face-down coin.
    for (const m of this.members.values()) {
      m.coin = null;
      m.flipped = false;
      m.seen = false;
      m.flippedAt = null;
      if (m.seat !== null && m.seat > playerCount) m.seat = null;
      if (m.local && m.seat === null) this.members.delete(m.accountId);
    }
    for (const m of [...this.members.values()].sort((a, b) => (a.seat ?? 99) - (b.seat ?? 99))) if (m.seat !== null) m.coin = this.drawCoin();
  }

  private handle(client: Client, type: string, raw: unknown) {
    if (type === 'table:name') {
      const name = Msg.name.parse(raw).name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!name) throw new Error('Please type your name');
      const m = this.me(client);
      if (m.realName && m.realName !== name) this.note(`${m.realName} is now called ${name}`);
      m.realName = name;
      m.name = name;
    } else if (type === 'table:claim') {
      if (this.isSt(client)) throw new Error('The Storyteller does not take a seat');
      const { seat } = Msg.claim.parse(raw);
      if (seat > this.seatTotal()) throw new Error('No such seat');
      const m = this.me(client);
      if (!m.realName) throw new Error('Type your name first');
      const holder = this.seatHolder(seat);
      if (holder && holder !== m) throw new Error(`Seat ${seat} is taken`);
      if (m.seat !== null && m.seat !== seat) this.moveMarks(m.seat, seat);
      m.seat = seat;
      if (m.coin === null) m.coin = this.drawCoin(this.planned.get(seat));
      this.planned.delete(seat);
      if (m.coin === null) throw new Error('No coins left');
      this.note(`${m.name} sat in seat ${seat}`);
    } else if (type === 'table:unclaim') {
      const m = this.me(client);
      if (m.seen) throw new Error('You already looked at your coin');
      if (m.seat !== null) this.note(`${m.name} left seat ${m.seat}`);
      m.seat = null;
      m.coin = null;
    } else if (type === 'table:flip') {
      const m = this.me(client);
      if (m.seat === null || m.coin === null) throw new Error('Claim a seat first');
      // Only your own coin; it may be turned face down again (keep it hidden) and back up.
      const up = Msg.flip.parse(raw ?? {}).up ?? true;
      if (m.flipped === up) return;
      m.flipped = up;
      if (!up) return;
      m.flippedAt = Date.now();
      if (m.seen) return; // only the first look goes in the log
      m.seen = true;
      const c = this.deal.coins[m.coin]!;
      const shown = this.deal.shown[m.coin]!;
      this.note(`${m.name} (seat ${m.seat}) flipped: ${c}${shown !== c ? ` (believes ${shown})` : ''}`);
    } else if (type === 'table:st') {
      if (!this.isSt(client)) throw new Error('Only the Storyteller can do that');
      const cmd = Msg.st.parse(raw);
      if (cmd.op === 'redeal') {
        this.redeal(cmd.script, cmd.playerCount, cmd.storyId, cmd.characters);
        this.note(`Storyteller re-dealt: ${this.story.name}, ${cmd.playerCount} players`);
      } else if (cmd.op === 'set_char') {
        const c = cmd.character as CharacterId;
        if (!(c in CHARACTER_INFO) || (!charactersOfScript(this.script).includes(c) && CHARACTER_INFO[c].type !== 'traveller')) throw new Error('Not a character on this script');
        if (cmd.seat > this.seatTotal()) throw new Error('No such seat');
        const h = this.seatHolder(cmd.seat);
        if (h && h.coin !== null) {
          this.setCoin(h.coin, c);
          // They flip again to see their new character.
          h.flipped = false;
          h.seen = false;
          h.flippedAt = null;
          this.note(`Storyteller set seat ${cmd.seat} (${h.name}) to ${c}`);
        } else {
          // Empty seat: make sure a free coin carries it, and reserve it for this seat.
          const taken = this.takenCoins();
          const reserved = new Set([...this.planned.entries()].filter(([seat]) => seat !== cmd.seat).map(([, x]) => x));
          if (!this.deal.coins.some((x, k) => x === c && !taken.has(k))) {
            const free = this.deal.coins.map((_, k) => k).filter((k) => !taken.has(k) && !reserved.has(this.deal.coins[k]!) && this.deal.coins[k] !== this.planned.get(cmd.seat));
            const k = free[0] ?? this.deal.coins.findIndex((_, k2) => !taken.has(k2));
            if (k < 0) throw new Error('No free coins left');
            this.deal.coins[k] = c;
          }
          const old = this.planned.get(cmd.seat);
          this.planned.set(cmd.seat, c);
          if (old && old !== c) this.refreshShown();
          this.refreshShown();
          this.note(`Storyteller set empty seat ${cmd.seat} to ${c}`);
        }
      } else if (cmd.op === 'plan_random' || cmd.op === 'unplan') {
        if (cmd.seat > this.seatTotal()) throw new Error('No such seat');
        if (this.seatHolder(cmd.seat)) throw new Error('That seat already has a player');
        this.planned.delete(cmd.seat);
        if (cmd.op === 'plan_random') {
          // A random coin still in the bag that no other empty seat is holding.
          const taken = this.takenCoins();
          const reserved = new Set(this.planned.values());
          const free = this.deal.coins.filter((c, k) => !taken.has(k) && !reserved.has(c));
          if (!free.length) throw new Error('No characters left in the bag');
          const c = free[Math.floor(this.rng() * free.length)]!;
          this.planned.set(cmd.seat, c);
          this.note(`Storyteller drew ${c} from the bag for empty seat ${cmd.seat}`);
        }
      } else if (cmd.op === 'bag_add') {
        const c = cmd.character as CharacterId;
        if (!(c in CHARACTER_INFO) || !charactersOfScript(this.script).includes(c)) throw new Error('Not a character on this script');
        if (this.deal.coins.length >= 40) throw new Error('The bag is full');
        this.deal.coins.push(c);
        this.refreshShown();
        this.note(`Storyteller added ${c} to the bag`);
      } else if (cmd.op === 'bag_remove') {
        const taken = this.takenCoins();
        const reserved = new Set(this.planned.values());
        const i = this.deal.coins.findIndex((x, k) => x === cmd.character && !taken.has(k) && !reserved.has(x));
        if (i < 0) throw new Error('That character is not in the bag (or is set for a seat)');
        // Coin indexes are what members hold: remove by swapping with the last coin and re-pointing its holder.
        const last = this.deal.coins.length - 1;
        if (i !== last) {
          this.deal.coins[i] = this.deal.coins[last]!;
          for (const m of this.members.values()) if (m.coin === last) m.coin = i;
        }
        this.deal.coins.pop();
        this.refreshShown();
        this.note(`Storyteller removed ${cmd.character} from the bag`);
      } else if (cmd.op === 'add_traveller') {
        const c = cmd.character as CharacterId;
        if (!(c in CHARACTER_INFO) || CHARACTER_INFO[c].type !== 'traveller') throw new Error('Pick a Traveller');
        if (this.travellers >= 5) throw new Error('At most 5 Travellers');
        this.travellers += 1;
        const seat = this.seatTotal();
        this.deal.coins.push(c);
        this.refreshShown();
        const coin = this.deal.coins.length - 1;
        const name = cmd.name ? this.cleanName(cmd.name) : '';
        if (name) {
          const id = `local:${randomBytes(6).toString('base64url')}`;
          this.members.set(id, { id, local: true, accountId: id, name, realName: name, client: null, seat, coin, flipped: false, seen: false, flippedAt: null });
        } else this.planned.set(seat, c); // whoever claims this seat gets the Traveller
        this.note(`Storyteller added a Traveller (${c}) in seat ${seat}${name ? ` for ${name}` : ''}`);
      } else if (cmd.op === 'move') {
        if (cmd.from > this.seatTotal() || cmd.to > this.seatTotal() || cmd.from === cmd.to) throw new Error('No such seat');
        const a = this.seatHolder(cmd.from);
        const b = this.seatHolder(cmd.to);
        if (a) a.seat = cmd.to;
        if (b) b.seat = cmd.from;
        const pa = this.planned.get(cmd.from);
        const pb = this.planned.get(cmd.to);
        this.planned.delete(cmd.from);
        this.planned.delete(cmd.to);
        if (pa) this.planned.set(cmd.to, pa);
        if (pb) this.planned.set(cmd.from, pb);
        for (const set of [this.dead, this.poisoned]) {
          const fa = set.has(cmd.from);
          const fb = set.has(cmd.to);
          set.delete(cmd.from);
          set.delete(cmd.to);
          if (fa) set.add(cmd.to);
          if (fb) set.add(cmd.from);
        }
        this.note(`Storyteller swapped seats ${cmd.from} and ${cmd.to}`);
      } else if (cmd.op === 'add_player') {
        if (cmd.seat > this.seatTotal()) throw new Error('No such seat');
        if (this.seatHolder(cmd.seat)) throw new Error(`Seat ${cmd.seat} is taken`);
        const name = this.cleanName(cmd.name);
        if (!name) throw new Error('Type a name');
        const id = `local:${randomBytes(6).toString('base64url')}`;
        const coin = this.drawCoin(this.planned.get(cmd.seat));
        if (coin === null) throw new Error('No coins left');
        this.planned.delete(cmd.seat);
        this.members.set(id, { id, local: true, accountId: id, name, realName: name, client: null, seat: cmd.seat, coin, flipped: false, seen: false, flippedAt: null });
        this.note(`Storyteller added ${name} in seat ${cmd.seat}`);
      } else if (cmd.op === 'place') {
        if (cmd.seat > this.seatTotal()) throw new Error('No such seat');
        const m = [...this.members.values()].find((x) => x.id === cmd.id);
        if (!m || m.accountId === this.stAccountId) throw new Error('No such player');
        const h = this.seatHolder(cmd.seat);
        if (h === m) return;
        if (h && m.seat === null) throw new Error(`Seat ${cmd.seat} is taken: clear it first`);
        const from = m.seat;
        if (h && from !== null) {
          h.seat = from; // swap
          for (const set of [this.dead, this.poisoned]) {
            const fa = set.has(from);
            const fb = set.has(cmd.seat);
            set.delete(from);
            set.delete(cmd.seat);
            if (fa) set.add(cmd.seat);
            if (fb) set.add(from);
          }
        } else if (from !== null) this.moveMarks(from, cmd.seat);
        m.seat = cmd.seat;
        if (m.coin === null) m.coin = this.drawCoin(this.planned.get(cmd.seat));
        this.planned.delete(cmd.seat);
        this.note(`Storyteller seated ${m.name} in seat ${cmd.seat}`);
      } else if (cmd.op === 'kick') {
        const h = this.seatHolder(cmd.seat);
        if (h?.local) {
          this.members.delete(h.accountId);
          this.dead.delete(cmd.seat);
          this.poisoned.delete(cmd.seat);
          this.note(`Storyteller removed ${h.name} (seat ${cmd.seat})`);
        } else if (h) {
          h.seat = null;
          h.coin = null;
          h.flipped = false;
          h.seen = false;
          h.flippedAt = null;
          this.dead.delete(cmd.seat);
          this.poisoned.delete(cmd.seat);
          this.note(`Storyteller cleared seat ${cmd.seat} (${h.name})`);
        }
      } else if (cmd.op === 'dead') {
        if (cmd.dead) this.dead.add(cmd.seat);
        else this.dead.delete(cmd.seat);
      } else if (cmd.op === 'poison') {
        if (cmd.poisoned) this.poisoned.add(cmd.seat);
        else this.poisoned.delete(cmd.seat);
      } else if (cmd.op === 'note_add') {
        if (this.notes.length >= MAX_NOTES) throw new Error('Too many notes');
        const character = cmd.character && cmd.character in CHARACTER_INFO ? (cmd.character as CharacterId) : undefined;
        this.notes.push({ id: randomBytes(6).toString('base64url'), x: cmd.x, y: cmd.y, text: cmd.kind === 'token' ? cmd.text.slice(0, 60) : cmd.text, ...(cmd.kind === 'token' ? { kind: 'token' as const } : {}), ...(character ? { character } : {}) });
      } else if (cmd.op === 'note_set') {
        const n = this.notes.find((x) => x.id === cmd.id);
        if (n) {
          if (cmd.x !== undefined) n.x = cmd.x;
          if (cmd.y !== undefined) n.y = cmd.y;
          if (cmd.text !== undefined) n.text = cmd.text;
        }
      } else if (cmd.op === 'note_del') {
        this.notes = this.notes.filter((x) => x.id !== cmd.id);
      }
    } else if (type === 'table:hello') {
      // view is sent after every message
    } else {
      throw new Error('Unknown message');
    }
  }

  // ------------------------------------------------------------------ views

  private broadcastViews() {
    for (const m of this.members.values()) {
      if (!m.client) continue;
      try {
        m.client.send('table:view', m.accountId === this.stAccountId ? this.stView() : this.playerView(m));
      } catch {
        /* closing */
      }
    }
  }

  private seatsList(): number[] {
    return Array.from({ length: this.seatTotal() }, (_, i) => i + 1);
  }

  private playerView(me: Member): TablePlayerView {
    return {
      role: 'player',
      code: this.code,
      script: this.script,
      storyName: this.story.name,
      playerCount: this.playerCount,
      storyteller: this.stName,
      seats: this.seatsList().map((seat) => {
        const h = this.seatHolder(seat);
        return { seat, name: h?.name ?? null, mine: h === me, flipped: !!h?.seen, dead: this.dead.has(seat) };
      }),
      seat: me.seat,
      name: me.realName,
      character: me.flipped && me.coin !== null ? (this.deal.shown[me.coin] as CharacterId) : null,
      flipped: me.flipped,
      seen: me.seen,
    };
  }

  private stView(): TableStView {
    const taken = this.takenCoins();
    return {
      role: 'storyteller',
      code: this.code,
      script: this.script,
      storyId: this.story.id,
      storyName: this.story.name,
      playerCount: this.playerCount,
      storyteller: this.stName,
      seats: this.seatsList().map((seat) => {
        const h = this.seatHolder(seat);
        const coin = h?.coin ?? null;
        const planned = coin === null ? (this.planned.get(seat) ?? null) : null;
        return {
          planned: planned !== null,
          seat,
          name: h?.name ?? null,
          id: h?.id ?? null,
          connected: !!h?.client,
          local: !!h?.local,
          character: coin !== null ? this.deal.coins[coin]! : planned,
          shown: coin !== null ? this.deal.shown[coin]! : planned ? this.deal.shown[this.deal.coins.indexOf(planned)] ?? planned : null,
          flipped: !!h?.flipped,
          seen: !!h?.seen,
          poisoned: this.poisoned.has(seat),
          flippedAt: h?.flippedAt ?? null,
          dead: this.dead.has(seat),
          redHerring: coin !== null && coin === this.deal.redHerring,
        };
      }),
      bag: [...this.deal.coins],
      undealt: this.deal.coins.filter((_, i) => !taken.has(i)),
      bluffs: [...this.deal.bluffs],
      believes: this.deal.believes,
      watchers: [...this.members.values()].filter((m) => m.seat === null && m.accountId !== this.stAccountId && m.client).map((m) => ({ id: m.id, name: m.name })),
      notes: this.notes.map((n) => ({ ...n })),
      log: this.log.slice(-60),
    };
  }
}

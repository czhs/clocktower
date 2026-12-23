// OWNED BY lobby-auth. One Colyseus room per lobby. Responsibilities: ticket auth, seat/member
// lifecycle, duplicate-device policy, reconnection, C2S validation via the protocol C2S map,
// dispatch to Game/World/Voice modules, per-client view fan-out, stats persistence, idle disposal.
//
// Lifecycle (docs/architecture.md):
//   WAITING ──lobby:start (host, ST seated, 5..max players, all connected + ready)──▶ IN_GAME ──game_finished──▶ FINISHED
//      ▲                                                                                          │
//      └───────────────────── lobby:start while FINISHED (ST or host) = rematch ◀─────────────────┘
//
// Decisions:
// * Joining is decided synchronously in onJoin (Colyseus runs it without awaiting anything
//   else for this room), so capacity checks are atomic. Colyseus `maxClients` is deliberately
//   generous (slack for duplicate-device takeovers and pending reconnections); the real cap
//   (players <= maxPlayers, ST seat separate) is enforced here.
// * After start the room is LOGICALLY locked (non-members rejected in onJoin) instead of
//   Colyseus `lock()`: a Colyseus-locked room rejects `joinById`, which would break the
//   architecture's "fresh `reconnect` ticket restores your seat" path for a member who lost
//   their reconnection token (new tab / device / expired grace).
// * Duplicate device: newest connection wins; the older one is closed with CLOSE_CODES.replaced.
// * Characters (v2 roster rules): every member's `cosmetics.preset` is a playable roster id
//   (@ct/assets PLAYABLE_IDS) and no two PLAYERS of one lobby share one. A member who joins (or
//   becomes a player again) with a missing / legacy / taken character is assigned the first free one
//   (firstFreeCharacter, deterministic per lobby + pid) for this lobby only: the account's saved
//   choice is not rewritten. The Storyteller always renders as the 'storyteller' sprite, so their
//   own pick blocks nobody while they hold the seat (it is re-checked when they become a player).
import { ClientState, Room, ServerError, type Client } from '@colyseus/core';
import { z } from 'zod';
import {
  AUTO_DEFAULTS,
  C2S,
  CLOSE_CODES,
  RoomJoinOptions,
  SNAPSHOT_HZ,
  SnapshotEncoder,
  snapCapable,
  type C2SParsed,
  type C2SType,
  type ChatMessage,
  type Cosmetics,
  type DirectoryPhase,
  type LobbyRoomView,
  type LobbySummary,
  type MemberRole,
  type S2CMessages,
  type S2CType,
  type ScriptId,
  type ServerErrorMsg,
  type AutoTimings,
  type StorytellerMode,
  type StorylineId, // (v2.2)
  type TownLayout, // (v3)
  type WorldId, // (v3)
} from '@ct/protocol';
import { layoutForWorld } from './worldLayout.js'; // (v3)
import { isAutoCapable } from '../auto/index.js'; // (auto-st) automatic games + the town clock
import { getServices, type Services } from '../services.js';
import { createGameModule } from '../game/index.js';
import { createWorldModule } from '../world/index.js';
import { createVoiceModule, ipKeyFromJoin, noteVoiceMemberIp } from '../voice/index.js';
import { createSocialModule } from '../social/index.js'; // (v2, social-server)
import { createTalkModule, type TalkModule } from '../talk/index.js'; // (talk modes) normal / whispering
import { buildRecordSafely, handleStoryMessage, writeAbandoned, writeFinished, type AbandonReason, type MatchMeta } from '../records/index.js'; // (records)
import { createNotebookService, notebookStoreFor, type NotebookService } from '../notebook/index.js'; // (v2, notebook)
import type { GameModule, Logger, RoomEvent, RoomHost, RoomMember, SocialModule, VoiceModule, WorldModule } from './modules.js';
import { randomId } from '../auth/crypto.js';
import { RateLimiter } from '../auth/rateLimit.js';
import { characterName, firstFreeCharacter, isAllowedPreset } from '../auth/presets.js';
import type { JoinIntent } from '../directory/tickets.js';
import { displayLabels, memberView, shuffle, startBlockers } from './memberUtil.js';
import { createViolationTracker, type ViolationKind } from '../guard/violations.js'; // (v2.3 security, SEC-7)
import { handleModeration, type ModerationType, type ModMember } from '../moderation/room.js'; // (v2.3 OPS-6)
import { filterChat } from '../moderation/chatFilter.js'; // (v2.3 OPS-6)
import type { LobbyModeration } from '../moderation/lobby.js'; // (v2.3 OPS-6)

/** Waiting-room disconnect: seat held this long, then released. */
export const WAITING_GRACE_SEC = 30;
/** An empty lobby outside a running game is disposed after this long (SR-2). */
export const EMPTY_LOBBY_TIMEOUT_SEC = 120;
/** (legacy, unused since v2.3 OPS-6: a removal now lasts until the host/ST lifts it or the lobby closes.) */
export const KICK_BAN_MS = 10 * 60_000;
/** If the creator has not shown up after this long, the first joiner becomes host. */
const CREATOR_HOST_GRACE_MS = 30_000;

/** Error codes delivered to colyseus.js when a join is refused (onAuth / onJoin). */
// (Chosen outside Colyseus' own 4000-4217 protocol/matchmaking ranges; these arrive as the
// error code of the rejected join, the socket itself closes with Colyseus' WS_CLOSE_WITH_ERROR.)
export const JOIN_ERRORS = {
  unauthorized: CLOSE_CODES.unauthorized,
  lobbyFull: 4310,
  lobbyStarted: 4311,
  storytellerTaken: 4312,
  noSeat: 4313,
  banned: 4314,
} as const;

/** Per-pid message budgets (token buckets). */
const MESSAGE_LIMITS: Record<string, { capacity: number; refillPerSec: number }> = {
  move: { capacity: 40, refillPerSec: 30 },
  'chat:send': { capacity: 6, refillPerSec: 2 }, // (v2.3) burst 6; mirrored by the client's CHAT_BUCKET
  'voice:status': { capacity: 2, refillPerSec: 1 }, // <= 1/s sustained
  'voice:announce': { capacity: 2, refillPerSec: 2 }, // <= 2/s
  'voice:state': { capacity: 8, refillPerSec: 2 }, // (mic / speaker toggles) V / B presses; the client sends the latest state, debounced
  'talk:mode': { capacity: 6, refillPerSec: 2 }, // (talk modes) T key toggles
  'talk:speaking': { capacity: 10, refillPerSec: 3 }, // (talk modes) talking on / off (any mode, the client holds 'on' 700 ms) + 3 s refresh
  'story:pamphlets': { capacity: 3, refillPerSec: 0.1 }, // (v2.3 VOICE-11) re-sends every pamphlet: 1 per 10 s
  default: { capacity: 20, refillPerSec: 10 },
};

type Status = 'waiting' | 'in_game' | 'finished';

interface RoomUserData {
  pid: string;
}

interface RoomAuthData {
  accountId: string;
  intent: JoinIntent;
  displayName: string;
  cosmetics: Cosmetics;
  /** (v2.3 AUTH-1) Session the join ticket was issued to (revoking it closes this connection). */
  sid?: string;
  /** (v2.3 VOICE-4) client IP key for the per-IP voice cap (never sent or logged). */
  ipKey?: string | null;
}

type GameClient = Client<RoomUserData, RoomAuthData>;
type Reconnection = ReturnType<Room['allowReconnection']>;

/** Room-private bookkeeping for one member. `member` is the object modules see. */
interface Seat {
  member: RoomMember;
  client: GameClient | null;
  /** (mic / speaker toggles) The member's own voice switches (`voice:state`); null = voice off. Cleared on disconnect. */
  voice?: { mic: boolean; speaker: boolean } | null;
  /** (v2.3 AUTH-1) Session of the current connection (from its join ticket). */
  sid?: string;
  ready: boolean;
  joinedAt: number;
  /** Explicit `lobby:leave` received: the following disconnect is final (waiting) / no grace. */
  leaving: boolean;
  graceTimer: { clear(): void } | null;
  reconnection: Reconnection | null;
  /**
   * Messages from a Colyseus token-reconnection client that arrived before reattach() bound it
   * to this seat (same sessionId as the seat's client; the reattach runs a few microtasks after
   * Colyseus starts listening). Replayed in order by reattach(). Bounded.
   */
  pending?: { client: GameClient; type: string; raw: unknown }[];
  /** (v2.2, WP4) This member's client joined with the 'world:snap2' capability (kept across token reconnects). */
  snap2?: boolean;
  /** (v2.2, WP4) Delta state of the CURRENT connection only: a different client object starts over. */
  snapEnc?: { client: GameClient; enc: SnapshotEncoder } | null;
}

/** A connected seat whose client cannot receive (JOINING / socket not open) for this long is closed. */
const FEED_STUCK_MS = 5000;
/** A JOINING client has its messages queued by Colyseus (not lost): only treat a very slow join as stuck. */
const FEED_JOINING_MS = 30_000;
/** Never kick the same seat more than this often (a slow device must not end up in a reconnect loop). */
const FEED_KICK_LIMIT = 2;
const FEED_KICK_WINDOW_MS = 120_000;
/** Max messages held for a client that is not bound to its seat yet. */
const PENDING_MAX = 32;
/** Stale-connection warnings: at most one per pid per this many ms. */
const STALE_WARN_MS = 10_000;

const CreateOptions = z.object({ lobbyId: z.string().min(4).max(32) });

/**
 * (v2.2, WP4) Snapshots go out on every 2nd tick: a steady SNAPSHOT_HZ (12 Hz, every 83.3 ms)
 * instead of the 50/100 ms jitter of a 20 Hz tick with an 83.3 ms accumulator, so the client's
 * INTERP_DELAY_MS (110) always covers one interval. Snapshots stay aligned to ticks (server walks
 * advance per tick). CONTRACT-REQUEST(lead): SERVER_TICK_HZ (constants.ts) = 24 to match.
 */
const TICKS_PER_SNAPSHOT = 2;
const TICK_HZ = SNAPSHOT_HZ * TICKS_PER_SNAPSHOT;

export class GameRoom extends Room<any, any, RoomUserData, RoomAuthData> {
  // Generous: see header comment. Real capacity is enforced in onJoin.
  override maxClients = 64;

  private services!: Services;
  private log!: Logger;
  lobbyId = '';
  /** `world` (v3) is fixed at creation: lobby:settings has no world field (docs/v3/INTEGRATION.md §2.4). */
  private settings!: { name: string; description: string; script: ScriptId; maxPlayers: number; storytellerMode: StorytellerMode; autoTimings: AutoTimings; autoStoryline: StorylineId | null; autoStorylinePublic: boolean; readonly world: WorldId };
  /** (v3) The lobby's town layout (from settings.world), resolved once at creation. */
  private layout!: TownLayout;
  private createdAt = 0;
  private creatorAccountId = '';
  private creatorName = '';
  private creatorTakesStoryteller = false;
  private creatorJoined = false;

  private status: Status = 'waiting';
  private seats = new Map<string, Seat>(); // pid -> seat
  /** Waiting room: members asking the seated Storyteller to hand them the seat (pids, oldest first). */
  private stRequests = new Set<string>();
  private byAccount = new Map<string, string>(); // accountId -> pid
  /** (v2.3 OPS-6) removals (account + network), mutes, chat filter, chat ring for reports (moderation/lobby.ts). */
  private mod!: LobbyModeration;
  private matchId: string | null = null;
  private matchStartedAt = 0;
  private matchRoster = new Map<string, string>(); // pid -> accountId (frozen at start)
  private matchStorytellerAccountId: string | null = null;
  private matchRecorded = false;
  /** (records) Frozen at start for the full game record; why the room is going away (abandoned record). */
  private matchMeta: MatchMeta | null = null;
  private abandonReason: AbandonReason = 'room_disposed';
  private recordRetryAt = 0;

  private host!: RoomHost;
  private game!: GameModule;
  private world!: WorldModule;
  private voice!: VoiceModule;
  /** (v2, social-server) emotes + pins; own rate limits inside (friendlier messages). */
  private social!: SocialModule;
  /** (v2, notebook) private per-game notebooks: owner-only, keyed by (matchId, accountId); limits inside. */
  private notebook!: NotebookService;
  /** (talk modes) normal / whispering; per room (a member's choice survives a rematch). */
  private talk!: TalkModule;

  private queue: RoomEvent[] = [];
  private draining = false;
  private gameDirty = false;
  private lobbyDirty = true;
  private forceGameView = new Set<string>();
  /** (v3 perf) Members whose game view alone must be re-projected (sent only if changed); see markGameDirtyFor. */
  private gameDirtyFor = new Set<string>();
  private lastGameView = new Map<string, string>();
  private snapshotTick = 0;
  private idleSince: number | null = null;
  private idleCheckAcc = 0;
  private disposing = false;

  private limiters = new Map<string, RateLimiter>();
  private errorLimiter = new RateLimiter({ capacity: 5, refillPerSec: 1 });
  /** (v2.3 security, SEC-7) per-connection protocol-violation score (guard/violations.ts). */
  private violations = createViolationTracker();

  // ------------------------------------------------------------------------------------
  // Colyseus lifecycle

  override onCreate(options: unknown) {
    this.services = getServices();
    const { lobbyId } = CreateOptions.parse(options);
    const init = this.services.directory.takeInit(lobbyId);
    if (!init) throw new Error(`unknown lobby ${lobbyId}`);
    this.lobbyId = lobbyId;
    this.mod = this.services.moderation.lobby(lobbyId); // (v2.3 OPS-6)
    this.settings = {
      name: init.name,
      description: init.description,
      script: init.script,
      maxPlayers: init.maxPlayers,
      storytellerMode: init.storytellerMode ?? 'human', // (auto-st)
      autoTimings: { ...AUTO_DEFAULTS },
      autoStoryline: null, // (v2.2) automatic games: the storyline fate deals (null = random)
      autoStorylinePublic: false,
      world: init.world ?? 'v2', // (v3) immutable
    };
    this.layout = layoutForWorld(this.settings.world);
    this.createdAt = init.createdAt;
    this.creatorAccountId = init.creatorAccountId;
    this.creatorName = init.creatorName;
    this.creatorTakesStoryteller = init.creatorTakesStoryteller;
    const base = this.services.log;
    const ctx = { lobbyId };
    this.log = {
      debug: (m, d) => base.debug(m, { ...ctx, ...d }),
      info: (m, d) => base.info(m, { ...ctx, ...d }),
      warn: (m, d) => base.warn(m, { ...ctx, ...d }),
      error: (m, d) => base.error(m, { ...ctx, ...d }),
    };

    // A lobby must survive brief disconnects; idle disposal is ours (LOBBY_IDLE_TIMEOUT_SEC).
    this.autoDispose = false;
    this.patchRate = 0; // no Colyseus schema state; we send explicit messages only

    this.host = this.createHost();
    this.createModules();
    // (talk modes) reads the CURRENT voice / social modules (both are recreated per match)
    this.talk = createTalkModule(this.host, {
      zoneAudience: (pid) => this.voice.audienceOf(pid),
      canSee: (viewer, target) => this.social.canSee(viewer, target),
    });
    // (v2, notebook) per room (not per match): it is told the current matchId on every call.
    this.notebook = createNotebookService({
      store: notebookStoreFor(this.services.database),
      log: this.log,
      send: (pid, type, payload) => this.host.send(pid, type, payload as never),
    });

    for (const [type, spec] of Object.entries(MESSAGE_LIMITS)) this.limiters.set(type, new RateLimiter(spec));
    this.onMessage('*', (client, type, message) => this.handleMessage(client as GameClient, String(type), message));
    this.setSimulationInterval((dt) => this.tick(dt), 1000 / TICK_HZ);
    // A joining socket must arrive within this many seconds of the HTTP seat reservation. The
    // Colyseus default (15 s) expired under heavy host load ("seat reservation expired", 4002),
    // which made clients retry with a second join.
    this.setSeatReservationTime(30);

    this.services.directory.attachRoom(lobbyId, {
      roomId: this.roomId,
      isMember: (accountId) => this.byAccount.has(accountId),
      isBanned: (accountId) => this.isBanned(accountId),
      connectedCount: () => this.connectedSeats().length,
      summary: () => this.summary(),
      revokeAccount: (accountId, sid) => this.revokeAccount(accountId, sid), // (v2.3 AUTH-1)
      close: () => {
        if (this.disposing) return;
        this.disposing = true;
        this.log.info('lobby closed by admin');
        this.abandonReason = 'closed_by_admin'; // (records)
        for (const s of this.seats.values()) {
          try {
            s.client?.send('kicked', { reason: 'This lobby was closed by an administrator' });
          } catch {
            // already gone
          }
        }
        void this.disconnect(CLOSE_CODES.lobbyClosed);
      },
    });
    this.services.directory.update(this.summary());
    this.log.info('room created', { roomId: this.roomId });
  }

  override onAuth(_client: GameClient, options: unknown, context?: Parameters<typeof ipKeyFromJoin>[0]): RoomAuthData {
    const opts = RoomJoinOptions.safeParse(options);
    if (!opts.success) throw new ServerError(JOIN_ERRORS.unauthorized, 'Invalid join options');
    const check = this.services.tickets.verify(opts.data.ticket, this.lobbyId);
    if (!check.ok) {
      this.log.info('ticket rejected', { reason: check.reason });
      throw new ServerError(JOIN_ERRORS.unauthorized, `Join ticket rejected (${check.reason})`);
    }
    const account = this.services.accounts.findById(check.claims.accountId);
    if (!account) throw new ServerError(JOIN_ERRORS.unauthorized, 'Unknown account');
    return { accountId: account.id, intent: check.claims.intent, displayName: account.displayName, cosmetics: account.cosmetics, sid: check.claims.sid, ipKey: ipKeyFromJoin(context) };
  }

  /** Synchronous: membership + capacity decisions are atomic per room. */
  override onJoin(client: GameClient, options: unknown, auth: RoomAuthData) {
    const existing = this.byAccount.get(auth.accountId);
    const seat = existing ? this.seats.get(existing) : undefined;
    if (seat && this.isBanned(auth.accountId)) throw new ServerError(JOIN_ERRORS.banned, 'You were removed from this lobby'); // (v2.3 OPS-6) in-game removal keeps the seat
    if (seat) this.restore(seat, client, auth);
    else this.admit(client, auth);
    // (v2.2, WP4) A fresh join decides the snapshot format (an old tab keeps 'world:snapshot').
    const joined = this.seats.get(client.userData?.pid ?? '');
    if (joined?.client === client) joined.snap2 = snapCapable(options);
    if (joined?.client === client) noteVoiceMemberIp(this.lobbyId, joined.member.pid, auth.ipKey); // (v2.3 VOICE-4) per-IP voice cap
    this.afterHandler();
  }

  override async onLeave(client: GameClient, consented: boolean) {
    const pid = client.userData?.pid;
    const seat = pid ? this.seats.get(pid) : undefined;
    if (!seat || seat.client !== client) return; // never admitted, already removed, or replaced
    seat.member.connected = false;
    seat.voice = null; // the client re-sends its switches when it is back
    this.host.emit({ type: 'member_connection', pid: seat.member.pid, connected: false });
    this.lobbyDirty = true;
    this.gameDirty = true;
    const finalLeave = consented || seat.leaving;
    if (this.status === 'waiting' && finalLeave) {
      this.removeMember(seat, 'left');
      this.afterHandler();
      return;
    }
    this.afterHandler();
    if (finalLeave) return; // in game: seat kept for the match; a fresh ticket restores it
    if (this.disposing) return;

    const graceSec = this.status === 'waiting' ? this.waitingGraceSec() : this.services.config.reconnectGraceSec;
    let reconnection: Reconnection;
    try {
      reconnection = this.allowReconnection(client, graceSec);
    } catch {
      return;
    }
    seat.reconnection = reconnection;
    try {
      const fresh = (await reconnection) as GameClient;
      if (seat.reconnection !== reconnection || !this.seats.has(seat.member.pid)) return;
      seat.reconnection = null;
      this.reattach(seat, fresh);
      this.log.info('member reconnected', { pid: seat.member.pid });
    } catch {
      if (seat.reconnection !== reconnection) return; // superseded (fresh ticket / removal / dispose)
      seat.reconnection = null;
      // Waiting room: release the seat. In game: keep it (fresh `reconnect` ticket restores).
      if (this.status === 'waiting' && seat.client === client && !seat.member.connected && this.seats.has(seat.member.pid)) {
        this.removeMember(seat, 'grace_expired');
      }
    }
    this.afterHandler();
  }

  override async onDispose() {
    this.disposing = true;
    this.recordOnDispose(); // (records) abandoned games are recorded too
    this.services.directory.remove(this.lobbyId);
    this.services.moderation.dropLobby(this.lobbyId); // (v2.3 OPS-6)
    try {
      await this.voice.dispose();
    } catch (e) {
      this.log.warn('voice dispose failed', { err: errMsg(e) });
    }
    this.log.info('room disposed');
  }

  // ------------------------------------------------------------------------------------
  // Membership

  private admit(client: GameClient, auth: RoomAuthData) {
    if (this.isBanned(auth.accountId)) throw new ServerError(JOIN_ERRORS.banned, 'You were removed from this lobby');
    if (auth.intent === 'reconnect') throw new ServerError(JOIN_ERRORS.noSeat, 'You have no seat to restore in this lobby');
    if (this.status !== 'waiting') throw new ServerError(JOIN_ERRORS.lobbyStarted, 'This game has already started');
    const isCreator = auth.accountId === this.creatorAccountId;
    const stOpen = this.storytellerSeat() === null;
    let role: MemberRole;
    // (auto-st) automatic games have no Storyteller seat: a 'storyteller' ticket joins as a player.
    const auto = this.isAuto();
    if (auth.intent === 'storyteller' && !auto) {
      if (!stOpen) throw new ServerError(JOIN_ERRORS.storytellerTaken, 'The Storyteller seat is taken');
      role = 'storyteller';
    } else if (!auto && isCreator && this.creatorTakesStoryteller && !this.creatorJoined && stOpen) {
      role = 'storyteller';
    } else {
      if (this.playerSeats().length >= this.settings.maxPlayers) throw new ServerError(JOIN_ERRORS.lobbyFull, 'This lobby is full');
      role = 'player';
    }
    let pid = `p_${randomId(10)}`;
    while (this.seats.has(pid)) pid = `p_${randomId(10)}`;
    const now = Date.now();
    const hasHost = [...this.seats.values()].some((s) => s.member.isHost);
    const becomesHost = !hasHost && (isCreator || this.creatorJoined || now - this.createdAt > CREATOR_HOST_GRACE_MS);
    const seat: Seat = {
      member: {
        pid,
        accountId: auth.accountId,
        displayName: auth.displayName,
        role,
        seat: null,
        connected: true,
        cosmetics: auth.cosmetics,
        isHost: becomesHost,
      },
      client,
      sid: auth.sid, // (v2.3 AUTH-1)
      ready: false,
      joinedAt: now,
      leaving: false,
      graceTimer: null,
      reconnection: null,
    };
    if (isCreator) this.creatorJoined = true;
    this.seats.set(pid, seat);
    this.ensureCharacter(seat);
    this.byAccount.set(auth.accountId, pid);
    client.userData = { pid };
    this.host.emit({ type: 'member_joined', pid });
    if (role === 'storyteller') this.host.emit({ type: 'role_changed', pid, role });
    this.lobbyDirty = true;
    this.forceGameView.add(pid);
    this.log.info('member joined', { pid, role });
  }

  /** Same account again: fresh ticket after a drop, or a second device (newest wins). */
  private restore(seat: Seat, client: GameClient, auth: RoomAuthData) {
    const old = seat.client;
    if (seat.reconnection) {
      const r = seat.reconnection;
      seat.reconnection = null;
      r.reject(new Error('superseded by a fresh join'));
    }
    if (this.status === 'waiting') {
      seat.member.displayName = auth.displayName;
    }
    seat.sid = auth.sid; // (v2.3 AUTH-1) the newest connection's session
    this.reattach(seat, client);
    if (old && old !== client && old.state !== ClientState.LEAVING) {
      this.log.info('member replaced by newer connection', { pid: seat.member.pid });
      try {
        old.leave(CLOSE_CODES.replaced, 'This account joined from another device');
      } catch {
        // already closed
      }
    }
    if (this.status === 'waiting' && auth.intent === 'storyteller' && seat.member.role === 'player' && !this.storytellerSeat() && !this.isAuto()) {
      this.setRole(seat, 'storyteller');
    }
  }

  private reattach(seat: Seat, client: GameClient) {
    const pending = seat.pending;
    seat.pending = undefined;
    seat.client = client;
    seat.leaving = false;
    seat.graceTimer?.clear();
    seat.graceTimer = null;
    client.userData = { pid: seat.member.pid };
    if (!seat.member.connected) {
      seat.member.connected = true;
      this.host.emit({ type: 'member_connection', pid: seat.member.pid, connected: true });
    }
    this.lobbyDirty = true;
    this.gameDirty = true;
    this.forceGameView.add(seat.member.pid);
    this.lastGameView.delete(seat.member.pid);
    this.notebook?.deliver(seat.member, this.matchId); // (v2, notebook) your own notebook back after refresh / reconnect / new device
    // Replay what the reconnecting client sent before it was bound (same session only).
    if (pending?.length) {
      queueMicrotask(() => {
        for (const m of pending) if (seat.client === client && m.client.sessionId === client.sessionId) this.handleMessage(client, m.type, m.raw);
      });
    }
  }

  /**
   * (v2.3 AUTH-1) The account's sessions were revoked (sign out [everywhere], passphrase rotation,
   * deletion): close its connection with CLOSE_CODES.signedOut and kill its pending reconnection, so
   * neither the socket nor the Colyseus reconnection token outlives the session. Waiting room: the
   * seat is released. In game: the seat is kept; a fresh ticket (after signing in again) restores it.
   */
  private revokeAccount(accountId: string, sid?: string) {
    const pid = this.byAccount.get(accountId);
    const seat = pid ? this.seats.get(pid) : undefined;
    if (!seat || (sid && seat.sid !== sid)) return;
    this.log.info('member signed out', { pid: seat.member.pid });
    if (seat.reconnection) {
      const r = seat.reconnection;
      seat.reconnection = null;
      r.reject(new Error('signed out'));
    }
    const client = seat.client;
    if (client && seat.member.connected) {
      seat.leaving = true; // the coming onLeave is final: no reconnection window
      try {
        client.send('kicked', { reason: 'You were signed out' } satisfies S2CMessages['kicked']);
        client.leave(CLOSE_CODES.signedOut, 'Signed out');
      } catch {
        // already closing
      }
    } else if (this.status === 'waiting') {
      this.removeMember(seat, 'left');
    }
    this.afterHandler();
  }

  private removeMember(seat: Seat, reason: 'left' | 'grace_expired' | 'kicked') {
    const { pid, accountId } = seat.member;
    if (!this.seats.delete(pid)) return;
    this.byAccount.delete(accountId);
    seat.graceTimer?.clear();
    seat.graceTimer = null;
    if (seat.reconnection) {
      const r = seat.reconnection;
      seat.reconnection = null;
      r.reject(new Error('seat released'));
    }
    seat.member.connected = false;
    if (seat.member.isHost) {
      seat.member.isHost = false;
      const next = [...this.seats.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0];
      if (next) next.member.isHost = true;
    }
    this.lastGameView.delete(pid);
    this.forceGameView.delete(pid);
    for (const l of this.limiters.values()) l.delete(`${pid}`);
    this.mod.forgetPid(pid); // (v2.3 OPS-6)
    this.stRequests.delete(pid);
    this.host.emit({ type: 'member_left', pid });
    this.lobbyDirty = true;
    this.log.info('member left', { pid, reason });
  }

  private setRole(seat: Seat, role: MemberRole) {
    if (seat.member.role === role) return;
    seat.member.role = role;
    seat.member.seat = null;
    seat.ready = false;
    this.stRequests.clear(); // requests are addressed to a particular Storyteller
    this.host.emit({ type: 'role_changed', pid: seat.member.pid, role });
    this.lobbyDirty = true;
  }

  // ------------------------------------------------------------------------------------
  // Messages

  private staleWarnAt = new Map<string, number>();

  /**
   * A message from a connection that is not (or not yet) the seat's current client.
   * - Token reconnection not bound yet (same Colyseus sessionId, reconnection pending): queue it;
   *   reattach() replays it, so nothing a player clicks right after a reconnect is lost.
   * - Otherwise the connection was replaced (newer tab/device, or a client retry that opened a
   *   second socket) or its seat is gone: say so (error + close 4102) instead of dropping it
   *   silently, so the client can recover, and log it (rate-limited).
   */
  private strayMessage(client: GameClient, seat: Seat | undefined, pid: string | undefined, type: string, raw: unknown) {
    if (seat && seat.client && seat.reconnection && seat.client.sessionId === client.sessionId) {
      seat.pending ??= [];
      if (seat.pending.length < PENDING_MAX) seat.pending.push({ client, type, raw });
      return;
    }
    const key = pid ?? client.sessionId;
    const now = Date.now();
    if ((this.staleWarnAt.get(key) ?? 0) + STALE_WARN_MS <= now) {
      this.staleWarnAt.set(key, now);
      if (this.staleWarnAt.size > 500) this.staleWarnAt.clear();
      this.log.warn('message from a stale connection', { lobbyId: this.lobbyId, pid: pid ?? null, type: type.slice(0, 40), seat: seat ? 'replaced' : 'none' });
    }
    try {
      client.send('error', {
        code: 'forbidden',
        message: seat ? 'stale_connection: this connection was replaced by a newer one' : 'stale_connection: you are no longer in this lobby',
        for: type.slice(0, 40),
      } satisfies ServerErrorMsg);
      if (seat && client.state !== ClientState.LEAVING) client.leave(CLOSE_CODES.replaced, 'This connection was replaced');
    } catch {
      // already closed
    }
  }

  private handleMessage(client: GameClient, type: string, raw: unknown) {
    const pid = client.userData?.pid;
    const seat = pid ? this.seats.get(pid) : undefined;
    if (!seat || seat.client !== client) return this.strayMessage(client, seat, pid, type, raw);
    // own properties only: '__proto__' / 'constructor' must not resolve to Object.prototype members
    const schema = Object.prototype.hasOwnProperty.call(C2S, type) ? (C2S as Record<string, z.ZodType>)[type] : undefined;
    if (!schema) return this.violation(seat, type, 'unknown_type', { code: 'invalid', message: 'Unknown message type', for: type.slice(0, 40) });
    const limiter = this.limiters.get(type) ?? this.limiters.get('default')!;
    if (!limiter.take(`${seat.member.pid}`)) return this.violation(seat, type, 'rate_limited', { code: 'rate_limited', message: 'Slow down', for: type });
    const parsed = schema.safeParse(raw ?? {});
    if (!parsed.success) return this.violation(seat, type, 'invalid_payload', { code: 'invalid', message: 'Invalid message payload', for: type });
    try {
      this.dispatch(seat, type as C2SType, parsed.data);
    } catch (e) {
      this.log.error('message handler failed', { type, err: errMsg(e) });
      this.sendError(seat, { code: 'internal', message: 'Something went wrong', for: type });
    }
    this.afterHandler();
  }

  private dispatch(seat: Seat, type: C2SType, msg: unknown) {
    const m = seat.member;
    const isSt = m.role === 'storyteller';
    switch (type) {
      case 'lobby:ready': {
        if (!this.requireWaiting(seat, type)) return;
        if (isSt) return this.sendError(seat, { code: 'forbidden', message: 'The Storyteller does not ready up', for: type });
        seat.ready = (msg as C2SParsed<'lobby:ready'>).ready;
        this.lobbyDirty = true;
        return;
      }
      case 'lobby:cosmetics': {
        if (!this.requireWaiting(seat, type)) return;
        const { cosmetics } = msg as C2SParsed<'lobby:cosmetics'>;
        if (!isAllowedPreset(cosmetics.preset)) return this.sendError(seat, { code: 'invalid', message: 'Pick one of the characters', for: type });
        if (m.role === 'player') {
          const holder = this.characterHolder(cosmetics.preset, seat);
          if (holder) return this.sendError(seat, { code: 'invalid', message: `${this.label(holder.member.pid)} already took ${characterName(cosmetics.preset)} — pick another`, for: type });
        }
        m.cosmetics = cosmetics;
        this.services.accounts.updateProfile(m.accountId, { cosmetics });
        this.lobbyDirty = true;
        return;
      }
      case 'lobby:claimStoryteller': {
        if (!this.requireWaiting(seat, type)) return;
        if (isSt) return;
        if (this.isAuto()) return this.sendError(seat, { code: 'forbidden', message: 'This is an automatic game: there is no Storyteller seat', for: type }); // (auto-st)
        // Taken: ask the seated Storyteller, who may hand the seat over (lobby:answerStoryteller).
        if (this.storytellerSeat()) {
          if (!this.stRequests.has(m.pid)) {
            this.stRequests.add(m.pid);
            this.lobbyDirty = true;
          }
          return;
        }
        this.setRole(seat, 'storyteller');
        return;
      }
      case 'lobby:cancelStoryteller': {
        if (this.stRequests.delete(m.pid)) this.lobbyDirty = true;
        return;
      }
      case 'lobby:answerStoryteller': {
        if (!this.requireWaiting(seat, type)) return;
        if (!isSt) return this.sendError(seat, { code: 'forbidden', message: 'Only the Storyteller can answer', for: type });
        const { pid: asker, accept } = msg as C2SParsed<'lobby:answerStoryteller'>;
        const target = this.seats.get(asker);
        if (!target || !this.stRequests.has(asker)) return this.sendError(seat, { code: 'not_found', message: 'That request is gone', for: type });
        this.stRequests.delete(asker);
        this.lobbyDirty = true;
        if (!accept) {
          this.sendError(target, { code: 'forbidden', message: `${this.label(m.pid)} is keeping the Storyteller seat`, for: 'lobby:claimStoryteller' });
          return;
        }
        this.swapStoryteller(seat, target);
        return;
      }
      case 'lobby:releaseStoryteller': {
        if (!this.requireWaiting(seat, type)) return;
        if (!isSt) return this.sendError(seat, { code: 'forbidden', message: 'You are not the Storyteller', for: type });
        if (this.playerSeats().length >= this.settings.maxPlayers) {
          return this.sendError(seat, { code: 'forbidden', message: 'No free player seat to move to', for: type });
        }
        this.setRole(seat, 'player');
        this.ensureCharacter(seat);
        return;
      }
      case 'lobby:transferStoryteller': {
        if (!this.requireWaiting(seat, type)) return;
        const target = this.seats.get((msg as C2SParsed<'lobby:transferStoryteller'>).pid);
        const st = this.storytellerSeat();
        // Only the host or the current Storyteller may move the seat; players ask (lobby:claimStoryteller).
        if (!(m.isHost || isSt)) return this.sendError(seat, { code: 'forbidden', message: 'Only the host or Storyteller can do that', for: type });
        if (!target) return this.sendError(seat, { code: 'not_found', message: 'No such member', for: type });
        if (target === st) return;
        if (this.isAuto()) return this.sendError(seat, { code: 'forbidden', message: 'This is an automatic game: there is no Storyteller seat', for: type }); // (auto-st)
        this.swapStoryteller(st, target);
        return;
      }
      case 'lobby:transferHost': {
        if (!m.isHost) return this.sendError(seat, { code: 'forbidden', message: 'Only the host can do that', for: type });
        const target = this.seats.get((msg as C2SParsed<'lobby:transferHost'>).pid);
        if (!target) return this.sendError(seat, { code: 'not_found', message: 'No such member', for: type });
        if (target === seat) return;
        m.isHost = false;
        target.member.isHost = true;
        this.lobbyDirty = true;
        return;
      }
      case 'lobby:kick': {
        // (v2.3 OPS-6) the host (any phase), or the seated Storyteller once the game is running; the
        // removal bans the account AND its network from this lobby until the host/ST lifts it (lobby:unban).
        if (!this.canModerate(m)) return this.sendError(seat, { code: 'forbidden', message: 'Only the host or Storyteller can do that', for: type });
        const target = this.seats.get((msg as C2SParsed<'lobby:kick'>).pid);
        if (!target) return this.sendError(seat, { code: 'not_found', message: 'No such member', for: type });
        if (target === seat) return this.sendError(seat, { code: 'forbidden', message: 'You cannot kick yourself', for: type });
        if (this.status !== 'waiting' && target.member.role === 'storyteller') return this.sendError(seat, { code: 'forbidden', message: 'The Storyteller cannot be removed during a game', for: type });
        this.mod.remove(target.member.accountId, this.services.moderation.lastIpKey(target.member.accountId), this.label(target.member.pid));
        this.log.info('member removed', { pid: target.member.pid, by: m.pid, inGame: this.status !== 'waiting' });
        const c = target.client;
        if (this.status === 'waiting') this.removeMember(target, 'kicked');
        else {
          // In game the seat stays (the Storyteller resolves it like a player who walked out);
          // the connection ends for good and no reconnection is allowed.
          target.leaving = true;
          if (target.reconnection) {
            const r = target.reconnection;
            target.reconnection = null;
            r.reject(new Error('removed'));
          }
          this.lobbyDirty = true;
        }
        if (c) {
          try {
            c.send('kicked', { reason: 'Removed from this lobby by the host or Storyteller' } satisfies S2CMessages['kicked']);
            c.leave(CLOSE_CODES.kicked, 'Removed by the host');
          } catch {
            // already gone
          }
        }
        return;
      }
      // (v2.3 OPS-6) mute / unban / report-a-player (moderation/room.ts)
      case 'lobby:mute':
      case 'lobby:unban':
      case 'report:player':
        return handleModeration(this.modContext(seat, type), this.modMember(seat), type as ModerationType, msg);
      case 'lobby:settings': {
        const s = msg as C2SParsed<'lobby:settings'>;
        // (online grimoire) the seated Storyteller sets the story, so they may also change its script
        const stScript = isSt && Object.keys(s).every((k) => k === 'script');
        if (!m.isHost && !stScript) return this.sendError(seat, { code: 'forbidden', message: 'Only the host can do that', for: type });
        if (!this.requireWaiting(seat, type)) return;
        // (auto-st) storytellerMode: switching to 'auto' moves a seated Storyteller to a player seat.
        const toAuto = s.storytellerMode === 'auto' && !this.isAuto();
        const stNow = this.storytellerSeat();
        if (toAuto && stNow && this.playerSeats().length >= Math.min(s.maxPlayers ?? this.settings.maxPlayers, this.services.config.playerMaxPerLobby)) {
          return this.sendError(seat, { code: 'invalid', message: 'No free player seat for the Storyteller: raise the player limit first', for: type });
        }
        if (s.maxPlayers !== undefined) {
          const max = Math.min(s.maxPlayers, this.services.config.playerMaxPerLobby);
          if (max < this.playerSeats().length) {
            return this.sendError(seat, { code: 'invalid', message: 'More players are seated than that', for: type });
          }
          this.settings.maxPlayers = max;
        }
        if (s.name !== undefined) this.settings.name = s.name;
        if (s.description !== undefined) this.settings.description = s.description;
        // (multi-script) the script can change until the game starts; storylines are TB-only
        const script = s.script ?? this.settings.script;
        if (s.autoStoryline && script !== 'trouble-brewing') {
          return this.sendError(seat, { code: 'invalid', message: 'Storylines are Trouble Brewing setups', for: type });
        }
        if (s.script !== undefined && s.script !== this.settings.script) {
          this.settings.script = s.script;
          if (s.script !== 'trouble-brewing') this.settings.autoStoryline = null;
          this.log.info('script changed', { script: s.script });
        }
        if (s.storytellerMode !== undefined && s.storytellerMode !== this.settings.storytellerMode) {
          this.settings.storytellerMode = s.storytellerMode;
          if (toAuto && stNow) {
            this.setRole(stNow, 'player');
            this.ensureCharacter(stNow);
          }
          this.log.info('storyteller mode changed', { mode: s.storytellerMode });
        }
        if (s.autoTimings) {
          const t = { ...this.settings.autoTimings };
          for (const [k, v] of Object.entries(s.autoTimings)) if (typeof v === 'number') t[k as keyof AutoTimings] = v;
          this.settings.autoTimings = t;
        }
        if (s.autoStoryline !== undefined) this.settings.autoStoryline = s.autoStoryline; // (v2.2)
        if (s.autoStorylinePublic !== undefined) this.settings.autoStorylinePublic = s.autoStorylinePublic;
        if (s.chatFilter !== undefined) this.mod.chatFilter = s.chatFilter; // (v2.3 OPS-6)
        this.lobbyDirty = true;
        return;
      }
      case 'lobby:start':
        return this.handleStart(seat);
      case 'lobby:abort': {
        // (auto-st) automatic games: the host ends the running game (abandoned record) -> waiting room.
        if (this.status !== 'in_game') return this.sendError(seat, { code: 'phase', message: 'No game in progress', for: type });
        if (!this.isAuto()) return this.sendError(seat, { code: 'forbidden', message: 'Only an automatic game can be ended this way', for: type });
        if (!m.isHost) return this.sendError(seat, { code: 'forbidden', message: 'Only the host can end the game', for: type });
        return this.abortGame();
      }
      // (auto-st) the town clock: extension proposals / votes (automatic games; checks in the game module)
      case 'clock:propose':
      case 'clock:vote': {
        if (this.status !== 'in_game') return this.sendError(seat, { code: 'phase', message: 'No game in progress', for: type });
        if (m.role !== 'player') return this.sendError(seat, { code: 'forbidden', message: 'Players only', for: type });
        if (!isAutoCapable(this.game)) return this.sendError(seat, { code: 'forbidden', message: 'The Storyteller runs the clock in this game', for: type });
        this.game.handleClock(m.pid, type, msg as C2SParsed<'clock:vote'>);
        return;
      }
      case 'lobby:leave': {
        seat.leaving = true;
        if (this.status === 'waiting') {
          const c = seat.client;
          this.removeMember(seat, 'left');
          try {
            c?.leave(4000);
          } catch {
            // ignore
          }
        }
        return;
      }
      case 'move':
        return this.world.handleMove(m.pid, msg as C2SParsed<'move'>);
      case 'world:useDoor':
        return this.world.handleUseDoor(m.pid, msg as C2SParsed<'world:useDoor'>);
      case 'chat:send':
        return this.handleChat(seat, (msg as C2SParsed<'chat:send'>).text, (msg as C2SParsed<'chat:send'>).cid);
      case 'game:nominate':
      case 'game:vote':
      case 'game:promptResponse':
      case 'game:slayerShot':
      case 'game:exileHand': {
        if (this.status !== 'in_game') return this.sendError(seat, { code: 'phase', message: 'No game in progress', for: type });
        if (m.role !== 'player') return this.sendError(seat, { code: 'forbidden', message: 'Players only', for: type });
        this.game.handlePlayer(m.pid, type, msg as C2SParsed<'game:vote'>);
        return;
      }
      case 'st:command': {
        if (!isSt) return this.sendError(seat, { code: 'forbidden', message: 'Storyteller only', for: type });
        // After the game ends the ST may still announce / move around; the rules module rejects
        // everything that would change the (final, already recorded) result.
        // (v2) Exception: the Storyteller may click-to-teleport themselves around town while waiting.
        // (v2.2) and prepare the coming game ('prepare': pre-game settings; checks in the game module).
        if (this.status === 'waiting' && !['teleport_self', 'prepare'].includes((msg as C2SParsed<'st:command'>).type)) return this.sendError(seat, { code: 'phase', message: 'No game in progress', for: type });
        this.game.handleStoryteller(m.pid, msg as C2SParsed<'st:command'>);
        return;
      }
      // (v2, social-server) emotes + pins: authorisation / visibility / limits inside the module.
      case 'social:emote':
      case 'social:pin':
      case 'social:unpin':
      case 'social:clearPins':
        return this.social.handle(m.pid, type, msg as C2SParsed<'social:pin'>);
      // (records) the Storyteller's story + released pamphlets; authorisation inside records/story.ts.
      case 'story:get':
      case 'story:release':
      case 'story:pamphlets':
        return handleStoryMessage(this.host, m.pid, type, msg as C2SParsed<'story:get'>, { database: this.services.database, matchId: this.matchId });
      // (v2, notebook) owner = this seat's own account (never from the payload); see notebook/index.ts.
      case 'notebook:load':
      case 'notebook:save':
        return this.notebook.handle(m, this.matchId, type, msg as C2SParsed<'notebook:save'>);
      case 'voice:status':
        return this.voice.handleStatus(m.pid, msg as C2SParsed<'voice:status'>);
      case 'voice:announce':
        return this.voice.handleAnnounce(m.pid, msg as C2SParsed<'voice:announce'>);
      case 'voice:state': {
        // (mic / speaker toggles) shown next to the name in everyone's player list; both off = voice off
        const v = msg as C2SParsed<'voice:state'>;
        const next = v.mic || v.speaker ? { mic: v.mic, speaker: v.speaker } : null;
        if (seat.voice?.mic !== next?.mic || seat.voice?.speaker !== next?.speaker) {
          seat.voice = next;
          this.lobbyDirty = true;
        }
        return;
      }
      // (talk modes) normal / whispering; rules inside talk/index.ts
      case 'talk:mode':
      case 'talk:speaking':
        return this.talk.handle(m.pid, type, msg as C2SParsed<'talk:mode'>);
      case 'ping':
        return this.sendTo(seat, 'pong', { t: Date.now() });
    }
  }

  private requireWaiting(seat: Seat, type: string): boolean {
    if (this.status === 'waiting') return true;
    this.sendError(seat, { code: 'phase', message: 'Only possible while the lobby is waiting', for: type });
    return false;
  }

  private handleStart(seat: Seat) {
    const m = seat.member;
    if (this.status === 'finished') {
      // Rematch: back to the waiting room with the same members.
      if (!(m.role === 'storyteller' || m.isHost)) {
        return this.sendError(seat, { code: 'forbidden', message: 'Only the Storyteller or host can start a rematch', for: 'lobby:start' });
      }
      return this.resetForRematch();
    }
    // The host (lobby creator) starts; a human game also needs its Storyteller seated (startBlockers).
    const auto = this.isAuto();
    if (!m.isHost) return this.sendError(seat, { code: 'forbidden', message: 'Only the host can start', for: 'lobby:start' });
    const blockers = this.startBlockers();
    if (blockers.length) return this.sendError(seat, { code: 'phase', message: blockers.join('; '), for: 'lobby:start' });
    if (auto && !isAutoCapable(this.game)) return this.sendError(seat, { code: 'internal', message: 'Automatic games are not available', for: 'lobby:start' });
    if (isAutoCapable(this.game)) this.game.configureMode(this.settings.storytellerMode, this.settings.autoTimings, { storyline: this.settings.autoStoryline });

    const st = auto ? null : this.storytellerSeat()!;
    const players = shuffle(this.playerSeats());
    const seats = players.map((s, i) => {
      s.member.seat = i;
      return { pid: s.member.pid, seat: i };
    });
    this.status = 'in_game';
    this.matchId = `m_${randomId(16)}`;
    this.matchStartedAt = Date.now();
    this.matchRecorded = false;
    this.matchRoster = new Map(players.map((s) => [s.member.pid, s.member.accountId]));
    this.matchStorytellerAccountId = st?.member.accountId ?? null;
    for (const s of this.seats.values()) s.ready = false;
    this.stRequests.clear();

    this.host.emit({ type: 'game_started', seats, storytellerPid: st?.member.pid ?? '' });
    this.game.start(
      players.map((s) => ({ pid: s.member.pid, seat: s.member.seat!, name: this.label(s.member.pid) })),
      st?.member.pid ?? '',
    );
    try {
      this.services.stats.recordMatchStarted({
        matchId: this.matchId,
        lobbyId: this.lobbyId,
        script: this.settings.script,
        startedAt: this.matchStartedAt,
        storytellerAccountId: st?.member.accountId ?? null,
        players: players.map((s) => ({ accountId: s.member.accountId, seat: s.member.seat!, avatarId: s.member.cosmetics.preset ?? null })), // (v2.2 stats) avatarId
      });
    } catch (e) {
      this.log.error('recording match start failed', { err: errMsg(e) });
    }
    this.lobbyDirty = true;
    this.gameDirty = true;
    // (v2, notebook) everyone (players + Storyteller) gets a fresh, empty notebook for this match.
    for (const s of this.seats.values()) this.notebook.deliver(s.member, this.matchId, true);
    this.log.info('game started', { matchId: this.matchId, players: seats.length, mode: this.settings.storytellerMode });
    this.matchMeta = this.captureMatchMeta(st, players); // (records)
  }

  /** (auto-st) The host ended a running automatic game: record it as abandoned, back to waiting. */
  private abortGame() {
    this.abandonReason = 'aborted_by_host';
    this.recordOnDispose();
    this.abandonReason = 'room_disposed';
    this.log.info('game aborted by the host', { matchId: this.matchId });
    const at = Date.now();
    for (const s of this.seats.values()) this.sendTo(s, 'announcement', { id: `abort-${at}`, at, kind: 'game_over', text: 'The host ended the game. Back to the waiting room.' });
    this.resetForRematch();
  }

  private resetForRematch() {
    this.status = 'waiting';
    this.matchId = null;
    this.matchRoster.clear();
    this.matchStorytellerAccountId = null;
    this.matchRecorded = false;
    this.matchMeta = null; // (records)
    this.lastGameView.clear();
    const oldVoice = this.voice;
    void oldVoice.dispose().catch((e) => this.log.warn('voice dispose failed', { err: errMsg(e) }));
    this.queue.length = 0;
    this.createModules();
    for (const s of this.seats.values()) {
      s.member.seat = null;
      s.ready = false;
      this.host.emit({ type: 'member_joined', pid: s.member.pid });
      if (s.member.role === 'storyteller') this.host.emit({ type: 'role_changed', pid: s.member.pid, role: 'storyteller' });
      if (!s.member.connected) this.startWaitingGrace(s);
    }
    this.lobbyDirty = true;
    this.gameDirty = true;
    this.log.info('rematch: lobby reset to waiting');
  }

  private startWaitingGrace(seat: Seat) {
    seat.graceTimer?.clear();
    seat.graceTimer = this.clock.setTimeout(() => {
      seat.graceTimer = null;
      if (this.status === 'waiting' && !seat.member.connected && this.seats.get(seat.member.pid) === seat) {
        this.removeMember(seat, 'grace_expired');
        this.afterHandler();
      }
    }, this.waitingGraceSec() * 1000);
  }

  private waitingGraceSec(): number {
    return this.services.options.waitingGraceSec ?? WAITING_GRACE_SEC;
  }

  private handleChat(seat: Seat, text: string, cid?: string) {
    const m = seat.member;
    // (v2.3 OPS-6) muted members, duplicate lines and a whole-lobby ceiling; then the host's filter,
    // applied BEFORE delivery so chat panes and speech bubbles always show the masked text.
    if (this.mod.isMuted(m.accountId)) {
      // a light answer per send (sendError is itself rate-limited; never a violation)
      return this.sendError(seat, { code: 'muted', message: 'The host or Storyteller muted your chat in this lobby', for: 'chat:send' });
    }
    const admitted = this.mod.admitLine(m.pid, text);
    if (admitted === 'duplicate') {
      if (this.mod.shouldNotice('duplicate', m.pid, 10_000)) this.sendError(seat, { code: 'duplicate', message: 'You just said that', for: 'chat:send' });
      return;
    }
    if (admitted === 'busy') return this.sendError(seat, { code: 'rate_limited', message: 'The chat is very busy, try again in a moment', for: 'chat:send' });
    text = filterChat(text, this.mod.chatFilter);
    const msg: ChatMessage = {
      id: randomId(10),
      fromPid: m.pid,
      fromName: this.label(m.pid),
      text,
      scope: m.role === 'storyteller' ? 'storyteller' : 'zone',
      at: Date.now(),
    };
    // Every phase, including waiting and finished: exactly the voice area plus the sender.
    // Cottages are private rooms before/after a match too; there is no lobby-wide bypass.
    // (talk modes) a whisper outdoors narrows that to the members within whisper range; whoever can see
    // the sender but not read the line gets a text-free `chat:hidden` ("…" bubble).
    const route = this.talk.route(m.pid);
    if (route.whisper) msg.whisper = true;
    const audience = new Set(route.audience);
    audience.add(m.pid);
    for (const pid of audience) {
      const s = this.seats.get(pid);
      if (s) this.sendTo(s, 'chat:message', pid === m.pid && cid ? { ...msg, cid } : msg); // cid: the sender's own echo only
    }
    for (const pid of route.hiddenTo) {
      const s = this.seats.get(pid);
      if (s) this.sendTo(s, 'chat:hidden', { pid: m.pid, id: msg.id, at: msg.at });
    }
    this.mod.record(msg, m.accountId, audience); // (v2.3 OPS-6) who received it (report context)
  }

  // (v2.3 OPS-6) moderation glue (moderation/room.ts)
  private modMember(seat: Seat): ModMember {
    const m = seat.member;
    // A Storyteller moderates only once the game runs; in the waiting room that is the host's.
    return { pid: m.pid, accountId: m.accountId, name: this.label(m.pid), isHost: m.isHost, role: m.role === 'storyteller' && this.status !== 'waiting' ? 'storyteller' : 'player' };
  }

  private modContext(seat: Seat, type: string) {
    return {
      lobbyId: this.lobbyId,
      lobbyName: this.settings.name,
      phase: this.directoryPhase(),
      mod: this.mod,
      moderation: this.services.moderation,
      member: (pid: string) => {
        const s = this.seats.get(pid);
        return s ? this.modMember(s) : null;
      },
      members: () => [...this.seats.values()].map((s) => this.modMember(s)),
      sendAck: (pid: string, ack: S2CMessages['report:ack']) => {
        const s = this.seats.get(pid);
        if (s) this.sendTo(s, 'report:ack', ack);
      },
      error: (err: ServerErrorMsg) => this.sendError(seat, { ...err, for: err.for ?? type }),
      markDirty: () => {
        this.lobbyDirty = true;
      },
    };
  }

  // ------------------------------------------------------------------------------------
  // Events, ticks and fan-out

  private createModules() {
    // Factories must not call each other synchronously (host getters resolve lazily).
    const f = this.services.options.moduleFactories ?? {};
    // (v3) the default modules get the lobby's layout (host.layout(), fixed per lobby); injected test
    // factories keep the `(host)` signature and read host.layout() themselves if they need it.
    const layout = this.host.layout();
    this.game = (f.game ?? ((h: RoomHost) => createGameModule(h, { layout })))(this.host);
    this.world = (f.world ?? ((h: RoomHost) => createWorldModule(h, { layout })))(this.host);
    this.voice = (f.voice ?? ((h: RoomHost) => createVoiceModule(h, { layout })))(this.host);
    this.social = createSocialModule(this.host, { layout }); // (v2, social-server) fresh per match: rematch clears pins
  }

  private createHost(): RoomHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const room = this;
    return {
      get lobbyId() {
        return room.lobbyId;
      },
      env: this.services.config.env,
      log: this.log,
      layout: () => room.layout, // (v3)
      now: () => Date.now(),
      script: () => room.settings.script,
      members: () => [...room.seats.values()].map((s) => s.member),
      member: (pid) => room.seats.get(pid)?.member,
      storytellerPid: () => room.storytellerSeat()?.member.pid ?? null,
      send(pid, type, payload) {
        const s = room.seats.get(pid);
        if (s) room.sendTo(s, type, payload);
      },
      emit(event) {
        room.queue.push(event);
      },
      markGameDirty() {
        room.gameDirty = true;
      },
      markGameDirtyFor(pid) {
        room.gameDirtyFor.add(pid);
      },
      markLobbyDirty() {
        room.lobbyDirty = true;
      },
      get game() {
        return room.game;
      },
      get world() {
        return room.world;
      },
      get voice() {
        return room.voice;
      },
    };
  }

  /** Dispatches queued RoomEvents to every module, then lets the room react. */
  private afterHandler() {
    if (this.draining) return;
    this.draining = true;
    try {
      let guard = 0;
      while (this.queue.length) {
        if (++guard > 5000) {
          this.log.error('room event storm; dropping queue', { pending: this.queue.length });
          this.queue.length = 0;
          break;
        }
        const e = this.queue.shift()!;
        for (const [name, mod] of [
          ['game', this.game],
          ['world', this.world],
          ['voice', this.voice],
          ['social', this.social], // (v2, social-server)
          ['talk', this.talk], // (talk modes)
        ] as const) {
          try {
            mod.onEvent(e);
          } catch (err) {
            this.log.error('module onEvent failed', { module: name, event: e.type, err: errMsg(err) });
          }
        }
        this.onRoomEvent(e);
      }
    } finally {
      this.draining = false;
    }
  }

  private onRoomEvent(e: RoomEvent) {
    switch (e.type) {
      case 'phase_changed':
      case 'alive_changed':
        this.lobbyDirty = true;
        this.gameDirty = true;
        return;
      case 'game_finished':
        this.finishGame();
        return;
    }
  }

  private finishGame() {
    if (this.status !== 'in_game') return;
    this.status = 'finished';
    this.lobbyDirty = true;
    this.gameDirty = true;
    this.recordOutcome();
  }

  private recordOutcome() {
    if (this.matchRecorded || !this.matchId) return;
    let outcome: ReturnType<GameModule['outcome']>;
    try {
      outcome = this.game.outcome();
    } catch (e) {
      this.log.error('game.outcome failed', { err: errMsg(e) });
      return;
    }
    if (!outcome) return;
    const players = outcome.players.flatMap((p) => {
      const accountId = this.matchRoster.get(p.pid);
      if (!accountId) return [];
      return [
        {
          accountId,
          seat: p.seat,
          startingCharacter: p.startingCharacter,
          finalCharacter: p.finalCharacter,
          alignment: p.finalAlignment,
          won: p.finalAlignment === outcome.winner,
          alive: p.alive,
          executed: p.executed,
          died: p.died,
          nominations: p.nominationsMade,
          ghostVoteUsed: p.ghostVoteUsed,
        },
      ];
    });
    try {
      const summary = () => this.services.stats.recordMatchFinished({
        matchId: this.matchId!, // (records: inside a closure now)
        lobbyId: this.lobbyId,
        script: this.settings.script,
        startedAt: this.matchStartedAt || outcome.startedAt,
        endedAt: outcome.endedAt,
        winner: outcome.winner,
        reason: outcome.reason,
        storytellerAccountId: this.matchStorytellerAccountId,
        players,
      });
      // (records) the full game record is written in the SAME transaction as the summary.
      const fresh = this.matchMeta
        ? writeFinished(this.services.database, buildRecordSafely(this.matchMeta, this.game, { status: 'finished', endedAt: outcome.endedAt, outcome }, this.log), summary)
        : summary();
      this.matchRecorded = true;
      this.log.info('match recorded', { matchId: this.matchId, fresh, winner: outcome.winner });
    } catch (e) {
      this.log.error('recording match result failed', { err: errMsg(e) });
    }
  }

  /** (records) Who played, as they were at the start (names, accounts, avatar ids). */
  private captureMatchMeta(st: Seat | null, players: Seat[]): MatchMeta {
    const labels = this.labels();
    const person = (x: Seat) => ({ pid: x.member.pid, accountId: x.member.accountId, displayName: x.member.displayName, label: labels.get(x.member.pid) ?? x.member.displayName });
    return {
      matchId: this.matchId!,
      lobbyId: this.lobbyId,
      script: this.settings.script,
      lobbyName: this.settings.name,
      maxPlayers: this.settings.maxPlayers,
      startedAt: this.matchStartedAt,
      storyteller: st ? person(st) : null, // (auto-st) automatic games have no Storyteller
      players: players.map((x) => ({ ...person(x), seat: x.member.seat!, avatarId: x.member.cosmetics.preset ?? null })),
    };
  }

  /** (records) A game that never finished is still recorded ('abandoned'); a finished one gets a last write attempt. */
  private recordOnDispose() {
    if (!this.matchId || this.matchRecorded || !this.matchMeta) return;
    if (this.status === 'finished') return this.recordOutcome();
    if (this.status !== 'in_game') return;
    try {
      const record = buildRecordSafely(this.matchMeta, this.game, { status: 'abandoned', endedAt: Date.now(), abandonReason: this.abandonReason }, this.log);
      writeAbandoned(this.services.database, record);
      this.matchRecorded = true;
      this.log.info('match record saved', { matchId: this.matchId, status: 'abandoned', reason: this.abandonReason });
    } catch (e) {
      this.log.error('saving the abandoned game record failed', { err: errMsg(e) });
    }
  }

  private tick(dtMs: number) {
    const now = Date.now();
    for (const [name, fn] of [
      ['world', () => this.world.tick(dtMs)],
      ['game', () => this.game.tick(now)],
      ['voice', () => this.voice.tick(now)],
      ['talk', () => this.talk.tick(now)], // (talk modes)
    ] as const) {
      try {
        fn();
      } catch (e) {
        this.log.error('module tick failed', { module: name, err: errMsg(e) });
      }
    }
    this.afterHandler();
    // Fallback in case the game module finished without emitting game_finished.
    if (this.status === 'in_game' && this.matchId && !this.matchRecorded) {
      let done = false;
      try {
        done = this.game.outcome() !== null;
      } catch {
        done = false;
      }
      if (done) this.finishGame();
    }
    // (records) a failed end-of-game write (summary + record, one transaction) is retried.
    if (this.status === 'finished' && this.matchId && !this.matchRecorded && now >= this.recordRetryAt) {
      this.recordRetryAt = now + 5000;
      this.recordOutcome();
    }

    this.snapshotTick = (this.snapshotTick + 1) % TICKS_PER_SNAPSHOT;
    if (this.snapshotTick === 0) this.sendSnapshots();
    this.flushViews();

    this.idleCheckAcc += dtMs;
    if (this.idleCheckAcc >= 1000) {
      this.idleCheckAcc = 0;
      this.checkIdle(now);
      this.checkFeeds(now);
    }
  }

  /** pid -> since when its seat's client looks unable to receive (for checkFeeds). */
  private feedStuckSince = new Map<string, number>();

  /**
   * Watchdog (B1: a player who refreshed mid-vote stopped receiving anything while still shown as
   * connected). A seat marked connected whose client is still JOINING, or whose socket is not OPEN,
   * gets nothing: every send is queued or lost. After FEED_STUCK_MS we log it (with the state, to
   * find the root cause) and close that client so the browser reconnects instead of hanging.
   */
  private feedKicks = new Map<string, number[]>();

  private checkFeeds(now: number) {
    for (const pid of this.feedStuckSince.keys()) if (!this.seats.has(pid)) this.feedStuckSince.delete(pid);
    for (const pid of this.feedKicks.keys()) if (!this.seats.has(pid)) this.feedKicks.delete(pid);
    for (const s of this.seats.values()) {
      const c = s.client;
      const pid = s.member.pid;
      if (!s.member.connected || !c) {
        this.feedStuckSince.delete(pid);
        continue;
      }
      const ws = (c as unknown as { ref?: { readyState?: number } }).ref;
      const socketDown = ws?.readyState !== undefined && ws.readyState !== 1;
      const joining = c.state === ClientState.JOINING;
      const stuck = socketDown || joining;
      if (!stuck) {
        this.feedStuckSince.delete(pid);
        continue;
      }
      const since = this.feedStuckSince.get(pid) ?? now;
      this.feedStuckSince.set(pid, since);
      if (now - since < (socketDown ? FEED_STUCK_MS : FEED_JOINING_MS)) continue;
      this.feedStuckSince.delete(pid);
      const recent = (this.feedKicks.get(pid) ?? []).filter((t) => now - t < FEED_KICK_WINDOW_MS);
      const mayKick = recent.length < FEED_KICK_LIMIT;
      this.log.warn('connected seat cannot receive: closing it so the client reconnects', {
        lobbyId: this.lobbyId,
        pid,
        clientState: c.state,
        readyState: ws?.readyState ?? null,
        reconnectionPending: !!s.reconnection,
        action: socketDown && ws!.readyState! >= 2 ? 'mark_disconnected' : mayKick ? 'close' : 'log_only (kick limit)',
      });
      if (ws?.readyState !== undefined && ws.readyState >= 2) {
        // The socket is already closing/closed but we never got onLeave: show the truth (a fresh
        // ticket or token restores the seat as usual).
        s.member.connected = false;
        this.host.emit({ type: 'member_connection', pid, connected: false });
        this.lobbyDirty = true;
        this.gameDirty = true;
        this.afterHandler();
        continue;
      }
      if (!mayKick) continue; // a slow device: keep it rather than looping it through reconnects
      this.feedKicks.set(pid, [...recent, now]);
      try {
        c.leave(1001); // not "consented": the seat is kept and the client reconnects by token
      } catch {
        // already gone
      }
    }
  }

  private sendSnapshots() {
    // (v3 perf) one fan-out: viewers share the viewer-independent work; visibility is still per viewer.
    const snapshotFor = this.world.snapshotFanout?.() ?? ((pid: string) => this.world.snapshotFor(pid));
    for (const s of this.connectedSeats()) {
      try {
        const snap = snapshotFor(s.member.pid);
        // (v2, social-server) pins of the viewer's location; omitted only when there are none
        // (every snapshot is complete, never a delta: absent = no pins).
        const pins = this.social.pinsFor(s.member.pid);
        if (pins.length) snap.pins = pins;
        if (!s.snap2 || !s.client) {
          this.sendTo(s, 'world:snapshot', snap);
          continue;
        }
        // (v2.2, WP4) The per-viewer snapshot above (visibility + pins decided first) is the ONLY
        // input of this viewer's encoder; its delta state belongs to this exact connection.
        if (s.snapEnc?.client !== s.client) s.snapEnc = { client: s.client, enc: new SnapshotEncoder() };
        const frame = s.snapEnc.enc.encode(snap);
        if (frame) this.sendTo(s, 'world:snap2', frame);
      } catch (e) {
        // One viewer's failure must never starve everyone after it in the loop.
        this.log.error('snapshotFor failed', { pid: s.member.pid, err: errMsg(e) });
      }
    }
  }

  /** End-of-tick fan-out of dirty per-client views. Nothing here is ever broadcast. */
  private flushViews() {
    if (this.lobbyDirty) {
      this.lobbyDirty = false;
      const summary = this.summary();
      this.services.directory.update(summary);
      const blockers = this.startBlockers();
      const storyPlayers = this.storyPlayers();
      const labels = this.labels();
      const members = [...this.seats.values()].sort((a, b) => a.joinedAt - b.joinedAt).map((s) => {
        let v = memberView(s.member, s.ready, labels.get(s.member.pid));
        if (s.voice && s.member.connected) v = { ...v, voice: { ...s.voice } }; // (mic / speaker toggles)
        return this.mod.isMuted(s.member.accountId) ? { ...v, muted: true } : v; // (v2.3 OPS-6) public moderation act
      });
      const removed = this.mod.removedView(); // (v2.3 OPS-6) host / Storyteller only
      for (const s of this.connectedSeats()) {
        const view: LobbyRoomView = {
          lobby: summary,
          members,
          youPid: s.member.pid,
          canStart: s.member.isHost && blockers.length === 0,
          startBlockers: blockers,
          youAdmin: this.canModerate(s.member),
          world: this.settings.world, // (v3)
        };
        if (storyPlayers != null) view.storyPlayers = storyPlayers;
        // (v2.2) private extras: the seated Storyteller's pre-game settings; the auto host's storyline pick.
        if (s.member.role === 'storyteller' && !this.isAuto() && isAutoCapable(this.game) && this.game.prepareView) view.stPrepare = this.game.prepareView();
        if (this.isAuto() && s.member.isHost) view.autoStorylineChoice = this.settings.autoStoryline;
        if (removed.length && this.canModerate(s.member)) view.removed = removed; // (v2.3 OPS-6)
        // Requests for the Storyteller seat: the list to the Storyteller, "pending" to each asker.
        if (this.stRequests.size && s.member.role === 'storyteller') view.stRequests = [...this.stRequests];
        if (this.stRequests.has(s.member.pid)) view.youRequestedSt = true;
        this.sendTo(s, 'lobby:view', view);
      }
    }
    if (this.gameDirty || this.forceGameView.size || this.gameDirtyFor.size) {
      const all = this.gameDirty;
      this.gameDirty = false;
      for (const s of this.connectedSeats()) {
        const pid = s.member.pid;
        if (!all && !this.forceGameView.has(pid) && !this.gameDirtyFor.has(pid)) continue;
        let view: ReturnType<GameModule['viewFor']>;
        try {
          view = this.game.viewFor(pid);
        } catch (e) {
          this.log.error('viewFor failed', { err: errMsg(e) });
          continue;
        }
        if (!view) continue;
        const json = JSON.stringify(view);
        if (!this.forceGameView.has(pid) && this.lastGameView.get(pid) === json) continue;
        this.lastGameView.set(pid, json);
        this.sendTo(s, 'game:view', view);
      }
      this.forceGameView.clear();
      this.gameDirtyFor.clear();
    }
  }

  private checkIdle(now: number) {
    if (this.disposing) return;
    if (this.connectedSeats().length > 0) {
      this.idleSince = null;
      return;
    }
    this.idleSince ??= now;
    // SR-2: an empty lobby that is not mid-game (never joined, or everyone left) frees its slot
    // after 2 minutes; a running game keeps its seats for the full idle timeout.
    const limitSec = this.status === 'in_game' ? this.services.config.lobbyIdleTimeoutSec : Math.min(EMPTY_LOBBY_TIMEOUT_SEC, this.services.config.lobbyIdleTimeoutSec);
    if (now - this.idleSince >= limitSec * 1000) {
      this.disposing = true;
      this.log.info('idle timeout: disposing lobby');
      this.abandonReason = 'idle_timeout'; // (records)
      void this.disconnect(CLOSE_CODES.lobbyClosed);
    }
  }

  // ------------------------------------------------------------------------------------
  // Helpers

  private sendTo<T extends S2CType>(seat: Seat, type: T, payload: S2CMessages[T]) {
    if (!seat.member.connected || !seat.client) return;
    try {
      seat.client.send(type, payload);
    } catch (e) {
      this.log.warn('send failed', { type, err: errMsg(e) });
    }
  }

  private sendError(seat: Seat, err: ServerErrorMsg) {
    if (this.errorLimiter.take(seat.member.pid)) this.sendTo(seat, 'error', err);
  }

  /** (v2.3 security, SEC-7) Answer a protocol violation; a connection over its budget is closed (terminal). */
  private violation(seat: Seat, type: string, kind: ViolationKind, err: ServerErrorMsg) {
    this.sendError(seat, err);
    const c = seat.client;
    if (!c || !this.violations.record(c, type, kind) || c.state === ClientState.LEAVING) return;
    this.log.warn('connection closed: too many protocol violations', { pid: seat.member.pid, kind, type: type.slice(0, 40) });
    try {
      c.leave(CLOSE_CODES.abuse, 'Too many invalid messages');
    } catch {
      // already closed
    }
  }

  private labels(): Map<string, string> {
    return displayLabels([...this.seats.values()].map((s) => ({ pid: s.member.pid, displayName: s.member.displayName, joinedAt: s.joinedAt })));
  }

  private label(pid: string): string {
    return this.labels().get(pid) ?? this.seats.get(pid)?.member.displayName ?? '';
  }

  /** The other PLAYER holding this character (the Storyteller's pick blocks nobody). */
  private characterHolder(id: string, except: Seat): Seat | undefined {
    for (const s of this.seats.values()) if (s !== except && s.member.role === 'player' && s.member.cosmetics.preset === id) return s;
    return undefined;
  }

  /**
   * v2 roster rule: give this member a valid, (for players) unique character for this lobby. Keeps a
   * valid free pick; otherwise assigns the first free playable character (deterministic per lobby +
   * pid). Lobby-only: the account's saved choice is left alone.
   */
  private ensureCharacter(seat: Seat) {
    const m = seat.member;
    const preset = m.cosmetics.preset;
    if (isAllowedPreset(preset) && (m.role === 'storyteller' || !this.characterHolder(preset, seat))) return;
    const taken = new Set<string>();
    for (const s of this.seats.values()) if (s !== seat && s.member.role === 'player' && s.member.cosmetics.preset) taken.add(s.member.cosmetics.preset);
    const id = firstFreeCharacter(taken, `${this.lobbyId}:${m.pid}`);
    if (!id) return;
    m.cosmetics = { ...m.cosmetics, preset: id };
    this.lobbyDirty = true;
  }

  private storytellerSeat(): Seat | null {
    for (const s of this.seats.values()) if (s.member.role === 'storyteller') return s;
    return null;
  }

  private playerSeats(): Seat[] {
    return [...this.seats.values()].filter((s) => s.member.role === 'player');
  }

  private connectedSeats(): Seat[] {
    return [...this.seats.values()].filter((s) => s.member.connected && s.client);
  }

  /** (v2.3 OPS-6) Removed from this lobby: the account itself, or anyone joining from its network. */
  private isBanned(accountId: string): boolean {
    return this.mod.isRemoved(accountId, this.services.moderation.lastIpKey(accountId));
  }

  /** (auto-st) storytellerMode 'auto': no Storyteller seat, the server runs the game. */
  private isAuto(): boolean {
    return this.settings.storytellerMode === 'auto';
  }

  /**
   * Remove / mute / unban: the host (lobby creator) always; the seated Storyteller once the game
   * runs (the waiting room is the host's). Lobby settings and Start stay with the host.
   */
  private canModerate(m: { isHost: boolean; role: string }): boolean {
    return m.isHost || (m.role === 'storyteller' && this.status !== 'waiting');
  }

  /** Move the Storyteller seat to `to`; the old Storyteller (if any) takes their player seat. */
  private swapStoryteller(from: Seat | null | undefined, to: Seat) {
    if (from) this.setRole(from, 'player'); // swap: player count unchanged
    this.setRole(to, 'storyteller');
    // After the swap (the new ST's pick no longer blocks): the ex-Storyteller keeps their
    // character unless a player already has it.
    if (from) this.ensureCharacter(from);
  }

  private startBlockers(): string[] {
    const st = this.storytellerSeat();
    return startBlockers({
      waiting: this.status === 'waiting',
      maxPlayers: this.settings.maxPlayers,
      // (auto-st) automatic games need no Storyteller (the host starts with 5+ ready players).
      storyteller: this.isAuto() ? { connected: true } : st ? { connected: st.member.connected } : null,
      players: this.playerSeats().map((s) => ({ connected: s.member.connected, ready: s.ready })),
      autoCustomScript: this.isAuto() && this.settings.script === 'custom',
      storyPlayers: this.storyPlayers(),
    });
  }

  /** (online grimoire) StartCheckInput.storyPlayers: the count the prepared story fixes. */
  private storyPlayers(): number | null | undefined {
    if (this.isAuto() || !isAutoCapable(this.game) || !this.game.prepareView) return undefined;
    const p = this.game.prepareView();
    // A story of another script no longer counts: the Storyteller picks again after a script change.
    if (p.story && p.story.script === this.settings.script) return p.story.characters.length;
    if (p.story) return null;
    return p.deal === 'manual' && this.services.config.requireStory ? null : undefined;
  }

  private directoryPhase(): DirectoryPhase {
    if (this.status === 'waiting') return 'waiting';
    try {
      const p = this.game.directoryPhase();
      if (this.status === 'finished') return 'finished';
      return p === 'waiting' ? 'starting' : p;
    } catch {
      return this.status === 'finished' ? 'finished' : 'starting';
    }
  }

  summary(): LobbySummary {
    const st = this.storytellerSeat();
    const players = this.playerSeats().length;
    const host = [...this.seats.values()].find((s) => s.member.isHost);
    return {
      id: this.lobbyId,
      name: this.settings.name,
      description: this.settings.description,
      script: this.settings.script,
      maxPlayers: this.settings.maxPlayers,
      playerCount: players,
      storytellerName: st ? this.label(st.member.pid) : null,
      storytellerSeatOpen: !st && !this.isAuto(),
      phase: this.directoryPhase(),
      joinable: this.status === 'waiting' && players < this.settings.maxPlayers,
      hostName: host ? this.label(host.member.pid) : this.creatorName,
      createdAt: this.createdAt,
      updatedAt: Date.now(),
      storytellerMode: this.settings.storytellerMode, // (auto-st)
      chatFilter: this.mod.chatFilter, // (v2.3 OPS-6)
      world: this.settings.world, // (v3)
      ...(this.isAuto() ? { autoTimings: { ...this.settings.autoTimings } } : {}),
      // (v2.2) the storyline is secret unless the host announces it (it reveals the characters in play)
      ...(this.isAuto() ? { autoStoryline: this.settings.autoStoryline === null ? 'random' : this.settings.autoStorylinePublic ? this.settings.autoStoryline : 'secret' } : {}),
    };
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

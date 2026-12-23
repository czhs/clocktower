// OWNED BY voice. Compact voice panel (mic / speaker toggles, 2026-12-22): two switches, Mic (V) and Speaker
// (B), with call-app style on / off icons; who hears you; per-participant volume + speaking indicators; the
// Storyteller's announcement; the debug overlay (opened from Settings). Devices, the mic key and busy-room mute
// live in Settings → Audio & voice.
// Statically imported by main.tsx: keep it (and ../../voice/VoiceClient) free of livekit-client —
// the LiveKit part (voice/VoiceEngine) is import()ed on the first Mic or Speaker press.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AccountView } from '@ct/protocol';
import type { RoomConnection } from '../../net/room';
import { useStore } from '../../net/store';
import { browserKind, keyLabel, micOn, SPEAKER_KEY, speakerOn, voiceDebugOpen, VoiceClient, type BrowserKind, type VoiceClientState, type VoiceParticipantView } from '../../voice/VoiceClient';
import { crowdLayout, noteActivity, roomCountLabel, type Activity } from '../../voice/speaking';
import { isPttMouseButton, mouseCode } from '../../voice/ptt';
import { shortcutAllowed } from '../hud/logic';
import { VoiceIcon } from './VoiceIcons';
import { announceBar, shouldClearAnnounce } from '../../voice/announce';
import { registerVoiceClient } from '../../voice/active';
import { talkStore } from '../../talk';
import { openSettings } from '../common/Settings';
import './voice.css';


function zoneLabel(s: VoiceClientState, night: boolean, whisper = false): { title: string; hint: string } {
  if (!s.zone) return { title: 'No voice area', hint: 'Walk into town to talk.' };
  if (whisper && (s.zone === 'square' || s.zone === 'street')) return { title: 'Whispering', hint: 'Whispering — only people right next to you hear you; others see you talk.' };
  if (s.zone === 'square') return { title: 'Town square', hint: 'Square — everyone here hears you.' };
  if (s.zone === 'street') return { title: 'Streets', hint: 'Street — only people near you hear you.' };
  if (s.zone.startsWith('bld:house-') && night) return { title: 'Your home', hint: 'Home at night — private. Only the Storyteller can visit.' };
  if (s.zone.startsWith('bld:house-')) return { title: 'A cottage', hint: 'Inside — private: only people in this room hear you.' };
  return { title: 'Indoors', hint: 'Inside — private: only people in this room hear you.' };
}

/** One short line: who hears me right now. */
function heardByLine(s: VoiceClientState, names: Map<string, string>, whisper = false): string {
  if (s.link !== 'connected') return '';
  const n = s.heardBy.map((p) => names.get(p) ?? 'someone');
  if (n.length === 0) return whisper ? 'Nobody is close enough to hear your whisper.' : s.mode === 'proximity' ? 'Nobody is close enough to hear you.' : 'Nobody else is here.';
  const shown = n.slice(0, 3).join(', ');
  return `Heard by: ${shown}${n.length > 3 ? ` (+${n.length - 3})` : ''}`;
}

const RECOVERY: Record<BrowserKind, string> = {
  chrome: 'Click the microphone (or lock) icon at the left of the address bar, set Microphone to Allow, then press Retry.',
  edge: 'Click the lock icon at the left of the address bar, set Microphone to Allow, then press Retry.',
  firefox: 'Click the crossed-out microphone icon in the address bar, remove the block, then press Retry.',
  safari: 'In the Safari menu choose Settings for This Website…, set Microphone to Allow, then press Retry.',
  other: "Allow the microphone for this site in your browser's site settings, then press Retry.",
};

function linkDot(s: VoiceClientState): string {
  if (!s.enabled) return 'off';
  if (s.availability === 'not_configured' || s.availability === 'quota_exhausted' || s.availability === 'disabled' || s.availability === 'busy') return 'bad';
  if (s.link === 'connected') return s.transmitting ? 'live' : 'ok';
  if (s.link === 'connecting' || s.link === 'reconnecting') return 'wait';
  if (s.link === 'error') return 'bad';
  return 'off';
}

export function VoicePanel({ conn }: { conn: RoomConnection; account: AccountView }) {
  const client = useMemo(() => new VoiceClient(conn), [conn]);
  useEffect(() => () => void client.dispose(), [client]);
  useEffect(() => registerVoiceClient(client), [client]); // (v2.3) ⚙ Settings → Audio & voice edits the same client
  // DEV only (stripped from builds): lets the town sandbox / visual checks fake voice state.
  if (import.meta.env.DEV) (window as unknown as { __voiceClient?: VoiceClient }).__voiceClient = client;
  const s = useStore(client.state);
  const lobby = useStore(conn.lobbyView);
  const game = useStore(conn.gameView);
  const night = game?.phase === 'first_night' || game?.phase === 'night' || game?.phase === 'dawn';
  // Collapsed by default on narrow / touch screens so the panel never covers vote cards or the endgame.
  const [open, setOpen] = useState(() => !compactScreen());
  const debug = useStore(voiceDebugOpen);
  const [announcing, setAnnouncing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  /** Recent voice activity per pid (panel ordering); updated when the participant list changes. */
  const activity = useRef(new Map<string, Activity>()).current;
  /** Volume to restore when un-muting someone locally. */
  const lastVol = useRef(new Map<string, number>()).current;

  const names = useMemo(() => new Map((lobby?.members ?? []).map((m) => [m.pid, m.displayName])), [lobby]);
  const me = lobby?.members.find((m) => m.pid === lobby.youPid);
  const isStoryteller = me?.role === 'storyteller';
  const stPid = lobby?.members.find((m) => m.role === 'storyteller')?.pid ?? null;
  const browser = useMemo(() => browserKind(), []);

  // (mic / speaker toggles) the mic key (default V, rebindable in Settings; a middle / side mouse button too)
  // switches the mic, B the speaker. Not while typing, under a dialog, or with a modifier.
  useEffect(() => {
    const modal = () => !!document.querySelector('[aria-modal="true"]');
    const onKey = (e: KeyboardEvent) => {
      if (!shortcutAllowed(e, document.activeElement, { modalOpen: modal(), pttCode: null })) return;
      if (e.code === client.state.get().pttKey) client.toggleMic();
      else if (e.code === SPEAKER_KEY) client.toggleSpeaker();
      else return;
      e.preventDefault();
    };
    const onMouse = (e: MouseEvent) => {
      if (!isPttMouseButton(e.button) || mouseCode(e.button) !== client.state.get().pttKey || modal()) return;
      e.preventDefault();
      client.toggleMic();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onMouse);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onMouse);
    };
  }, [client]);

  // Storyteller announcement: one request, no keep-alive (v2.3). The server ends it by itself (90 s
  // without talking, a few minutes at most, nightfall, a home visit); we then drop our request, and
  // switching it off tells the server the ST saw it end (it refuses a restart until then).
  useEffect(() => {
    if (!announcing || !isStoryteller) return;
    conn.send('voice:announce', { active: true });
    return () => {
      conn.send('voice:announce', { active: false });
    };
  }, [announcing, isStoryteller, conn]);
  const announceLive = isStoryteller && !!s.announce.room && s.announce.canPublish;
  const announceSeen = useRef({ wasLive: false, at: 0 });
  useEffect(() => {
    if (!announcing) {
      announceSeen.current = { wasLive: false, at: 0 };
      return;
    }
    if (!announceSeen.current.at) announceSeen.current.at = Date.now();
    const check = () => {
      const r = announceSeen.current;
      if (shouldClearAnnounce({ requested: true, wasLive: r.wasLive, live: announceLive, requestedAt: r.at, now: Date.now() })) setAnnouncing(false);
      else if (announceLive) r.wasLive = true;
    };
    check();
    const t = setInterval(check, 1000);
    return () => clearInterval(t);
  }, [announcing, announceLive]);
  const bar = announceBar({ isStoryteller, requested: announcing, room: s.announce.room, canPublish: s.announce.canPublish });
  const announceWarning =
    bar === 'off' ? null : (
      <div class={`ctv-announce-bar ctv-announce-${bar}`} role="alert">
        <span class="ctv-announce-dot" aria-hidden="true">●</span>
        <span>{bar === 'live' ? 'You are announcing to the whole town' : 'Starting the announcement…'}</span>
        <button
          class="ctv-announce-stop"
          onClick={() => {
            if (announcing) setAnnouncing(false);
            else conn.send('voice:announce', { active: false }); // live without a local request (re-mounted panel)
          }}
        >
          Stop
        </button>
      </div>
    );
  useEffect(() => {
    if (!isStoryteller) setAnnouncing(false);
  }, [isStoryteller]);

  // Voice not configured on this server: just a tiny "Voice off" pill unless opened on purpose.
  useEffect(() => {
    if (s.availability === 'not_configured') setOpen(false);
  }, [s.availability]);

  const talk = useStore(talkStore);
  const whispering = talk.whisper && talk.active;
  const z = zoneLabel(s, night, whispering);
  // (v2.3) 'disabled' = host kill switch, 'busy' = capacity cap (both reconnect by themselves), 'idle' = voice was switched off.
  const unavailable = ['not_configured', 'quota_exhausted', 'provider_error', 'disabled', 'busy', 'idle'].includes(s.availability);
  const announceHeard = s.participants.some((p) => p.announce && p.speaking);
  const mic = micOn(s);
  const speaker = speakerOn(s);
  const micKey = keyLabel(s.pttKey);
  const blocked = s.availability === 'not_configured';
  const micState = !s.enabled ? 'Off' : s.mic === 'requesting' ? 'Asking…' : s.mic !== 'ready' ? 'Blocked' : mic ? 'On' : 'Off';
  /** The two switches, as in a call app: icon + state + key. */
  const switches = (
    <div class="ctv-switches" role="group" aria-label="Voice switches">
      <button
        class={`ctv-switch ${mic ? 'on' : 'off'}${s.transmitting && s.localSpeaking ? ' speaking' : ''}`}
        onClick={() => client.toggleMic()}
        disabled={blocked || s.loading}
        aria-pressed={mic}
        aria-label={mic ? `Turn your mic off (${micKey})` : `Turn your mic on (${micKey})`}
        title={!s.enabled ? `Turn your mic on (${micKey}); your speaker stays off. Your browser will ask for the microphone.` : mic ? `Your mic is on: people near you hear you (${micKey} turns it off)` : `Your mic is off (${micKey} turns it on)`}
      >
        <VoiceIcon kind="mic" on={mic} />
        <span class="ctv-switch-label">
          <b>Mic</b>
          <small>
            {micState} <kbd>{micKey}</kbd>
          </small>
        </span>
      </button>
      <button
        class={`ctv-switch ${speaker ? 'on' : 'off'}`}
        onClick={() => client.toggleSpeaker()}
        disabled={blocked || s.loading}
        aria-pressed={speaker}
        aria-label={speaker ? 'Turn your speaker off (B)' : 'Turn your speaker on (B)'}
        title={!s.enabled ? 'Turn your speaker on to hear people near you (B); your mic stays off' : speaker ? 'You hear people near you (B turns it off)' : 'You hear nobody (B turns your speaker on)'}
      >
        <VoiceIcon kind="speaker" on={speaker} />
        <span class="ctv-switch-label">
          <b>Speaker</b>
          <small>
            {s.loading ? 'Loading…' : speaker ? 'On' : 'Off'} <kbd>B</kbd>
          </small>
        </span>
      </button>
    </div>
  );
  const inHouse = !!s.zone?.startsWith('bld:house-') && s.link === 'connected';
  // Night/house visit: an unmistakable "private with the Storyteller" banner.
  const privateWith = !inHouse
    ? null
    : isStoryteller
      ? s.participants.filter((p) => !p.announce).map((p) => names.get(p.pid) ?? 'a player')
      : stPid && s.participants.some((p) => p.pid === stPid && !p.announce)
        ? ['the Storyteller']
        : null;
  const privateLine = privateWith && privateWith.length ? `Private conversation with ${privateWith.join(', ')}` : null;
  const heard = heardByLine(s, names, whispering);
  // Big rooms: talkers on top, recent speakers next, the rest as compact chips. Recomputed only when
  // the participant list object changes (the engine patches it change-only).
  const crowd = useMemo(() => {
    noteActivity(activity, s.participants, performance.now());
    return crowdLayout(s.participants, activity);
  }, [s.participants, activity]);
  const roomCount = s.participants.filter((p) => !p.announce).length + 1;
  const talkers = crowd.talking.map((p) => names.get(p.pid) ?? 'Someone');
  const toggleLocalMute = (p: VoiceParticipantView) => {
    if (p.volume > 0) {
      lastVol.set(p.pid, p.volume);
      client.setVolume(p.pid, 0);
    } else client.setVolume(p.pid, lastVol.get(p.pid) || 1);
  };
  const row = (p: VoiceParticipantView) => {
    const name = names.get(p.pid) ?? 'Someone';
    return (
      <li key={p.pid} class={`${p.speaking ? 'speaking' : ''} ${p.gain < 0.02 && s.mode === 'proximity' ? 'faint' : ''} ${p.volume === 0 ? 'silenced' : ''}`}>
        <span class="ctv-ring" />
        <span class="ctv-name" title={name}>
          {name}
          {p.announce && <span class="ctv-tag">herald</span>}
          {p.micMuted && !p.announce && <span class="ctv-tag">muted</span>}
        </span>
        <button class={`ctv-icon ctv-pmute ${p.volume === 0 ? 'on' : ''}`} onClick={() => toggleLocalMute(p)} aria-pressed={p.volume === 0} title={p.volume === 0 ? `Hear ${name} again` : `Silence ${name} (only for you)`} aria-label={p.volume === 0 ? `Restore ${name} for me` : `Silence ${name} for me`}>
          {p.volume === 0 ? '🔇' : '🔈'}
        </button>
        <input
          type="range"
          min={0}
          max={150}
          step={5}
          value={Math.round(p.volume * 100)}
          aria-label={`Volume for ${name}`}
          onInput={(e) => client.setVolume(p.pid, Number((e.currentTarget as HTMLInputElement).value) / 100)}
        />
      </li>
    );
  };
  const notice = s.notice && (
    <div class={`ctv-notice ctv-notice-${s.notice.kind}`} role="status" aria-live="polite">
      <span>{s.notice.text}</span>
      <button class="ctv-icon" onClick={() => client.dismissNotice()} title="Dismiss" aria-label="Dismiss">
        ×
      </button>
    </div>
  );

  if (!open) {
    return (
      <div class="ctv ctv-collapsed">
        {announceWarning}
        {notice}
        {privateLine && <div class="ctv-private ctv-private-small">🕯 {privateLine}</div>}
        <button class="ctv-pill" onClick={() => setOpen(true)} title={s.availability === 'not_configured' ? 'Voice is not set up on this server; text chat works.' : heard || 'Open voice panel'}>
          {s.availability === 'not_configured' ? (
            '🔇 Voice off'
          ) : (
            <>
              <span class={`ctv-dot ctv-dot-${linkDot(s)}`} /> Voice
            </>
          )}
          {s.availability !== 'not_configured' && (
            <span class="ctv-pill-icons" aria-label={`${mic ? 'Mic on' : 'Mic off'}, ${speaker ? 'speaker on' : 'speaker off'}`}>
              <VoiceIcon kind="mic" on={mic} scale={1} />
              <VoiceIcon kind="speaker" on={speaker} scale={1} />
            </span>
          )}
          {talkers.length > 0 && (
            <span class="ctv-pill-talk" aria-label={`Talking: ${talkers.join(', ')}`}>
              <span class="ctv-wave" aria-hidden="true" /> {talkers[0]}
              {talkers.length > 1 ? ` +${talkers.length - 1}` : ''}
            </span>
          )}
        </button>
      </div>
    );
  }

  return (
    <div class="ctv" role="region" aria-label="Voice">
      <div class="ctv-head">
        <span class={`ctv-dot ctv-dot-${linkDot(s)}`} />
        <span class="ctv-title">Voice</span>
        {s.enabled && s.zone && (
          <span class={`ctv-zone ctv-zone-${s.mode ?? 'none'}`} title={z.hint}>
            {z.title}
          </span>
        )}
        <span class="ctv-spacer" />
        <button class="ctv-icon" onClick={() => openSettings('audio')} title="Microphone and speaker devices, the mic key, busy-room mute, sound volumes">
          Settings
        </button>
        <button class="ctv-icon" onClick={() => setOpen(false)} title="Hide the voice panel">
          Hide
        </button>
      </div>

      {announceWarning}
      {notice}
      {privateLine && <div class="ctv-private">🕯 {privateLine}</div>}
      {unavailable && <p class="ctv-note ctv-warn">{s.availabilityMessage ?? 'Voice is unavailable. Text chat continues.'}</p>}

      {!s.enabled ? (
        <div class="ctv-body">
          {switches}
          <p class="ctv-note">
            Talk to whoever is near you in town: <b>Mic</b> ({micKey}) to talk, <b>Speaker</b> (B) to just listen. Your browser
            asks for the microphone once.
          </p>
        </div>
      ) : (
        <div class="ctv-body">
          {switches}
          {heard && mic && <p class={`ctv-note ctv-heard ${s.heardBy.length ? '' : 'ctv-heard-none'}`}>{heard}</p>}
          {s.announce.room && !s.announce.canPublish && (
            <p class={`ctv-note ctv-announce ${announceHeard ? 'speaking' : ''}`}>The Storyteller is addressing the town.</p>
          )}
          {s.playbackBlocked && (
            <button class="ctv-wide ctv-attention" onClick={() => void client.allowAudio()}>
              Your browser paused voice audio — click here (or anywhere) to hear others
            </button>
          )}
          {s.micError && (
            <div class="ctv-note ctv-warn">
              {s.micError}
              {s.micFailure === 'denied' && <span class="ctv-steps"> {RECOVERY[browser]}</span>}{' '}
              {s.micFailure !== 'notfound' && s.micFailure !== 'insecure' && (
                <button class="ctv-small" onClick={() => void client.retryMic()}>
                  Retry mic
                </button>
              )}
            </div>
          )}
          {s.link === 'error' && (
            <div class="ctv-note ctv-warn">
              {s.lastError ?? 'Voice disconnected.'}{' '}
              <button class="ctv-small" onClick={() => client.reconnect()}>
                Reconnect
              </button>
            </div>
          )}
          {s.link === 'reconnecting' && <p class="ctv-note">{s.lastError ?? 'Reconnecting voice… (no need to reload)'}</p>}

          {isStoryteller && (
            <button
              class={`ctv-wide ${announcing || announceLive ? 'on' : ''}`}
              onClick={() => {
                if (announcing) setAnnouncing(false);
                else if (announceLive) conn.send('voice:announce', { active: false });
                else setAnnouncing(true);
              }}
              disabled={unavailable || (night && !announcing && !announceLive)}
              title={night ? 'Announcements are not available at night (they would follow you into home visits).' : 'Everyone hears you until you stop (ends by itself after 90 s of silence or a few minutes).'}
            >
              {announcing || announceLive ? 'End announcement' : 'Announce to the whole town'}
            </button>
          )}

          {s.link === 'connected' && s.zone && (
            <div class="ctv-count" aria-live="polite">
              {roomCountLabel(roomCount, s.zone)}
              {talkers.length > 0 && <span class="ctv-count-talk"> · {talkers.length} talking</span>}
            </div>
          )}
          <ul class="ctv-people" aria-label="People in voice">
            {crowd.talking.map(row)}
            {crowd.rows.map(row)}
            {showAll && crowd.overflow.map(row)}
          </ul>
          {crowd.overflow.length > 0 && !showAll && (
            <div class="ctv-chips">
              {crowd.overflow.map((p) => (
                <span key={p.pid} class={`ctv-chip ${p.gain < 0.02 && s.mode === 'proximity' ? 'faint' : ''} ${p.volume === 0 ? 'silenced' : ''}`} title={names.get(p.pid) ?? 'Someone'}>
                  {names.get(p.pid) ?? 'Someone'}
                </span>
              ))}
            </div>
          )}
          {crowd.overflow.length > 0 && (
            <button class="ctv-small ctv-more" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
              {showAll ? 'Show fewer' : `+${crowd.overflow.length} more — volume & mute`}
            </button>
          )}
        </div>
      )}
      {debug && <VoiceDebug client={client} names={names} />}
      {debug && (
        <button class="ctv-small ctv-more ctv-debug-close" onClick={() => voiceDebugOpen.set(false)}>
          Hide connection details
        </button>
      )}
    </div>
  );
}

function VoiceDebug({ client, names }: { client: VoiceClient; names: Map<string, string> }) {
  const [info, setInfo] = useState(() => client.debugInfo());
  const ref = useRef(client);
  ref.current = client;
  useEffect(() => {
    const t = setInterval(() => setInfo(ref.current.debugInfo()), 250);
    return () => clearInterval(t);
  }, []);
  return (
    <div class="ctv-debug" aria-label="Voice debug">
      <div>zone: {info.zone ?? '—'} · mode: {info.mode ?? '—'}</div>
      <div>room: {info.room ?? '—'}</div>
      <div>
        link: {info.link} ({info.zoneRoomState}) · token {info.tokenExpiresIn ?? '—'}s
      </div>
      <div>
        announce: {info.announceRoom ?? '—'} ({info.announceState})
      </div>
      <div>
        mic muted: {String(info.micMuted)} · audio ctx: {info.audioContext} · net: {info.quality} · red: {info.red ? 'on' : 'off'}
      </div>
      {info.gains.map((g) => (
        <div>
          {names.get(g.pid) ?? g.pid}: gain {g.gain.toFixed(2)} → vol {g.applied.toFixed(2)} · net {g.quality}
          {g.culled ? ' · not received (far)' : ''}
        </div>
      ))}
    </div>
  );
}

/** Narrow (≤ 720 px) or touch-first screens start with the voice panel collapsed. */
function compactScreen(): boolean {
  try {
    return window.matchMedia('(max-width: 720px), (pointer: coarse)').matches;
  } catch {
    return false;
  }
}

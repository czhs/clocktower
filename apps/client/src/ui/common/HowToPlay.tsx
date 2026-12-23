import type { ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { IntroTourProps } from '../intro/IntroTour';
import { shortcutAllowed, storedPttCode } from '../hud/logic';
import { pttLabel } from '../../voice/ptt';
import './help.css';

// "How to play": a short, dismissible guide reachable from the home header, the waiting room and
// the in-game toolbar (any code can open it with `openHelp()`). It never opens by itself (it would
// cover controls); instead `helpSeen()` lets the waiting room highlight it for first-timers.

const SEEN_KEY = 'ct.help.seen.v1';

/** Open the guide; `tab` picks a page (e.g. 'Keys' from ⚙ Settings → Controls). */
export function openHelp(tab?: unknown) {
  window.dispatchEvent(new CustomEvent('ct:help', { detail: typeof tab === 'string' ? tab : undefined }));
}

export function helpSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return true; // storage blocked: don't nag on every visit
  }
}
function markSeen() {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    // ignore
  }
}

/** Mount once per screen. `autoOpen` shows it on the very first visit. */
export function HowToPlayHost({ autoOpen = false, touch = false }: { autoOpen?: boolean; touch?: boolean }) {
  const [open, setOpen] = useState(() => autoOpen && !helpSeen());
  const [startTab, setStartTab] = useState<Tab | undefined>(undefined);
  // (tutorial) "Watch the tour": the video tour, loaded on demand (its own chunk + CSS).
  const [Tour, setTour] = useState<ComponentType<IntroTourProps> | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const t = (e as CustomEvent<unknown>).detail;
      setStartTab((TABS as readonly unknown[]).includes(t) ? (t as Tab) : undefined);
      setOpen(true);
    };
    // (qol) "?" opens this guide from anywhere (not while typing or under another dialog).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
      const modalOpen = !!document.querySelector('[aria-modal="true"]');
      // (Shift is part of "?" on most layouts, so only Ctrl/Cmd/Alt rule it out)
      if (!shortcutAllowed({ key: e.key, code: e.code, repeat: e.repeat }, document.activeElement as HTMLElement | null, { modalOpen, pttCode: null })) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener('ct:help', on);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('ct:help', on);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  const watchTour = () => {
    markSeen();
    setOpen(false);
    void import('../intro/IntroTour').then((m) => setTour(() => m.IntroTour)).catch(() => setOpen(true));
  };
  if (Tour)
    return (
      <Tour
        open
        onClose={() => {
          void import('../intro/state').then((m) => m.markIntroSeen());
          setTour(null);
        }}
      />
    );
  if (!open) return null;
  return (
    <HowToPlay
      touch={touch}
      initialTab={startTab}
      onTour={watchTour}
      onClose={() => {
        markSeen();
        setOpen(false);
      }}
    />
  );
}

const TABS = ['Basics', 'Day & votes', 'Night', 'Voice', 'Keys'] as const;
type Tab = (typeof TABS)[number];


export function HowToPlay({ onClose, touch, onTour, initialTab }: { onClose: () => void; touch?: boolean; onTour?: () => void; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab && !(touch && initialTab === 'Keys') ? initialTab : 'Basics');
  const closeRef = useRef<HTMLButtonElement>(null);
  const prevFocus = useRef<Element | null>(null);
  useEffect(() => {
    prevFocus.current = document.activeElement;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      (prevFocus.current as HTMLElement | null)?.focus?.();
    };
  }, []);
  const move = touch ? 'Tap the floor, or drag the joystick' : 'WASD, arrow keys, or click the floor';
  const use = 'walk in, or tap the cottage';
  return (
    <div class="ct-help-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="ct-help panel" role="dialog" aria-modal="true" aria-labelledby="ct-help-title">
        <header class="ct-help-head">
          <h2 id="ct-help-title">How to play</h2>
          <button ref={closeRef} class="ct-help-close" onClick={onClose} aria-label="Close how to play">
            ✕
          </button>
        </header>
        <nav class="ct-help-tabs" role="tablist">
          {TABS.filter((t) => !(touch && t === 'Keys')).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} class={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
        <div class="ct-help-body" role="tabpanel">
          {tab === 'Basics' && (
            <ul>
              <li>
                <b>Move:</b> {move}. <b>Doors:</b> walk up to one and {use}.
              </li>
              <li>Inside, you can walk around the furniture. Walk into the doorway, use Leave, or press Escape to exit.</li>
              <li>
                <b>Your home:</b> once the game starts you get a cottage. The <span class="ct-help-chip">⌂ Home</span> compass at the bottom of the
                screen points the way.
              </li>
              <li>
                <b>Your character</b> is secret and shown only to you in the card at the top-left. Good must find and execute the Demon; Evil wins
                when only two players remain alive.
              </li>
              <li>
                <b>Chat:</b> {touch ? 'tap the chat box' : 'press Enter'} to type. Only people who can hear you (everyone outside, or the same room
                indoors) read it, and it also pops up in a bubble over your head for 5 seconds (up to three at once).
              </li>
              <li>
                <b>Whisper:</b> {touch ? 'tap' : <>press <kbd>T</kbd> or click</>} the <span class="ct-help-chip">Talking normally</span> chip in the chat box
                to switch to <span class="ct-help-chip">Whispering</span>. Outdoors by day, only people within 3 steps of you hear your voice and
                read your chat; your lines are marked <i>(whispered)</i>. Everyone else who can see you sees a <b>…</b> bubble, so they know you
                are whispering but not what. Indoors and at night it makes no difference.
              </li>
              <li>
                <b>While you wait:</b> <span class="ct-help-chip">✉ Share</span> {touch ? '(in the Menu)' : '(top right)'} gives the lobby code and
                link, <span class="ct-help-chip">⚑ Lobby</span> shows the lobby's settings, and the round <b>Character</b> button (above{' '}
                <b>Pins</b>, bottom right) lets you change character. The player list is on the right
                {touch ? '; the Hide / Show stripes fold the panels away.' : <>; <kbd>Tab</kbd> and <kbd>P</kbd> (or the Hide / Show stripes) fold the panels away.</>}
              </li>
              <li>
                <b>The Storyteller</b> (hooded figure) runs the game: they know every character, wake you at night and announce deaths at dawn.
              </li>
              <li>
                <b>Telling the story?</b> Your <span class="ct-help-chip">📖 Grimoire</span> does it all. In the waiting room, use it to set the story: the game
                starts with exactly as many players as the story has characters. In the game (<kbd>G</kbd>) it shows every character, tells you
                who to visit next at night, and <b>Visit</b> takes you straight into their house. Players see none of it.
              </li>
            </ul>
          )}
          {tab === 'Day & votes' && (
            <ul>
              <li>Gather in the town square, compare stories, slip into a house or whisper outdoors — anything goes.</li>
              <li>
                When the Storyteller opens nominations, press <b>Nominate</b> next to a name in your Town list (top-left card), then <b>Confirm</b>. Each player may nominate once
                and be nominated once per day.
              </li>
              <li>
                During a vote the clock hand sweeps round the circle: press <b>Raise hand</b> before it reaches you to vote yes. Your Town list shows whose hands are up (✋) and who voted (✓).
              </li>
              <li>The player with the most votes (at least half the living) is executed at the end of the day.</li>
              <li>
                <b>Dead players</b> become ghosts: they still talk, cannot nominate, and have <b>one ghost vote</b> for the rest of the game.
              </li>
            </ul>
          )}
          {tab === 'Night' && (
            <ul>
              <li>When the bell tolls, walk home before the countdown ends (you are carried home if late).</li>
              <li>At night you can walk around your home, but its door is locked. You cannot see the town or who the Storyteller visits.</li>
              <li>
                <b>Tips at home:</b> while you wait in your house, a tips card explains what is happening, your character and how things work.
                Use <b>Next</b> / <b>Back</b> to read on, or <b>Hide tips</b>.
              </li>
              <li>
                If your character acts at night the Storyteller will walk into your home and show you a prompt — choose, then wait for them to
                leave.
              </li>
              <li>At dawn deaths are announced and the day begins again.</li>
            </ul>
          )}
          {tab === 'Keys' && (
            <table class="ct-help-keys">
              <tbody>
                <tr>
                  <td>
                    <kbd>W</kbd>
                    <kbd>A</kbd>
                    <kbd>S</kbd>
                    <kbd>D</kbd> / arrows
                  </td>
                  <td>Walk (or click a place)</td>
                </tr>
                <tr>
                  <td>
                    <kbd>E</kbd> / <kbd>Space</kbd>
                  </td>
                  <td>Use a door</td>
                </tr>
                <tr>
                  <td>
                    <kbd>Esc</kbd>
                  </td>
                  <td>Leave a building · close a panel</td>
                </tr>
                <tr>
                  <td>
                    <kbd>Enter</kbd>
                  </td>
                  <td>Chat</td>
                </tr>
                <tr>
                  <td>
                    <kbd>T</kbd>
                  </td>
                  <td>Whisper on / off (outdoors: only people right next to you hear and read you)</td>
                </tr>
                <tr>
                  <td>
                    <kbd>{pttLabel(storedPttCode() ?? 'KeyV')}</kbd>
                  </td>
                  <td>Mic on / off (change the key in Settings → Audio &amp; voice)</td>
                </tr>
                <tr>
                  <td>
                    <kbd>B</kbd>
                  </td>
                  <td>Speaker on / off</td>
                </tr>
                <tr>
                  <td>
                    <kbd>C</kbd>
                  </td>
                  <td>Your character card and Town list (in a game)</td>
                </tr>
                <tr>
                  <td>
                    <kbd>H</kbd>
                  </td>
                  <td>Raise / lower your hand during a vote</td>
                </tr>
                <tr>
                  <td>
                    <kbd>N</kbd>
                  </td>
                  <td>Your private notebook (also the Notebook button, bottom right)</td>
                </tr>
                <tr>
                  <td>
                    <kbd>Q</kbd> (hold) / right-click
                  </td>
                  <td>Point at someone or something</td>
                </tr>
                <tr>
                  <td>
                    <kbd>F</kbd>
                  </td>
                  <td>Drop a pin under the cursor</td>
                </tr>
                <tr>
                  <td>
                    <kbd>?</kbd>
                  </td>
                  <td>This guide</td>
                </tr>
                <tr>
                  <td>
                    <kbd>Tab</kbd>
                  </td>
                  <td>Hide / show the waiting room</td>
                </tr>
                <tr>
                  <td>
                    <kbd>P</kbd>
                  </td>
                  <td>Hide / show the player list (waiting room)</td>
                </tr>
                <tr>
                  <td>
                    <kbd>G</kbd>
                  </td>
                  <td>Storyteller: open / close the Grimoire</td>
                </tr>
              </tbody>
            </table>
          )}
          {tab === 'Voice' && (
            <ul>
              <li>
                The Voice panel (bottom-right) has two switches. <b>Mic</b>{touch ? '' : <> (<kbd>{pttLabel(storedPttCode() ?? 'KeyV')}</kbd>)</>} turns your
                microphone on or off; <b>Speaker</b>{touch ? '' : <> (<kbd>B</kbd>)</>} turns hearing others on or off. The two are separate:
                you can talk without listening, or listen without talking. Your browser asks for the microphone once. Text chat works
                without voice.
              </li>
              <li>
                A crossed-out red icon means off. The player list shows everyone's mic and speaker the same way.
              </li>
              <li>In the town square everyone hears everyone. On the streets voices fade with distance. Indoors, only the same room can hear you.</li>
              <li>At night only the Storyteller and the player being visited can hear each other.</li>
              <li>
                <b>Whispering</b> works for voice too: outdoors by day only people within 3 steps hear you. The Voice panel shows who can hear you.
              </li>
              <li>
                <b>Outlines:</b> a <b style={{ color: '#3f7d2a' }}>green</b> outline marks someone talking whom you can hear (and you, while your
                mic is on). A <b style={{ color: '#9a6a00' }}>yellow</b> outline marks someone whispering nearby whom you cannot hear.
              </li>
            </ul>
          )}
        </div>
        <footer class="ct-help-foot">
          <span class="muted ct-small">
            Reopen any time with the ? button{touch ? '' : ' or the ? key'}.
            {onTour && (
              <>
                {' '}
                <button class="ct-link ct-help-tour" onClick={onTour}>
                  ▶ Watch the tour
                </button>
              </>
            )}
          </span>
          <button class="primary" onClick={onClose}>
            Got it
          </button>
        </footer>
      </div>
    </div>
  );
}

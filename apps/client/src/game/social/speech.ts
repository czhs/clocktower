// Chat speech bubbles — pure logic (v2.2; talk modes: one bubble per line, up to 3 per speaker, "…" for
// lines you cannot read). Rendering lives in ./bubbles.ts (Classic) and game3d/overlay/bubbles.ts (3D).
//
// A `chat:message` this client already received (the server delivers lobby chat to the lobby and
// in-game chat only to the sender's acoustic zone, exactly like voice) is also shown as a small
// bubble over the sender's avatar — but only when that avatar is one we are rendering right now.
// Nothing here creates an avatar, reveals a position or sends anything: a message from someone we
// cannot see stays in the chat panel only. 'storyteller' / 'system' messages never bubble for others; your own
// lines always bubble for you (the Storyteller's own in-town lines too).
import { TALK, type ChatMessage } from '@ct/protocol';

export const SPEECH = {
  /** Characters kept before the ellipsis. */
  maxChars: 80,
  /** Soft line width (characters) and line cap. */
  lineChars: 28,
  maxLines: 4,
  /** (talk modes) Every line hangs over the speaker's head this long, fade included. */
  lineMs: TALK.bubbleMs,
  fadeInMs: 140,
  fadeOutMs: 600,
  /** (talk modes) Bubbles per speaker: a newer line pushes the older ones up; past this the topmost pops. */
  perSpeaker: TALK.maxBubbles,
  /** Speakers with bubbles at once (the least recently active gives way); fewer on the low render tier. */
  maxBubbles: 6,
  maxBubblesLow: 4,
  /** Messages older than this on arrival (server clock) are not bubbled (stale replays). */
  staleMs: 15000,
  /** The "pop" when a 4th line pushes the topmost bubble out (the events atlas poof, 6 frames). */
  poofMs: 400,
  /** Text of the bubble for lines this viewer cannot read (whispers out of range). */
  dots: '…',
} as const;

const ELLIPSIS = '…';
// C0/C1 controls, zero-width and bidi overrides: never let them reshape the bubble.
// eslint-disable-next-line no-control-regex
const STRIP = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

/** Whether a message may bubble at all (scope + sender), before the visibility check. */
export function bubbleScope(m: Pick<ChatMessage, 'scope' | 'fromPid'>): m is { scope: 'lobby' | 'zone'; fromPid: string } {
  return (m.scope === 'lobby' || m.scope === 'zone') && typeof m.fromPid === 'string' && m.fromPid.length > 0;
}

/** One line of display text: whitespace collapsed, controls stripped, cut at maxChars with an ellipsis. */
export function bubbleText(raw: string, maxChars: number = SPEECH.maxChars): string {
  const t = raw.replace(STRIP, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(t); // code points: never split a surrogate pair
  if (chars.length <= maxChars) return t;
  return chars.slice(0, maxChars - 1).join('').trimEnd() + ELLIPSIS;
}

/** Greedy word wrap to `lineChars`; over-long words are broken; more than `maxLines` ends in an ellipsis. */
export function wrapLines(text: string, lineChars: number = SPEECH.lineChars, maxLines: number = SPEECH.maxLines): string[] {
  const lines: string[] = [];
  let cur = '';
  let curLen = 0;
  for (const word of text.split(' ')) {
    let w = Array.from(word);
    // an over-long word gets lines of its own
    while (w.length > lineChars) {
      if (cur) lines.push(cur);
      lines.push(w.slice(0, lineChars).join(''));
      w = w.slice(lineChars);
      cur = '';
      curLen = 0;
    }
    if (!w.length) continue;
    if (!cur) {
      cur = w.join('');
      curLen = w.length;
    } else if (curLen + 1 + w.length <= lineChars) {
      cur += ' ' + w.join('');
      curLen += 1 + w.length;
    } else {
      lines.push(cur);
      cur = w.join('');
      curLen = w.length;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    const last = Array.from(kept[maxLines - 1]!);
    kept[maxLines - 1] = (last.length >= lineChars ? last.slice(0, lineChars - 1).join('') : last.join('')).trimEnd() + ELLIPSIS;
    return kept;
  }
  return lines;
}

/** How long a bubble stays (ms): every line the same (talk modes: 5 s). */
export function bubbleDurationMs(_text?: string): number {
  return SPEECH.lineMs;
}

/** Opacity at `now`: quick fade in, fade out over the last fadeOutMs; 0 once expired. */
export function bubbleAlpha(b: Pick<SpeechBubble, 'born' | 'until'>, now: number, still = false): number {
  if (now >= b.until) return 0;
  const out = Math.min(1, (b.until - now) / SPEECH.fadeOutMs);
  const inn = still ? 1 : Math.min(1, Math.max(0, now - b.born) / SPEECH.fadeInMs);
  return Math.max(0, Math.min(out, inn));
}

/** One chat line of a speaker: its wrapped text, or null for a line this viewer cannot read ("…"). */
export interface SpeechLine {
  id: string;
  text: string | null;
  born: number;
  until: number;
}

/** A speaker's live lines, oldest first (at most SPEECH.perSpeaker). */
export interface SpeechStack {
  pid: string;
  lines: SpeechLine[];
}

/**
 * One drawn bubble. A visible line is its own bubble; consecutive unreadable lines share one small "…"
 * bubble that lasts as long as the newest of them.
 */
export interface SpeechBubble {
  /** Stable while the bubble lives: the line id, or `dots:<oldest hidden line id of the run>`. */
  key: string;
  pid: string;
  /** Wrapped display text ('\n'-joined), or SPEECH.dots. */
  text: string;
  dots: boolean;
  born: number;
  until: number;
}

/** A bubble pushed out by a newer line (the renderer plays a poof where it was). */
export interface SpeechPoof {
  pid: string;
  key: string;
  at: number;
}

/** The bubbles of one stack, NEWEST FIRST (bottom of the stack, nearest the head, first). */
export function bubblesOf(st: SpeechStack, out: SpeechBubble[] = []): SpeechBubble[] {
  out.length = 0;
  for (let i = st.lines.length - 1; i >= 0; i--) {
    const l = st.lines[i]!;
    if (l.text !== null) {
      out.push({ key: l.id, pid: st.pid, text: l.text, dots: false, born: l.born, until: l.until });
      continue;
    }
    // a run of unreadable lines, newest first: [i .. j]
    let j = i;
    while (j > 0 && st.lines[j - 1]!.text === null) j--;
    const first = st.lines[j]!;
    out.push({ key: `dots:${first.id}`, pid: st.pid, text: SPEECH.dots, dots: true, born: first.born, until: l.until });
    i = j;
  }
  return out;
}

/**
 * Live speech bubbles, per speaker (talk modes). Each chat line is its own bubble for SPEECH.lineMs; a
 * speaker keeps at most SPEECH.perSpeaker lines (a newer one pushes the older up, the topmost pops with a
 * poof); lines this viewer could not read arrive as `chat:hidden` and show as "…". Past the speaker cap the
 * least recently active speaker gives way, but never `keep` (your own). `visible(pid)` is the renderer's
 * "am I drawing this avatar right now" check: nothing is ever added for someone we do not draw, and a
 * speaker's bubbles go when their avatar does (no position or presence is revealed).
 */
export class SpeechBook {
  /** Least recently active speaker first. */
  readonly stacks: SpeechStack[] = [];
  /** Bubbles pushed out since the renderer last drained this list. */
  readonly poofs: SpeechPoof[] = [];

  /**
   * A readable line (chat:message). `keep` is this client's own pid: your own lines always bubble for you, the
   * Storyteller's included (their in-town lines carry scope 'storyteller'; for everyone else those stay panel-only).
   */
  add(m: Pick<ChatMessage, 'id' | 'fromPid' | 'text' | 'scope'>, now: number, visible: (pid: string) => boolean, cap: number = SPEECH.maxBubbles, keep: string | null = null): SpeechLine | null {
    const own = !!keep && m.fromPid === keep && m.scope === 'storyteller';
    if ((!bubbleScope(m) && !own) || !m.fromPid || !visible(m.fromPid)) return null;
    const one = bubbleText(m.text);
    if (!one) return null;
    return this.push(m.fromPid, { id: m.id, text: wrapLines(one).join('\n'), born: now, until: now + SPEECH.lineMs }, now, cap, keep);
  }

  /** An unreadable line (chat:hidden): a "…" bubble. */
  addHidden(h: { pid: string; id: string }, now: number, visible: (pid: string) => boolean, cap: number = SPEECH.maxBubbles, keep: string | null = null): SpeechLine | null {
    if (!h.pid || !visible(h.pid)) return null;
    return this.push(h.pid, { id: h.id, text: null, born: now, until: now + SPEECH.lineMs }, now, cap, keep);
  }

  private push(pid: string, line: SpeechLine, now: number, cap: number, keep: string | null): SpeechLine {
    let st = this.stacks.find((x) => x.pid === pid);
    if (st) this.stacks.splice(this.stacks.indexOf(st), 1);
    else st = { pid, lines: [] };
    this.stacks.push(st); // most recently active last
    if (st.lines.some((l) => l.id === line.id)) return line; // a replayed line
    st.lines.push(line);
    while (st.lines.length > SPEECH.perSpeaker) {
      const gone = st.lines.shift()!;
      // its bubble disappears unless it was part of a "…" run that goes on
      if (gone.text !== null) this.poofs.push({ pid, key: gone.id, at: now });
      else if (st.lines[0]?.text !== null) this.poofs.push({ pid, key: `dots:${gone.id}`, at: now });
    }
    if (this.poofs.length > 32) this.poofs.splice(0, this.poofs.length - 32);
    this.trim(cap, keep);
    return line;
  }

  /** Drop expired lines and the speakers no longer drawn. Returns how many speakers keep bubbles. */
  prune(now: number, visible: (pid: string) => boolean): number {
    for (let i = this.stacks.length - 1; i >= 0; i--) {
      const st = this.stacks[i]!;
      if (!visible(st.pid)) {
        this.stacks.splice(i, 1);
        continue;
      }
      while (st.lines.length && now >= st.lines[0]!.until) st.lines.shift();
      if (!st.lines.length) this.stacks.splice(i, 1);
    }
    return this.stacks.length;
  }

  /** Keep at most `cap` speakers: the least recently active go first, but `keep`'s (your own) stay. */
  trim(cap: number, keep: string | null = null) {
    for (let i = 0; this.stacks.length > Math.max(1, cap) && i < this.stacks.length; ) {
      if (this.stacks[i]!.pid === keep) i++;
      else this.stacks.splice(i, 1);
    }
  }

  /** Take the poofs recorded so far. */
  drainPoofs(): SpeechPoof[] {
    return this.poofs.splice(0, this.poofs.length);
  }

  clear() {
    this.stacks.length = 0;
    this.poofs.length = 0;
  }
}

/** A bubble's box in world px: centred on `x`, bottom edge at `y - lift`. */
export interface BubbleBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Output: how far the box is raised to clear older bubbles. */
  lift: number;
}

/**
 * Raise boxes (given oldest first) so none overlaps one placed before it: each newer bubble climbs
 * above the older bubbles it would cover. Mutates `lift`; no allocations.
 */
export function stackBubbles(boxes: readonly BubbleBox[], n: number = boxes.length, gap = 1, maxLift = 200): void {
  for (let i = 0; i < n; i++) {
    const b = boxes[i]!;
    b.lift = 0;
    // repeat until a pass makes no move (a lift can create a new overlap with another older box)
    for (let pass = 0; pass < n; pass++) {
      let moved = false;
      for (let j = 0; j < i; j++) {
        const o = boxes[j]!;
        if (Math.abs(b.x - o.x) * 2 >= b.w + o.w + gap * 2) continue;
        const bTop = b.y - b.lift - b.h;
        const bBot = b.y - b.lift;
        const oTop = o.y - o.lift - o.h;
        const oBot = o.y - o.lift;
        if (bBot <= oTop - gap || bTop >= oBot + gap) continue;
        b.lift = Math.min(maxLift, b.y - (oTop - gap));
        moved = true;
      }
      if (!moved || b.lift >= maxLift) break;
    }
  }
}

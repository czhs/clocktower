// v2.2 chat speech bubbles (talk modes: stacked, 3 per speaker, "…" for hidden lines): pure logic (apps/client/src/game/social/speech.ts).
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@ct/protocol';
import { bubbleAlpha, bubblesOf, bubbleDurationMs, bubbleScope, bubbleText, SPEECH, SpeechBook, stackBubbles, wrapLines, type BubbleBox } from '../src/game/social/speech';

const msg = (fromPid: string | null, text: string, scope: ChatMessage['scope'] = 'zone', id = Math.random().toString(36).slice(2)): ChatMessage => ({ id, fromPid, fromName: fromPid ?? 'System', text, scope, at: 0 });
const all = () => true;

describe('scoping', () => {
  it('only lobby / zone messages from a player bubble', () => {
    expect(bubbleScope(msg('a', 'hi', 'lobby'))).toBe(true);
    expect(bubbleScope(msg('a', 'hi', 'zone'))).toBe(true);
    expect(bubbleScope(msg('st', 'hi', 'storyteller'))).toBe(false);
    expect(bubbleScope(msg(null, 'hi', 'system'))).toBe(false);
    expect(bubbleScope(msg(null, 'hi', 'zone'))).toBe(false);
    expect(bubbleScope(msg('', 'hi', 'zone'))).toBe(false);
  });

  it('never bubbles for a sender whose avatar is not drawn (no avatar is created or revealed)', () => {
    const book = new SpeechBook();
    const seen = new Set(['me', 'b']);
    expect(book.add(msg('hidden', 'psst'), 0, (p) => seen.has(p))).toBeNull();
    expect(book.add(msg('b', 'hello'), 0, (p) => seen.has(p))?.text).toBe('hello');
    expect(book.add(msg('me', 'my own line'), 0, (p) => seen.has(p))).not.toBeNull();
    expect(book.add(msg('st', 'night falls', 'storyteller'), 0, all)).toBeNull();
    expect(book.add(msg(null, 'Alice joined', 'system'), 0, all)).toBeNull();
    expect(book.addHidden({ pid: 'hidden', id: 'h1' }, 0, (p) => seen.has(p))).toBeNull();
    expect(book.stacks.map((s) => s.pid)).toEqual(['b', 'me']);
  });

  it('drops a speaker\'s bubbles when its avatar stops being drawn (left the place)', () => {
    const book = new SpeechBook();
    book.add(msg('a', 'x'), 0, all);
    book.add(msg('b', 'y'), 0, all);
    expect(book.prune(100, (p) => p !== 'a')).toBe(1);
    expect(book.stacks[0]!.pid).toBe('b');
  });

  it('your own lines always bubble for you, the Storyteller\'s in-town lines too (others: panel only)', () => {
    const book = new SpeechBook();
    expect(book.add(msg('st', 'gather round', 'storyteller'), 0, all, SPEECH.maxBubbles, 'st')?.text).toBe('gather round');
    expect(book.add(msg('st', 'gather round', 'storyteller'), 0, all, SPEECH.maxBubbles, 'me')).toBeNull();
    expect(book.add(msg(null, 'Alice joined', 'system'), 0, all, SPEECH.maxBubbles, 'st')).toBeNull();
    expect(book.add(msg('me', 'mine'), 0, all, SPEECH.maxBubbles, 'me')?.text).toBe('mine');
  });

  it('ignores blank messages', () => {
    expect(new SpeechBook().add(msg('a', '   \n\t '), 0, all)).toBeNull();
  });
});

describe('stacks (talk modes): one bubble per line, at most 3 per speaker, cap and expiry', () => {
  it('each line is its own bubble; newer ones come first (bottom of the column)', () => {
    const book = new SpeechBook();
    book.add(msg('a', 'first', 'zone', 'm1'), 0, all);
    book.add(msg('b', 'other'), 10, all);
    book.add(msg('a', 'second', 'zone', 'm2'), 1000, all);
    expect(book.stacks.map((s) => s.pid)).toEqual(['b', 'a']); // most recently active last (drawn on top)
    const a = bubblesOf(book.stacks[1]!);
    expect(a.map((b) => b.text)).toEqual(['second', 'first']);
    expect(a.map((b) => b.key)).toEqual(['m2', 'm1']);
    expect(a[0]!.until).toBe(1000 + SPEECH.lineMs);
    expect(a[1]!.until).toBe(SPEECH.lineMs); // the older line keeps its own timer
  });

  it('a 4th line within the window pops the topmost one (a poof is recorded)', () => {
    const book = new SpeechBook();
    for (let i = 1; i <= 4; i++) book.add(msg('a', `line ${i}`, 'zone', `m${i}`), i * 100, all);
    expect(SPEECH.perSpeaker).toBe(3);
    expect(bubblesOf(book.stacks[0]!).map((b) => b.text)).toEqual(['line 4', 'line 3', 'line 2']);
    expect(book.drainPoofs()).toEqual([{ pid: 'a', key: 'm1', at: 400 }]);
    expect(book.drainPoofs()).toEqual([]);
  });

  it('a replayed line is not added twice', () => {
    const book = new SpeechBook();
    book.add(msg('a', 'hi', 'zone', 'm1'), 0, all);
    book.add(msg('a', 'hi', 'zone', 'm1'), 10, all);
    expect(book.stacks[0]!.lines.length).toBe(1);
  });

  it('lines you cannot read show as one small "…" bubble per run', () => {
    const book = new SpeechBook();
    book.addHidden({ pid: 'a', id: 'h1' }, 0, all);
    book.addHidden({ pid: 'a', id: 'h2' }, 1000, all);
    let bs = bubblesOf(book.stacks[0]!);
    expect(bs.length).toBe(1);
    expect(bs[0]).toMatchObject({ key: 'dots:h1', text: SPEECH.dots, dots: true, born: 0, until: 1000 + SPEECH.lineMs });
    book.add(msg('a', 'loud', 'zone', 'm3'), 2000, all);
    bs = bubblesOf(book.stacks[0]!);
    expect(bs.map((b) => b.text)).toEqual(['loud', SPEECH.dots]);
    // the 4th line pushes h1 out: the run goes on (h2), so no poof and the dots bubble stays
    book.add(msg('a', 'again', 'zone', 'm4'), 3000, all);
    expect(book.drainPoofs()).toEqual([]);
    bs = bubblesOf(book.stacks[0]!);
    expect(bs.map((b) => b.text)).toEqual(['again', 'loud', SPEECH.dots]);
    expect(bs[2]!.key).toBe('dots:h2');
  });

  it('caps how many speakers show at once; the least recently active give way', () => {
    const book = new SpeechBook();
    for (let i = 0; i < 8; i++) book.add(msg(`p${i}`, 'hi'), i, all);
    expect(book.stacks.map((b) => b.pid)).toEqual(['p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
    expect(SPEECH.maxBubbles).toBe(6);
    book.trim(SPEECH.maxBubblesLow);
    expect(book.stacks.map((b) => b.pid)).toEqual(['p4', 'p5', 'p6', 'p7']);
    book.add(msg('q', 'hi'), 9, all, SPEECH.maxBubblesLow);
    expect(book.stacks.length).toBe(4);
  });

  it('your own bubbles never give way to newer speakers', () => {
    const book = new SpeechBook();
    book.add(msg('me', 'mine'), 0, all, 3, 'me');
    for (let i = 0; i < 5; i++) book.add(msg(`p${i}`, 'hi'), i + 1, all, 3, 'me');
    expect(book.stacks.map((b) => b.pid)).toEqual(['me', 'p3', 'p4']);
  });

  it('every line hangs for 5 s, fading out at the end', () => {
    expect(SPEECH.lineMs).toBe(5000);
    expect(bubbleDurationMs('ok')).toBe(5000);
    expect(bubbleDurationMs('x'.repeat(500))).toBe(5000);
    const book = new SpeechBook();
    const b = book.add(msg('a', 'ok'), 0, all)!;
    expect(b.until).toBe(5000);
    expect(bubbleAlpha(b, 0)).toBe(0);
    expect(bubbleAlpha(b, 0, true)).toBe(1); // reduced motion: no fade in
    expect(bubbleAlpha(b, 1000)).toBe(1);
    expect(bubbleAlpha(b, 5000 - SPEECH.fadeOutMs / 2)).toBeCloseTo(0.5);
    expect(bubbleAlpha(b, 5000)).toBe(0);
    expect(book.prune(4999, all)).toBe(1);
    expect(book.prune(5000, all)).toBe(0);
  });
});

describe('text', () => {
  it('truncates at ~80 chars with an ellipsis, collapsing whitespace and controls', () => {
    const long = 'word '.repeat(40);
    const t = bubbleText(long);
    expect(Array.from(t).length).toBeLessThanOrEqual(SPEECH.maxChars);
    expect(t.endsWith('…')).toBe(true);
    expect(bubbleText('  a \n\n b\t c  ')).toBe('a b c');
    expect(bubbleText('a‮b\u0000c')).toBe('a b c');
    expect(bubbleText('short')).toBe('short');
    // never splits an emoji surrogate pair
    const e = bubbleText('😀'.repeat(100));
    expect(Array.from(e).length).toBe(SPEECH.maxChars);
    expect(e.endsWith('😀…')).toBe(true);
  });

  it('keeps markup as literal text (rendered via Phaser Text, never HTML)', () => {
    expect(bubbleText('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
  });

  it('wraps to a few lines, breaking over-long words', () => {
    expect(wrapLines('the quick brown fox jumps over the lazy dog', 12)).toEqual(['the quick', 'brown fox', 'jumps over', 'the lazy dog']);
    expect(wrapLines('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 12)).toEqual(['aaaaaaaaaaaa', 'aaaaaaaaaaaa', 'aaaaaa']);
    const many = wrapLines('one two three four five six seven eight nine ten', 6, 3);
    expect(many.length).toBe(3);
    expect(many[2]!.endsWith('…')).toBe(true);
    for (const l of wrapLines(bubbleText('lorem ipsum dolor sit amet '.repeat(10)))) expect(Array.from(l).length).toBeLessThanOrEqual(SPEECH.lineChars);
    expect(wrapLines(bubbleText('lorem ipsum dolor sit amet '.repeat(10))).length).toBeLessThanOrEqual(SPEECH.maxLines);
  });

  it('stores the wrapped text on the bubble', () => {
    const b = new SpeechBook().add(msg('a', 'the quick brown fox jumps over the lazy dog again and again'), 0, all)!;
    expect(b.text!.split('\n').length).toBeGreaterThan(1);
  });
});

describe('stacking', () => {
  const box = (x: number, y: number, w = 40, h = 12): BubbleBox => ({ x, y, w, h, lift: 0 });

  it('leaves separate bubbles alone', () => {
    const b = [box(0, 100), box(100, 100)];
    stackBubbles(b);
    expect(b.map((x) => x.lift)).toEqual([0, 0]);
  });

  it('raises a newer bubble above an older one it would cover', () => {
    const b = [box(0, 100), box(10, 104)];
    stackBubbles(b, 2, 1);
    expect(b[0]!.lift).toBe(0);
    // newer box bottom (104 - lift) sits at/above the older top (88) minus the gap
    expect(104 - b[1]!.lift).toBeLessThanOrEqual(100 - 12 - 1);
  });

  it('climbs over a whole pile, and respects the lift cap', () => {
    const b = [box(0, 100), box(5, 100), box(-5, 100)];
    stackBubbles(b, 3, 1);
    const spans = b.map((x) => [x.y - x.lift - x.h, x.y - x.lift] as const);
    for (let i = 0; i < 3; i++) for (let j = 0; j < i; j++) expect(spans[i]![1] <= spans[j]![0] || spans[i]![0] >= spans[j]![1]).toBe(true);
    const c = [box(0, 100), box(0, 100), box(0, 100)];
    stackBubbles(c, 3, 1, 15);
    expect(Math.max(...c.map((x) => x.lift))).toBeLessThanOrEqual(15);
  });

  it('only considers the first n boxes', () => {
    const b = [box(0, 100), box(0, 100)];
    b[1]!.lift = 7;
    stackBubbles(b, 1);
    expect(b[1]!.lift).toBe(7);
  });
});

describe('talking rims (talk modes)', async () => {
  const { talkingRims, RIM_TALK, RIM_WHISPER } = await import('../src/game3d/TownGame3d');
  it('green for speakers and for yourself whenever your mic is live; amber for unheard whisperers', () => {
    const r = talkingRims({ speaking: ['b'], selfPid: 'me', selfTransmitting: true }, 'me', ['w', 'b', 'me']);
    expect(r.get('me')).toBe(RIM_TALK);
    expect(r.get('b')).toBe(RIM_TALK);
    expect(r.get('w')).toBe(RIM_WHISPER);
    expect(talkingRims({ speaking: [], selfPid: 'me', selfTransmitting: false }, 'me').size).toBe(0);
  });
});

// v3 WP4 (v3-overlay). Chat speech bubbles over the 3D avatars (rules: game/social/speech.ts).
//
// Talk modes (stacked bubbles): every chat line is its OWN bubble for 5 s. A speaker shows up to 3, newest at
// the bottom (just above the name); a newer line pushes the older ones up (they glide, or snap with reduced
// motion), and a 4th line pops the topmost one with the events atlas poof. A line this viewer could not read
// (a whisper out of range: `chat:hidden`) shows as a small "…" bubble; consecutive ones share one.
// Secrecy as in v2: input is only `chat:message` / `chat:hidden` events this client already received; a bubble
// is added only while its speaker's avatar is drawn in the viewer's place (OverlayFrame.drawn, v2's sprite-visible
// rule, not camera culling) and goes away with it; walking into range later never reveals an earlier line (the
// server never sent it). While the speaker's head is off the canvas the bubbles keep their timers and are just not
// drawn. 'storyteller' / 'system' never bubble.
//
// Drawing (lead decision D2, 2026-10-17): each bubble is ONE DOM element (surface.bubble()) stacked ABOVE
// the name labels (surface Z_ORDER), so no name shows through a bubble:
//   * the box is the indicators atlas' `bubble_nine` 9-slice as a CSS border-image (the frame cropped once
//     into a data: URL by atlas.url(); slice 3 3 4 3 incl. the 1-px shadow, kit.json meta.nineSlice
//     frame_bubble, `fill` for the middle), sized in whole texels (width / height / border widths × px);
//   * the text is the element's own Text node, set with textContent (never markup), measured once per
//     bubble on an invisible probe (one shared span, so the box's explicit size never feeds back), rounded
//     up to whole CSS px, and once more when the web fonts arrive or when it measured 0 (hidden town);
//   * the `bubble_tail` is a decorative child (aria-hidden) on the NEWEST bubble of a speaker only (it points at
//     the speaker; the older ones float above it).
// Layout: a speaker's bubbles form one column; the columns of different speakers are stacked against each other
// with anchors.layoutBubbles exactly like single bubbles were (a newer column climbs over an older one it covers).
// DOM writes: boxes move by transform only (place.ts); text / size / skin are written on change only; opacity is
// quantised to quarter steps (the atlas' 3-step dissolve). The poof is drawn on the FX canvas (no DOM).
// Slots belong to a BUBBLE (its key: the line id, or `dots:<id>`), not to a list index: another bubble expiring,
// its speaker leaving or posting again never rewrites this one's element. Freed slots are reused.
import type { ChatHidden, ChatMessage } from '@ct/protocol';
import { serverNow } from '../../net/serverTime';
import { bubbleAlpha, bubblesOf, SPEECH, SpeechBook, type BubbleBox, type SpeechBubble } from '../../game/social/speech';
import { layoutBubbles, stackBase, type BubbleIn, type BubbleOut } from './anchors';
import { newPlaceState, place, setShown, setStyle, type PlaceState } from './place';
import { bubbleFontPx, measureEl, type BubbleEl } from './surface';
import type { OverlayEnv, OverlayFrame, OverlayView } from './types';

/** Bubble frame insets (texels; kit.json meta.nineSlice.frame_bubble) and text padding (indicators meta.bubble). */
export const NINE = { l: 3, t: 3, r: 3, b: 4 };
const PAD_X = 5;
const TEXT_TOP = 3;
/**
 * Tail rows below the box: bubble_tail is 5 tall, its rows 0..2 lie on the box's gold line, outline and
 * shadow rows (bubble_sample_1: box 15 rows incl. shadow + 2 tail rows = 17).
 */
export const TAIL_ROWS = 2;
/** bubble_tail size and tip (indicators meta.anchors.bubble_tail), texels. */
const TAIL = { w: 7, h: 5, ax: 2, ay: 4 };
/** DOM opacity steps (the atlas' 3-step dissolve + full): a fade costs ≤ 4 writes, not one per frame. */
export const ALPHA_STEPS = 4;
/** Gap between two bubbles of one speaker (texels). */
const GAP = 1;
/** A pushed-up bubble glides to its new place with this time constant (ms); reduced motion snaps. */
const GLIDE_MS = 70;
/** The events atlas poof: 6 frames at 15 fps; drawn with its anchor here (texels) on the popped bubble's centre. */
const POOF = { frames: 6, fps: 15, ax: 16, ay: 26 };

interface Slot {
  el: BubbleEl;
  /** The bubble this slot shows ('' = free). */
  key: string;
  pid: string;
  /** Text needs measuring on the probe (new text / font / UI scale, web fonts arrived, or measured 0). */
  dirty: boolean;
  st: PlaceState;
  /** The text written into the element. */
  text: string;
  font: number;
  color: string;
  /** Measured text size (CSS px). */
  tw: number;
  th: number;
  /** Box size (texels, excl. the tail). */
  bw: number;
  bh: number;
  /** Written geometry: box size (CSS px) and the texel size the borders / tail were sized for. */
  gw: number;
  gh: number;
  geomPx: number;
  /** Written box / tail skin (data: URL, or the fallback colour key). */
  skin: string;
  tailSkin: string;
  /** Tail: written offset (CSS px, relative to the box's padding box) and shown state. */
  tx: number;
  ty: number;
  tailOn: boolean | null;
  /** Exact alpha (debug) and the last written (quantised) opacity. */
  alpha: number;
  opacity: number;
  /** Current (gliding) box position, root-local CSS px; NaN = not placed yet. */
  left: number;
  top: number;
  /** The box was drawn this frame. */
  onScreen: boolean;
}

export interface BubbleShown {
  pid: string;
  text: string;
  alpha: number;
  /** Page CSS px of the bubble box (without the tail). */
  box: { x: number; y: number; width: number; height: number };
}

export interface BubblesView extends OverlayView {
  /** Bubbles drawn this frame: per speaker oldest (topmost) first, speakers least recently active first. */
  shown(): BubbleShown[];
  /** Debug: incoming chat lines added / stale / rejected, the book size and the bubbles laid out this frame. */
  intake(): Record<string, unknown>;
}

interface Poof {
  x: number;
  y: number;
  t0: number;
}

export function createBubblesView(env: OverlayEnv, opts: { lowTier(): boolean; myPid(): string | null }): BubblesView {
  const { surface, atlas, stats, deps } = env;
  const book = new SpeechBook();
  /** Every slot ever made (destroy) / the slot of each live bubble / free slots. */
  const slots: Slot[] = [];
  const byKey = new Map<string, Slot>();
  const free: Slot[] = [];
  const dirty: Slot[] = [];
  let fontSeen = surface.fontEpoch();
  const items: BubbleIn[] = [];
  const boxes: BubbleBox[] = [];
  const outs: BubbleOut[] = [];
  let drawn: ReadonlySet<string> = new Set();
  /** Bubbles of each stack this frame (newest first), reused arrays. */
  const perStack: SpeechBubble[][] = [];
  /** book.stacks index of each laid-out (on-screen) column. */
  const col: number[] = [];
  /** Live keys this frame. */
  const liveKeys = new Set<string>();
  /** Drawn order for shown(): slots, per column oldest first. */
  let order: Slot[] = [];
  let shownSlots: Slot[] = [];
  let nextShown: Slot[] = [];
  const poofs: Poof[] = [];
  const baseBuf = { x: 0, y: 0 };
  let lastNow = 0;
  /** The text sizing probe (created with the first measured bubble). */
  let probe: HTMLElement | null = null;
  let probeFont = 0;
  const visible = (pid: string) => drawn.has(pid);
  const cap = () => (opts.lowTier() ? SPEECH.maxBubblesLow : SPEECH.maxBubbles);

  /** Debug (C1): what happened to each incoming chat line. */
  const intake = { added: 0, hidden: 0, stale: 0, rejected: 0, lastAgeMs: null as number | null, lastDrawn: false };
  const stale = (at: unknown) => typeof at === 'number' && serverNow() - at > SPEECH.staleMs;
  const offs = [
    deps.conn.events.on('chat:message', (m: ChatMessage) => {
      if (typeof m.at === 'number') intake.lastAgeMs = Math.round(serverNow() - m.at);
      intake.lastDrawn = !!m.fromPid && drawn.has(m.fromPid);
      if (stale(m.at)) {
        intake.stale++;
        return;
      }
      if (book.add(m, performance.now(), visible, cap(), opts.myPid())) intake.added++;
      else intake.rejected++;
    }),
    deps.conn.events.on('chat:hidden', (h: ChatHidden) => {
      if (stale(h.at)) {
        intake.stale++;
        return;
      }
      if (book.addHidden(h, performance.now(), visible, cap(), opts.myPid())) intake.hidden++;
      else intake.rejected++;
    }),
  ];

  function slotFor(b: SpeechBubble): Slot {
    let s = byKey.get(b.key);
    if (s) return s;
    s = free.pop();
    if (!s) {
      s = {
        el: surface.bubble(),
        key: '',
        pid: '',
        dirty: true,
        st: newPlaceState(),
        text: '\0',
        font: 0,
        color: '',
        tw: 0,
        th: 0,
        bw: 0,
        bh: 0,
        gw: -1,
        gh: -1,
        geomPx: 0,
        skin: '',
        tailSkin: '\0',
        tx: NaN,
        ty: NaN,
        tailOn: null,
        alpha: -1,
        opacity: -1,
        left: NaN,
        top: NaN,
        onScreen: false,
      };
      slots.push(s);
    }
    s.key = b.key;
    s.pid = b.pid;
    s.left = s.top = NaN; // a new bubble appears in place (no glide from the slot's last use)
    byKey.set(b.key, s);
    return s;
  }

  function release(s: Slot) {
    byKey.delete(s.key);
    s.key = '';
    s.pid = '';
    s.alpha = -1;
    s.onScreen = false;
    free.push(s);
  }

  /** Box geometry in whole texels (written only when the size or the UI scale changed). */
  function geometry(s: Slot, px: number) {
    const box = s.el.box;
    if (s.geomPx !== px) {
      s.geomPx = px;
      setStyle(box, 'borderWidth', `${NINE.t * px}px ${NINE.r * px}px ${NINE.b * px}px ${NINE.l * px}px`, stats);
      setStyle(box, 'paddingLeft', `${(PAD_X - NINE.l) * px}px`, stats);
      setStyle(box, 'paddingRight', `${(PAD_X - NINE.r) * px}px`, stats);
      setStyle(box, 'paddingTop', `${Math.max(0, TEXT_TOP - NINE.t) * px}px`, stats);
      setStyle(s.el.tail, 'width', `${TAIL.w * px}px`, stats);
      setStyle(s.el.tail, 'height', `${TAIL.h * px}px`, stats);
      s.tx = s.ty = NaN; // the tail offset is in CSS px: re-place it
    }
    const w = s.bw * px;
    const h = s.bh * px;
    if (s.gw !== w || s.gh !== h) {
      s.gw = w;
      s.gh = h;
      setStyle(box, 'width', `${w}px`, stats);
      setStyle(box, 'height', `${h}px`, stats);
      s.tx = s.ty = NaN; // the tail sits on the bottom edge
    }
  }

  /** Box + tail art (border-image / background-image), or plain token colours until the atlas decoded. */
  function skin(s: Slot, f: OverlayFrame, nine: string | null, tail: string | null) {
    const box = s.el.box;
    const key = nine ?? `${f.tokens.bubble}|${f.tokens.bubbleEdge}|${f.px}`;
    if (s.skin !== key) {
      s.skin = key;
      if (nine) {
        setStyle(box, 'borderImageSource', `url("${nine}")`, stats);
        setStyle(box, 'borderImageSlice', `${NINE.t} ${NINE.r} ${NINE.b} ${NINE.l} fill`, stats);
        setStyle(box, 'borderImageRepeat', 'stretch', stats);
        setStyle(box, 'borderColor', 'transparent', stats);
        setStyle(box, 'backgroundColor', 'transparent', stats);
        setStyle(box, 'outline', 'none', stats);
      } else {
        // plain panel while the atlas decodes: bubble fill (borders included) with a 1-texel edge ON the outer
        // edge (an outline pulled inside the border box; an inset box-shadow would sit inside the borders)
        setStyle(box, 'borderImageSource', 'none', stats);
        setStyle(box, 'borderColor', f.tokens.bubble, stats);
        setStyle(box, 'backgroundColor', f.tokens.bubble, stats);
        setStyle(box, 'outline', `${f.px}px solid ${f.tokens.bubbleEdge}`, stats);
        setStyle(box, 'outlineOffset', `-${f.px}px`, stats);
      }
    }
    const tkey = tail ?? '';
    if (s.tailSkin !== tkey) {
      s.tailSkin = tkey;
      setStyle(s.el.tail, 'backgroundImage', tail ? `url("${tail}")` : 'none', stats);
    }
  }

  /** The tail tip at `tailX` (CSS px from the box's left), or no tail (-1). */
  function placeTail(s: Slot, tailX: number, px: number) {
    const tail = s.el.tail;
    const on = tailX >= 0 && s.tailSkin !== '';
    if (s.tailOn !== on) {
      s.tailOn = on;
      // display, not visibility: a child's `visible` would override the hidden box it belongs to
      tail.style.display = on ? '' : 'none';
      stats.visibility++;
    }
    if (!on) return;
    // tail tip (TAIL.ax, TAIL.ay) on the last tail row at tailX of the box's border box; the child's
    // containing block is the box's padding box (inside the border)
    const tx = tailX - TAIL.ax * px - NINE.l * px;
    const ty = (s.bh + TAIL_ROWS - 1 - TAIL.ay) * px - NINE.t * px;
    if (tx === s.tx && ty === s.ty) return;
    s.tx = tx;
    s.ty = ty;
    tail.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
    stats.transforms++;
  }

  /** Text sizes of new / rescaled bubbles, read on the probe (one layout read per changed bubble). */
  function measure(list: Slot[], font: number, px: number) {
    if (!list.length) return;
    const p = (probe ??= surface.text('measure'));
    if (probeFont !== font) {
      probeFont = font;
      setStyle(p, 'fontSize', `${font}px`, stats);
    }
    for (const s of list) {
      const text = s.el.text.textContent ?? '';
      if (p.textContent !== text) {
        p.textContent = text;
        stats.content++;
      }
      const m = measureEl(p);
      s.tw = m.w;
      s.th = m.h;
      s.dirty = s.tw === 0 && text !== ''; // hidden town: measure again on a later frame
      s.bw = Math.ceil(s.tw / px) + 2 * PAD_X;
      s.bh = Math.ceil(s.th / px) + TEXT_TOP + NINE.b + 1;
    }
  }

  /** Glide toward the target (whole CSS px); snaps on the first placement, with reduced motion, and when close. */
  function glide(cur: number, target: number, dt: number, still: boolean): number {
    if (!Number.isFinite(cur) || still) return target;
    const next = cur + (target - cur) * Math.min(1, dt / GLIDE_MS);
    return Math.abs(next - target) < 0.75 ? target : next;
  }

  function update(f: OverlayFrame) {
    drawn = f.drawn;
    const now = f.now;
    const dt = lastNow ? Math.min(100, now - lastNow) : 16;
    lastNow = now;
    if (!book.stacks.length && !shownSlots.length && !poofs.length && !book.poofs.length) return;
    book.prune(now, visible);
    book.trim(cap(), opts.myPid());
    const px = f.px;
    const font = bubbleFontPx(px);
    const color = f.tokens.text;
    const nS = book.stacks.length;
    // 0. the bubbles of this frame (newest first per speaker)
    liveKeys.clear();
    for (let i = 0; i < nS; i++) {
      const list = bubblesOf(book.stacks[i]!, (perStack[i] ??= []));
      for (const b of list) liveKeys.add(b.key);
    }
    // 1. poofs: a bubble pushed out by a 4th line pops where it was last drawn
    for (const p of book.drainPoofs()) {
      const s = byKey.get(p.key);
      if (s && s.onScreen && Number.isFinite(s.left)) poofs.push({ x: s.left + (s.bw * px) / 2, y: s.top + (s.bh * px) / 2, t0: now });
    }
    // 2. slots of the bubbles that are gone (expired, popped, speaker left) go back to the free list
    for (const s of [...byKey.values()]) if (!liveKeys.has(s.key)) release(s);
    const fe = surface.fontEpoch();
    const fontsChanged = fe !== fontSeen;
    fontSeen = fe;
    const nine = nS ? atlas.url('indicators', 'bubble_nine', f.night) : null;
    const tail = nS ? atlas.url('indicators', 'bubble_tail', f.night) : null;
    // 3. content (writes), then measure the changed ones on the probe
    dirty.length = 0;
    for (let i = 0; i < nS; i++) {
      for (const b of perStack[i]!) {
        const s = slotFor(b);
        if (s.geomPx !== px || fontsChanged) s.dirty = true;
        if (s.text !== b.text) {
          s.text = b.text;
          s.el.text.textContent = b.text; // never markup
          surface.root.appendChild(s.el.box); // the newest bubble paints on top of the others
          stats.content += 2;
          s.dirty = true;
        }
        if (s.font !== font) {
          s.font = font;
          setStyle(s.el.box, 'fontSize', `${font}px`, stats);
          s.dirty = true;
        }
        if (s.color !== color) {
          s.color = color;
          setStyle(s.el.box, 'color', color, stats);
        }
        if (s.dirty) dirty.push(s);
      }
    }
    measure(dirty, font, px);
    // 4. one column per speaker whose head projects this frame
    let m = 0;
    order = [];
    for (let i = 0; i < nS; i++) {
      const st = book.stacks[i]!;
      const list = perStack[i]!;
      let w = 0;
      let h = 0;
      for (let j = 0; j < list.length; j++) {
        const s = byKey.get(list[j]!.key)!;
        geometry(s, px);
        skin(s, f, nine, tail);
        w = Math.max(w, s.bw * px);
        h += s.bh * px + (j > 0 ? GAP * px : 0);
      }
      const a = f.byPid.get(st.pid);
      if (!a) {
        // drawn (pruned above otherwise) but off the canvas right now: keep them, draw nothing
        for (const b of list) {
          const s = byKey.get(b.key)!;
          s.onScreen = false;
          setShown(s.el.box, s.st, false, stats);
        }
        continue;
      }
      const base = stackBase(a.label, a.head, px, baseBuf);
      if (a.stackTop !== null) base.y = Math.min(base.y, a.stackTop - px); // over the speaker's person pins
      const it = (items[m] ??= { x: 0, y: 0, w: 0, h: 0, tail: 0 });
      it.x = base.x;
      it.y = base.y;
      it.w = w;
      it.h = h + TAIL_ROWS * px;
      it.tail = TAIL_ROWS * px;
      col[m++] = i;
    }
    col.length = m;
    layoutBubbles(items, m, f.w, px, boxes, outs, 200);
    // 5. place each column: newest at the bottom with the tail, older ones above, all centred on the column
    for (let k = 0; k < m; k++) {
      const i = col[k]!;
      const list = perStack[i]!;
      const o = outs[k]!;
      const it = items[k]!;
      const cx = o.left + it.w / 2;
      let bottom = o.top + it.h - TAIL_ROWS * px;
      const column: Slot[] = [];
      for (let j = 0; j < list.length; j++) {
        const b = list[j]!;
        const s = byKey.get(b.key)!;
        const bw = s.bw * px;
        const tLeft = Math.round(cx - bw / 2);
        const tTop = Math.round(bottom - s.bh * px);
        bottom = tTop - GAP * px;
        s.left = glide(s.left, tLeft, dt, f.still);
        s.top = glide(s.top, tTop, dt, f.still);
        s.onScreen = true;
        const alpha = bubbleAlpha(b, now, f.still);
        s.alpha = alpha;
        const q = Math.round(alpha * ALPHA_STEPS) / ALPHA_STEPS;
        if (q !== s.opacity) {
          s.opacity = q;
          setStyle(s.el.box, 'opacity', String(q), stats);
        }
        // the tail: newest bubble only, over the speaker while it fits under the box
        const tailX = j === 0 && o.tailX >= 0 ? Math.max(3 * px, Math.min(bw - 3 * px, Math.round(o.left + o.tailX - s.left))) : -1;
        placeTail(s, tailX, px);
        place(s.el.box, s.st, Math.round(s.left), Math.round(s.top), stats);
        setShown(s.el.box, s.st, true, stats);
        nextShown.push(s);
        column.push(s);
      }
      for (let j = column.length - 1; j >= 0; j--) order.push(column[j]!); // oldest (top) first
    }
    // 6. hide what was shown last frame and is not drawn now (released, or its speaker off the canvas)
    for (const s of shownSlots) if (!s.onScreen || s.key === '') setShown(s.el.box, s.st, false, stats);
    const t = shownSlots;
    shownSlots = nextShown;
    nextShown = t;
    nextShown.length = 0;
    // 7. the poofs (FX canvas, under the bubbles)
    for (let i = poofs.length - 1; i >= 0; i--) {
      const p = poofs[i]!;
      const fi = Math.floor(((now - p.t0) / 1000) * POOF.fps);
      if (fi >= POOF.frames) {
        poofs.splice(i, 1);
        continue;
      }
      f.fx.blit(atlas.frame('events', `poof_${f.still ? 0 : fi}`, f.night), p.x, p.y, POOF.ax, POOF.ay, f.still ? 1 - fi / POOF.frames : 1);
    }
  }

  return {
    update,
    intake: () => ({ ...intake, speakers: book.stacks.length, shownN: shownSlots.length, poofs: poofs.length }),
    shown() {
      const px = surface.fx.px;
      const out: BubbleShown[] = [];
      for (const s of order) {
        if (s.key === '' || !s.onScreen) continue;
        const p = surface.toPage(Math.round(s.left), Math.round(s.top));
        out.push({ pid: s.pid, text: s.text, alpha: s.alpha, box: { x: p.x, y: p.y, width: s.bw * px, height: s.bh * px } });
      }
      return out;
    },
    destroy() {
      for (const off of offs) off();
      book.clear();
      for (const s of slots) s.el.box.remove();
      stats.content += slots.length;
      slots.length = 0;
      byKey.clear();
      free.length = 0;
      shownSlots.length = 0;
      order = [];
      poofs.length = 0;
      if (probe) {
        probe.remove();
        stats.content++;
        probe = null;
      }
    },
  };
}

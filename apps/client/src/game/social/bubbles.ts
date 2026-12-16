// Chat speech bubbles over avatars (v2.2) — the Phaser side. Logic + rules: ./speech.ts.
//
// Contract with TownScene: created once in create(); update() every frame after the avatars have
// been posed (cheap no-op while nothing is shown); destroy() on shutdown.
//
// Talk modes: each chat line is its own bubble (5 s); a speaker shows up to 3 stacked, newest at the bottom with
// the tail; a 4th pops the topmost with the fx-sheet poof; a line this viewer could not read (`chat:hidden`, a
// whisper out of range) shows as a small "…" bubble.
//
// Secrecy: input is only the `chat:message` / `chat:hidden` events this client already received; a bubble is drawn
// only over an avatar `anchorOf` says we are rendering right now (same place), and disappears when
// that avatar does. Nothing is sent anywhere. Text is drawn with Phaser Text (canvas fillText).
import type * as Phaser from 'phaser';
import type { ChatHidden, ChatMessage } from '@ct/protocol';
import type { RoomConnection } from '../../net/room';
import { serverNow } from '../../net/serverTime';
import { reducedMotion } from '../fx/motion';
import { bubbleAlpha, bubblesOf, SPEECH, SpeechBook, stackBubbles, type BubbleBox, type SpeechBubble } from './speech';

/** Something with the geometry of an avatar's name label (origin 0.5, 1): we stack above it. */
export interface LabelAnchor {
  readonly x: number;
  readonly y: number;
  readonly displayHeight: number;
}

export interface SpeechCtx {
  conn: RoomConnection;
  /** The name label of a pid whose avatar is drawn right now (incl. yourself), else null. */
  anchorOf(pid: string): LabelAnchor | null;
  /** This client's own pid: your own bubble is never the one that gives way. */
  myPid(): string | null;
  /** The low render tier is active (fewer bubbles). */
  lowTier(): boolean;
  /** Canvas px per CSS px (low tier draws the canvas smaller; default 1). */
  renderScale?(): number;
}

export interface SpeechLayer {
  update(): void;
  destroy(): void;
  /** Test/debug only (allocates): the bubbles drawn right now, oldest first, with their world-px boxes. */
  shown(): { pid: string; text: string; alpha: number; x: number; y: number; w: number; h: number }[];
}

// Above the name labels (5200) and the night layer (5000), below the letterbox mask (5300).
const DEPTH = 5250;
const FONT = '"Alegreya Sans", "Segoe UI", system-ui, sans-serif';
/** On-screen sizes (CSS px). */
const FONT_CSS = 12;
const PAD_X_CSS = 5;
const PAD_Y_CSS = 3;
/** Gap between the name label and the tail tip (CSS px). */
const GAP_CSS = 1;
// Gothic UI palette (ui/common/theme.css): panel ink, brass edge, parchment text.
const C_PANEL = 0x211f2c;
const C_EDGE = 0x8a7448;
const C_HI = 0x343042;
const C_SHADOW = 0x0b0812;
const C_TEXT = '#e4d8ba';

interface Slot {
  g: Phaser.GameObjects.Graphics;
  t: Phaser.GameObjects.Text;
  /** The bubble this slot shows ('' = free). */
  key: string;
  pid: string;
  text: string;
  /** Text style last applied (resolution, font px). */
  res: number;
  font: number;
  /** Box geometry last drawn (w, h, unit, tail x). */
  dw: number;
  dh: number;
  du: number;
  dt: number;
  alpha: number;
  /** Box size (world px) incl. border, excluding the tail. */
  w: number;
  h: number;
  /** Current (gliding) top-left, world px; NaN = not placed yet. */
  x: number;
  y: number;
  on: boolean;
}

/** A pushed-up bubble glides to its new place with this time constant (ms); reduced motion snaps. */
const GLIDE_MS = 70;

export function createSpeechLayer(scene: Phaser.Scene, ctx: SpeechCtx): SpeechLayer {
  const book = new SpeechBook();
  const slots: Slot[] = [];
  const byKey = new Map<string, Slot>();
  const free: Slot[] = [];
  const boxes: BubbleBox[] = [];
  const perStack: SpeechBubble[][] = [];
  const liveKeys = new Set<string>();
  let shownSlots: Slot[] = [];
  let order: Slot[] = [];
  let lastNow = 0;
  const visible = (pid: string) => ctx.anchorOf(pid) !== null;
  const cap = () => (ctx.lowTier() ? SPEECH.maxBubblesLow : SPEECH.maxBubbles);
  const stale = (at: unknown) => typeof at === 'number' && serverNow() - at > SPEECH.staleMs;

  const offs = [
    ctx.conn.events.on('chat:message', (m: ChatMessage) => {
      if (stale(m.at)) return;
      book.add(m, performance.now(), visible, cap(), ctx.myPid());
    }),
    ctx.conn.events.on('chat:hidden', (h: ChatHidden) => {
      if (stale(h.at)) return;
      book.addHidden(h, performance.now(), visible, cap(), ctx.myPid());
    }),
  ];

  function slotFor(b: SpeechBubble): Slot {
    let s = byKey.get(b.key);
    if (s) return s;
    s = free.pop();
    if (!s) {
      const g = scene.add.graphics().setDepth(DEPTH).setVisible(false);
      const t = scene.add
        .text(0, 0, '', { fontFamily: FONT, fontSize: '8px', color: C_TEXT, align: 'center', lineSpacing: 0 })
        .setOrigin(0.5, 0.5)
        .setDepth(DEPTH + 0.5)
        .setVisible(false);
      s = { g, t, key: '', pid: '', text: '\0', res: 0, font: 0, dw: 0, dh: 0, du: 0, dt: 0, alpha: -1, w: 0, h: 0, x: NaN, y: NaN, on: false };
      slots.push(s);
    }
    s.key = b.key;
    s.pid = b.pid;
    s.x = s.y = NaN;
    byKey.set(b.key, s);
    return s;
  }

  function hide(s: Slot) {
    s.g.setVisible(false);
    s.t.setVisible(false);
    s.alpha = -1;
    s.on = false;
  }

  function release(s: Slot) {
    byKey.delete(s.key);
    hide(s);
    s.key = '';
    s.pid = '';
    free.push(s);
  }

  /** The events poof where a pushed-out bubble was (only when the Classic fx sheet has the animation). */
  function poof(s: Slot) {
    if (!s.on || !Number.isFinite(s.x) || !scene.anims.exists('fx#poof')) return;
    const spr = scene.add.sprite(s.x + s.w / 2, s.y + s.h / 2, 'fx').setDepth(DEPTH - 0.5);
    if (reducedMotion()) {
      scene.tweens.add({ targets: spr, alpha: 0, duration: SPEECH.poofMs, onComplete: () => spr.destroy() });
      return;
    }
    spr.play('fx#poof');
    spr.once('animationcomplete', () => spr.destroy());
  }

  const glide = (cur: number, target: number, dt: number, still: boolean) => {
    if (!Number.isFinite(cur) || still) return target;
    const next = cur + (target - cur) * Math.min(1, dt / GLIDE_MS);
    return Math.abs(next - target) < 0.25 ? target : next;
  };

  function update() {
    if (!book.stacks.length && !shownSlots.length && !book.poofs.length) return;
    const now = performance.now();
    const dt = lastNow ? Math.min(100, now - lastNow) : 16;
    lastNow = now;
    book.prune(now, visible);
    book.trim(cap(), ctx.myPid());
    const cam = scene.cameras.main;
    const zoom = cam.zoom; // canvas px per world px
    const css = zoom / Math.max(0.1, ctx.renderScale?.() ?? 1); // CSS px per world px
    const px = 1 / zoom; // one canvas px in world px
    const u = Math.max(1, Math.round(2 * (zoom / css))) * px; // border unit: ~2 CSS px, whole canvas px
    const res = Math.max(1, Math.ceil(zoom * (window.devicePixelRatio || 1)));
    const fontPx = Math.max(3, FONT_CSS / css);
    const still = reducedMotion();
    const nS = book.stacks.length;

    // 0. this frame's bubbles (newest first per speaker); poofs for the ones pushed out
    liveKeys.clear();
    for (let i = 0; i < nS; i++) for (const b of bubblesOf(book.stacks[i]!, (perStack[i] ??= []))) liveKeys.add(b.key);
    for (const p of book.drainPoofs()) {
      const s = byKey.get(p.key);
      if (s) poof(s);
    }
    for (const s of [...byKey.values()]) if (!liveKeys.has(s.key)) release(s);

    // 1. text + size (only when the text or the zoom changed); one column box per speaker
    for (let i = 0; i < nS; i++) {
      const list = perStack[i]!;
      let w = 0;
      let h = 0;
      for (let j = 0; j < list.length; j++) {
        const b = list[j]!;
        const s = slotFor(b);
        let dirty = false;
        if (s.res !== res || Math.abs(s.font - fontPx) > 1e-3) {
          s.res = res;
          s.font = fontPx;
          s.t.setStyle({ fontFamily: FONT, fontSize: `${fontPx}px`, color: C_TEXT, align: 'center', resolution: res });
          dirty = true;
        }
        if (s.text !== b.text) {
          s.text = b.text;
          s.t.setText(b.text);
          dirty = true;
        }
        if (dirty) {
          s.w = Math.ceil((s.t.width + 2 * (PAD_X_CSS / css) + 2 * u) / px) * px;
          s.h = Math.ceil((s.t.height + 2 * (PAD_Y_CSS / css) + 2 * u) / px) * px;
        }
        w = Math.max(w, s.w);
        h += s.h + (j > 0 ? 2 * u : 0);
      }
      const a = ctx.anchorOf(book.stacks[i]!.pid)!; // pruned above: present
      const box = (boxes[i] ??= { x: 0, y: 0, w: 0, h: 0, lift: 0 });
      box.x = a.x;
      box.y = a.y - a.displayHeight - GAP_CSS / css;
      box.w = w;
      box.h = h + 2 * u; // + tail
    }
    // 2. a newer speaker's column climbs above an older one it would cover
    stackBubbles(boxes, nS, 2 * u, 200 / css);
    // 3. place: per column, newest at the bottom with the tail, older ones above (clamped into the view)
    const view = cam.worldView;
    const next: Slot[] = [];
    order = [];
    let depth = DEPTH;
    for (let i = 0; i < nS; i++) {
      const list = perStack[i]!;
      const box = boxes[i]!;
      const lifted = box.lift > 0.5;
      let bottom = box.y - box.lift - 2 * u; // above the tail
      const column: Slot[] = [];
      for (let j = 0; j < list.length; j++) {
        const b = list[j]!;
        const s = byKey.get(b.key)!;
        let cx = box.x;
        const half = s.w / 2;
        if (view.width > 2 * half) cx = Math.min(view.right - half - u, Math.max(view.left + half + u, cx));
        const left = Math.round((cx - half) / px) * px;
        const top = Math.round((bottom - s.h) / px) * px;
        bottom = top - 2 * u;
        const tailX = j === 0 && !lifted ? Math.round((box.x - left) / u) * u : -1;
        if (s.dw !== s.w || s.dh !== s.h || s.du !== u || s.dt !== tailX) {
          s.dw = s.w;
          s.dh = s.h;
          s.du = u;
          s.dt = tailX;
          drawBox(s.g, s.w, s.h, u, tailX);
        }
        s.x = glide(s.x, left, dt, still);
        s.y = glide(s.y, top, dt, still);
        const gx = Math.round(s.x / px) * px;
        const gy = Math.round(s.y / px) * px;
        s.g.setPosition(gx, gy);
        s.t.setPosition(gx + s.w / 2, gy + s.h / 2);
        const alpha = bubbleAlpha(b, now, still);
        if (Math.abs(alpha - s.alpha) > 0.01) {
          s.alpha = alpha;
          s.g.setAlpha(alpha);
          s.t.setAlpha(alpha);
        }
        depth += 0.01;
        if (s.g.depth !== depth) {
          s.g.setDepth(depth);
          s.t.setDepth(depth + 0.005);
        }
        if (!s.g.visible) {
          s.g.setVisible(true);
          s.t.setVisible(true);
        }
        s.on = true;
        next.push(s);
        column.push(s);
      }
      for (let j = column.length - 1; j >= 0; j--) order.push(column[j]!); // oldest (top) first
    }
    for (const s of shownSlots) if (s.key !== '' && !next.includes(s)) hide(s);
    shownSlots = next;
  }

  return {
    update,
    shown: () => order.filter((s) => s.key !== '' && s.on).map((s) => ({ pid: s.pid, text: s.text, alpha: s.alpha, x: s.g.x, y: s.g.y, w: s.w, h: s.h })),
    destroy() {
      for (const off of offs) off();
      book.clear();
      for (const s of slots) {
        s.g.destroy();
        s.t.destroy();
      }
      slots.length = 0;
      byKey.clear();
      free.length = 0;
      boxes.length = 0;
      shownSlots = [];
      order = [];
    },
  };
}

/**
 * Pixel-art bubble at (0,0): drop shadow, brass edge with notched corners, ink panel, a top
 * highlight, and (unless tailX < 0) a two-step tail under the box pointing down at tailX.
 */
function drawBox(g: Phaser.GameObjects.Graphics, w: number, h: number, u: number, tailX: number) {
  g.clear();
  const tail = tailX >= 0;
  const tx = Math.min(w - 3 * u, Math.max(3 * u, tailX));
  // shadow (one unit down-right)
  g.fillStyle(C_SHADOW, 0.5);
  g.fillRect(2 * u, h, w - 2 * u, u);
  g.fillRect(w, 2 * u, u, h - u);
  if (tail) g.fillRect(tx, h + u, 2 * u, 2 * u);
  // edge (corners notched)
  g.fillStyle(C_EDGE, 1);
  g.fillRect(u, 0, w - 2 * u, h);
  g.fillRect(0, u, w, h - 2 * u);
  // panel
  g.fillStyle(C_PANEL, 0.96);
  g.fillRect(u, u, w - 2 * u, h - 2 * u);
  g.fillStyle(C_HI, 1);
  g.fillRect(2 * u, u, w - 4 * u, u);
  if (!tail) return;
  // tail: open the bottom edge, then two stepped rows down to a point
  g.fillStyle(C_EDGE, 1);
  g.fillRect(tx - 2 * u, h, 4 * u, u);
  g.fillRect(tx - u, h + u, 2 * u, u);
  g.fillStyle(C_PANEL, 0.96);
  g.fillRect(tx - u, h - u, 2 * u, 2 * u);
}

import { describe, expect, it } from 'vitest';
import { homeTips, type TipView } from '../src/ui/hud/tips';

const view = (o: { phase?: string; mode?: string; role?: object | null; alive?: boolean }) =>
  ({ phase: o.phase ?? 'night', storytellerMode: o.mode ?? 'human', you: { alive: o.alive ?? true, ghostVoteAvailable: true, role: o.role ?? null } }) as unknown as TipView;
const all = (v: TipView, touch = false) => homeTips(v, touch).map((t) => `${t.title}: ${t.text}`).join('\n');

describe('homeTips', () => {
  it('starts with what is happening now', () => {
    expect(homeTips(view({}), false)[0]!.title).toBe('It is night');
    expect(homeTips(view({ phase: 'bedtime' }), false)[0]!.title).toBe('You are home');
    expect(all(view({ mode: 'auto' }))).not.toMatch(/Storyteller visits/);
  });
  it('explains your own character once you have one, and nothing before', () => {
    expect(all(view({ role: { character: 'chef', alignment: 'good', characterType: 'townsfolk' } }))).toMatch(/You are the Chef[\s\S]*You are Good/);
    expect(all(view({ phase: 'setup' }))).not.toMatch(/You are (the|Good|Evil)/);
  });
  it('names keys only on a computer', () => {
    expect(all(view({}))).toMatch(/press T/);
    expect(all(view({}), true)).not.toMatch(/press [A-Z]\b/);
  });
});

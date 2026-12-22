// (online grimoire) Swapping two seats before the first night.
import { describe, expect, it } from 'vitest';
import { swapCommand } from '../src/ui/storyteller/swap';

const g = (seat: number, character: string, believedCharacter = character, isRedHerring = false) => ({ seat, character, believedCharacter, isRedHerring }) as never;
const view = { demonBluffs: ['monk', 'mayor', 'slayer'], grimoire: [g(0, 'fortune_teller'), g(1, 'drunk', 'chef'), g(2, 'imp'), g(3, 'baron'), g(4, 'empath', 'empath', true)] } as never;

describe('swapCommand', () => {
  it('trades the two characters and nobody else’s', () => {
    const c = swapCommand(view, 0, 2) as { assignments: { seat: number; character: string }[] };
    expect(Object.fromEntries(c.assignments.map((a) => [a.seat, a.character]))).toEqual({ 0: 'imp', 2: 'fortune_teller', 1: 'drunk', 3: 'baron', 4: 'empath' });
  });
  it('the Drunk keeps believing the same out-of-play character; the red herring follows its character', () => {
    expect(swapCommand(view, 0, 1)).toMatchObject({ drunkBelievesSeatCharacter: 'chef', redHerringSeat: 4 });
    expect(swapCommand(view, 4, 2)).toMatchObject({ redHerringSeat: 2 });
  });
});

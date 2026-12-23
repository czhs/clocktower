import type { StCommand, StorytellerGameView } from '@ct/protocol';

/** Before the first night: two seats trade characters, as ONE command (one undo). What the Drunk believes and
 *  the red herring go with the character, so the Drunk never ends up believing a character that is in play. */
export function swapCommand(view: Pick<StorytellerGameView, 'grimoire' | 'demonBluffs'>, a: number, b: number): StCommand {
  const to = (s: number) => (s === a ? b : s === b ? a : s);
  const drunk = view.grimoire.find((g) => g.character === 'drunk');
  const herring = view.grimoire.find((g) => g.isRedHerring);
  return {
    type: 'assign_characters',
    assignments: view.grimoire.map((g) => ({ seat: to(g.seat), character: g.character })),
    demonBluffs: view.demonBluffs,
    allowNonstandard: true,
    ...(drunk ? { drunkBelievesSeatCharacter: drunk.believedCharacter } : {}),
    ...(herring ? { redHerringSeat: to(herring.seat) } : {}),
  };
}

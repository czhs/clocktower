// The tips shown to a player who is in their own home: what is happening, then how things work. Pure, so tested.
import { CHARACTER_INFO, type PlayerGameView } from '@ct/protocol';

export interface HomeTip {
  title: string;
  text: string;
}

export type TipView = Pick<PlayerGameView, 'phase' | 'storytellerMode'> & { you: Pick<PlayerGameView['you'], 'alive' | 'role' | 'ghostVoteAvailable'> };

export function homeTips(view: TipView, touch: boolean): HomeTip[] {
  const { you, phase } = view;
  const auto = view.storytellerMode === 'auto';
  const night = phase === 'night' || phase === 'first_night';
  const key = (k: string) => (touch ? '' : ` (or press ${k})`);
  const tips: HomeTip[] = [];
  const add = (title: string, text: string) => tips.push({ title, text });

  // What is happening right now comes first.
  if (night)
    add(
      'It is night',
      auto
        ? 'Stay home until dawn. If your character acts tonight, a question appears on the right: answer it there.'
        : 'Stay home until dawn. The Storyteller visits some players in turn. If they need a choice from you, a question appears on the right.',
    );
  else if (phase === 'bedtime') add('You are home', 'Nothing else to do: night falls once everyone is in their own house.');
  else if (phase === 'dawn') add('Dawn is near', 'Soon you will hear who died in the night. Then everyone can leave home and talk.');
  else if (phase === 'setup') add('This is your home', 'You come back here every night. Your character arrives when the first night falls.');
  else add('This is your home', 'It is yours for the whole game. By day, bring someone here for a private talk.');

  if (you.role) {
    add(`You are the ${CHARACTER_INFO[you.role.character].name}`, CHARACTER_INFO[you.role.character].ability);
    if (you.role.alignment === 'evil') add('You are Evil', 'Keep it secret, and pretend to be a good character. What you know about your team is on your character card, top left.');
    else add('You are Good', 'Find the Demon and vote to execute them. Share what you learn, but remember that the evil players are listening.');
  }
  if (!you.alive) add('You are dead, not out', you.ghostVoteAvailable ? 'You can still talk to everyone, and you have one vote left for the rest of the game.' : 'You can still talk to everyone and help your team win.');
  add('Your character card', `Open it at the top left${key('C')}. It shows your ability, everyone in town, and everything you were told in private.`);
  add('Private talks', 'Inside a house, only the people in it can hear you or read your chat. Walk into any house by day to talk in private.');
  add('Whispering', touch ? 'Outside, tap “Talking normally” to whisper: only people right next to you can hear or read you.' : 'Outside, press T to whisper: only people right next to you can hear or read you.');
  add('Notebook', `Write down what people claim${touch ? ' with the Notebook button at the bottom' : ' with the Notebook button, or press N'}. Nobody else can see it.`);
  add('Nominating', 'When nominations open, open your character card and press Nominate beside a name. You can do it once a day.');
  add('Voting', `Press Raise hand${key('H')} before the clock hand reaches you. The player with the most votes is executed, if at least half of the living voted for them.`);
  if (you.alive) add('If you die', 'You keep talking and playing, and you get one last vote to use whenever you like.');
  add('Look up a character', touch ? 'Menu, then Rules, lists what every character does. Use it to check what others claim.' : 'The Rules button, top right, lists what every character does. Use it to check what others claim.');
  return tips;
}

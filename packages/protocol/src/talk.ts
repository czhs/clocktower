import { z } from 'zod';

// Talk mode messages (normal / whispering). Rules and constants: talkShared.ts.

/** C2S `talk:mode`: switch whispering on / off (the client sends its choice again after every join). */
export const TalkModeMsg = z.object({ whisper: z.boolean() });

/**
 * C2S `talk:speaking`: the member is talking (on) / stopped (off), in either talk mode. Sent on
 * change and refreshed every TALK.speakingRefreshMs while on. The server relays it in
 * `talk:whisperers` to the people who can see the speaker, so the talking outline and glyph show
 * even for a viewer who has not joined voice (the voice connection is then the only other source).
 */
export const TalkSpeakingMsg = z.object({ on: z.boolean() });

/** S2C `talk:state`: ONLY to the member it describes. */
export interface TalkState {
  /** Whispering is switched on. */
  whisper: boolean;
  /** Whispering is in effect right now (switched on, outdoors, not at night). */
  active: boolean;
  /**
   * While active: the pids within whisper range (they hear your voice and read your chat). The
   * voice client allows exactly these listeners to subscribe to the microphone. Empty otherwise.
   */
  near: string[];
}

/**
 * S2C `talk:whisperers` (sent on change), about the members this viewer can see who are talking now:
 *   talking  whisperers it cannot hear (out of range): yellow outline, no glyph.
 *   heard    talkers it may hear (normal talk in its acoustic zone, or a whisperer with it in range):
 *            green outline + talking glyph, whether or not the viewer has joined voice.
 */
export interface TalkWhisperers {
  talking: string[];
  heard: string[];
}

/**
 * S2C `chat:hidden`: someone this viewer can see sent a chat line the viewer cannot read (out of
 * whisper range, or the Storyteller seeing into another room). Draws a "…" bubble; never the text.
 */
export interface ChatHidden {
  pid: string;
  /** The line's id (same as the audience's ChatMessage.id). */
  id: string;
  at: number;
}

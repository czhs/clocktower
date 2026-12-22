// Talk modes (normal / whispering) and chat bubble rules. Zod-free: re-exported as-is by both
// `@ct/protocol` and the browser entry `@ct/protocol/client`.
//
// Normal: unchanged. Outdoors everyone outside hears you (voice) and reads you (chat); inside a
// building only that room does.
// Whispering (toggled with T): only matters OUTDOORS outside the night phases. Only members within
// TALK.whisperRadiusTiles hear your voice and read your chat. Everyone else who can see you sees that
// you whisper: a yellow outline while you talk and a "…" bubble for each line. Inside a building,
// whispering is the same as talking normally.

export const TALK = {
  /** Whisper range (tiles, centre to centre). */
  whisperRadiusTiles: 3,
  /**
   * Voice only: a listener already in range stays in range until this many px beyond the radius,
   * so standing on the edge does not flicker the audio on and off. Chat uses the same live set.
   */
  whisperMarginPx: 8,
  /** A speech bubble hangs over the speaker's head this long (ms). */
  bubbleMs: 5000,
  /** Bubbles per speaker at once: a 4th line pops the oldest (topmost) one. */
  maxBubbles: 3,
  /**
   * A whispering speaker's "talking" flag expires after this long without a refresh (ms), so a
   * client that vanished mid-sentence does not stay outlined. The client refreshes it every
   * speakingRefreshMs while talking.
   */
  speakingTtlMs: 8000,
  speakingRefreshMs: 3000,
} as const;

/** Whisper radius in px for a layout tile size. */
export function whisperRadiusPx(tileSize: number): number {
  return TALK.whisperRadiusTiles * tileSize;
}

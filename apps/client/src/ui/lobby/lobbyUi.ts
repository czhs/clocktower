// Which waiting-room dialog is open (the toolbar's Share / Lobby buttons and the dock's character button open
// them; WaitingRoom draws them).
// Tiny and logic-free so the toolbar does not need the waiting-room code.
import { createStore } from '../../net/store';

export type LobbyDialog = 'share' | 'settings' | 'character' | null;

export const lobbyDialog = createStore<LobbyDialog>(null);

export function openLobbyDialog(d: Exclude<LobbyDialog, null>) {
  lobbyDialog.set(d);
}

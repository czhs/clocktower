// Table mode: in-memory code -> room registry (single process, like the lobby directory).
import { randomInt } from 'node:crypto';

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
export const MAX_TABLES = 200;

interface Entry {
  roomId: string;
  stAccountId: string;
}

class TableRegistry {
  private byCode = new Map<string, Entry>();
  get size() {
    return this.byCode.size;
  }
  newCode(): string {
    for (;;) {
      let c = '';
      for (let i = 0; i < 4; i++) c += LETTERS[randomInt(LETTERS.length)];
      if (!this.byCode.has(c)) return c;
    }
  }
  set(code: string, e: Entry) {
    this.byCode.set(code, e);
  }
  get(code: string): Entry | undefined {
    return this.byCode.get(code);
  }
  remove(code: string) {
    this.byCode.delete(code);
  }
}

export const tables = new TableRegistry();

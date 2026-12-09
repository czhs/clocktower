// Table mode HTTP: create a table (Storyteller) and issue join tickets. Signed-in accounts only.
import express from 'express';
import { matchMaker } from '@colyseus/core';
import { z } from 'zod';
import type { Services } from '../services.js';
import { currentAccount, currentSid, handler, HttpError, parseBody, rateLimit, requireAccount } from '../auth/http.js';
import { CHARACTER_INFO, type CharacterId } from '@ct/protocol';
import { tableBagProblems } from '@ct/rules';
import { MAX_TABLES, tables } from './registry.js';

const CreateTable = z.object({
  script: z.enum(['trouble-brewing', 'bad-moon-rising', 'sects-and-violets']),
  playerCount: z.number().int().min(5).max(15),
  storyId: z.string().max(40),
  characters: z.array(z.string().max(40)).max(15).optional(),
});

const CODE_RE = /^[A-Za-z]{4}$/;

export function tablesRouter(services: Services): express.Router {
  const r = express.Router();
  const auth = requireAccount(services);

  r.post(
    '/tables',
    auth,
    rateLimit(services.limits.createLobby, (_req, res) => currentAccount(res).id),
    handler(async (req, res) => {
      const body = parseBody(CreateTable, req.body);
      if (body.storyId === 'custom') {
        const bag = (body.characters ?? []) as CharacterId[];
        if (bag.some((c) => !(c in CHARACTER_INFO))) throw new HttpError(400, 'bad_request', 'Unknown character');
        const { errors } = tableBagProblems(bag, body.script, body.playerCount);
        if (errors.length) throw new HttpError(400, 'bad_request', errors.join('; '));
      }
      if (tables.size >= MAX_TABLES) throw new HttpError(503, 'internal', 'Too many tables open right now; try again later');
      const account = currentAccount(res);
      const code = tables.newCode();
      const room = await matchMaker.createRoom('table', { code, ...body, stAccountId: account.id, stName: account.displayName });
      tables.set(code, { roomId: room.roomId, stAccountId: account.id });
      res.status(201).json({ code });
    }),
  );

  r.post(
    '/tables/:code/ticket',
    auth,
    rateLimit(services.limits.ticket, (_req, res) => currentAccount(res).id),
    handler((req, res) => {
      const raw = String(req.params.code);
      const code = raw.toUpperCase();
      const t = CODE_RE.test(raw) ? tables.get(code) : undefined;
      if (!t) throw new HttpError(404, 'not_found', 'No table with that code');
      const account = currentAccount(res);
      const intent = account.id === t.stAccountId ? 'storyteller' : 'player';
      const { ticket } = services.tickets.issue({ accountId: account.id, lobbyId: `table:${code}`, intent, sid: currentSid(res) });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ roomId: t.roomId, ticket, code });
    }),
  );

  return r;
}

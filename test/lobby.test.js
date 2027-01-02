import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnnouncement, LOBBY_TAG } from '../public/lobby.js';
import { KINDS } from '../src/games.js';

const T = 1_800_000_000;
const announcement = (kind) => ({
  kind: 30078, pubkey: 'a'.repeat(64), created_at: T,
  tags: [['d', 'tri-d-chess/room/ABCDEFGH'], ['t', LOBBY_TAG], ['expiration', String(T + 120)]],
  content: JSON.stringify({ v: 1, code: 'ABCDEFGH', kind, hostColor: 'white', lang: 'en', name: 'x', status: 'open' }),
});

test('the lobby keeps the kind of every game the app can play', () => {
  for (const k of KINDS) assert.equal(parseAnnouncement(announcement(k), T)?.kind, k);
});

test('an unknown or partly matching kind falls back to trid', () => {
  for (const k of ['nope', 'shogi2', 'xchess', '', null]) assert.equal(parseAnnouncement(announcement(k), T)?.kind, 'trid');
});

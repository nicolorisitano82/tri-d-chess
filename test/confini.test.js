// Confini: map generator, rules, hidden information, and whole games played by the computer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateMap, clampSize, SIZE_MAX } from '../public/confini/map.js';
import { newGame, apply, viewFor, setValue, setsIn, winChance, seededRandom, countOf, armiesOf, incomeOf, missionProgress, mapOf } from '../public/confini/engine.js';
import { chooseAction, autoAction } from '../public/confini/ai.js';
import { cleanNick, validNick, uniqueNick } from '../public/nick.js';
import { parseAnnouncement } from '../public/lobby.js';

// --- maps ---
for (const size of [18, 24, 42, 67, SIZE_MAX]) for (const seed of ['AAAAAA', 'RISK22', 'ZZ9ZZ9']) {
  const m = generateMap(seed, size);
  assert.equal(m.territories.length, size);
  assert.equal(new Set(m.territories.map((t) => t.name)).size, size, 'names are unique');
  for (const t of m.territories) {
    assert.ok(t.adj.length >= 1 && t.loops[0].length > 8);
    for (const o of t.adj) assert.ok(m.territories[o].adj.includes(t.id), 'borders go both ways');
    for (const [x, y] of t.loops[0]) assert.ok(x > 0 && y > 0 && x < m.W && y < m.H);
  }
  const seen = new Set([0]);
  for (const t of seen) for (const o of m.territories[t].adj) seen.add(o);
  assert.equal(seen.size, size, 'every territory can be reached');
  assert.equal(m.continents.reduce((n, c) => n + c.territories.length, 0), size);
  assert.ok(m.continents.every((c) => c.territories.length >= 3 && c.bonus >= 2));
}
{ // same seed, same map, also when generated again from scratch
  const again = await import('../public/confini/map.js?again');
  assert.equal(JSON.stringify(again.generateMap('RISK22', 42)), JSON.stringify(generateMap('RISK22', 42)));
  const src = readFileSync(new URL('../public/confini/map.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.ok(!/Math\.(sin|cos|tan|atan2?|pow|exp|log\w*|hypot|cbrt|random)\b|\*\*/.test(src), 'only arithmetic that is exact everywhere');
  assert.equal(clampSize(10, 6), 30);
  assert.equal(clampSize(500, 2), SIZE_MAX);
}

// --- sets of cards (size 42: card % 3 = infantry, cavalry, artillery; 42 and 43 are jokers) ---
assert.equal(setValue([2, 5, 8], 42), 4);
assert.equal(setValue([0, 3, 6], 42), 6);
assert.equal(setValue([1, 4, 7], 42), 8);
assert.equal(setValue([0, 1, 2], 42), 10);
assert.equal(setValue([0, 3, 42], 42), 12);
assert.equal(setValue([0, 1, 42], 42), 0);
assert.equal(setValue([0, 42, 43], 42), 0);
assert.equal(setValue([0, 0, 0], 42), 0);
assert.equal(setsIn([0, 1, 2], 42, new Array(42).fill(1), 1)[0].value, 16, 'two more for each territory you hold');

// --- odds: one against one, 15 of 36; three dice each favour the defender ---
assert.ok(Math.abs(winChance(1, 1) - 15 / 36) < 1e-12);
assert.ok(winChance(3, 3) < 0.35 && winChance(20, 5) > 0.95 && winChance(200, 150) > 0);

// --- rules ---
const human = (n) => Array.from({ length: n }, (_, i) => ({ name: 'P' + i, kind: 'human' }));
{
  const rng = seededRandom('setup'), s = newGame({ seed: 'AAAAAA', size: 42, players: human(3) }, rng);
  assert.deepEqual([0, 1, 2].map((p) => countOf(s, p)), [14, 14, 14]);
  assert.equal(s.pool, 3);
  const first = s.turn, t = s.owner.indexOf(first);
  assert.throws(() => apply(s, (first + 1) % 3, { type: 'place', t }), /err.turn/);
  assert.throws(() => apply(s, first, { type: 'place', t: s.owner.indexOf((first + 1) % 3) }), /err.notYours/);
  for (const n of [0, -1, 1.5, 4, '1', NaN]) assert.throws(() => apply(s, first, { type: 'place', t, n }), /err.pool/);
  for (const bad of [null, {}, { type: 'place', t: 99 }, { type: 'place', t: '__proto__' }]) assert.throws(() => apply(s, first, bad));
  apply(s, first, { type: 'place', t, n: 3 });
  assert.equal(s.turn, (first + 1) % 3, 'three armies each, in turn');
  while (s.phase === 'setup') apply(s, s.turn, { type: 'place', t: s.owner.indexOf(s.turn), n: s.pool });
  assert.deepEqual([0, 1, 2].map((p) => armiesOf(s, p)), [35, 35, 35]);
  assert.equal(s.turn, first);
  assert.equal(s.pool, incomeOf(s, first));
}
const ready = (n = 3, opt = {}) => newGame({ seed: 'AAAAAA', size: 42, players: human(n), autoSetup: true, ...opt }, seededRandom('r' + n));
// dice that always favour the attacker or the defender: attack dice are rolled first
const fixed = (list) => { let i = 0; return () => (list[i++ % list.length] - 0.5) / 6; };
{
  const s = ready(), me = s.turn, foe = (me + 1) % 3, map = mapOf(s);
  s.owner.fill(me); s.armies.fill(1); s.players.forEach((p) => { p.mission = { k: 'all' }; });
  const to = 0, from = map.territories[0].adj[0], far = map.territories.find((t) => t.id !== to && !t.adj.includes(to)).id;
  const last = map.territories.find((t) => t.id !== to && t.id !== from && t.id !== far).id;
  s.owner[to] = foe; s.owner[last] = (me + 2) % 3; s.armies[from] = 6; s.armies[to] = 2; s.armies[far] = 5; s.phase = 'attack'; s.pool = 0;
  s.players[foe].cards = [3, 4];
  assert.throws(() => apply(s, me, { type: 'attack', from: far, to }), /err.notNear/);
  // equal dice: the defender wins
  apply(s, me, { type: 'attack', from, to }, fixed([4]));
  assert.deepEqual([s.armies[from], s.armies[to]], [4, 2]);
  s.armies[from] = 6;
  const ev = apply(s, me, { type: 'attack', from, to }, fixed([6, 6, 6, 1, 1]));
  assert.ok(ev.some((e) => e.k === 'battle' && e.taken) && ev.some((e) => e.k === 'out' && e.p === foe));
  assert.deepEqual(s.players[me].cards, [3, 4], 'the cards of an eliminated player');
  assert.deepEqual(s.pending, { from, to, min: 3, max: 5 });
  assert.throws(() => apply(s, me, { type: 'occupy', n: 2 }), /err.pool/);
  assert.throws(() => apply(s, me, { type: 'end' }), /err.occupy/);
  apply(s, me, { type: 'occupy', n: 4 });
  assert.deepEqual([s.armies[from], s.armies[to]], [2, 4]);
  apply(s, me, { type: 'end' });
  assert.equal(s.players[me].cards.length, 3, 'one card after a turn with a conquest');
  assert.equal(s.turn, (me + 2) % 3, 'eliminated players are skipped');
}
{ // missions: destroying somebody already destroyed by others becomes a land mission
  const s = ready(4), me = s.turn;
  s.players[me].mission = { k: 'kill', p: (me + 1) % 4 };
  s.players[(me + 1) % 4].alive = false; s.players[(me + 1) % 4].killedBy = (me + 2) % 4;
  assert.equal(missionProgress(s, me, s.players[me].mission).need, 24);
  s.players[(me + 1) % 4].killedBy = me;
  assert.deepEqual(missionProgress(s, me, s.players[me].mission), { have: 1, need: 1 });
  for (let n = 3; n <= 6; n++) for (let k = 0; k < 20; k++) newGame({ seed: 'AAAAAA', size: 42, players: human(n), autoSetup: true }, seededRandom(`m${n}${k}`)).players.forEach((p, i) => assert.ok(p.mission && !(p.mission.k === 'kill' && p.mission.p === i)));
}
{ // nobody sees other players' cards and missions, nor the deck
  const s = ready(3); s.players.forEach((p, i) => { p.cards = [i]; });
  for (const seat of [0, null]) {
    const v = viewFor(s, seat);
    assert.ok(!('deck' in v) && !('discard' in v) && !('frames' in v));
    v.players.forEach((p, i) => { assert.equal(p.hand, 1); assert.equal(p.cards === null, i !== seat); assert.equal(p.mission === null, i !== seat); });
  }
}
{ // two players: the neutral army never moves
  const s = ready(2);
  assert.deepEqual(s.players.map((p) => p.kind), ['human', 'human', 'neutral']);
  const first = s.turn;
  for (let k = 0; k < 4; k++) { while (s.phase === 'reinforce') apply(s, s.turn, { type: 'place', t: s.owner.indexOf(s.turn), n: s.pool }); apply(s, s.turn, { type: 'end' }); assert.ok(s.turn < 2); }
  assert.equal(s.turn, first);
}

// --- whole games: they finish, and armies and cards always add up ---
const styles = ['balanced', 'aggressive', 'cautious'];
const lengths = [];
for (const [n, size, missions] of [[2, 18, true], [3, 42, true], [4, 42, true], [6, 42, true], [5, 60, true], [6, 90, true], [3, 24, false]]) for (let g = 0; g < 2; g++) {
  const rng = seededRandom(`game${n}/${size}/${g}`);
  const s = newGame({ seed: 'GAME2' + 'AB'[g], size, missions, players: Array.from({ length: n }, (_, i) => ({ name: 'C' + i, kind: 'computer', level: 1 + ((i + g) % 5), style: styles[i % 3] })) }, rng);
  let steps = 0;
  while (s.phase !== 'over' && steps++ < 60000) {
    apply(s, s.turn, chooseAction(viewFor(s, s.turn), s.turn, rng), rng);
    assert.equal(s.deck.length + s.discard.length + s.players.reduce((k, p) => k + p.cards.length, 0), size + 2);
    assert.ok(s.armies.every((a, t) => a >= 1 || s.pending?.to === t));
  }
  assert.equal(s.phase, 'over', `${n} players on ${size} territories: the game ends`);
  lengths.push(`${n}p/${size}:${s.round}`);
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(s))), JSON.stringify(s), 'the state is plain JSON');
}
{ // a player out of time: the turn is completed for them
  const s = ready(3), me = s.turn;
  for (let k = 0; k < 50 && s.turn === me; k++) apply(s, me, autoAction(viewFor(s, me), me));
  assert.notEqual(s.turn, me);
}

// --- nicknames ---
assert.equal(cleanNick('  Ada\u202e \u200b  Byron\n'), 'Ada Byron');
assert.equal([...cleanNick('x'.repeat(40))].length, 24);
assert.ok(!validNick(' a ') && validNick('Al') && !validNick('\u200b\u200b'));
assert.equal(uniqueNick('Ada', ['Bob'], () => 'zzzzz'), 'Ada');
assert.equal(uniqueNick('Ada', ['aDA'], () => 'zzzzz'), 'Ada-zzzzz');
assert.equal(uniqueNick('x'.repeat(24), ['x'.repeat(24)], () => 'zzzzz').length, 24);

// --- the chess lobby lists every game under its own name ---
{
  const now = Math.floor(Date.now() / 1000);
  for (const kind of ['trid', 'xiangqi', 'cinese', 'shogi', 'tafl', 'dama-it']) {
    const room = parseAnnouncement({ kind: 30078, pubkey: 'x', created_at: now, tags: [['d', 'tri-d-chess/room/ABCDEFGH'], ['t', 'tri-d-chess-lobby'], ['expiration', String(now + 100)]],
      content: JSON.stringify({ v: 1, code: 'ABCDEFGH', kind, hostColor: 'white', status: 'open', name: 'Ada' }) });
    assert.equal(room.kind, kind);
  }
}
console.log('confini.test.js: all tests passed (rounds: ' + lengths.join(' ') + ')');

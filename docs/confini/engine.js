// Confini: rules engine. Italian-style world conquest (see RULES in rules.js) on any generated map.
// The state is plain JSON; only the host (or the page, in a local game) owns it and rolls the dice.
// Everybody else gets viewFor(state, seat): the same state without other players' cards and missions.
import { generateMap, rngFrom, hashSeed, clampSize } from './map.js';

export const COLORS = ['red', 'blue', 'green', 'yellow', 'violet', 'white'];
export const NEUTRAL = 'neutral';
export const MAX_PLAYERS = 6;
export const HAND_LIMIT = 7;        // with this many cards a set must be traded
export const SET_VALUES = { artillery: 4, infantry: 6, cavalry: 8, mixed: 10, joker: 12 };
const SYMBOLS = ['infantry', 'cavalry', 'artillery'];
const START_ARMIES = { 2: 40, 3: 35, 4: 30, 5: 25, 6: 20 };  // on 42 territories
const scale = (n, size) => Math.max(1, Math.round((n * size) / 42));

// cards: 0..size-1 show a territory, size and size+1 are the jokers
export const symbolOf = (card, size) => (card >= size ? 'joker' : SYMBOLS[card % 3]);

// armies for three cards, or 0 if they are not a set
export function setValue(cards, size) {
  if (!Array.isArray(cards) || cards.length !== 3 || new Set(cards).size !== 3) return 0;
  const sy = cards.map((c) => symbolOf(c, size)), plain = sy.filter((s) => s !== 'joker'), kinds = new Set(plain).size;
  if (plain.length === 3) return kinds === 1 ? SET_VALUES[plain[0]] : kinds === 3 ? SET_VALUES.mixed : 0;
  return plain.length === 2 && kinds === 1 ? SET_VALUES.joker : 0;
}
// every set in a hand, best first (with the 2 armies for each card of a territory you hold)
export function setsIn(cards, size, owner, seat) {
  const out = [];
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) for (let k = j + 1; k < cards.length; k++) {
    const set = [cards[i], cards[j], cards[k]], v = setValue(set, size);
    if (v) out.push({ cards: set, value: v + 2 * set.filter((c) => c < size && owner[c] === seat).length });
  }
  return out.sort((a, b) => b.value - a.value);
}

export const mapOf = (s) => generateMap(s.seed, s.size);
export const countOf = (s, seat) => s.owner.reduce((n, o) => n + (o === seat), 0);
export const armiesOf = (s, seat) => s.owner.reduce((n, o, t) => n + (o === seat ? s.armies[t] : 0), 0);
export const holdsContinent = (s, seat, c) => c.territories.every((t) => s.owner[t] === seat);
export function incomeOf(s, seat) {
  const land = Math.max(3, Math.floor(countOf(s, seat) / 3));
  return land + mapOf(s).continents.reduce((n, c) => n + (holdsContinent(s, seat, c) ? c.bonus : 0), 0);
}

const shuffle = (a, rng) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
// dice from the system's random generator, without bias
export const secureRandom = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
const rollDice = (n, rng) => Array.from({ length: n }, () => 1 + Math.floor(rng() * 6)).sort((a, b) => b - a);

// --- missions ----------------------------------------------------------------------------------
export const missionTarget = (size) => scale(24, size);
function dealMissions(map, players, rng) {
  const size = map.size, real = players.filter((p) => p.kind !== NEUTRAL);
  const pool = [{ k: 'land', n: missionTarget(size) }, { k: 'land2', n: scale(18, size) }];
  // pairs of continents worth between a third and a half of the map; three small ones count as "a + b + any other"
  const pairs = [];
  for (const a of map.continents) for (const b of map.continents) {
    if (a.id >= b.id) continue;
    const n = (a.territories.length + b.territories.length) / size;
    if (n >= 0.3 && n <= 0.48) pairs.push({ k: 'cont', c: [a.id, b.id], any: 0 });
    else if (n >= 0.18 && n < 0.3) pairs.push({ k: 'cont', c: [a.id, b.id], any: 1 });
  }
  pool.push(...shuffle(pairs, rng).slice(0, Math.max(4, real.length)));
  if (real.length > 2) players.forEach((p, i) => { if (p.kind !== NEUTRAL) pool.push({ k: 'kill', p: i }); });
  shuffle(pool, rng);
  return players.map((p, i) => {
    if (p.kind === NEUTRAL) return null;
    const at = pool.findIndex((m) => m.k !== 'kill' || m.p !== i);
    return at < 0 ? { k: 'land', n: missionTarget(size) } : pool.splice(at, 1)[0];
  });
}
// "destroy X" turns into "conquer N territories" when somebody else destroyed X
export function activeMission(s, seat, mission) {
  if (mission?.k === 'kill' && !s.players[mission.p].alive && s.players[mission.p].killedBy !== seat) return { k: 'land', n: missionTarget(s.size) };
  return mission;
}
export function missionProgress(s, seat, mission) { // { have, need }
  const m = activeMission(s, seat, mission), map = mapOf(s);
  if (!m || m.k === 'all') return { have: countOf(s, seat), need: s.size };
  if (m.k === 'land') return { have: countOf(s, seat), need: m.n };
  if (m.k === 'land2') return { have: s.owner.filter((o, t) => o === seat && s.armies[t] >= 2).length, need: m.n };
  if (m.k === 'kill') return { have: s.players[m.p].alive ? 0 : 1, need: 1 };
  const held = map.continents.filter((c) => holdsContinent(s, seat, c)).map((c) => c.id), named = m.c.filter((c) => held.includes(c)).length;
  return { have: named + Math.min(m.any, held.length - named), need: m.c.length + m.any };
}

// --- a new game -----------------------------------------------------------------------------------
// players: [{ name, kind: 'human' | 'computer', level, style }]
export function newGame({ seed, size, players, missions = true, autoSetup = false }, rng = secureRandom) {
  if (!Array.isArray(players) || players.length < 2 || players.length > MAX_PLAYERS) throw new Error('2 to 6 players');
  size = clampSize(size, players.length);
  const map = generateMap(seed, size);
  const mk = (p, i) => ({ name: p.name || '', kind: p.kind, level: p.level || 3, style: p.style || 'balanced', color: COLORS[i], alive: true, killedBy: null, cards: [], mission: null, left: 0, st: { won: 0, lost: 0, kills: 0, losses: 0, sets: 0 } });
  const list = players.map(mk);
  if (players.length === 2) list.push({ ...mk({ kind: NEUTRAL }, 2), color: NEUTRAL }); // two players: a third army that only defends itself
  const s = {
    v: 1, id: Math.floor(rng() * 1e9).toString(36), seed: map.seed, size, missions: !!missions, players: list, owner: new Array(size).fill(0), armies: new Array(size).fill(1),
    phase: 'setup', turn: 0, first: 0, round: 0, pool: 0, conquered: false, pending: null, deck: [], discard: [], winner: null, seq: 0, frames: [],
  };
  shuffle(map.territories.map((t) => t.id), rng).forEach((t, i) => { s.owner[t] = i % list.length; });
  list.forEach((p, i) => { p.left = Math.max(3, scale(START_ARMIES[players.length], size) - countOf(s, i)); });
  s.deck = shuffle(Array.from({ length: size + 2 }, (_, i) => i), rng);
  if (missions) dealMissions(map, list, rng).forEach((m, i) => { list[i].mission = m; });
  else list.forEach((p) => { if (p.kind !== NEUTRAL) p.mission = { k: 'all' }; });
  // the neutral army, and everybody's when asked, is spread at random, more along the borders
  list.forEach((p, i) => { if (autoSetup || p.kind === NEUTRAL) spread(s, map, i, rng); });
  s.first = s.turn = Math.floor(rng() * players.length);
  if (autoSetup) startTurn(s, s.turn, []);
  else s.pool = Math.min(3, list[s.turn].left);
  return s;
}
function spread(s, map, seat, rng) {
  const mine = map.territories.filter((t) => s.owner[t.id] === seat);
  const bag = mine.flatMap((t) => new Array(1 + t.adj.filter((o) => s.owner[o] !== seat).length).fill(t.id));
  for (const p = s.players[seat]; p.left > 0; p.left--) s.armies[bag[Math.floor(rng() * bag.length)]]++;
}

// --- turns ------------------------------------------------------------------------------------------
const plays = (p) => p.alive && p.kind !== NEUTRAL;
function nextSeat(s, from) { for (let k = 1; k <= s.players.length; k++) { const i = (from + k) % s.players.length; if (plays(s.players[i])) return i; } return from; }
const frame = (s) => { s.frames.push({ r: s.round, p: s.turn, b: s.owner.map((o, t) => o * 1000 + Math.min(999, s.armies[t])) }); if (s.frames.length > 600) s.frames.splice(1, 1); };
function startTurn(s, seat, ev) {
  s.turn = seat; s.phase = 'reinforce'; s.conquered = false; s.pending = null;
  s.pool = incomeOf(s, seat);
  s.turns = (s.turns || 0) + 1;
  s.round = Math.ceil(s.turns / Math.max(1, s.players.filter((p) => p.kind !== NEUTRAL).length));
  ev.push({ k: 'turn', p: seat, n: s.pool });
  frame(s);
  checkWin(s, ev);
}
function endTurn(s, ev) {
  if (s.conquered) {
    if (!s.deck.length) { s.deck = s.discard; s.discard = []; shuffle(s.deck, s.rng); }
    if (s.deck.length) { s.players[s.turn].cards.push(s.deck.pop()); ev.push({ k: 'card', p: s.turn }); }
  }
  startTurn(s, nextSeat(s, s.turn), ev);
}
function win(s, seat, ev, why) {
  s.phase = 'over'; s.winner = seat; s.why = why; s.pool = 0; s.pending = null;
  frame(s);
  ev.push({ k: 'win', p: seat, why });
}
// only the player whose turn it is can win
function checkWin(s, ev) {
  if (s.phase === 'over') return;
  const seat = s.turn, p = s.players[seat];
  if (s.players.filter(plays).length === 1) return win(s, seat, ev, 'last');
  const { have, need } = missionProgress(s, seat, p.mission);
  if (have >= need) win(s, seat, ev, 'mission');
}

const int = (n) => Number.isInteger(n);
const must = (ok, why) => { if (!ok) throw new Error(why); };

// Apply one action of the player in `seat`. Changes the state and returns the events to show.
// Error messages are keys of the page's translations (err.*).
export function apply(s, seat, a, rng = secureRandom) {
  must(a && typeof a === 'object', 'err.bad');
  must(s.phase !== 'over', 'err.over');
  must(seat === s.turn, 'err.turn');
  const map = mapOf(s), me = s.players[seat], ev = [], T = s.size;
  const terr = (t) => { must(int(t) && t >= 0 && t < T, 'err.bad'); return t; };
  // kept out of the JSON state: only needed while the action runs
  Object.defineProperty(s, 'rng', { value: rng, enumerable: false, configurable: true });
  switch (a.type) {
    case 'place': {
      must(s.phase === 'setup' || s.phase === 'reinforce', 'err.phase');
      must(s.phase === 'setup' || me.cards.length < HAND_LIMIT, 'err.mustTrade');
      const t = terr(a.t), n = a.n ?? 1;
      must(s.owner[t] === seat, 'err.notYours');
      must(int(n) && n >= 1 && n <= s.pool, 'err.pool');
      s.armies[t] += n; s.pool -= n;
      ev.push({ k: 'place', p: seat, t, n });
      if (s.phase === 'setup') {
        me.left -= n;
        if (s.pool === 0) {
          let next = s.turn;
          for (let k = 1; k <= s.players.length; k++) { const i = (s.turn + k) % s.players.length; if (plays(s.players[i]) && s.players[i].left > 0) { next = i; break; } }
          if (s.players[next].left > 0) { s.turn = next; s.pool = Math.min(3, s.players[next].left); } else startTurn(s, s.first, ev);
        }
      } else {
        if (s.pool === 0) s.phase = 'attack';
        checkWin(s, ev); // "with at least two armies each"
      }
      break;
    }
    case 'trade': {
      must(s.phase === 'reinforce', 'err.phase');
      must(!s.traded || s.traded !== s.turns || me.cards.length >= HAND_LIMIT, 'err.tradedOnce');
      must(Array.isArray(a.cards) && a.cards.length === 3 && a.cards.every((c) => me.cards.includes(c)), 'err.set');
      const v = setValue(a.cards, T);
      must(v > 0, 'err.set');
      const own = a.cards.filter((c) => c < T && s.owner[c] === seat).length, n = v + own * 2;
      me.cards = me.cards.filter((c) => !a.cards.includes(c));
      s.discard.push(...a.cards);
      s.pool += n; s.traded = s.turns; me.st.sets++;
      ev.push({ k: 'trade', p: seat, n, cards: a.cards.slice() });
      break;
    }
    case 'attack': {
      must(s.phase === 'attack', 'err.phase');
      must(!s.pending, 'err.occupy');
      const from = terr(a.from), to = terr(a.to);
      must(s.owner[from] === seat, 'err.notYours');
      must(s.owner[to] !== seat, 'err.ownTarget');
      must(map.territories[from].adj.includes(to), 'err.notNear');
      must(s.armies[from] > 1, 'err.oneArmy');
      const dice = a.dice == null ? 3 : a.dice, victim = s.owner[to], foe = s.players[victim];
      must(int(dice) && dice >= 1 && dice <= 3, 'err.bad');
      // to the end: keep rolling while three dice are possible (or as many as at the start, if fewer)
      const floor = a.all ? Math.min(3, s.armies[from] - 1) : 0;
      let la = 0, ld = 0, rolls = 0, last;
      do {
        const A = rollDice(Math.min(dice, s.armies[from] - 1), rng), D = rollDice(Math.min(3, s.armies[to]), rng);
        let x = 0, y = 0;
        for (let i = 0; i < Math.min(A.length, D.length); i++) if (A[i] > D[i]) y++; else x++; // ties: the defender wins
        s.armies[from] -= x; s.armies[to] -= y; la += x; ld += y; rolls++;
        last = { a: A, d: D };
      } while (a.all && s.armies[to] > 0 && s.armies[from] - 1 >= floor);
      me.st.losses += la; me.st.kills += ld; foe.st.losses += ld; foe.st.kills += la;
      const taken = s.armies[to] === 0;
      ev.push({ k: 'battle', p: seat, q: victim, from, to, a: last.a, d: last.d, la, ld, rolls, taken });
      if (!taken) break;
      s.owner[to] = seat; s.conquered = true; me.st.won++; foe.st.lost++;
      const max = s.armies[from] - 1, min = Math.min(last.a.length, max);
      s.pending = { from, to, min, max };
      if (countOf(s, victim) === 0) {
        foe.alive = false; foe.killedBy = seat;
        me.cards.push(...foe.cards); foe.cards = [];
        ev.push({ k: 'out', p: victim, by: seat });
      }
      if (min === max) occupy(s, seat, max, ev);
      break;
    }
    case 'occupy': {
      must(s.pending, 'err.phase');
      must(int(a.n) && a.n >= s.pending.min && a.n <= s.pending.max, 'err.pool');
      occupy(s, seat, a.n, ev);
      break;
    }
    case 'endAttack':
      must(s.phase === 'attack', 'err.phase'); must(!s.pending, 'err.occupy');
      s.phase = 'fortify';
      break;
    case 'fortify': {
      must(s.phase === 'attack' || s.phase === 'fortify', 'err.phase'); must(!s.pending, 'err.occupy');
      const from = terr(a.from), to = terr(a.to);
      must(from !== to && s.owner[from] === seat && s.owner[to] === seat, 'err.notYours');
      must(map.territories[from].adj.includes(to), 'err.notNear');
      must(int(a.n) && a.n >= 1 && a.n < s.armies[from], 'err.pool');
      s.armies[from] -= a.n; s.armies[to] += a.n;
      ev.push({ k: 'move', p: seat, from, to, n: a.n });
      checkWin(s, ev);
      if (s.phase !== 'over') endTurn(s, ev);
      break;
    }
    case 'end':
      must(s.phase === 'attack' || s.phase === 'fortify', 'err.phase'); must(!s.pending, 'err.occupy');
      endTurn(s, ev);
      break;
    default: throw new Error('err.bad');
  }
  s.seq++;
  return ev;
}
function occupy(s, seat, n, ev) {
  const { from, to } = s.pending;
  s.armies[from] -= n; s.armies[to] = n; s.pending = null;
  ev.push({ k: 'occupy', p: seat, from, to, n });
  checkWin(s, ev);
}

// What one player (or a spectator, seat null) may know.
export function viewFor(s, seat) {
  const over = s.phase === 'over', { deck, discard, frames, players, ...pub } = s;
  return {
    ...pub, owner: s.owner.slice(), armies: s.armies.slice(), pending: s.pending && { ...s.pending }, me: seat, deckLeft: deck.length,
    players: players.map((p, i) => ({ ...p, st: { ...p.st }, cards: i === seat ? p.cards.slice() : null, hand: p.cards.length, mission: i === seat || over ? p.mission : null })),
    ...(over ? { frames } : {}),
  };
}

// --- odds ---------------------------------------------------------------------------------------------
// chance that `a` attacking armies (one more stays behind) take a territory held by `d`
const LOSS = {};
function losses(a, d) { // probabilities of the attacker losing 0, 1, ... armies in one roll
  const id = a * 10 + d;
  if (LOSS[id]) return LOSS[id];
  const out = new Array(Math.min(a, d) + 1).fill(0), total = 6 ** (a + d), v = new Array(a + d);
  for (let i = 0; i < total; i++) {
    let x = i;
    for (let k = 0; k < a + d; k++) { v[k] = x % 6; x = Math.floor(x / 6); }
    const A = v.slice(0, a).sort((p, q) => q - p), D = v.slice(a).sort((p, q) => q - p);
    let lost = 0;
    for (let k = 0; k < out.length - 1; k++) if (A[k] <= D[k]) lost++;
    out[lost]++;
  }
  return (LOSS[id] = out.map((n) => n / total));
}
const ODDS = new Map();
export function winChance(a, d) {
  if (a <= 0) return 0;
  if (d <= 0) return 1;
  if (a > 60 || d > 60) { const k = 60 / Math.max(a, d); a = Math.max(1, Math.round(a * k)); d = Math.max(1, Math.round(d * k)); }
  const id = a * 100 + d;
  if (ODDS.has(id)) return ODDS.get(id);
  const p = losses(Math.min(3, a), Math.min(3, d)), n = p.length - 1;
  let sum = 0;
  for (let k = 0; k <= n; k++) sum += p[k] * winChance(a - k, d - (n - k));
  ODDS.set(id, sum);
  return sum;
}
// repeatable dice for tests
export const seededRandom = (seed) => rngFrom(hashSeed(seed));

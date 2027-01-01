// Computer player. chooseAction(view, seat) returns one action at a time from what that seat may
// know (viewFor), so it never looks at other players' cards or missions.
import { mapOf, setsIn, winChance, countOf, holdsContinent, activeMission, HAND_LIMIT } from './engine.js';

export const LEVELS = [1, 2, 3, 4, 5];
export const STYLES = ['balanced', 'aggressive', 'cautious'];
const NOISE = { 1: 6, 2: 3, 3: 1.2, 4: 0.4, 5: 0 };      // how much chance blurs its judgement
const COURAGE = { aggressive: 0.5, balanced: 0.62, cautious: 0.74 }; // winning chance it asks for
const KEEP = { aggressive: 1, balanced: 2, cautious: 3 };  // armies it likes to leave behind

function plan(v, seat) {
  const map = mapOf(v), level = v.players[seat].level, m = activeMission(v, seat, v.players[seat].mission);
  // how much each continent matters now: how close it is, how much it pays, whether the mission wants it
  const want = map.continents.map((c) => {
    const mine = c.territories.filter((t) => v.owner[t] === seat).length / c.territories.length;
    let w = mine * mine * 5 + (c.bonus / c.territories.length) * 2 - c.borders * 0.15;
    if (level >= 3 && m?.k === 'cont' && m.c.includes(c.id)) w += 4;
    return w;
  });
  const best = want.indexOf(Math.max(...want));
  const value = (t) => { // of taking an enemy territory
    const foe = v.owner[t], c = map.continents[map.territories[t].continent];
    let x = 1 + want[c.id] * 0.5 + (c.id === best ? 2 : 0);
    if (c.territories.every((o) => o === t || v.owner[o] === seat)) x += c.bonus * 1.4;
    if (level >= 3 && holdsContinent(v, foe, c)) x += c.bonus;
    const left = countOf(v, foe);
    if (level >= 4 && left <= 3 && v.players[foe].kind !== 'neutral') x += 2 + v.players[foe].hand * 1.2;
    if (m?.k === 'kill' && foe === m.p) x += 3.5;
    // fewer borders to defend afterwards
    x += map.territories[t].adj.filter((o) => v.owner[o] === seat).length * 0.4;
    return x;
  };
  return { map, level, style: v.players[seat].style, mission: m, want, best, value, foes: (t) => map.territories[t].adj.filter((o) => v.owner[o] !== seat) };
}

export function chooseAction(v, seat, rng = Math.random) {
  const P = plan(v, seat), { map, level, style, value, foes } = P;
  const noise = () => (rng() - 0.5) * NOISE[level];
  const mine = map.territories.map((t) => t.id).filter((t) => v.owner[t] === seat);
  const top = (list, score) => { let b = null, bs = -Infinity; for (const x of list) { const s = score(x); if (s > bs) { bs = s; b = x; } } return [b, bs]; };
  // the best target next to a territory, were it to hold `n` armies
  const chance = (t, n) => { let b = { s: -1, to: null, p: 0 }; for (const o of foes(t)) { const p = winChance(n - 1, v.armies[o]), s = p * value(o); if (s > b.s) b = { s, to: o, p }; } return b; };
  const threat = (t) => foes(t).reduce((n, o) => n + (v.armies[o] - 1), 0) / (v.armies[t] + 1);

  if (v.pending) {
    const { from, to, min, max } = v.pending, back = foes(from), ahead = foes(to);
    if (!back.length) return { type: 'occupy', n: max };
    if (!ahead.length) return { type: 'occupy', n: min };
    const keep = Math.min(max - min, KEEP[style] + (level >= 4 ? Math.floor(back.reduce((n, o) => Math.max(n, v.armies[o]), 0) / 3) : 0));
    return { type: 'occupy', n: chance(from, max).s > chance(to, max).s * 1.3 ? min : max - keep };
  }

  if (v.phase === 'setup' || v.phase === 'reinforce') {
    if (v.phase === 'reinforce') {
      const hand = v.players[seat].cards, sets = setsIn(hand, v.size, v.owner, seat);
      // good players wait for a richer set while the hand is short
      if (sets.length && v.traded !== v.turns && (hand.length >= 5 || sets[0].value >= (level >= 4 ? 8 : 4)) || hand.length >= HAND_LIMIT) return { type: 'trade', cards: sets[0].cards };
    }
    const border = mine.filter((t) => foes(t).length);
    const [t] = top(border.length ? border : mine, (b) => {
      const c = map.continents[map.territories[b].continent];
      const attack = chance(b, v.armies[b] + v.pool).s;
      const defend = threat(b) * (holdsContinent(v, seat, c) ? 2.5 : 0.5) * (style === 'cautious' ? 1.5 : 1);
      return attack * (style === 'aggressive' ? 1.3 : 1) + defend + (v.phase === 'setup' ? P.want[c.id] * 0.6 - v.armies[b] * 0.25 : 0) + noise();
    });
    return { type: 'place', t, n: v.phase === 'setup' ? Math.min(v.pool, level >= 3 ? 3 : 1) : level >= 3 && v.pool > 8 ? Math.ceil(v.pool * 0.6) : level >= 2 ? v.pool : Math.min(v.pool, 2) };
  }

  if (v.phase === 'attack') {
    let best = { s: 0 };
    for (const from of mine) {
      if (v.armies[from] < 2) continue;
      for (const to of foes(from)) {
        const p = winChance(v.armies[from] - 1, v.armies[to]);
        // once the card is safe, attack only when it is worth more; with huge armies, get moving
        let need = COURAGE[style] + (v.conquered ? 0.1 : 0) - (v.armies[from] > 25 ? 0.12 : 0) - Math.min(0.12, v.round / 400);
        if (value(to) > 8) need -= 0.1;
        if (p < need || (v.armies[from] <= 3 && v.conquered)) continue;
        const s = p * value(to) + noise();
        if (s > best.s) best = { s, from, to };
      }
    }
    if (best.from != null && !(level === 1 && v.conquered && rng() < 0.5)) return { type: 'attack', from: best.from, to: best.to, all: true };
    return { type: 'endAttack' };
  }

  // one move: the largest army with nothing to do, a step towards the nearest border that needs it
  const dist = new Map(), q = mine.filter((t) => foes(t).length);
  q.forEach((t) => dist.set(t, 0));
  for (let h = 0; h < q.length; h++) for (const o of map.territories[q[h]].adj) if (v.owner[o] === seat && !dist.has(o)) { dist.set(o, dist.get(q[h]) + 1); q.push(o); }
  const [from] = top(mine.filter((t) => v.armies[t] > 1 && !foes(t).length), (t) => v.armies[t] + noise());
  if (from != null && level > 1) {
    const [to] = top(map.territories[from].adj.filter((o) => v.owner[o] === seat && (dist.get(o) ?? 99) < (dist.get(from) ?? 99)), (o) => threat(o) + chance(o, v.armies[o]).s);
    let n = v.armies[from] - 1;
    if (P.mission?.k === 'land2' && n > 1) n--; // that mission wants two armies everywhere
    if (to != null) return { type: 'fortify', from, to, n };
  }
  return { type: 'end' };
}

// Used when a player's time runs out: finish what must be finished, then pass.
export function autoAction(v, seat) {
  if (v.pending || v.phase === 'setup' || v.phase === 'reinforce') return chooseAction(v, seat);
  return { type: 'end' };
}

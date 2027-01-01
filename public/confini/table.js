// The table: owns the game state, plays the computer's turns and keeps the turn clock.
// Used for local games and by the host of a room. No DOM and no network here.
import { newGame, apply, viewFor } from './engine.js';
import { chooseAction, autoAction } from './ai.js';

const PACE = { setup: 140, place: 420, attack: 900, other: 520 };

// onChange(events) is called after every action; isAway(seat) says that a human is not connected.
export function createTable({ onChange = () => {}, isAway = () => false } = {}) {
  let s = null, timer = null, clock = 0, deadline = 0, turnKey = '', paused = false, closed = false;

  // in the initial placement each group of three armies is a turn of its own
  const keyOf = () => (s.phase === 'setup' ? `setup/${s.turn}/${s.players[s.turn].left}` : `turn/${s.turns}`);
  const byComputer = () => s.players[s.turn].kind === 'computer' || isAway(s.turn);
  const late = () => !!deadline && Date.now() >= deadline;

  function changed(ev) {
    if (closed) return;
    if (s.phase === 'over') deadline = 0;
    else if (s.phase !== 'setup' || s.pool === Math.min(3, s.players[s.turn].left)) {
      const k = keyOf();
      if (k !== turnKey) { turnKey = k; deadline = clock && s.players[s.turn].kind === 'human' ? Date.now() + clock * 1000 : 0; }
    }
    onChange(ev);
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if (closed || paused || !s || s.phase === 'over') return;
    const auto = byComputer(), due = late();
    if (!auto && !due) { if (deadline) timer = setTimeout(schedule, Math.max(50, deadline - Date.now())); return; }
    const pace = s.phase === 'setup' ? PACE.setup : due ? 150 : s.phase === 'attack' ? PACE.attack : s.phase === 'reinforce' ? PACE.place : PACE.other;
    timer = setTimeout(() => {
      if (closed || paused || s.phase === 'over' || !(byComputer() || late())) return schedule(); // somebody came back meanwhile
      const seat = s.turn, view = viewFor(s, seat);
      let ev;
      try { ev = apply(s, seat, late() && !byComputer() ? autoAction(view, seat) : chooseAction(view, seat)); }
      catch (e) { console.error('computer', e); ev = apply(s, seat, autoAction(view, seat)); }
      changed(ev);
    }, pace);
  }

  return {
    get state() { return s; },
    get paused() { return paused; },
    // ms left to the player whose turn it is, or null without a clock
    left: () => (deadline ? Math.max(0, deadline - Date.now()) : null),
    start(cfg, players) { s = newGame({ ...cfg, players }); clock = cfg.clock || 0; paused = false; turnKey = ''; changed([{ k: 'start' }]); },
    restore(state, cfg = {}) { s = state; clock = cfg.clock || 0; turnKey = ''; changed([]); },
    act(seat, a) { const ev = apply(s, seat, a); changed(ev); return ev; },
    view: (seat) => viewFor(s, seat),
    // a player gives up: the computer takes their place, so the others can go on
    replaceByComputer(seat) { const p = s?.players[seat]; if (!p || p.kind !== 'human') return; p.kind = 'computer'; p.level = 3; p.gaveUp = true; changed([{ k: 'gaveUp', p: seat }]); },
    rename(seat, name) { if (s?.players[seat]) s.players[seat].name = name; },
    pause(on) { paused = on; changed([]); },
    wake: schedule,
    close() { closed = true; clearTimeout(timer); },
  };
}

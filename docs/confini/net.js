// Rooms for 2 to 6 players, peer to peer and with no game server: the same base as the chess rooms
// (Trystero over public Nostr relays to meet, WebRTC to play, lobby.js to list public rooms).
//
// The player who opens the room is the host: their page owns the state, rolls the dice and checks
// every action. Each player receives only what they may know (engine.js, viewFor). If the host's
// page is reloaded it can reopen the same room, and everybody finds their seat again.
//
// Protocol (one action "msg", JSON):
//   newcomer → all    {t:'hello', watch, name, token}   token: a secret that gives a seat back after a reconnection
//   host → each       {t:'room', cfg, seats:[{name,kind,level,style,on,id}], you, watchers, started}
//   host → each       {t:'game', view, ev, left}        after every action; `left` = ms on the turn clock
//   player → host     {t:'act', a}                      an action of engine.js; refused ones get {t:'err', m, view}
//   player → host     {t:'bye'} | {t:'rename', name} | {t:'again'}     leaves for good | new nickname | would play again
//   host → each       {t:'closed'} | {t:'kicked'}
//   player → all      {t:'chat', text} | {t:'react', r}   see ../chat.js
import { joinRoom, selfId } from '@trystero-p2p/nostr';
import { schnorr } from '@noble/secp256k1';
import { createLobby } from './shared/lobby.js';
import { cleanNick, validNick, uniqueNick } from './shared/nick.js';
import { createTable } from './table.js';
import { SEED_RE, SIZE_MIN, SIZE_MAX, clampSize } from './map.js';
import { MAX_PLAYERS } from './engine.js';

const APP_ID = 'confini-v1';
const TOKEN_KEY = 'confini.token', ROOM_KEY = 'confini.room';
const AWAY_MS = 20000;      // a player who drops: then the computer moves for them until they are back
const KEEP_MS = 12 * 3600e3; // how long an interrupted room can be reopened
export const CODE_RE = /^[A-Z2-9]{8}$/;
export const CLOCKS = [0, 60, 90, 120, 180];
const within = (n, a, b) => Number.isInteger(n) && n >= a && n <= b;

const randomCode = (n) => { const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; return Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => abc[b % abc.length]).join(''); };
function myToken() {
  try { const t = localStorage.getItem(TOKEN_KEY); if (/^[A-Z2-9]{24}$/.test(t)) return t; } catch {}
  const t = randomCode(24);
  try { localStorage.setItem(TOKEN_KEY, t); } catch {}
  return t;
}

// what a public room says about itself in the lobby
function readInfo(c) {
  if (!SEED_RE.test(c.seed) || !within(c.size, SIZE_MIN, SIZE_MAX) || !within(c.max, 2, MAX_PLAYERS) || !within(c.n, 1, MAX_PLAYERS)) return null;
  return { seed: c.seed, size: c.size, max: c.max, n: Math.min(c.n, c.max), missions: c.missions !== false, clock: CLOCKS.includes(c.clock) ? c.clock : 0, fill: c.fill === true };
}
// a room's settings as sent by its host
function readCfg(c) {
  const i = c && readInfo({ ...c, n: 1 });
  return i && { seed: i.seed, size: i.size, max: i.max, missions: i.missions, clock: i.clock, fill: i.fill, autoSetup: c.autoSetup === true, public: c.public === true };
}
// a guest draws what the host sends: refuse anything that could break the page
function goodView(v) {
  return v && SEED_RE.test(v.seed) && within(v.size, SIZE_MIN, SIZE_MAX) && Array.isArray(v.players) && within(v.players.length, 2, MAX_PLAYERS) && v.players.every((p) => p && typeof p === 'object' && p.st && typeof p.st === 'object')
    && Array.isArray(v.owner) && v.owner.length === v.size && v.owner.every((o) => within(o, 0, v.players.length - 1))
    && Array.isArray(v.armies) && v.armies.length === v.size && v.armies.every((a) => within(a, 0, 1e6)) && within(v.turn, 0, v.players.length - 1);
}

// on: { rooms(list, relays), room(room | null, reason), game(view, events, left), chat(data, from), error(key), notice(key, vars), again(name) }
export function createNet({ on, getNick, getLang }) {
  let link = null, msg = null, code = null, role = null; // role: 'host' | 'guest' | 'spectator'
  let host = null, joinTimer = null, wantWatch = false;  // guests: the host's peer id
  let cfg = null, seats = [], started = false, watchers = new Set(), banned = new Set(), table = null; // host only
  let info = null;      // the room as everybody sees it
  let list = [], relays = 0, announceTimer = null, away = new Map();
  const token = myToken();

  const lobby = createLobby({
    schnorr, lobby: { tag: 'confini-lobby', prefix: 'confini/room/', client: 'confini', readInfo },
    onRooms: (l) => { list = l; on.rooms(list, relays); }, onStatus: (s) => { relays = s.relays; on.rooms(list, relays); },
  });
  let listening = false;
  function listen(yes) { if (yes === listening) return; listening = yes; if (yes) lobby.listen(); else lobby.unlisten(); }

  const sendTo = (id, data) => { if (msg && id) msg.send(data, { target: id })?.catch?.(() => {}); };
  const seatOf = (id) => seats.findIndex((s) => s.id === id);
  const everyone = () => [...seats.filter((s) => s.id && s.id !== selfId).map((s) => s.id), ...watchers];

  // --- host ------------------------------------------------------------------------------------
  const roomFor = (you) => ({ t: 'room', cfg, seats: seats.map((s) => ({ name: s.name, kind: s.kind, level: s.level, style: s.style, on: s.kind === 'computer' || !!s.id, id: s.id })), you, watchers: watchers.size, started });
  function tellRoom() {
    for (const id of everyone()) { const k = seatOf(id); sendTo(id, roomFor(k < 0 ? null : k)); }
    info = { ...roomFor(0), code, role };
    on.room(info);
    save();
    clearTimeout(announceTimer);
    if (cfg.public) announceTimer = setTimeout(announce, 1200); // several people may arrive together
  }
  function announce() {
    if (role !== 'host') return;
    const humans = seats.length || 1;
    lobby.announce({ code, lang: getLang(), name: seats[0].name, live: started, seed: cfg.seed, size: cfg.size, max: cfg.max, n: humans, missions: cfg.missions, clock: cfg.clock, fill: cfg.fill }).catch(() => {});
  }
  function tellGame(ev = [], only = null) {
    const left = table.left();
    for (const id of only ? [only] : everyone()) { const k = seatOf(id); sendTo(id, { t: 'game', view: table.view(k < 0 ? null : k), ev, left }); }
    if (!only) { on.game(table.view(0), ev, left); save(); }
  }
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (role !== 'host') return;
      try { localStorage.setItem(ROOM_KEY, JSON.stringify({ at: Date.now(), code, cfg, started, seats: seats.map(({ id, ...s }) => s), state: table?.state || null })); } catch {}
    }, 300);
  }
  const forget = () => { clearTimeout(saveTimer); try { localStorage.removeItem(ROOM_KEY); } catch {} };
  const newTable = () => createTable({ onChange: (ev) => tellGame(ev), isAway: (k) => !!seats[k]?.away });

  function hostMessage(d, id) {
    const k = seatOf(id);
    switch (d.t) {
      case 'hello': {
        if (k >= 0 || watchers.has(id)) return;
        const tk = typeof d.token === 'string' && /^[A-Z2-9]{24}$/.test(d.token) ? d.token : null;
        if (tk && banned.has(tk)) return sendTo(id, { t: 'kicked' });
        const mine = tk ? seats.findIndex((s, i) => i > 0 && s.token === tk && s.kind === 'human' && !s.gone) : -1;
        if (mine >= 0 && !d.watch) { // welcome back (also when the old connection has not dropped yet)
          const s = seats[mine];
          clearTimeout(away.get(mine)); away.delete(mine);
          s.id = id; s.away = false;
          on.notice('net.back', { n: s.name });
        } else if (!d.watch && !started && seats.length < cfg.max && tk && validNick(d.name)) {
          seats.push({ name: uniqueNick(d.name, seats.map((s) => s.name)), kind: 'human', token: tk, id });
          on.notice('net.joined', { n: seats.at(-1).name });
        } else watchers.add(id);
        tellRoom();
        if (started) { tellGame([], id); table.wake(); }
        return;
      }
      case 'act':
        if (k < 1 || !started) return;
        try { table.act(k, d.a); } catch (e) { sendTo(id, { t: 'err', m: String(e.message).startsWith('err.') ? e.message : 'err.bad', view: table.view(k), left: table.left() }); }
        return;
      case 'rename':
        if (k < 1 || !validNick(d.name)) return;
        rename(k, d.name);
        return;
      case 'again': if (k > 0 && table?.state?.phase === 'over') on.again(seats[k].name); return;
      case 'bye':
        if (watchers.delete(id)) return tellRoom();
        if (k > 0) removeSeat(k, 'net.leftFor');
        return;
      case 'chat': case 'react': if (k > 0) on.chat(d, { id, name: seats[k].name }); return;
    }
  }
  function rename(k, name) {
    seats[k].name = uniqueNick(name, seats.filter((_, i) => i !== k).map((s) => s.name));
    if (started) { table.rename(k, seats[k].name); tellGame([]); }
    tellRoom();
  }
  function removeSeat(k, key) {
    const s = seats[k];
    clearTimeout(away.get(k)); away.delete(k);
    on.notice(key, { n: s.name });
    if (!started) { seats.splice(k, 1); for (const t of away.values()) clearTimeout(t); away.clear(); seats.forEach((x, i) => { if (i && x.kind === 'human' && !x.id) dropLater(i); }); }
    else { Object.assign(s, { id: null, gone: true, away: false, kind: 'computer', level: 3, style: 'balanced' }); table.replaceByComputer(k); }
    tellRoom();
  }
  function dropLater(k) {
    const s = seats[k];
    away.set(k, setTimeout(() => {
      away.delete(k);
      if (s.id || seats[k] !== s) return;
      if (!started) return removeSeat(k, 'net.leftFor');
      s.away = true; on.notice('net.away', { n: s.name }); tellRoom(); table.wake();
    }, AWAY_MS));
  }

  // --- joiners -----------------------------------------------------------------------------------
  function guestMessage(d, id) {
    if (!host) {
      if (d.t === 'kicked') return leave('kicked');
      if (d.t !== 'room') return; // the first room message says who the host is
      host = id; clearTimeout(joinTimer);
    }
    if (d.t === 'chat' || d.t === 'react') {
      const s = info?.seats.find((x) => x.id === id);
      if (s) on.chat(d, { id, name: s.name });
      return;
    }
    if (id !== host) return;
    switch (d.t) {
      case 'room': {
        const c = readCfg(d.cfg);
        if (!c || !Array.isArray(d.seats) || d.seats.length > MAX_PLAYERS) return leave('bad');
        const first = !info;
        const people = d.seats.map((s) => ({ name: cleanNick(s?.name), kind: s?.kind === 'computer' ? 'computer' : 'human', level: within(s?.level, 1, 5) ? s.level : 3, style: String(s?.style || 'balanced'), on: !!s?.on, id: typeof s?.id === 'string' ? s.id : null }));
        const you = within(d.you, 0, people.length - 1) ? d.you : null;
        role = you == null ? 'spectator' : 'guest';
        info = { cfg: c, seats: people, you, watchers: within(d.watchers, 0, 999) ? d.watchers : 0, started: !!d.started, code, role };
        on.room(info);
        if (first && you == null && !wantWatch) on.notice('net.fullWatching');
        if (first && you != null && people[you].name !== cleanNick(getNick())) on.notice('nick.clash', { n: cleanNick(getNick()), e: people[you].name });
        return;
      }
      case 'err': on.error(typeof d.m === 'string' && d.m.startsWith('err.') ? d.m : 'err.bad'); // then show the real position again
      // falls through
      case 'game': {
        if (!goodView(d.view)) return;
        d.view.players.forEach((p) => { p.name = cleanNick(p.name); });
        on.game(d.view, Array.isArray(d.ev) ? d.ev.filter((e) => e && typeof e.k === 'string').slice(0, 20) : [], Number.isFinite(d.left) ? Math.max(0, d.left) : null);
        return;
      }
      case 'kicked': return leave('kicked');
      case 'closed': return leave('closed');
    }
  }

  // --- rooms --------------------------------------------------------------------------------------
  function open(c) {
    code = c;
    link = joinRoom({ appId: APP_ID }, c);
    msg = link.makeAction('msg');
    msg.onMessage = (d, { peerId }) => { if (d && typeof d === 'object') (role === 'host' ? hostMessage : guestMessage)(d, peerId); };
    link.onPeerJoin = (id) => { if (role !== 'host') sendTo(id, { t: 'hello', watch: wantWatch, name: cleanNick(getNick()), token }); };
    link.onPeerLeave = (id) => {
      if (role === 'host') {
        if (watchers.delete(id)) return tellRoom();
        const k = seatOf(id);
        if (k > 0) { seats[k].id = null; dropLater(k); tellRoom(); }
      } else if (id === host) { host = null; on.room(info && { ...info, lost: true }); } // wait: the host may reopen the room
    };
  }
  function hostRoom(c, saved = null) {
    role = 'host'; cfg = c; started = false; watchers = new Set(); banned = new Set(); away = new Map();
    const taken = list.filter((r) => r.code !== saved?.code).map((r) => r.name).filter(Boolean);
    const nick = cleanNick(getNick()), name = uniqueNick(nick, cfg.public ? taken : []);
    if (name !== nick) on.notice('nick.clash', { n: nick, e: name });
    seats = saved ? saved.seats : [{ name, kind: 'human', token }];
    seats[0].id = selfId;
    listen(false);
    open(saved?.code || randomCode(8));
    if (saved?.state) { started = true; seats.forEach((s, i) => { if (i && s.kind === 'human') s.away = true; }); table = newTable(); }
    else seats.forEach((s, i) => { if (i && s.kind === 'human') dropLater(i); });
    tellRoom();
    if (table) table.restore(saved.state, cfg);
  }
  function readSaved() {
    try {
      const r = JSON.parse(localStorage.getItem(ROOM_KEY) || 'null'), c = r && readCfg(r.cfg);
      if (!c || !CODE_RE.test(r.code) || Date.now() - r.at > KEEP_MS || !Array.isArray(r.seats) || !r.seats.length) return null;
      return { ...r, cfg: c };
    } catch { return null; }
  }
  function leave(reason = 'left') {
    if (!link) return;
    if (role === 'host') { for (const id of everyone()) sendTo(id, { t: 'closed' }); lobby.unannounce().catch(() => {}); if (reason !== 'unload') forget(); } else if (reason === 'left') sendTo(host, { t: 'bye' });
    clearTimeout(joinTimer); clearTimeout(announceTimer);
    for (const t of away.values()) clearTimeout(t);
    away.clear(); table?.close(); table = null;
    const old = link;
    link = msg = code = role = host = info = null; seats = []; started = false;
    setTimeout(() => { try { old.leave(); } catch {} }, 250); // let the last message go out
    on.room(null, reason);
  }

  return {
    get role() { return role; },
    get code() { return code; },
    listen,
    saved: readSaved,
    forget,
    host: (c) => hostRoom({ ...c, size: clampSize(c.size, c.max) }),
    reopen() { const r = readSaved(); if (r) hostRoom(r.cfg, r); },
    join(c, watch = false) {
      role = watch ? 'spectator' : 'guest'; wantWatch = watch; host = null; info = null;
      listen(false);
      open(c);
      joinTimer = setTimeout(() => { if (!host) { lobby.hide(c); leave('noAnswer'); } }, 25000);
    },
    leave,
    // host: start, or start again with the same people; `next` may change the map
    start(next = {}) {
      if (role !== 'host') return;
      Object.assign(cfg, next);
      seats = seats.filter((s) => s.kind === 'human'); // the computers are added again below
      const abc = ['balanced', 'aggressive', 'cautious'];
      if (cfg.fill) for (let n = 1; seats.length < cfg.max; n++) seats.push({ name: `Computer ${n}`, kind: 'computer', level: 3, style: abc[seats.length % 3], id: null });
      if (seats.length < 2) { on.error('net.needTwo'); return; }
      for (const t of away.values()) clearTimeout(t);
      away.clear();
      started = true; table?.close(); table = newTable();
      seats.forEach((s, i) => { if (i && s.kind === 'human' && !s.id) dropLater(i); });
      tellRoom();
      table.start(cfg, seats.map(({ name, kind, level, style }) => ({ name, kind, level, style })));
    },
    configure(next) { if (role === 'host' && !started) { Object.assign(cfg, next); tellRoom(); } },
    kick(k) { const s = seats[k]; if (role !== 'host' || !s || k < 1 || s.kind !== 'human') return; banned.add(s.token); sendTo(s.id, { t: 'kicked' }); removeSeat(k, 'net.removed'); },
    act(a) {
      if (role === 'host') { try { table.act(0, a); } catch (e) { on.error(e.message); } } else if (host) sendTo(host, { t: 'act', a });
    },
    again() { sendTo(host, { t: 'again' }); },
    rename(name) { if (role === 'host') rename(0, name); else if (host) sendTo(host, { t: 'rename', name }); },
    // chat goes straight to every other player and spectator
    chat(data) { if (msg) msg.send(data)?.catch?.(() => {}); },
    unload() { if (role === 'host') { lobby.unannounce().catch(() => {}); } try { link?.leave(); } catch {} },
  };
}

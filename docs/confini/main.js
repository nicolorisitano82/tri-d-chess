// Confini, the page: home with the rooms, waiting room, the game itself.
import { t, getLang, setLang, applyStatic, onLangChange } from './shared/i18n.js';
import { createChat } from './shared/chat.js';
import { cleanNick, validNick, NICK_MAX } from './shared/nick.js';
import { GAME_NAME, RULES } from './text.js';
import { generateMap, newSeed, clampSize, minSize, PRESETS, SIZE_MAX, continentCount } from './map.js';
import { symbolOf, setValue, setsIn, winChance, incomeOf, countOf, armiesOf, holdsContinent, missionProgress, activeMission, COLORS, HAND_LIMIT } from './engine.js';
import { createBoard, drawMini, PLAYER_COLORS, PLAYER_MARKS, CONTINENT_COLORS } from './board.js';
import { createTable } from './table.js';

const $ = (id) => document.getElementById(id);
// el('button.primary', { onclick }, children...): text children are always plain text
function el(tag, props = {}, ...kids) {
  const [name, ...cls] = tag.split('.'), e = document.createElement(name);
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k === 'style') e.style.cssText = v; else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...kids.flat().filter((k) => k != null && k !== false));
  return e;
}
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
let toastTimer;
function toast(text, ms = 3600) { const e = $('toast'); e.textContent = text; e.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => e.classList.remove('show'), ms); }
const mark = (color) => el(`span.mark${['white', 'yellow'].includes(color) ? '.dark' : ''}`, { style: `background:${PLAYER_COLORS[color]}`, 'aria-hidden': 'true' }, PLAYER_MARKS[color]);
document.title = GAME_NAME; $('gameName').textContent = GAME_NAME;

// --- dialogs --------------------------------------------------------------------------------------
const dlg = $('dlg');
let dlgKind = null;
function openDialog(kind, nodes, { wide = false, modal = false } = {}) {
  dlgKind = kind; dlg.classList.toggle('wide', wide); dlg.dataset.modal = modal ? '1' : '';
  $('dlgBody').className = ''; $('dlgBody').replaceChildren(...nodes.filter(Boolean));
  if (!dlg.open) dlg.showModal();
}
const closeDialog = () => { if (dlg.open) dlg.close(); dlgKind = null; };
dlg.addEventListener('cancel', (e) => { if (dlg.dataset.modal) e.preventDefault(); });
dlg.addEventListener('close', () => { dlgKind = null; });
dlg.addEventListener('click', (e) => { if (e.target === dlg && !dlg.dataset.modal) closeDialog(); });
const head = (text) => el('div.panehead', {}, el('h2', {}, text), el('button.quiet', { type: 'button', onclick: closeDialog, 'aria-label': t('ui.close') }, '×'));

function showRules() {
  const secs = RULES[getLang()].map(([title, html], i) => { const d = el('details', { open: i === 0 }, el('summary', {}, title)), b = el('div'); b.innerHTML = html; d.append(b); return d; }); // our own text
  openDialog('rules', [head(t('ui.rules')), el('div.rules', {}, secs)]);
}

// --- nickname: 2 to 24 characters, no account, kept on this device -------------------------------------
const NICK_KEY = 'confini.nick';
let nick = cleanNick(store.get(NICK_KEY) || '');
if (!nick) { try { nick = cleanNick(localStorage.getItem('tridchess.name') || ''); } catch {} } // the one used for chess
if (!validNick(nick)) nick = '';
function renderNick() { const b = $('nickChip'); b.textContent = nick || t('nick.none'); b.title = t(nick ? 'nick.change' : 'nick.none'); b.classList.toggle('none', !nick); }
function askNick(then) {
  const input = el('input', { id: 'nickIn', value: nick, autocomplete: 'nickname', spellcheck: false, placeholder: t('nick.ph') }), err = el('p.note', { role: 'alert', style: 'color:var(--bad)' });
  input.addEventListener('input', () => { const c = [...input.value]; if (c.length > NICK_MAX) input.value = c.slice(0, NICK_MAX).join(''); err.textContent = ''; });
  const form = el('form', { style: 'display:grid;gap:12px', onsubmit: (e) => {
    e.preventDefault();
    if (!validNick(input.value)) { err.textContent = t('nick.short'); input.focus(); return; }
    nick = cleanNick(input.value); store.set(NICK_KEY, nick); renderNick(); closeDialog();
    if (then) then(); else net?.rename(nick);
  } }, el('label', { htmlFor: 'nickIn', className: 'label' }, t('nick.label')), input, err, el('p.note', {}, t('nick.rules')), el('div.row', {}, el('button.primary', { type: 'submit' }, t('nick.save'))));
  openDialog('nick', [head(t('nick.title')), form]);
  input.focus(); input.select();
}
const withNick = (f) => (nick ? f() : askNick(f));
$('nickChip').onclick = () => askNick();

// --- screens ---------------------------------------------------------------------------------------
let screen = 'home';
function show(name) {
  screen = name;
  for (const s of ['home', 'wait', 'game']) $(s).hidden = s !== name;
  document.body.className = document.body.className.replace(/\bat-\w+/, '') + ` at-${name}`;
  if (name === 'home') { net?.listen(true); renderResume(); requestAnimationFrame(drawPreview); mapBehind(); } else net?.listen(false);
  layout();
}
const board = createBoard($('board'), { onPick: (id) => pick(id), onHover: tip });

// keep the map in the part of the screen that is free
function layout() {
  if (screen !== 'game') { board.insets({ left: 0, right: 0, top: 0, bottom: 0 }); return; }
  const bar = $('bar').offsetHeight || 120, narrow = innerWidth <= 820, mid = innerWidth <= 1080;
  document.documentElement.style.setProperty('--barh', bar + 'px');
  board.insets(narrow ? { left: 0, right: 0, top: $('strip').offsetHeight + 12, bottom: bar + 66 } : { left: mid ? 228 : 236, right: mid ? 20 : 226, top: 20, bottom: bar + 20 });
}
addEventListener('resize', layout);

// --- new game form -----------------------------------------------------------------------------------
const FORM_KEY = 'confini.form';
const form = { where: 'online', size: 42, seed: newSeed(), players: 3, goal: '1', setup: '0', clock: '120', fill: true, public: true, seats: COLORS.map((_, i) => ({ kind: i ? 'computer' : 'human', level: 3, style: ['balanced', 'aggressive', 'cautious'][i % 3] })), ...store.get(FORM_KEY) };
form.seed = newSeed();
function drawPreview() { if (screen === 'home' && $('preview').clientWidth) drawMini($('preview'), generateMap(form.seed, form.size)); }
let previewTimer, behindTimer;
function mapBehind() { if (screen === 'home') { board.setMap(generateMap(form.seed, form.size)); board.update(null); } } // the chosen map is also the background
function renderForm() {
  document.body.dataset.where = form.where;
  form.size = clampSize(form.size, form.players);
  $('size').min = minSize(form.players); $('size').max = SIZE_MAX; $('size').value = form.size;
  $('sizeOut').textContent = t('new.sizeOf', { t: form.size, c: continentCount(form.size) });
  $('sizeNote').textContent = minSize(form.players) > 18 ? t('new.minSize', { n: form.players, t: minSize(form.players) }) : '';
  $('presets').replaceChildren(...Object.entries(PRESETS).map(([k, n]) => el('button', { type: 'button', disabled: n < minSize(form.players), 'aria-pressed': String(form.size === n), onclick: () => setForm({ size: n }) }, t('size.' + k))));
  $('players').replaceChildren(...[2, 3, 4, 5, 6].map((n) => el('button', { type: 'button', 'aria-pressed': String(form.players === n), onclick: () => setForm({ players: n }) }, String(n))));
  for (const b of $('where').children) b.setAttribute('aria-pressed', String(b.dataset.v === form.where));
  const select = (opts, v, set, label) => { const s = el('select', { 'aria-label': label, onchange: () => { set(s.value); setForm({}); } }, opts.map(([x, n]) => el('option', { value: x }, n))); s.value = v; return s; };
  $('seats').replaceChildren(...form.seats.slice(0, form.players).map((s, i) => {
    const label = t('new.seat', { n: i + 1 });
    return el('div.seat', {}, mark(COLORS[i]), select([['human', i === 0 && nick ? nick : t('kind.human')], ['computer', t('kind.computer')]], s.kind, (v) => { s.kind = v; }, label),
      s.kind === 'computer' && select([1, 2, 3, 4, 5].map((n) => [n, t('level.' + n)]), s.level, (v) => { s.level = +v; }, label), s.kind === 'computer' && select(['balanced', 'aggressive', 'cautious'].map((n) => [n, t('style.' + n)]), s.style, (v) => { s.style = v; }, label));
  }));
  $('neutralNote').hidden = form.players !== 2;
  $('clock').replaceChildren(...[0, 60, 90, 120, 180].map((n) => el('option', { value: n }, n ? t('new.sec', { n }) : t('new.noClock'))));
  for (const k of ['goal', 'setup', 'clock']) $(k).value = form[k];
  $('fill').checked = form.fill; $('public').checked = form.public;
  $('go').textContent = t(form.where === 'online' ? 'new.host' : 'new.start');
  clearTimeout(previewTimer); previewTimer = setTimeout(drawPreview, 60);
  clearTimeout(behindTimer); behindTimer = setTimeout(mapBehind, 450);
}
function setForm(p) { Object.assign(form, p); const { seed, ...keep } = form; store.set(FORM_KEY, keep); renderForm(); }
$('size').oninput = (e) => setForm({ size: +e.target.value });
$('reroll').onclick = () => setForm({ seed: newSeed() });
$('where').onclick = (e) => { const b = e.target.closest('button'); if (b) setForm({ where: b.dataset.v }); };
for (const k of ['goal', 'setup', 'clock']) $(k).onchange = (e) => setForm({ [k]: e.target.value });
for (const k of ['fill', 'public']) $(k).onchange = (e) => setForm({ [k]: e.target.checked });
$('go').onclick = () => {
  const cfg = { seed: form.seed, size: form.size, missions: form.goal === '1', autoSetup: form.setup === '1' };
  if (form.where === 'online') { if (!net) return toast(t('net.unavailable')); withNick(() => { askNotify(); net.host({ ...cfg, max: form.players, clock: +form.clock, fill: form.fill, public: form.public }); }); return; }
  let n = 0;
  startLocal(cfg, form.seats.slice(0, form.players).map((s, i) => ({ ...s, name: s.kind === 'human' ? (i === 0 && nick ? nick : t('new.seat', { n: i + 1 })) : `Computer ${++n}` })));
};
const tab = (v) => { $('home').dataset.tab = v; $('tabRooms').setAttribute('aria-selected', String(v === 'rooms')); $('tabNew').setAttribute('aria-selected', String(v === 'new')); drawPreview(); };
$('tabRooms').onclick = () => tab('rooms'); $('tabNew').onclick = () => tab('new');

function renderResume() {
  const box = $('resume'), rows = [], local = store.get(LOCAL_KEY), room = net?.saved();
  if (room) rows.push(el('div', {}, el('button.primary', { type: 'button', onclick: () => withNick(() => net.reopen()) }, t('home.reopen', { c: room.code })), el('button.quiet', { type: 'button', onclick: () => { net.forget(); renderResume(); } }, t('home.drop'))));
  if (local?.state) rows.push(el('div', {}, el('button.primary', { type: 'button', onclick: resumeLocal }, t('home.continue')), el('button.quiet', { type: 'button', onclick: () => { store.set(LOCAL_KEY, null); renderResume(); } }, t('home.drop'))));
  box.replaceChildren(...rows); box.hidden = !rows.length;
}

// --- rooms list ----------------------------------------------------------------------------------------
// Cards are kept and updated in place: the list does not flicker and the focus stays where it is.
let rooms = [], relays = 0, roomState = '';
const openedAt = Date.now(), cards = new Map();
const sizeClass = (n) => (n <= 32 ? 'small' : n <= 50 ? 'medium' : n <= 70 ? 'large' : 'huge');
const fold = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
// minimaps are drawn only for the cards in sight, one at a time, while the page is idle
const idle = window.requestIdleCallback ? (f) => requestIdleCallback(f, { timeout: 800 }) : (f) => setTimeout(f, 30);
const queue = []; let drawing = false;
function drawNext() { const c = queue.shift(); if (!c) { drawing = false; return; } if (c.isConnected && c.clientWidth) { try { drawMini(c, generateMap(c.dataset.seed, +c.dataset.size)); } catch {} } idle(drawNext); }
const seen = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) { seen.unobserve(e.target); queue.push(e.target); if (!drawing) { drawing = true; idle(drawNext); } } });
function roomCard(code) {
  const canvas = el('canvas', { 'aria-hidden': 'true' }), who = el('div.who'), pips = el('div.pips'), meta = el('div.meta'), btn = el('button', { type: 'button' });
  const li = el('li.room', {}, canvas, el('div', { style: 'min-width:0' }, who, pips, meta), btn);
  return { li, set(r) {
    const open = !r.live && r.n < r.max, map = `${r.seed}/${r.size}`;
    if (canvas.dataset.map !== map) { Object.assign(canvas.dataset, { map, seed: r.seed, size: r.size }); seen.observe(canvas); }
    li.classList.toggle('live', !open);
    who.textContent = r.name || code;
    pips.replaceChildren(...Array.from({ length: r.max }, (_, i) => el(`i${i < r.n ? '.on' : ''}`)), el('span', {}, r.live ? t('rooms.live') : r.n < r.max ? t('rooms.seats', { n: r.n, m: r.max }) : t('rooms.full')));
    const min = Math.floor((Date.now() / 1000 - r.since) / 60);
    meta.textContent = [t('rooms.terr', { n: r.size }), t(r.missions ? 'new.missions' : 'new.domination'), r.clock ? t('rooms.secs', { n: r.clock }) : t('rooms.noClock'), r.lang.toUpperCase(), min < 1 ? t('rooms.now') : t('rooms.min', { n: min })].join(' · ');
    btn.textContent = t(open ? 'rooms.join' : 'rooms.watch'); btn.className = open ? 'primary' : '';
    btn.setAttribute('aria-label', `${btn.textContent}: ${who.textContent}`);
    btn.onclick = () => enter(code, !open);
  } };
}
const isOpen = (r) => !r.live && r.n < r.max;
function renderRooms() {
  if (screen !== 'home') return;
  const q = fold($('roomSearch').value.trim()), size = $('roomSize').value;
  const hit = rooms.filter((r) => (!size || sizeClass(r.size) === size) && (!q || fold(`${r.name} ${r.code}`).includes(q)));
  const counts = { '': hit.length, open: hit.filter(isOpen).length }; counts.live = hit.length - counts.open;
  for (const b of $('roomState').children) { b.setAttribute('aria-pressed', String(b.dataset.v === roomState)); b.querySelector('b').textContent = counts[b.dataset.v] || ''; }
  // rooms you can join first, the ones about to start on top; then games to watch
  const list = hit.filter((r) => !roomState || (roomState === 'open') === isOpen(r)).sort((a, b) => isOpen(b) - isOpen(a) || (isOpen(a) ? (a.max - a.n) - (b.max - b.n) : 0) || b.since - a.since || (a.code < b.code ? -1 : 1));
  const codes = new Set(list.map((r) => r.code));
  for (const [c, k] of cards) if (!codes.has(c)) { k.li.remove(); cards.delete(c); }
  list.forEach((r, i) => {
    if (!cards.has(r.code)) cards.set(r.code, roomCard(r.code));
    const k = cards.get(r.code); k.set(r);
    if ($('rooms').children[i] !== k.li) $('rooms').insertBefore(k.li, $('rooms').children[i] || null);
  });
  for (const g of $('rooms').querySelectorAll('.ghost')) g.remove();
  const waiting = !rooms.length && Date.now() - openedAt < 4000;
  if (waiting) $('rooms').append(el('li.ghost'), el('li.ghost'));
  $('roomsCount').textContent = rooms.length || '';
  $('relay').textContent = t(relays ? 'rooms.relays' : waiting ? 'rooms.connecting' : 'rooms.offline'); $('relay').classList.toggle('on', relays > 0);
  const msg = list.length || waiting ? [] : rooms.length ? [t('rooms.none'), el('button', { type: 'button', onclick: clearFilters }, t('rooms.clear'))] : [t('rooms.empty')];
  $('roomsMsg').replaceChildren(...msg);
  $('quick').disabled = !rooms.some(isOpen); $('quick').title = $('quick').disabled ? t('rooms.quickNone') : '';
}
function clearFilters() { $('roomSearch').value = ''; $('roomSize').value = ''; roomState = ''; renderRooms(); }
$('roomSearch').oninput = $('roomSize').onchange = renderRooms;
$('roomState').onclick = (e) => { const b = e.target.closest('button'); if (b) { roomState = b.dataset.v; renderRooms(); } };
setInterval(renderRooms, 15000); setTimeout(renderRooms, 4200);
$('quick').onclick = () => { const r = rooms.filter(isOpen).sort((a, b) => (a.max - a.n) - (b.max - b.n) || a.since - b.since)[0]; if (r) enter(r.code); };
const readCode = () => { const c = $('code').value.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (/^[A-Z2-9]{8}$/.test(c)) return c; toast(t('rooms.badCode')); return null; };
$('codeForm').onsubmit = (e) => { e.preventDefault(); const c = readCode(); if (c) enter(c); };
$('codeWatch').onclick = () => { const c = readCode(); if (c) enter(c, true); };
function enter(code, watch = false) {
  if (!net) return toast(t('net.unavailable'));
  const go = () => { askNotify(); room = null; $('waitTitle').textContent = t('wait.title', { c: code }); net.join(code, watch); setUrl(code, watch); show('wait'); renderWait(); };
  if (watch) go(); else withNick(go);
}
function setUrl(code, watch) {
  const u = new URL(location.href); u.searchParams.delete('room'); u.searchParams.delete('watch');
  if (code) u.searchParams.set(watch ? 'watch' : 'room', code);
  history.replaceState(null, '', u);
}

// --- waiting room ------------------------------------------------------------------------------------------
let room = null;
const PUBLIC_URL = 'https://nicolorisitano82.github.io/tri-d-chess/confini/';
const inviteUrl = () => `${/^(localhost|127\.|\[::1\])/.test(location.host) ? PUBLIC_URL : location.origin + location.pathname}?room=${net.code}`;
function renderWait() {
  const host = net.role === 'host';
  for (const id of ['waitBody', 'invite']) $(id).hidden = !room;
  $('waitStart').hidden = !host;
  if (!room) { $('waitNote').textContent = ''; $('waitStatus').textContent = t('wait.connecting'); return; }
  const c = room.cfg;
  $('waitTitle').textContent = t('wait.title', { c: net.code });
  $('waitNote').textContent = t(c.public ? 'wait.public' : 'wait.private');
  $('waitInfo').textContent = [t('new.sizeOf', { t: c.size, c: continentCount(c.size) }), t(c.missions ? 'new.missions' : 'new.domination'), c.clock ? t('rooms.secs', { n: c.clock }) : t('rooms.noClock')].join(' · ');
  $('waitReroll').hidden = !host;
  drawMini($('waitMap'), generateMap(c.seed, c.size));
  $('waitSeats').replaceChildren(...Array.from({ length: c.max }, (_, i) => {
    const s = room.seats[i];
    if (!s) return el('li.seat.free', {}, t(c.fill ? 'wait.fill' : 'wait.free'));
    const tags = [i === 0 && t('wait.hostTag'), i === room.you && t('wait.you'), !s.on && t('wait.off')].filter(Boolean).join(', ');
    return el('li.seat', {}, mark(COLORS[i]), el('span.nm', {}, s.name, tags && el('small', {}, ` ${tags}`)), host && i > 0 && el('button', { type: 'button', 'aria-label': t('wait.kick', { n: s.name }), title: t('wait.kick', { n: s.name }), onclick: () => net.kick(i) }, '×'));
  }));
  const enough = room.seats.length > 1 || c.fill;
  $('waitStart').disabled = !enough;
  $('waitStatus').textContent = [room.lost ? t('net.lost') : host ? (enough ? '' : t('wait.need')) : room.you == null ? t('wait.watching') : t('wait.host', { n: room.seats[0].name }), room.watchers ? t('wait.watchers', { n: room.watchers }) : ''].filter(Boolean).join(' ');
  const url = inviteUrl(), text = t('share.msg', { g: GAME_NAME, t: c.size, c: net.code }), E = encodeURIComponent;
  const to = { WhatsApp: `https://wa.me/?text=${E(text + ' ' + url)}`, Telegram: `https://t.me/share/url?url=${E(url)}&text=${E(text)}`, X: `https://x.com/intent/post?text=${E(text)}&url=${E(url)}`, Threads: `https://www.threads.net/intent/post?text=${E(text + ' ' + url)}`, Facebook: `https://www.facebook.com/sharer/sharer.php?u=${E(url)}` };
  for (const a of document.querySelectorAll('[data-sh]')) Object.assign(a, { href: to[a.dataset.sh], target: '_blank', rel: 'noopener noreferrer' });
  $('shNative').hidden = typeof navigator.share !== 'function';
  $('shNative').onclick = () => navigator.share({ title: GAME_NAME, text, url }).catch(() => {});
  $('shCopy').onclick = () => navigator.clipboard?.writeText(url).then(() => toast(t('wait.copied')), () => {});
}
$('waitReroll').onclick = () => net.configure({ seed: newSeed() });
$('waitStart').onclick = () => net.start();
$('waitLeave').onclick = () => net.leave();

// --- the game ---------------------------------------------------------------------------------------------
// G: what is on screen. `act` sends an action to whoever owns the game (this page or the host).
let G = null; // { mode: 'local' | 'net', view, map, deadline, log, act }
let sel = {}, amount = 1, qty = 1, sent = false, sentTimer = null, showMission = true, picked = new Set(), contView = false;
const myTurn = () => G && !G.replay && G.view.me === G.view.turn && G.view.phase !== 'over' && G.view.me != null;
const nameOf = (i) => { const p = G.view.players[i]; return p.kind === 'neutral' ? t('p.neutral') : p.name; };
const terr = (i) => G.map.territories[i]?.name || '';
const foesOf = (i, v = G.view) => G.map.territories[i].adj.filter((o) => v.owner[o] !== v.turn);
const friendsOf = (i, v = G.view) => G.map.territories[i].adj.filter((o) => v.owner[o] === v.turn);

function begin(mode, act) { G = { mode, act, view: null, map: null, deadline: 0, log: [], replay: null }; sel = {}; picked.clear(); qty = 1; showMission = true; document.body.classList.remove('replaying'); $('replay').hidden = true; closeDialog(); show('game'); }
function receive(view, ev = [], left = null) {
  const before = G.view, map = generateMap(view.seed, view.size);
  const mine = (v) => v && v.me != null && v.turn === v.me && v.phase !== 'over';
  G.view = view; G.deadline = left == null ? 0 : Date.now() + left; sent = false; clearTimeout(sentTimer);
  if (G.map !== map) { G.map = map; board.setMap(map); }
  if (!before || before.turn !== view.turn || before.phase !== view.phase || before.turns !== view.turns) sel = {};
  if (view.pending) { sel = {}; amount = view.pending.max; }
  else if (sel.from != null && (view.owner[sel.from] !== view.turn || view.armies[sel.from] < 2)) sel = {};
  else if (sel.to != null && view.phase === 'attack' && view.owner[sel.to] === view.turn) sel = {};
  for (const c of picked) if (!view.players[view.me]?.cards?.includes(c)) picked.delete(c);
  for (const e of ev) onEvent(e, view);
  if (mine(view) && !mine(before)) { say(t('n.turn')); notify(t('n.turn'), 'turn'); }
  render();
  if (view.phase === 'over' && before?.phase !== 'over') setTimeout(showResult, before ? 1400 : 0);
}
const okSeat = (n) => Number.isInteger(n) && n >= 0 && n < G.view.players.length, okTerr = (n) => Number.isInteger(n) && n >= 0 && n < G.map.size;
function onEvent(e, v) {
  if (e.k !== 'start' && !okSeat(e.p)) return;
  for (const k of ['t', 'from', 'to']) if (k in e && !okTerr(e[k])) return;
  const color = v.players[e.p]?.color, x = (o = {}) => ({ p: e.p == null ? '' : nameOf(e.p), n: e.n, a: terr(e.from ?? e.t), b: terr(e.to), x: e.la, y: e.ld, q: okSeat(e.q) ? nameOf(e.q) : '', ...o });
  const key = { turn: 'log.turn', place: 'log.place', trade: 'log.trade', card: 'log.card', move: 'log.move', out: 'log.out', win: 'log.win', gaveUp: 'log.gaveUp', start: 'log.start' }[e.k] || (e.k === 'battle' ? (e.taken ? 'log.taken' : 'log.battle') : null);
  if (e.k === 'out') { e = { ...e, p: e.by, q: e.p }; if (!okSeat(e.p)) return; }
  if (key) { G.log.push({ text: t(key, x({ p: e.p == null ? '' : nameOf(e.p), q: okSeat(e.q) ? nameOf(e.q) : '' })), turn: e.k === 'turn' }); if (G.log.length > 400) G.log.shift(); if (e.k !== 'place') say(G.log.at(-1).text); }
  if (e.k === 'place') board.pulse(e.t);
  if (e.k === 'move') board.arrow(e.from, e.to, color);
  if (e.k === 'battle') { board.arrow(e.from, e.to, color); showDice(e); }
  if (e.k === 'trade' && e.p !== v.me) toast(t('log.trade', x()));
  if (e.k === 'out') toast(t('log.out', x({ p: nameOf(e.p), q: nameOf(e.q) })));
}
let sayTimer, sayBuf = [];
function say(text) { sayBuf.push(text); clearTimeout(sayTimer); sayTimer = setTimeout(() => { $('live').textContent = sayBuf.slice(-4).join('. '); sayBuf = []; }, 250); }

const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
let diceTimer;
function showDice(e) {
  const side = (seat, dice, lost) => { const color = G.view.players[seat]?.color || 'neutral', ink = ['white', 'yellow'].includes(color) ? '#10252b' : '#fff';
    return el('div.side', {}, el('span.nm', {}, nameOf(seat)), el('div.d', {}, (Array.isArray(dice) ? dice : []).slice(0, 3).map((n) => el('span.die', { style: `background:${PLAYER_COLORS[color]}` }, (PIPS[n] || []).map((p) => el('i', { style: `background:${ink};grid-area:${Math.ceil(p / 3)}/${((p - 1) % 3) + 1}` }))))), el('span.loss', {}, lost ? t('dice.loss', { n: lost }) : '\u00a0')); };
  if (!okSeat(e.q)) return;
  $('dice').replaceChildren(side(e.p, e.a, e.la), el('div.mid', {}, [e.taken && t('dice.taken', { b: terr(e.to) }), e.rolls > 1 && t('dice.rolls', { n: e.rolls })].filter(Boolean).join(' · ')), side(e.q, e.d, e.ld));
  $('dice').classList.add('show'); clearTimeout(diceTimer); diceTimer = setTimeout(() => $('dice').classList.remove('show'), 2600);
}

function act(a) {
  if (!myTurn() || sent) return;
  sent = true; clearTimeout(sentTimer); sentTimer = setTimeout(() => { sent = false; render(); }, 4000); // online: wait for the host's answer
  G.act(a);
}
// a territory was touched (on the map or in the list)
function pick(i) {
  if (screen !== 'game' || !myTurn() || G.view.pending) return;
  const v = G.view;
  if (i < 0) { if (v.phase === 'attack' || v.phase === 'fortify') { sel = {}; render(); } return; }
  const mine = v.owner[i] === v.me;
  if (v.phase === 'setup' || v.phase === 'reinforce') {
    if (!mine) return toast(t('err.notYours'));
    if (v.phase === 'reinforce' && v.players[v.me].cards.length >= HAND_LIMIT) return toast(t('err.mustTrade'));
    return act({ type: 'place', t: i, n: Math.min(v.pool, qty || v.pool) });
  }
  if (v.phase === 'attack') {
    if (mine) { if (v.armies[i] < 2) toast(t('err.oneArmy')); else sel = sel.from === i ? {} : { from: i }; }
    else if (sel.from == null) { // an enemy first: attack from the strongest neighbour
      const best = G.map.territories[i].adj.filter((o) => v.owner[o] === v.me && v.armies[o] > 1).sort((a, b) => v.armies[b] - v.armies[a])[0];
      if (best != null) sel = { from: best, to: i }; else toast(t('err.notNear'));
    } else if (!G.map.territories[sel.from].adj.includes(i)) toast(t('err.notNear'));
    else if (sel.to === i) return act({ type: 'attack', from: sel.from, to: i });
    else sel = { from: sel.from, to: i };
  } else {
    if (!mine) return toast(t('err.notYours'));
    if (sel.from != null && sel.from !== i && G.map.territories[sel.from].adj.includes(i)) { sel = { from: sel.from, to: i }; amount = v.armies[sel.from] - 1; }
    else if (v.armies[i] < 2) toast(t('err.oneArmy'));
    else sel = sel.from === i ? {} : { from: i };
  }
  render();
}
function tip(i, e) {
  const box = $('tip');
  if (i < 0 || screen !== 'game' || !e) { box.hidden = true; return; }
  const v = G.replay ? G.replay.view : G.view, T = G.map.territories[i], c = G.map.continents[T.continent];
  box.replaceChildren(el('b', {}, T.name), `${nameOf(v.owner[i])} · ${v.armies[i]}`, el('br'), `${c.name} (+${c.bonus})`);
  box.hidden = false;
  box.style.left = Math.min(innerWidth - 250, e.clientX + 16) + 'px'; box.style.top = Math.min(innerHeight - 80, e.clientY + 16) + 'px';
}

function drawBoard() {
  const v = G.replay ? G.replay.view : G.view, on = myTurn();
  let targets = null, ui = {};
  if (on) {
    if (v.pending) ui = { from: v.pending.from, to: v.pending.to };
    else if (v.phase === 'attack' && sel.from != null) targets = new Set(foesOf(sel.from));
    else if (v.phase === 'fortify' && sel.from != null) targets = new Set(friendsOf(sel.from));
    else if (v.phase === 'setup' || v.phase === 'reinforce') targets = new Set(v.owner.flatMap((o, i) => (o === v.me ? [i] : [])));
    else targets = new Set(v.owner.flatMap((o, i) => (o === v.me && v.armies[i] > 1 && (v.phase === 'fortify' ? friendsOf(i) : foesOf(i)).length ? [i] : [])));
    if (!v.pending) ui = { ...sel, targets };
  }
  if (shownCont != null) ui = { targets: new Set(G.map.continents[shownCont]?.territories) };
  board.update(v, ui);
}
function render() {
  if (!G?.view) return;
  const v = G.replay ? G.replay.view : G.view;
  drawBoard();
  renderStrip(v); renderLegend(v); renderSecret(); renderBar();
  layout();
}
// "12 terr.", and only "12t" on phones
const unit = (key, n) => { const w = t(key).toLowerCase(); return el('span.unit', { 'data-s': w[0] }, el('span', {}, ` ${w.slice(0, n)}${w.length > n ? '.' : ''}`)); };
function renderStrip(v) {
  $('strip').replaceChildren(...v.players.map((p, i) => {
    const off = G.mode === 'net' && room?.seats[i] && !room.seats[i].on;
    const note = !p.alive ? t('p.out') : p.gaveUp ? t('p.auto') : off ? t('p.away') : i === v.me && G.mode === 'net' ? t('wait.you') : '';
    return el(`li.pl${v.turn === i && v.phase !== 'over' ? '.turn' : ''}${p.alive ? '' : '.out'}`, { 'aria-current': v.turn === i ? 'true' : null }, mark(p.color), el('span.nm', { title: nameOf(i) + (note ? ` (${note})` : '') }, nameOf(i), note && el('small', {}, ` ${note}`)), el('span.time', { id: v.turn === i ? 'time' : null }),
      el('span.nums', {}, el('span', { title: t('p.terr') }, el('b', {}, String(countOf(v, i))), unit('p.terr', 4)), el('span', { title: t('p.armies') }, el('b', {}, String(armiesOf(v, i))), unit('p.armies', 3)), p.kind !== 'neutral' && el('span', { title: t('p.cards') }, el('b', {}, String(p.hand ?? 0)), unit('p.cards', 9))));
  }));
  tickClock();
}
function tickClock() {
  const e = $('time'); if (!e || !G) return;
  if (!G.deadline || G.replay) { e.textContent = ''; return; }
  const s = Math.max(0, Math.ceil((G.deadline - Date.now()) / 1000));
  e.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; e.classList.toggle('low', s <= 15);
}
setInterval(tickClock, 500);
function contRows(v) {
  return G.map.continents.map((c, i) => {
    const who = v.players.findIndex((_, s) => holdsContinent(v, s, c)), n = v.me == null ? null : c.territories.filter((x) => v.owner[x] === v.me).length;
    return el(`div.cont${who >= 0 ? '.held' : ''}`, { title: who >= 0 ? nameOf(who) : '', 'data-c': i }, el('i', { style: `background:${CONTINENT_COLORS[i % CONTINENT_COLORS.length]}` }), el('span', {}, c.name, who >= 0 && ` ${PLAYER_MARKS[v.players[who].color]}`), el('span', {}, n == null ? String(c.territories.length) : `${n}/${c.territories.length}`), el('b', {}, `+${c.bonus}`));
  });
}
const renderLegend = (v) => $('legend').replaceChildren(...contRows(v));
// pointing at a continent in the legend shows it on the map
let shownCont = null;
const showCont = (c) => { if (c === shownCont || !G?.view) return; shownCont = c; drawBoard(); };
$('legend').addEventListener('pointerover', (e) => { const r = e.target.closest('.cont'); showCont(r ? +r.dataset.c : null); });
$('legend').addEventListener('pointerleave', () => showCont(null));

// --- mission and cards
const ICONS = { infantry: '<circle cx="12" cy="5" r="3"/><path d="M7 21v-9a5 5 0 0 1 10 0v9h-3v-5h-4v5z"/>', cavalry: '<path d="M6 21c0-5 2-6 4-8l-4 1-2-3 7-6V2l3 2c5 1 6 6 5 17z"/>', artillery: '<path d="M3 13 17 5l2 4-9 5z"/><circle cx="9" cy="16" r="5"/>', joker: '<path d="m12 2 3 7 7 .6-5.300 4.700L18.400 22 12 17.800 5.600 22l1.700-7.700L2 9.600 9 9z"/>' };
function cardFace(c, v, clickable) {
  const sy = symbolOf(c, v.size), own = c < v.size && v.owner[c] === v.me, svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'currentColor'); svg.setAttribute('aria-hidden', 'true'); svg.innerHTML = ICONS[sy];
  return el(`button.tc${own ? '.own' : ''}${picked.has(c) ? '.on' : ''}`, { type: 'button', disabled: !clickable, 'aria-pressed': String(picked.has(c)), onclick: () => { if (picked.has(c)) picked.delete(c); else if (picked.size < 3) picked.add(c); render(); } }, svg, el('b', {}, t('card.' + sy)), c < v.size ? terr(c) : '');
}
function missionText(m, v) {
  const conts = (ids) => ids.map((c) => G.map.continents[c]?.name).join(t('m.and'));
  const plain = (x) => (x.k === 'land' || x.k === 'land2' ? t('m.' + x.k, { n: x.n }) : x.k === 'cont' ? t('m.cont', { c: conts(x.c) }) + (x.any ? t('m.any') : '') : x.k === 'kill' ? t('m.kill', { n: nameOf(x.p) }) : t('m.all'));
  return { now: (seat) => { const a = activeMission(v, seat, m); return a === m || a.k === m.k ? plain(m) : t('m.killNow', { t: plain(a), n: nameOf(m.p) }); }, plain: plain(m) };
}
const canTrade = (v) => myTurn() && v.phase === 'reinforce' && (v.traded !== v.turns || v.players[v.me].cards.length >= HAND_LIMIT);
function secretNodes() {
  const v = G.view, me = v.me != null && v.players[v.me];
  if (!me || !me.cards) return [];
  const { have, need } = missionProgress(v, v.me, me.mission), trade = canTrade(v), sets = trade ? setsIn(me.cards, v.size, v.owner, v.me) : [];
  const now = [...picked], val = now.length === 3 ? setValue(now, v.size) : 0, own = now.filter((c) => c < v.size && v.owner[c] === v.me).length * 2;
  return [
    el('div.panehead', {}, el('h3', {}, t('m.title')), el('button.quiet', { type: 'button', style: 'padding:2px 8px;font-size:13px', onclick: () => { showMission = !showMission; render(); } }, t(showMission ? 'm.hide' : 'm.show'))),
    showMission && el('p', {}, missionText(me.mission, v).now(v.me)),
    showMission && el('div.prog', { role: 'img', 'aria-label': t('m.progress', { a: have, b: need }) }, el('i', { style: `width:${Math.min(100, (have / need) * 100)}%` })), showMission && el('span.note', {}, t('m.progress', { a: have, b: need })),
    el('h3', {}, `${t('card.title')} (${me.cards.length})`),
    !me.cards.length ? el('p.note', {}, t('card.none')) : !showMission ? el('p.note', {}, t('card.hidden')) : el('div.cards', {}, me.cards.map((c) => cardFace(c, v, trade && sets.length > 0))),
    showMission && sets.length > 0 && el('p.note', {}, now.length < 3 ? t('card.pick') : val ? t('card.set', { n: val + own }) : t('card.noSet')),
    showMission && sets.length > 0 && el('div.row', { style: 'display:flex;gap:6px' }, el('button.primary', { type: 'button', disabled: !val, onclick: () => act({ type: 'trade', cards: now }) }, t('b.trade')), el('button', { type: 'button', onclick: () => { picked = new Set(sets[0].cards); render(); } }, t('card.best'))),
  ].filter(Boolean);
}
function renderSecret() {
  const nodes = secretNodes();
  $('secret').style.display = nodes.length && !G.replay ? '' : 'none'; $('btnMission').style.display = nodes.length ? '' : 'none';
  $('secretBody').replaceChildren(...nodes);
  if (dlgKind === 'mission') $('dlgBody').replaceChildren(el('div', { style: 'display:grid;gap:10px' }, secretNodes()), el('button', { type: 'button', onclick: closeDialog }, t('ui.close')));
}

// --- what to do now
function renderBar() {
  const v = G.view, on = myTurn(), bar = $('bar'), name = nameOf(v.turn);
  const btn = (key, f, cls = '', extra = {}) => el(`button${cls && '.' + cls}`, { type: 'button', disabled: sent, onclick: f, ...extra }, t(key));
  const slider = (min, max) => { amount = Math.min(max, Math.max(min, amount)); const out = el('output', {}, String(amount)), s = el('input', { type: 'range', min, max, value: amount, 'aria-label': t('p.armies'), oninput: () => { amount = +s.value; out.textContent = s.value; } }); s.value = amount; return [s, out]; };
  let text = '', acts = [];
  bar.classList.toggle('mine', on);
  if (v.phase === 'over') { text = overTitle(v); acts = [btn('over.back', showResult, 'primary', { disabled: false })]; }
  else if (!on) {
    text = room?.lost && G.mode === 'net' ? t('net.lost') : t('do.waitPh', { n: name, p: t('ph.' + v.phase) });
    if (G.mode === 'local' && v.players.every((p) => p.kind !== 'human')) acts = [btn(table.paused ? 'b.resume' : 'b.pause', () => { table.pause(!table.paused); }, '', { disabled: false })];
  } else if (v.pending) {
    const { from, to, min, max } = v.pending;
    text = t('do.occupy', { a: terr(from), b: terr(to) }); acts = [...slider(min, max), btn('b.move', () => act({ type: 'occupy', n: amount }), 'primary')];
  } else if (v.phase === 'setup' || v.phase === 'reinforce') {
    const hand = v.players[v.me].cards.length, sets = canTrade(v) && setsIn(v.players[v.me].cards, v.size, v.owner, v.me).length;
    text = v.phase === 'reinforce' && hand >= HAND_LIMIT ? t('do.mustTrade', { n: hand }) : t('do.place', { n: v.pool });
    acts = [el('span.note', {}, t('b.qty')), el('div.seg', { role: 'group', 'aria-label': t('b.qty') }, [1, 3, 5, 0].map((n) => el('button', { type: 'button', 'aria-pressed': String(qty === n), onclick: () => { qty = n; render(); } }, n ? String(n) : t('b.allQty')))), el('span.grow')];
    if (sets) acts.push(btn('b.trade', () => { picked = new Set(setsIn(v.players[v.me].cards, v.size, v.owner, v.me)[0].cards); showMission = true; if (getComputedStyle($('secret')).display === 'none') openPanel('mission'); render(); }));
  } else if (v.phase === 'attack') {
    if (sel.to != null) {
      const x = v.armies[sel.from], y = v.armies[sel.to];
      text = t('do.ready', { a: terr(sel.from), b: terr(sel.to), x, y, p: Math.min(99, Math.round(winChance(x - 1, y) * 100)) });
      acts = [btn('b.attack', () => act({ type: 'attack', ...sel }), 'primary'), btn('b.all', () => act({ type: 'attack', ...sel, all: true }), '', { title: t('b.allTip') }), btn('b.cancel', () => { sel = {}; render(); }, 'quiet')];
    } else text = sel.from != null ? t('do.target', { a: terr(sel.from) }) : t('do.attack');
    if (sel.to == null) acts.push(el('span.grow'), btn('b.toFortify', () => act({ type: 'endAttack' })), btn('b.end', () => act({ type: 'end' })));
  } else {
    if (sel.to != null) { text = t('do.fortN', { a: terr(sel.from), b: terr(sel.to) }); acts = [...slider(1, v.armies[sel.from] - 1), btn('b.move', () => act({ type: 'fortify', ...sel, n: amount }), 'primary'), btn('b.cancel', () => { sel = {}; render(); }, 'quiet')]; }
    else { text = sel.from != null ? t('do.fortTo', { a: terr(sel.from) }) : t('do.fortify'); acts = [el('span.grow'), btn('b.end', () => act({ type: 'end' }), 'primary')]; }
  }
  const order = ['reinforce', 'attack', 'fortify'], at = order.indexOf(v.phase);
  // the same controls are kept while only numbers change, so the focus is not lost
  const old = document.activeElement?.closest?.('#bar') ? [...bar.querySelectorAll('button')].indexOf(document.activeElement) : -1;
  bar.replaceChildren(...[at >= 0 && el('div.steps', {}, order.map((p, i) => el(`span${i === at ? '.on' : i < at ? '.done' : ''}`, {}, t('ph.' + p)))), v.phase === 'setup' && el('div.steps', {}, el('span.on', {}, t('ph.setup'))), el('div.say', {}, text), acts.length > 0 && el('div.acts', {}, acts)].filter(Boolean));
  if (old >= 0) (bar.querySelectorAll('button')[old] || bar.querySelector('button'))?.focus();
}
document.addEventListener('keydown', (e) => {
  if (screen !== 'game' || dlg.open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.key === 'Escape') { sel = {}; render(); }
  if (e.key === 'Enter' && !e.target.closest('button')) $('bar').querySelector('button.primary')?.click();
});

// --- panels ------------------------------------------------------------------------------------------------------
function statsTable(v) {
  const cols = [['p.terr', (p, i) => countOf(v, i)], ['p.armies', (p, i) => armiesOf(v, i)], ['p.income', (p, i) => (p.alive && p.kind !== 'neutral' ? incomeOf(v, i) : '–')], ['p.won', (p) => p.st.won], ['p.lost', (p) => p.st.lost], ['p.kills', (p) => p.st.kills], ['p.losses', (p) => p.st.losses], ['p.sets', (p) => p.st.sets]];
  return el('div.scroll', {}, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, t('p.name')), cols.map(([k]) => el('th', {}, t(k))))), el('tbody', {}, v.players.map((p, i) => el('tr', {}, el('td', {}, mark(p.color), ' ', nameOf(i)), cols.map(([, f]) => el('td', {}, String(f(p, i)))))))));
}
function openPanel(kind) {
  if (kind === 'rules') return showRules();
  if (!G?.view) return;
  const v = G.view, open = (k) => el('button', { type: 'button', onclick: () => openPanel(k) }, t('pan.' + k));
  if (kind === 'mission') { openDialog('mission', []); renderSecret(); }
  if (kind === 'menu') openDialog('menu', [head(`${GAME_NAME} · ${t('pan.round', { n: v.round || 1 })}`), el('div.menu', {}, open('list'), open('stats'), open('log'), open('cont'),
    el('button', { type: 'button', onclick: () => { board.fit(); closeDialog(); } }, t('pan.view')), el('button', { type: 'button', 'aria-pressed': String(contView), onclick: () => { contView = !contView; board.continents(contView); closeDialog(); } }, t('pan.contView')),
    el('button', { type: 'button', onclick: showRules }, t('ui.rules')), el('button', { type: 'button', onclick: () => setHc(!document.body.classList.contains('hc')) }, t('pan.hc')),
    el('button', { type: 'button', onclick: () => { setLang(getLang() === 'it' ? 'en' : 'it'); closeDialog(); } }, getLang() === 'it' ? 'English' : 'Italiano'), el('button.danger', { type: 'button', onclick: askLeave }, t('pan.leave')))]);
  if (kind === 'stats') openDialog('stats', [head(t('pan.stats')), statsTable(v)], { wide: true });
  if (kind === 'log') openDialog('log', [head(t('pan.log')), el('ul.loglist', {}, G.log.slice(-150).reverse().map((l) => el(`li${l.turn ? '.t' : ''}`, {}, l.text)))]);
  if (kind === 'cont') openDialog('cont', [head(t('pan.cont')), el('div', { style: 'display:grid;gap:6px' }, contRows(v))]);
  if (kind === 'list') openDialog('list', [head(t('pan.list')), el('p.note', {}, t('a.listHelp')), ...G.map.continents.map((c) => el('div', {}, el('h3', {}, `${c.name} (+${c.bonus})`), el('div.terrs', {}, c.territories.map((i) => el('button', { type: 'button', 'aria-label': t('a.terr', { n: terr(i), c: c.name, p: nameOf(v.owner[i]), a: v.armies[i] }), onclick: () => { closeDialog(); pick(i); $('bar').querySelector('button')?.focus(); } }, mark(v.players[v.owner[i]].color), terr(i), el('b', {}, String(v.armies[i]))))))) ], { wide: true });
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b) openPanel(b.dataset.open); });
function setHc(on) { document.body.classList.toggle('hc', on); store.set('confini.hc', on); }
setHc(!!store.get('confini.hc'));
function askLeave() {
  const over = G.view.phase === 'over', why = G.mode === 'local' ? 'leave.local' : net.role === 'host' ? 'leave.host' : net.role === 'guest' ? 'leave.guest' : 'leave.spect';
  if (over) return leaveGame();
  openDialog('leave', [head(t('leave.q')), el('p', {}, t(why)), el('div.row', {}, el('button.danger', { type: 'button', onclick: leaveGame }, t('wait.leave')), el('button', { type: 'button', onclick: closeDialog }, t('leave.stay')))]);
}
function leaveGame() {
  closeDialog();
  if (G?.mode === 'net') return net.leave();
  table?.close(); table = null; G = null; show('home');
}

// --- the end, and the replay -------------------------------------------------------------------------------------------
// several people on one screen: say who won, "you" would be ambiguous
const overTitle = (v) => (v.winner === v.me && !(G.mode === 'local' && v.players.filter((p) => p.kind === 'human').length > 1) ? t('over.you') : t('over.win', { n: nameOf(v.winner) }));
function showResult() {
  if (!G?.view || G.view.phase !== 'over') return;
  const v = G.view, w = v.players[v.winner], host = G.mode === 'local' || net.role === 'host', m = (i) => missionText(v.players[i].mission, v);
  const again = (fresh) => { closeDialog(); const next = fresh ? { seed: newSeed() } : {}; if (G.mode === 'net') net.start(next); else startLocal({ ...G.cfg, ...next }, G.cfg.players); };
  openDialog('over', [head(overTitle(v)),
    el('p', {}, mark(w.color), ' ', v.why === 'last' ? t('over.last') : t('over.mission', { m: m(v.winner).now(v.winner) })),
    el('div.row', {}, host && el('button.primary', { type: 'button', onclick: () => again(true) }, t('over.newMap')), host && el('button', { type: 'button', onclick: () => again(false) }, t('over.again')),
      !host && net.role === 'guest' && el('button.primary', { type: 'button', onclick: (e) => { net.again(); e.target.disabled = true; e.target.textContent = t('over.asked'); } }, t('over.ask')),
      v.frames?.length > 1 && el('button', { type: 'button', onclick: startReplay }, t('over.replay')), el('button', { type: 'button', onclick: closeDialog }, t('over.map')), el('button', { type: 'button', onclick: leaveGame }, t('over.home'))),
    statsTable(v), v.missions && el('div', {}, el('h3', {}, t('over.missions')), el('ul', {}, v.players.flatMap((p, i) => (p.mission ? [el('li', { style: 'margin-top:5px' }, mark(p.color), ` ${nameOf(i)}: ${m(i).plain}`)] : []))))], { wide: true });
  $('dlgBody').className = 'win';
}
let rpTimer = null;
function startReplay() {
  closeDialog(); $('dice').classList.remove('show');
  $('rpAt').max = G.view.frames.length - 1; $('replay').hidden = false; document.body.classList.add('replaying');
  frameAt(0); playReplay(true);
}
function frameAt(k) {
  const f = G.view.frames[k];
  G.replay = { view: { ...G.view, turn: f.p, me: null, phase: 'attack', owner: f.b.map((x) => Math.floor(x / 1000)), armies: f.b.map((x) => x % 1000) } };
  for (const [i, p] of (G.replay.view.players = G.view.players.map((x) => ({ ...x }))).entries()) { p.alive = G.replay.view.owner.includes(i); p.hand = 0; }
  $('rpAt').value = k; $('rpText').textContent = t('rp.turn', { a: k + 1, b: G.view.frames.length, n: nameOf(f.p) });
  render();
}
function playReplay(on) {
  clearInterval(rpTimer); rpTimer = null; $('rpPlay').textContent = t(on ? 'rp.stop' : 'rp.play');
  if (on) rpTimer = setInterval(() => { const k = +$('rpAt').value + 1; if (!G?.replay || k >= G.view.frames.length) playReplay(false); else frameAt(k); }, 650);
}
function endReplay() { playReplay(false); $('replay').hidden = true; document.body.classList.remove('replaying'); if (G) { G.replay = null; render(); } }
$('rpPlay').onclick = () => { if (!rpTimer && $('rpAt').value === $('rpAt').max) frameAt(0); playReplay(!rpTimer); };
$('rpAt').oninput = () => { playReplay(false); frameAt(+$('rpAt').value); };
$('rpClose').onclick = () => { endReplay(); showResult(); };

// --- games on this screen ------------------------------------------------------------------------------------------------
const LOCAL_KEY = 'confini.local';
let table = null, holder = null; // holder: the person holding the device, when several share it
function openLocal(cfg) {
  table?.close(); endReplay(); begin('local', (a) => { const seat = table.state.turn; try { table.act(seat, a); } catch (e) { sent = false; toast(t(e.message)); } });
  G.cfg = cfg; room = null; holder = null;
  const t0 = table = createTable({ onChange: (ev) => {
    if (table !== t0) return;
    const s = t0.state, people = s.players.flatMap((p, i) => (p.kind === 'human' ? [i] : []));
    store.set(LOCAL_KEY, s.phase === 'over' ? null : { cfg, state: s });
    const shared = people.length > 1, seat = !shared ? people[0] ?? null : people.includes(s.turn) ? s.turn : null;
    // the placement goes round quickly and shows no secrets: no need to hand over the device each time
    const ask = shared && seat != null && s.phase !== 'setup' && s.phase !== 'over' && holder !== seat;
    if (shared && s.phase === 'setup') showMission = false;
    receive(t0.view(ask ? null : seat), ev);
    if (!ask) return;
    openDialog('pass', [el('h2', {}, t('pass.title', { n: s.players[seat].name })), el('p', {}, t('pass.text')), el('button.primary.big', { type: 'button', onclick: () => { holder = seat; showMission = true; closeDialog(); receive(t0.view(seat)); } }, t('pass.go', { n: s.players[seat].name }))], { modal: true });
  } });
}
function startLocal(cfg, players) { openLocal({ ...cfg, players }); table.start(cfg, players); }
function resumeLocal() { const sv = store.get(LOCAL_KEY); if (!sv?.state) return; try { openLocal(sv.cfg); table.restore(sv.state, sv.cfg); } catch (e) { console.error(e); store.set(LOCAL_KEY, null); leaveGame(); } }

// --- notifications: only while the page is in the background --------------------------------------------------------------
let unseen = 0;
function askNotify() { try { if (typeof Notification === 'function' && Notification.permission === 'default') Notification.requestPermission()?.catch?.(() => {}); } catch {} }
function notify(body, tag) {
  if (G?.mode === 'local' || (!document.hidden && document.hasFocus())) return;
  document.title = `(${++unseen}) ${GAME_NAME}`;
  if (typeof Notification !== 'function' || Notification.permission !== 'granted') return;
  try { const n = new Notification(GAME_NAME, { body, tag }); n.onclick = () => { focus(); n.close(); }; } catch {}
}
const back = () => { if (!document.hidden) { unseen = 0; document.title = GAME_NAME; } };
document.addEventListener('visibilitychange', back); addEventListener('focus', back);

// --- network -----------------------------------------------------------------------------------------------------------------
let net = null;
const chat = createChat({ t, onLangChange, send: (d) => net?.chat(d) });
const on = {
  rooms(list, n) { rooms = list; relays = n; renderRooms(); },
  room(r, reason) {
    room = r;
    if (!r) {
      chat.show(false); chat.clear(); setUrl(null); G = null; endReplay(); closeDialog(); show('home');
      if (reason !== 'unload') toast(t('net.r.' + reason));
      return;
    }
    chat.show(r.you != null && r.seats.length > 1);
    if (!r.started) { if (screen !== 'wait') show('wait'); renderWait(); } else if (G?.view) render();
  },
  game(view, ev, left) {
    if (!G || G.mode !== 'net' || ev.some((e) => e.k === 'start')) { endReplay(); begin('net', (a) => net.act(a)); if (ev.length) notify(t('n.start'), 'start'); }
    receive(view, ev, left);
    if (view.phase === 'over' && ev.length) notify(t('n.over'), 'over');
  },
  chat(d, from) { if (chat.receive(d, from) && d.t === 'chat') notify(`${from.name}: ${String(d.text).slice(0, 140)}`, 'chat'); },
  error(key) { sent = false; toast(t(key)); if (G?.view) render(); },
  notice(key, vars) { const s = t(key, vars); toast(s, key === 'nick.clash' ? 7000 : undefined); chat.system(s); },
  again(n) { toast(t('net.again', { n }), 6000); },
};

// --- start --------------------------------------------------------------------------------------------------------------------
for (const b of document.querySelectorAll('.lang')) b.onclick = () => setLang(getLang() === 'it' ? 'en' : 'it');
function translate() {
  applyStatic();
  for (const b of document.querySelectorAll('.lang')) b.textContent = getLang() === 'it' ? 'EN' : 'IT';
  renderNick(); renderForm(); renderRooms(); renderResume();
  if (screen === 'wait') renderWait(); if (screen === 'game') render();
}
onLangChange(translate);
tab('rooms');
translate(); show('home');
addEventListener('beforeunload', () => net?.unload());
try {
  const { createNet } = await import('./net.js'); // games on this screen work without it
  net = createNet({ on, getNick: () => nick, getLang });
  net.listen(screen === 'home'); renderResume();
  const q = new URLSearchParams(location.search), code = (q.get('room') || q.get('watch') || '').toUpperCase();
  if (/^[A-Z2-9]{8}$/.test(code)) { if (net.saved()?.code === code) withNick(() => net.reopen()); else enter(code, !q.get('room')); }
} catch (e) { console.error(e); $('relay').textContent = t('net.unavailable'); }
if (new URLSearchParams(location.search).has('rules')) showRules();
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) window.CONFINI = { get G() { return G; }, get table() { return table; }, get net() { return net; }, board, pick, act }; // for tests

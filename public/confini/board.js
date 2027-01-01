// The 3D map: territories as raised pieces on the sea, armies as stacks with their number.
// Draws only when something changes, so a long game does not drain the battery.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export const PLAYER_COLORS = { red: '#d64a3a', blue: '#3f86d8', green: '#45a25a', yellow: '#e9bd35', violet: '#9b64cc', white: '#e9e7de', neutral: '#7c898c' };
export const PLAYER_MARKS = { red: '●', blue: '■', green: '▲', yellow: '◆', violet: '★', white: '✚', neutral: '–' };
export const CONTINENT_COLORS = ['#c98a6b', '#7fb08a', '#7fa3c9', '#cdb46a', '#a98bc4', '#6fb3ac', '#c98497', '#98a3ae', '#b39f7d', '#8fb56f', '#b07fae'];
const WIDTH = 26;      // world units across the map
const UP = 0.34;       // height of the land

export function createBoard(container, { onPick = () => {}, onHover = () => {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0e2c35');
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.maxPolarAngle = 1.25; controls.minDistance = 6; controls.maxDistance = 60;
  controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
  controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
  scene.add(new THREE.HemisphereLight('#e8f4f2', '#1a3a40', 1.5));
  const sun = new THREE.DirectionalLight('#fff1d6', 2.1);
  sun.position.set(-9, 18, -8); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 12, bottom: -12, far: 50 });
  sun.shadow.bias = -0.0006;
  scene.add(sun);

  let root = null, map = null, land = [], tokens = [], unit = 1, last = null, lastUi = {}, byContinent = false, hover = -1, insets = { left: 0, right: 0, top: 0, bottom: 0 };
  let dirty = true;
  const anims = new Set(); // functions (now) => still running
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const px = (x) => (x - map.W / 2) * unit, pz = (y) => (y - map.H / 2) * unit;

  // --- number badges: one texture for each look, shared -------------------------------------------
  const badges = new Map();
  function badge(color, n, state) {
    const id = `${color}/${n}/${state}`;
    if (badges.has(id)) return badges.get(id);
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'), light = ['white', 'yellow'].includes(color);
    g.beginPath(); g.arc(64, 64, 50, 0, 7); g.fillStyle = PLAYER_COLORS[color]; g.fill();
    g.lineWidth = 7; g.strokeStyle = state === 'sel' ? '#ffffff' : state === 'target' ? '#ffdf7a' : 'rgba(8,24,30,.85)'; g.stroke();
    g.fillStyle = light ? '#10252b' : '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `800 ${n > 99 ? 42 : 56}px "Avenir Next", "Helvetica Neue", sans-serif`; g.fillText(String(n), 64, 55);
    g.font = '700 27px sans-serif'; g.fillText(PLAYER_MARKS[color], 64, 94);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
    badges.set(id, mat);
    return mat;
  }

  function seaTexture(m) { // depth lines around the coasts, as on a nautical chart
    const k = 5, c = document.createElement('canvas'); c.width = m.W * k; c.height = m.H * k;
    const g = c.getContext('2d'), img = g.createImageData(c.width, c.height), d = m.sea;
    const tints = CONTINENT_COLORS.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const fx = Math.min(m.W - 1.001, Math.max(0, x / k - 0.5)), fy = Math.min(m.H - 1.001, Math.max(0, y / k - 0.5)), i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, a = j * m.W + i;
      const s = (d[a] * (1 - u) + d[a + 1] * u) * (1 - v) + (d[a + m.W] * (1 - u) + d[a + m.W + 1] * u) * v;
      const near = Math.max(0, 1 - s / 13), line = [2.2, 4.6, 8].reduce((n, l, q) => n + Math.max(0, 1 - Math.abs(s - l) * 5) * (0.34 - q * 0.09), 0);
      const o = (y * c.width + x) * 4, t = near * near * 0.75, rgb = [18 + 42 * t + 120 * line, 58 + 62 * t + 110 * line, 70 + 58 * t + 100 * line];
      // the shallows take the continent's colour, so its extent is always visible
      const of = m.shore[Math.round(fy) * m.W + Math.round(fx)], tint = of >= 0 ? Math.max(0, Math.min(1, (2.6 - s) * 2)) * 0.9 : 0;
      for (let q = 0; q < 3; q++) img.data[o + q] = rgb[q] * (1 - tint) + (tint ? tints[of % tints.length][q] : 0) * tint;
      img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    return tex;
  }

  function setMap(m) {
    if (map === m) return;
    if (root) { scene.remove(root); root.traverse((o) => { if (o.isSprite) return; o.geometry?.dispose(); for (const mat of [o.material].flat()) { mat?.map?.dispose(); mat?.dispose(); } }); }
    map = m; unit = WIDTH / m.W; root = new THREE.Group(); scene.add(root); land = []; tokens = []; last = null;
    const size = [m.W * unit, m.H * unit];
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(...size), new THREE.MeshStandardMaterial({ map: seaTexture(m), roughness: 0.85 }));
    sea.rotation.x = -Math.PI / 2; sea.receiveShadow = true; root.add(sea);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(size[0] + 0.7, 0.5, size[1] + 0.7), new THREE.MeshStandardMaterial({ color: '#0a1f27', roughness: 0.6 }));
    frame.position.y = -0.27; root.add(frame);
    const edge = new THREE.LineBasicMaterial({ color: '#0b1c22', transparent: true, opacity: 0.75 });
    const path = (l, P) => { const p = new P(); l.forEach(([x, y], i) => p[i ? 'lineTo' : 'moveTo'](px(x), -pz(y))); return p; };
    for (const t of m.territories) {
      const shape = path(t.loops[0], THREE.Shape);
      shape.holes = t.loops.slice(1).map((l) => path(l, THREE.Path));
      const geo = new THREE.ExtrudeGeometry(shape, { depth: UP, bevelEnabled: false });
      const top = new THREE.MeshStandardMaterial({ color: '#8fa', roughness: 0.75 });
      const side = new THREE.MeshStandardMaterial({ color: new THREE.Color(CONTINENT_COLORS[t.continent % CONTINENT_COLORS.length]).multiplyScalar(0.75), roughness: 0.9 });
      const mesh = new THREE.Mesh(geo, [top, side]);
      mesh.rotation.x = -Math.PI / 2; mesh.castShadow = mesh.receiveShadow = true; mesh.userData.t = t.id;
      for (const l of t.loops) {
        const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(l.map(([x, y]) => new THREE.Vector3(px(x), -pz(y), UP + 0.012))), edge);
        mesh.add(line);
      }
      root.add(mesh); land.push(mesh);
      const r = Math.max(0.24, Math.min(0.42, t.room * unit * 0.6));
      const stack = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.06, 1, 28), new THREE.MeshStandardMaterial({ roughness: 0.45 }));
      stack.castShadow = true;
      const num = new THREE.Sprite(badge('neutral', 1, ''));
      num.renderOrder = 5; num.scale.setScalar(r * 2.9); num.userData.size = r * 2.9;
      root.add(stack, num); tokens.push({ stack, num, x: px(t.x), z: pz(t.y) });
    }
    // sea routes: a row of buoys
    const pts = m.routes.flatMap((r) => { const n = Math.max(2, Math.round(r.d / 1.5)); return Array.from({ length: n + 1 }, (_, i) => [r.ax + ((r.bx - r.ax) * i) / n, r.ay + ((r.by - r.ay) * i) / n]); });
    const buoys = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.055, 0.055, 0.05, 10), new THREE.MeshStandardMaterial({ color: '#f4ead0', emissive: '#6d6448' }), pts.length);
    pts.forEach(([x, y], i) => buoys.setMatrixAt(i, new THREE.Matrix4().makeTranslation(px(x), 0.04, pz(y))));
    root.add(buoys);
    fit();
  }

  // camera above the map, slightly tilted, centred in the part of the screen the panels leave free
  function fit() {
    if (!map) return;
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    const fw = Math.max(0.3, 1 - (insets.left + insets.right) / w), fh = Math.max(0.3, 1 - (insets.top + insets.bottom) / h);
    const tan = Math.tan((camera.fov * Math.PI) / 360), H = map.H * unit;
    const dist = Math.max((WIDTH * 0.5) / (tan * camera.aspect * fw), (H * 0.5) / (tan * fh)) * 1.01;
    const perPx = (2 * dist * tan) / h, dx = ((insets.right - insets.left) / 2) * perPx, dz = ((insets.bottom - insets.top) / 2) * perPx;
    controls.target.set(dx, 0, dz);
    controls.maxDistance = dist * 1.5;
    camera.position.set(dx, dist * 0.94, dz + dist * 0.34);
    controls.update(); dirty = true;
  }

  // v: { owner, armies, players } (or null: the map alone); ui: { from, to, targets, mine, dim }
  function update(v, ui = {}) {
    last = v; lastUi = ui;
    if (!map) return;
    const c = new THREE.Color();
    map.territories.forEach((t, i) => {
      const own = v && v.owner[i] < v.players.length ? v.players[v.owner[i]].color : null;
      const [top] = land[i].material, sel = ui.from === i || ui.to === i, target = ui.targets?.has(i);
      c.set(byContinent || !own ? CONTINENT_COLORS[t.continent % CONTINENT_COLORS.length] : PLAYER_COLORS[own]);
      if (!byContinent && own) c.lerp(new THREE.Color('#1d3b40'), 0.2);
      if (ui.targets && !target && !sel) c.lerp(new THREE.Color('#1d3b40'), 0.38);
      top.color.copy(c);
      top.emissive.set(sel ? '#5a5032' : target ? '#3a3212' : hover === i ? '#1c2a2a' : '#000000');
      const lift = sel ? 0.16 : target ? 0.07 : 0;
      land[i].position.y = lift;
      const k = tokens[i], n = v ? v.armies[i] : 0;
      k.stack.visible = k.num.visible = !!v && n > 0;
      if (!k.num.visible) return;
      const h = 0.07 + 0.055 * Math.min(9, Math.sqrt(n) * 1.5);
      k.stack.scale.y = h; k.stack.position.set(k.x, UP + lift + h / 2, k.z);
      k.stack.material.color.set(PLAYER_COLORS[own]).multiplyScalar(0.72);
      k.num.material = badge(own, n, sel ? 'sel' : target ? 'target' : '');
      k.num.position.set(k.x, UP + lift + h + 0.1, k.z);
    });
    renderer.shadowMap.needsUpdate = true; dirty = true;
  }

  // --- animations -----------------------------------------------------------------------------------
  function animate(ms, step, done = () => {}) {
    if (calm.matches) { step(1); done(); dirty = true; return; }
    const t0 = performance.now();
    const f = (now) => { const k = Math.min(1, (now - t0) / ms); step(k); if (k < 1) return true; done(); return false; };
    anims.add(f);
  }
  function arrow(from, to, color, ms = 800) {
    const a = tokens[from], b = tokens[to];
    if (!a || !b) return;
    const A = new THREE.Vector3(a.x, UP + 0.4, a.z), B = new THREE.Vector3(b.x, UP + 0.4, b.z), M = A.clone().lerp(B, 0.5);
    M.y += 0.8 + A.distanceTo(B) * 0.22;
    const geo = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(A, M, B), 30, 0.07, 8), n = geo.index.count;
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[color] || '#fff', transparent: true }));
    mesh.renderOrder = 4; root.add(mesh);
    const gone = () => { mesh.removeFromParent(); geo.dispose(); mesh.material.dispose(); };
    animate(ms, (k) => { geo.setDrawRange(0, Math.floor((n * Math.min(1, k * 2)) / 3) * 3); mesh.material.opacity = k < 0.6 ? 1 : (1 - k) / 0.4; }, gone);
  }
  function pulse(t) {
    const k = tokens[t]; if (!k) return;
    const s = k.num.userData.size;
    animate(420, (p) => k.num.scale.setScalar(s * (1 + 0.45 * Math.sin(p * Math.PI))), () => k.num.scale.setScalar(s));
  }

  // --- pointer --------------------------------------------------------------------------------------
  const ray = new THREE.Raycaster(), at = new THREE.Vector2();
  function pick(e) {
    const r = renderer.domElement.getBoundingClientRect();
    at.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(at, camera);
    return ray.intersectObjects(land, false)[0]?.object.userData.t ?? -1;
  }
  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, b: e.button }; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (down && down.b === 0 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 7) onPick(pick(e), e);
    down = null;
  });
  const setHover = (t, e) => { if (t !== hover) { hover = t; renderer.domElement.style.cursor = t >= 0 ? 'pointer' : 'grab'; update(last, lastUi); } onHover(t, e); };
  renderer.domElement.addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch' && !e.buttons) setHover(pick(e), e); });
  renderer.domElement.addEventListener('pointerleave', () => setHover(-1));
  controls.addEventListener('change', () => { dirty = true; });

  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); fit();
  }
  new ResizeObserver(resize).observe(container);
  resize();
  renderer.setAnimationLoop((now) => {
    controls.update();
    for (const f of [...anims]) { if (!f(now)) anims.delete(f); dirty = true; }
    if (dirty) { dirty = false; renderer.render(scene, camera); }
  });

  return {
    setMap, update, arrow, pulse, fit,
    insets(next) { if (JSON.stringify(next) !== JSON.stringify(insets)) { insets = next; fit(); } },
    continents(on) { byContinent = on; update(last, lastUi); },
    // screen position of a territory (tests and labels)
    where(t) { const v = new THREE.Vector3(tokens[t].x, UP, tokens[t].z).project(camera), r = renderer.domElement.getBoundingClientRect(); return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height]; },
  };
}

// A small flat drawing of a map (new game form, rooms list).
export function drawMini(canvas, m) {
  const ratio = Math.min(devicePixelRatio || 1, 2), w = canvas.clientWidth || 120, k = (w * ratio) / m.W;
  canvas.width = w * ratio; canvas.height = Math.round(m.H * k);
  const g = canvas.getContext('2d');
  g.scale(k, k); g.lineJoin = 'round';
  g.strokeStyle = 'rgba(244,234,208,.75)'; g.lineWidth = Math.max(0.7, 1 / k); g.setLineDash([1.6, 1.6]);
  for (const r of m.routes) { g.beginPath(); g.moveTo(r.ax, r.ay); g.lineTo(r.bx, r.by); g.stroke(); }
  g.setLineDash([]); g.strokeStyle = '#12303a'; g.lineWidth = Math.max(0.5, 0.9 / k);
  for (const t of m.territories) {
    g.beginPath();
    for (const l of t.loops) { l.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](x, y)); g.closePath(); }
    g.fillStyle = CONTINENT_COLORS[t.continent % CONTINENT_COLORS.length]; g.fill('evenodd'); g.stroke();
  }
}

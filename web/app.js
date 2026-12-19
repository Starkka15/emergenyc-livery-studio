import * as THREE from 'three';
import { OrbitControls } from './lib/OrbitControls.js';

const $ = id => document.getElementById(id);
const token = new URLSearchParams(location.hash.slice(1)).get('t') || sessionStorage.t || '';
sessionStorage.t = token;
const q = o => new URLSearchParams({ ...o, t: token });
async function api(path, params = {}, opt = {}) {
  const r = await fetch(`/api/${path}?${q(params)}`, opt);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r;
}
const say = (msg, bad) => { $('status').textContent = msg; $('status').className = bad ? 'bad' : ''; };
const busy = msg => { $('busy').hidden = !msg; $('busy').textContent = msg || ''; };

// ---- state ---------------------------------------------------------------------
let vehicles = [], modsDir = '', car = null, loads = 0;
let matIndex = -1, image = null, stockImage = null, gridImage = null, tris = [], stockLoads = 0, edits = new Map(), aspect = 1;
const garage = new Map(); // vehicle name -> its edits, so switching vehicles loses nothing
let mask = null; // red picture of the shared areas, made when it is first needed
let view = { x: 0, y: 0, s: 1 }, hover = null, drag = null, confirmReplace = '';
let group = null, box = new THREE.Box3(), pending3d = false, pending2d = false, rayAt = 0;

// ---- 3D scene ------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ canvas: $('gl'), antialias: true });
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2b3138);
const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 500);
const controls = new OrbitControls(camera, $('gl'));
controls.addEventListener('change', () => draw3d());
scene.add(new THREE.HemisphereLight(0xffffff, 0x777f88, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(6, 12, 8); scene.add(sun);
const back = new THREE.DirectionalLight(0xffffff, 0.8); back.position.set(-6, 6, -9); scene.add(back);
const marker = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff2bd6, depthTest: false }));
marker.renderOrder = 9; marker.visible = false; scene.add(marker);

function draw3d() {
  if (pending3d) return; pending3d = true;
  requestAnimationFrame(() => { pending3d = false; renderer.render(scene, camera); });
}
function resize() {
  const r = $('view3d').getBoundingClientRect();
  renderer.setPixelRatio(devicePixelRatio); renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / r.height; camera.updateProjectionMatrix(); draw3d(); fit();
}
function look(v) {
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
  // +Z is the front of the vehicle. X is mirrored from Unity, so the vehicle's left side is +X.
  const d = { left: [1, .12, 0], right: [-1, .12, 0], front: [0, .15, 1], back: [0, .15, -1], top: [0, 1, .001], corner: [.8, .45, .85] }[v];
  const dir = new THREE.Vector3(...d).normalize(), tan = Math.tan(camera.fov * Math.PI / 360), ends = v === 'front' || v === 'back';
  const wide = ends ? s.x : v === 'top' ? s.x : s.z, tall = v === 'top' ? s.z : s.y;
  const dist = Math.max(tall / 2 / tan, wide / 2 / tan / camera.aspect) * 1.15 + (ends ? s.z : v === 'top' ? s.y : s.x) / 2 * (v === 'corner' ? 0 : 1);
  controls.target.copy(c); camera.position.copy(c).addScaledVector(dir, dist); controls.update(); draw3d();
}
document.querySelectorAll('[data-v]').forEach(b => b.onclick = () => look(b.dataset.v));

// ---- vehicles ------------------------------------------------------------------
function list() {
  const f = $('search').value.toLowerCase(), groups = {};
  for (const v of vehicles) if ((v.name + v.note).toLowerCase().includes(f)) (groups[v.note || 'Other'] ??= []).push(v);
  $('list').replaceChildren(...Object.keys(groups).sort((a, b) => a.localeCompare(b)).flatMap(g => {
    const h = document.createElement('h3'); h.textContent = g.replace('/', ' · ').replace('Rmp', 'Patrol cars');
    return [h, ...groups[g].map(v => {
      const b = document.createElement('button'); b.textContent = v.name;
      b.ariaPressed = String(car?.name === v.name); b.onclick = () => loadCar(v.name); return b;
    })];
  }));
}
$('search').oninput = list;

async function loadCar(name) {
  const mine = ++loads;
  busy(`Loading ${name}… the first time can take a few seconds`);
  try {
    const head = await (await api('vehicle', { name })).json();
    const buf = await (await api('vehicle', { name, part: 'bin' })).arrayBuffer();
    if (mine !== loads) return;
    const nv = head.vertices;
    car = { ...head, pos: new Float32Array(buf, 0, nv * 3), nor: new Float32Array(buf, nv * 12, nv * 3),
      uv: new Float32Array(buf, nv * 24, nv * 2), idx: new Uint32Array(buf, nv * 32, head.indices) };
    gridImage = null; hover = null; matIndex = -1;
    if (!garage.has(name)) garage.set(name, new Map()); edits = garage.get(name);
    buildScene(); list(); setHover(null);
    $('title').textContent = name; $('note').textContent = vehicles.find(v => v.name === name)?.note.replace('/', ' · ') || '';
    const sel = $('material'); sel.replaceChildren();
    const plates = car.order.filter(i => isPlate(car.materials[i])), [first, ...rest] = car.order.filter(i => car.materials[i].tex && !plates.includes(i));
    for (const i of [first, ...plates, ...rest]) {
      const m = car.materials[i];
      const o = document.createElement('option'); o.value = i; o.textContent = `${matLabel(m)} (${m.tex.w}×${m.tex.h})${m.area ? '' : ' - hidden parts only'}`; sel.append(o);
    }
    look('corner');
    say(head.skipped.length ? `${head.skipped.length} small parts could not be read and are left out.` : 'Click a part of the vehicle to go to its texture.');
    await selectMaterial(+sel.value);
  } catch (e) { if (mine === loads) say(`Could not load ${name}: ${e.message}`, true); } finally { if (mine === loads) busy(); }
}

const isPlate = m => !!m.tex && /licen[sc]e|_plate$/i.test(`${m.name} ${m.tex.name}`);
const matLabel = m => isPlate(m) ? `License plate: ${m.name}` : m.name;
// Car paint (the game's "Beffio" shader): where the texture is see-through, the game shows the paint colour.
const paintUnder = (img, m) => {
  if (!m.paint || !img) return img;
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d');
  const p = m.paint.map(x => Math.round(255 * Math.min(1, Math.max(0, x))));
  g.fillStyle = `rgb(${p[0]},${p[1]},${p[2]})`; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  return c;
};
const setup = t => { t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; };
function buildScene() {
  if (group) {
    group.children.forEach(o => o.geometry.dispose());
    group.userData.mats.forEach(m => { m.userData.stock?.dispose(); m.userData.user?.dispose(); m.dispose(); });
    scene.remove(group);
  }
  group = new THREE.Group(); marker.visible = false;
  const pos = new THREE.BufferAttribute(car.pos, 3), nor = new THREE.BufferAttribute(car.nor, 3), uv = new THREE.BufferAttribute(car.uv, 2);
  const loader = new THREE.TextureLoader();
  const mats = car.materials.map(m => {
    const c = m.color.map(x => Math.min(1, Math.max(0, x)));
    const mat = new THREE.MeshStandardMaterial({ roughness: m.carPaint ? .45 : .75, metalness: 0, side: THREE.DoubleSide, transparent: m.glass, opacity: m.glass ? .35 : 1, depthWrite: !m.glass });
    mat.color.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
    mat.userData.base = mat.color.clone();
    if (m.tex) loader.load(`/api/texture?${q({ file: m.tex.file, id: m.tex.id, max: m.tex.w >= 2048 ? 2048 : 512 })}`, t => {
      if (m.paint) { const p = new THREE.Texture(paintUnder(t.image, m)); t.dispose(); t = p; t.needsUpdate = true; }
      setup(t); mat.userData.stock = t; if (!mat.userData.user) { mat.map = t; mat.needsUpdate = true; } draw3d();
    });
    return mat;
  });
  group.userData.mats = mats; box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (const p of car.parts) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', pos); g.setAttribute('normal', nor); g.setAttribute('uv', uv);
    g.setIndex(new THREE.BufferAttribute(car.idx.subarray(p.start, p.start + p.count), 1));
    const b = new THREE.Box3();
    for (let i = p.start; i < p.start + p.count; i++) b.expandByPoint(v.fromArray(car.pos, car.idx[i] * 3));
    g.boundingBox = b; g.boundingSphere = b.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(g, mats[p.mat]); mesh.userData.part = p; p.box = b; group.add(mesh);
  }
  // Frame the camera on where nearly all of the surface is: stray helper objects can sit far from the vehicle.
  const pts = [], [A, B, C] = [0, 1, 2].map(() => new THREE.Vector3()), step = Math.max(1, Math.round(car.indices / 3 / 60000)) * 3;
  for (const p of car.parts) if (!p.hidden) for (let i = p.start; i < p.start + p.count; i += step) {
    [A, B, C].forEach((q, j) => q.fromArray(car.pos, car.idx[i + j] * 3));
    const mid = A.clone().add(B).add(C).divideScalar(3), w = B.sub(A).cross(C.sub(A)).length(); if (w) pts.push([mid.x, mid.y, mid.z, w]);
  }
  const total = pts.reduce((s, p) => s + p[3], 0);
  for (const k of [0, 1, 2]) {
    pts.sort((p, r) => p[k] - r[k]); let sum = 0, lo = null, hi = 0;
    for (const p of pts) { sum += p[3]; if (lo === null && sum >= total * .005) lo = p[k]; hi = p[k]; if (sum >= total * .995) break; }
    box.min.setComponent(k, lo ?? -1); box.max.setComponent(k, hi ?? 1);
  }
  marker.scale.setScalar(box.getSize(new THREE.Vector3()).length() / 180);
  scene.add(group);
}

// Materials that share the selected one's name are all changed by a mod, so show them together.
const same = i => matIndex >= 0 && car.materials[i].name === car.materials[matIndex].name && !!car.materials[i].tex;
function show() {
  if (!group) return;
  for (const m of group.children) m.visible = (!m.userData.part.hidden || $('hidden').checked) && (!$('solo').checked || same(m.userData.part.mat));
  draw3d();
}
$('hidden').onchange = () => { show(); layout(); if ($('overlap').checked) apply(); }; $('solo').onchange = show;

// ---- the texture being worked on -------------------------------------------------
async function loadImage(src) { const im = new Image(); im.src = src; await im.decode(); return im; }
async function selectMaterial(i) {
  matIndex = i; stockImage = null; gridImage = null; hover = null;
  const m = car.materials[i].tex, mine = ++stockLoads; aspect = m.h / m.w;
  layout(); show(); apply(); fit();
  const im = await loadImage(`/api/texture?${q({ file: m.file, id: m.id })}`);
  if (mine === stockLoads) { stockImage = im; apply(); }
}
$('material').onchange = () => selectMaterial(+$('material').value).catch(e => say(e.message, true));
// Every texture changed on this vehicle: material name -> { image, blob, label, watch }.
const edit = () => edits.get(car?.materials[matIndex]?.name);
function apply() {
  if (!group) return;
  image = gridImage || edit()?.image || stockImage;
  let red = null;
  if (image && $('overlap').checked) {
    red = document.createElement('canvas'); red.width = red.height = 2048; const g = red.getContext('2d');
    g.drawImage(image, 0, 0, 2048, 2048); g.imageSmoothingEnabled = false; g.drawImage(overlaps().canvas, 0, 0, 2048, 2048);
  }
  group.userData.mats.forEach((mat, i) => {
    const u = mat.userData, src = same(i) ? red || gridImage || edit()?.image : car.materials[i].tex && edits.get(car.materials[i].name)?.image;
    if (u.src !== src) {
      u.user?.dispose(); u.user = null; u.src = src;
      if (src) { u.user = new THREE.Texture(paintUnder(src, car.materials[i])); setup(u.user); u.user.needsUpdate = true; }
    }
    mat.map = u.user || u.stock || null; mat.needsUpdate = true;
  });
  changes(); draw3d(); draw2d();
}
function changes() {
  $('export').disabled = !changed().length; $('changes').hidden = !edits.size;
  $('changes').replaceChildren('Changed:', ...[...edits].map(([name, e]) => {
    const w = document.createElement('span'), go = document.createElement('button'), x = document.createElement('button');
    go.textContent = matLabel(car.materials.find(m => m.name === name && m.tex)); go.title = e.label; go.ariaPressed = String(car.materials[matIndex]?.name === name);
    go.onclick = () => { const i = car.order.find(i => car.materials[i].name === name && car.materials[i].tex); $('material').value = i; selectMaterial(i).catch(err => say(err.message, true)); };
    x.textContent = '×'; x.ariaLabel = `Undo ${name}`; x.title = 'Back to the original'; x.onclick = () => { edits.delete(name); apply(); };
    w.append(go, x); return w;
  }));
}
// Put a texture on a material. It may not be the one on screen: a watched file can be saved at any time.
async function setEdit(to, name, blob, label, watch) {
  const u = URL.createObjectURL(blob); let im;
  try { im = await loadImage(u); } finally { URL.revokeObjectURL(u); }
  to.set(name, { image: im, blob, label, watch }); if (to !== edits) return;
  if (name === car.materials[matIndex].name) gridImage = null;
  apply();
  const t = car.materials.find(m => m.name === name && m.tex).tex, w = im.naturalWidth, h = im.naturalHeight, bad = Math.abs(w / h / (t.w / t.h) - 1) > .02;
  say(`${label} · ${w}×${h}${bad ? ` · the original is ${t.w}×${t.h}, so this will look stretched` : w % 4 || h % 4 ? ' · a size like 1024 or 2048 uses less memory' : ''}`, bad);
}
const fromBlob = (blob, label, watch) => setEdit(edits, car.materials[matIndex].name, blob, label, watch);
$('stock').onclick = () => { if (!car) return; gridImage = null; edits.delete(car.materials[matIndex].name); apply(); say('Showing the original texture.'); };
$('open').onclick = async () => {
  if (!car) return say('Pick a vehicle first.', true);
  const to = edits, name = car.materials[matIndex].name;
  try {
    const p = await (await api('pick', {}, { method: 'POST' })).json(); if (!p.id) return;
    const watch = { ...p, stamp: (await (await api('stamp', { id: p.id })).json()).stamp };
    await setEdit(to, name, await (await api('picked', { id: p.id })).blob(), `${p.name} (reloads when you save it)`, watch);
  } catch (e) { say(`Could not open that texture: ${e.message}`, true); }
};
let checking = false;
setInterval(async () => {
  if (checking) return; checking = true;
  for (const to of garage.values()) for (const [name, e] of [...to]) {
    const w = e.watch; if (!w) continue;
    try {
      const { stamp } = await (await api('stamp', { id: w.id })).json(); if (stamp === w.stamp) continue;
      const b = await (await api('picked', { id: w.id })).blob(); if (to.get(name) !== e) continue;
      await setEdit(to, name, b, `${w.name} reloaded ${new Date().toLocaleTimeString()}`, { ...w, stamp });
    } catch { /* the paint program is still writing the file: try again next time */ }
  }
  checking = false;
}, 1000);
for (const ev of ['dragenter', 'dragover', 'dragleave', 'drop']) addEventListener(ev, async e => {
  e.preventDefault(); $('drop').classList.toggle('on', ev === 'dragenter' || ev === 'dragover');
  const f = ev === 'drop' && e.dataTransfer.files[0]; if (!f) return;
  if (!car) return say('Pick a vehicle first.', true);
  try {
    const png = await (await api('convert', {}, { method: 'POST', body: f })).blob();
    await fromBlob(png, `${f.name} (use Open texture to have it reload by itself)`);
  } catch (err) { say(`Could not read ${f.name}: ${err.message}`, true); }
});
$('grid').onclick = async () => {
  if (!car) return say('Pick a vehicle first.', true);
  const c = document.createElement('canvas'), n = 16, s = 128; c.width = c.height = n * s;
  const g = c.getContext('2d'); g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `bold ${s * .42}px sans-serif`;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    g.fillStyle = `hsl(${x * 360 / n} 70% ${(x + y) % 2 ? 42 : 62}%)`; g.fillRect(x * s, y * s, s, s);
    g.fillStyle = '#fff'; g.fillText(String.fromCharCode(65 + y) + (x + 1), (x + .5) * s, (y + .5) * s);
  }
  gridImage = await loadImage(c.toDataURL()); apply();
  say('Each square has a letter and number, so you can see where it lands and which way up it is.');
};

// ---- 2D layout -------------------------------------------------------------------
const cv = $('uv'), ctx = cv.getContext('2d');
function layout() {
  tris = []; mask = null; if (!car || matIndex < 0) return;
  const { uv, idx } = car, all = $('hidden').checked;
  for (const p of car.parts) {
    if (!same(p.mat) || (p.hidden && !all)) continue;
    const a = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i += 3) {
      const k = [0, 1, 2].map(j => idx[p.start + i + j] * 2);
      const mu = Math.floor((uv[k[0]] + uv[k[1]] + uv[k[2]]) / 3), mv = Math.floor((uv[k[0] + 1] + uv[k[1] + 1] + uv[k[2] + 1]) / 3);
      for (let j = 0; j < 3; j++) { a[(i + j) * 2] = uv[k[j]] - mu; a[(i + j) * 2 + 1] = 1 - (uv[k[j] + 1] - mv); }
    }
    tris.push({ p, a });
  }
  markStray();
  for (const t of tris) t.e = outline(t);
  draw2d();
}
const spot = (x, y) => Math.round((x + 4) * 16384) * 262144 + Math.round((y + 4) * 16384);
// Some models have scraps stretched across most of the texture. They show almost none of it, so leave
// them out of the lines, the fills and the overlap check.
function markStray() {
  const { pos, idx } = car, all = [], len = (i, j) => Math.hypot(pos[i] - pos[j], pos[i + 1] - pos[j + 1], pos[i + 2] - pos[j + 2]);
  for (const t of tris) {
    const { p, a } = t, n = a.length / 6; t.skip = new Uint8Array(n); t.ratio = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const i = k * 6, A = idx[p.start + k * 3] * 3, B = idx[p.start + k * 3 + 1] * 3, C = idx[p.start + k * 3 + 2] * 3;
      const x = len(A, B), y = len(B, C), z = len(C, A), h = (x + y + z) / 2, real = Math.sqrt(Math.max(0, h * (h - x) * (h - y) * (h - z)));
      const flat = Math.abs((a[i + 2] - a[i]) * (a[i + 5] - a[i + 1]) - (a[i + 4] - a[i]) * (a[i + 3] - a[i + 1])) / 2;
      const edge = Math.max(Math.hypot(a[i] - a[i + 2], a[i + 1] - a[i + 3]), Math.hypot(a[i + 2] - a[i + 4], a[i + 3] - a[i + 5]), Math.hypot(a[i + 4] - a[i], a[i + 5] - a[i + 1]));
      t.ratio[k] = edge / Math.max(1e-6, x, y, z); if (real > 1e-7 && flat > 1e-9) all.push([t.ratio[k], real]);
    }
  }
  all.sort((x, y) => x[0] - y[0]); let half = all.reduce((s, x) => s + x[1], 0) / 2, typical = 0;
  for (const [r, w] of all) if ((half -= w) <= 0) { typical = r; break; }
  for (const t of tris) t.ratio.forEach((r, k) => { t.skip[k] = r > typical * 6 ? 1 : 0; });
}
// The edge of a panel is wherever the texture is covered on one side of a line and not on the other.
function outline({ a, skip }) {
  const ids = new Map(), edges = new Map(), N = a.length;
  const id = i => { const k = spot(a[i], a[i + 1]); let v = ids.get(k); if (v === undefined) ids.set(k, v = ids.size); return v; };
  for (let i = 0; i < a.length; i += 6) {
    if (skip[i / 6]) continue;
    const v = [id(i), id(i + 2), id(i + 4)]; if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
    const turn = (a[i + 2] - a[i]) * (a[i + 5] - a[i + 1]) - (a[i + 4] - a[i]) * (a[i + 3] - a[i + 1]) < 0;
    for (let j = 0; j < 3; j++) {
      const p = v[j], q = v[(j + 1) % 3], k = Math.min(p, q) * N + Math.max(p, q), covers = (p < q) !== turn ? 1 : 2, e = edges.get(k);
      if (e) e[0] |= covers; else edges.set(k, [covers, i + j * 2, i + (j + 1) % 3 * 2]);
    }
  }
  const out = []; for (const [sides, p, q] of edges.values()) if (sides !== 3) out.push(a[p], a[p + 1], a[q], a[q + 1]);
  return new Float32Array(out);
}
// Wind every triangle the same way, or overlapping ones cancel out and leave holes when filled.
function trace(g, { a, skip }, s) {
  g.beginPath();
  for (let i = 0; i < a.length; i += 6) {
    if (skip[i / 6]) continue;
    const turn = (a[i + 2] - a[i]) * (a[i + 5] - a[i + 1]) - (a[i + 4] - a[i]) * (a[i + 3] - a[i + 1]) < 0, b = i + (turn ? 4 : 2), c = i + (turn ? 2 : 4);
    g.moveTo(a[i] * s, a[i + 1] * s); g.lineTo(a[b] * s, a[b + 1] * s); g.lineTo(a[c] * s, a[c + 1] * s); g.closePath();
  }
}
function strokeLines(g, t, s, full) {
  if (full) trace(g, t, s); else { g.beginPath(); for (let i = 0; i < t.e.length; i += 4) { g.moveTo(t.e[i] * s, t.e[i + 1] * s); g.lineTo(t.e[i + 2] * s, t.e[i + 3] * s); } }
  g.stroke();
}
// Find texture pixels used by places that are far apart on the vehicle. Layers that sit right on top of
// each other, such as the two sides of one door panel, do not count.
function overlaps() {
  if (mask) return mask;
  const S = 1024, at = new Float32Array(S * S * 3).fill(NaN), hit = new Uint8Array(S * S), far = (box.getSize(new THREE.Vector3()).length() * .015) ** 2;
  const { pos, idx } = car; let used = 0, shared = 0;
  for (const { p, a, skip } of tris) for (let i = 0; i < a.length; i += 6) {
    if (skip[i / 6]) continue;
    const [ax, ay, bx, by, cx, cy] = [0, 1, 2, 3, 4, 5].map(j => a[i + j] * S), d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    const x0 = Math.ceil(Math.min(ax, bx, cx) - .5), x1 = Math.floor(Math.max(ax, bx, cx) - .5), y0 = Math.ceil(Math.min(ay, by, cy) - .5), y1 = Math.floor(Math.max(ay, by, cy) - .5);
    if (Math.abs(d) < 1e-9 || x1 - x0 > 2 * S || y1 - y0 > 2 * S) continue;
    const A = idx[p.start + i / 2] * 3, B = idx[p.start + i / 2 + 1] * 3, C = idx[p.start + i / 2 + 2] * 3;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const u = ((by - cy) * (x + .5 - cx) + (cx - bx) * (y + .5 - cy)) / d, v = ((cy - ay) * (x + .5 - cx) + (ax - cx) * (y + .5 - cy)) / d, w = 1 - u - v;
      if (u < 0 || v < 0 || w < 0) continue;
      const k = ((y % S + S) % S) * S + (x % S + S) % S, X = pos[A] * u + pos[B] * v + pos[C] * w, Y = pos[A + 1] * u + pos[B + 1] * v + pos[C + 1] * w, Z = pos[A + 2] * u + pos[B + 2] * v + pos[C + 2] * w;
      if (at[k * 3] !== at[k * 3]) { at[k * 3] = X; at[k * 3 + 1] = Y; at[k * 3 + 2] = Z; used++; }
      else if (!hit[k] && (at[k * 3] - X) ** 2 + (at[k * 3 + 1] - Y) ** 2 + (at[k * 3 + 2] - Z) ** 2 > far) { hit[k] = 1; shared++; }
    }
  }
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = S; const g = canvas.getContext('2d'), im = g.createImageData(S, S);
  for (let k = 0; k < S * S; k++) if (hit[k]) { im.data[k * 4] = 255; im.data[k * 4 + 1] = 20; im.data[k * 4 + 2] = 20; im.data[k * 4 + 3] = 170; }
  g.putImageData(im, 0, 0);
  return mask = { canvas, percent: used ? shared / used * 100 : 0 };
}
const fullMesh = () => $('lines').value === 'all';
function draw2d() {
  if (pending2d) return; pending2d = true;
  requestAnimationFrame(() => {
    pending2d = false;
    const r = cv.getBoundingClientRect(), d = devicePixelRatio, W = Math.round(r.width * d), H = Math.round(r.height * d);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    ctx.setTransform(d, 0, 0, d, 0, 0); ctx.fillStyle = '#101317'; ctx.fillRect(0, 0, r.width, r.height); if (!car) return;
    ctx.translate(view.x, view.y); ctx.scale(1, aspect); const s = view.s;
    ctx.fillStyle = '#59626d'; ctx.fillRect(0, 0, s, s);
    if (image) { ctx.imageSmoothingEnabled = s < image.naturalWidth * 2; ctx.drawImage(image, 0, 0, s, s); }
    if ($('overlap').checked) { ctx.imageSmoothingEnabled = false; ctx.drawImage(overlaps().canvas, 0, 0, s, s); }
    if ($('lines').value !== 'off') { ctx.lineWidth = fullMesh() ? .6 : 1.2; ctx.strokeStyle = $('linecolor').value; for (const t of tris) strokeLines(ctx, t, s, fullMesh()); }
    if (hover) {
      const t = tris.find(t => t.p === hover.part); if (t) { trace(ctx, t, s); ctx.fillStyle = '#ff2bd640'; ctx.fill(); }
      const x = hover.u * s, y = hover.v * s; ctx.strokeStyle = '#ff2bd6'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 9, 0, 7);
      ctx.moveTo(x - 16, y); ctx.lineTo(x + 16, y); ctx.moveTo(x, y - 16); ctx.lineTo(x, y + 16); ctx.stroke();
    }
  });
}
function fit() { const r = cv.getBoundingClientRect(), s = Math.max(60, Math.min(r.width, r.height / aspect) - 16); view = { s, x: (r.width - s) / 2, y: (r.height - s * aspect) / 2 }; draw2d(); }
$('overlap').onchange = () => {
  if (!car) return; apply();
  if ($('overlap').checked) { const n = overlaps().percent; say(n < .05 ? 'No overlaps: every spot on the texture is used only once.' : `${n < 1 ? 'Under 1' : Math.round(n)}% of the used texture is shared. Anything painted on red shows up in more than one place.`); }
};
$('fit').onclick = fit; $('lines').onchange = draw2d; $('linecolor').oninput = draw2d;
cv.addEventListener('wheel', e => {
  e.preventDefault(); const k = Math.min(40000, Math.max(120, view.s * Math.exp(-e.deltaY * .0015))) / view.s;
  view.x = e.offsetX - (e.offsetX - view.x) * k; view.y = e.offsetY - (e.offsetY - view.y) * k; view.s *= k; draw2d();
}, { passive: false });
cv.onpointerdown = e => { drag = [e.offsetX, e.offsetY]; cv.setPointerCapture(e.pointerId); };
cv.onpointerup = () => { drag = null; };

// ---- pointing at one side shows the same spot on the other -------------------------
function setHover(part, u, v, point) {
  hover = part ? { part, u, v } : null; marker.visible = !!point; if (point) marker.position.copy(point);
  const W = image?.naturalWidth || 2048, H = image?.naturalHeight || 2048;
  $('part').textContent = part ? `${side(part)} · x ${Math.round(u * W)}, y ${Math.round(v * H)}` : ''; draw3d(); draw2d();
}
cv.onpointermove = e => {
  if (drag) { view.x += e.offsetX - drag[0]; view.y += e.offsetY - drag[1]; drag = [e.offsetX, e.offsetY]; return draw2d(); }
  const x = (e.offsetX - view.x) / view.s, y = (e.offsetY - view.y) / view.s / aspect;
  for (const { p, a } of tris) for (let i = 0; i < a.length; i += 6) {
    const d = (a[i + 3] - a[i + 5]) * (a[i] - a[i + 4]) + (a[i + 4] - a[i + 2]) * (a[i + 1] - a[i + 5]); if (!d) continue;
    const b0 = ((a[i + 3] - a[i + 5]) * (x - a[i + 4]) + (a[i + 4] - a[i + 2]) * (y - a[i + 5])) / d;
    const b1 = ((a[i + 5] - a[i + 1]) * (x - a[i + 4]) + (a[i] - a[i + 4]) * (y - a[i + 5])) / d, b2 = 1 - b0 - b1;
    if (b0 < 0 || b1 < 0 || b2 < 0) continue;
    const o = new THREE.Vector3(), w = new THREE.Vector3();
    [b0, b1, b2].forEach((b, j) => o.addScaledVector(w.fromArray(car.pos, car.idx[p.start + i / 2 + j] * 3), b));
    return setHover(p, x, y, o);
  }
  if (hover) setHover(null);
};
cv.onpointerleave = () => { if (hover) setHover(null); };
const ray = new THREE.Raycaster();
function partAt(e) {
  const r = $('gl').getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), camera);
  return ray.intersectObjects(group.children.filter(m => m.visible && !car.materials[m.userData.part.mat].glass), false)[0];
}
const hoverAt = hit => setHover(hit.object.userData.part, hit.uv.x - Math.floor(hit.uv.x), 1 - (hit.uv.y - Math.floor(hit.uv.y)), hit.point);
$('gl').addEventListener('pointermove', e => {
  if (!group || e.buttons || performance.now() - rayAt < 30) return; rayAt = performance.now();
  const hit = partAt(e), m = hit && car.materials[hit.object.userData.part.mat];
  if (hit && same(hit.object.userData.part.mat)) return hoverAt(hit);
  if (hover) setHover(null);
  $('part').textContent = !m ? '' : m.tex ? `${matLabel(m)} · click to open this texture` : `${m.name} · plain color, no texture`;
});
$('gl').addEventListener('pointerleave', () => setHover(null));
// A click (not a drag, which turns the vehicle) goes to the texture that part uses.
let press = null;
$('gl').addEventListener('pointerdown', e => { press = e.button === 0 ? [e.clientX, e.clientY] : null; }, true);
$('gl').addEventListener('pointerup', e => {
  const p = press; press = null;
  if (p && group && Math.hypot(e.clientX - p[0], e.clientY - p[1]) < 5) goTo(partAt(e)).catch(err => say(err.message, true));
});
async function goTo(hit) {
  if (!hit) return;
  const part = hit.object.userData.part, m = car.materials[part.mat];
  if (!m.tex) return say(`“${m.name}” is a plain color with no texture, so there is nothing to paint here.`);
  let wait = null;
  if (!same(part.mat)) {
    const i = car.order.find(i => car.materials[i].name === m.name && car.materials[i].tex);
    $('material').value = i; wait = selectMaterial(i);
  }
  hoverAt(hit); zoomTo(part, hover.u, hover.v); say(`${side(part)} uses the texture on “${matLabel(m)}”.`);
  await wait;
}
// Bring one part of the layout into view. Parts spread over most of the texture just get the whole texture.
function zoomTo(part, u, v) {
  fit(); const t = tris.find(t => t.p === part); if (!t) return;
  let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
  for (let i = 0; i < t.a.length; i += 2) { x0 = Math.min(x0, t.a[i]); x1 = Math.max(x1, t.a[i]); y0 = Math.min(y0, t.a[i + 1]); y1 = Math.max(y1, t.a[i + 1]); }
  const r = cv.getBoundingClientRect(), w = Math.max(x1 - x0, .02), h = Math.max(y1 - y0, .02);
  const s = Math.min(view.s * 8, Math.min(r.width / w, r.height / (h * aspect)) * .7); if (s <= view.s) return;
  const inside = u >= x0 && u <= x1 && v >= y0 && v <= y1, cx = inside ? (x0 + x1) / 2 : u, cy = inside ? (y0 + y1) / 2 : v;
  view = { s, x: r.width / 2 - cx * s, y: r.height / 2 - cy * s * aspect }; draw2d();
}

// ---- templates and mods ----------------------------------------------------------
const file = s => s.replace(/[^\w-]+/g, '_');
async function save(blob, name, after = '') {
  try { const { saved } = await (await api('save', { name }, { method: 'POST', body: blob })).json(); say(saved ? `Saved to ${saved}. ${after}` : 'Not saved.'); }
  catch (e) { say(`Could not save: ${e.message}`, true); }
}
// Part names in the game are often just "Paint", so say where on the vehicle the part is.
function side(p) {
  const c = p.box.getCenter(new THREE.Vector3()), m = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
  const w = []; if (c.z - m.z > s.z * .12) w.push('front'); else if (c.z - m.z < -s.z * .12) w.push('rear');
  if (c.x - m.x > s.x * .2) w.push('left'); else if (c.x - m.x < -s.x * .2) w.push('right');
  return `${p.name}${w.length ? ` (${w.join(' ')})` : ' (body)'}`;
}
function drawTemplate(guide, s) {
  const c = document.createElement('canvas'); c.width = s; c.height = Math.round(s * aspect); const g = c.getContext('2d'); g.scale(1, aspect); g.lineJoin = 'round';
  if (guide) {
    g.fillStyle = '#fff'; g.fillRect(0, 0, s, s);
    tris.forEach((t, n) => { trace(g, t, s); g.fillStyle = g.strokeStyle = `hsl(${n * 137.5 % 360} 60% 78%)`; g.lineWidth = s / 1024; g.fill(); g.stroke(); });
  }
  if ($('overlap').checked) { g.imageSmoothingEnabled = false; g.drawImage(overlaps().canvas, 0, 0, s, s); }
  const full = !guide && fullMesh(); g.strokeStyle = guide ? '#000' : $('linecolor').value; g.lineWidth = s / 2048 * (full ? 1 : 2); g.lineCap = 'round';
  for (const t of tris) strokeLines(g, t, s, full);
  if (guide) {
    g.font = `600 ${s / 85}px sans-serif`; g.textAlign = 'center'; g.lineWidth = s / 400; g.strokeStyle = '#fff'; g.fillStyle = '#000';
    for (const t of tris) for (const { x, y, text } of islands(t)) { g.strokeText(text, x * s, y * s); g.fillText(text, x * s, y * s); }
  }
  return c;
}
// One part can have several separate pieces on the texture: label every piece that is big enough to read.
function islands({ p, a, skip }) {
  const parent = [], key = new Map(), find = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let i = 0; i < a.length; i += 6) {
    const t = i / 6; parent[t] = t; if (skip[t]) continue;
    for (let j = 0; j < 6; j += 2) { const k = spot(a[i + j], a[i + j + 1]); if (key.has(k)) parent[find(t)] = find(key.get(k)); else key.set(k, t); }
  }
  const all = new Map(), [A, B, C] = [0, 1, 2].map(() => new THREE.Vector3());
  for (let i = 0; i < a.length; i += 6) {
    if (skip[i / 6]) continue;
    const r = find(i / 6), o = all.get(r) || { b: [9, 9, -9, -9], at: new THREE.Vector3(), n: new THREE.Vector3(), w: 0 }; all.set(r, o);
    for (let j = 0; j < 6; j += 2) { o.b[0] = Math.min(o.b[0], a[i + j]); o.b[1] = Math.min(o.b[1], a[i + j + 1]); o.b[2] = Math.max(o.b[2], a[i + j]); o.b[3] = Math.max(o.b[3], a[i + j + 1]); }
    [A, B, C].forEach((v, j) => v.fromArray(car.pos, car.idx[p.start + i / 2 + j] * 3));
    const mid = A.clone().add(B).add(C).divideScalar(3), n = B.sub(A).cross(C.sub(A)), w = n.length(); o.at.addScaledVector(mid, w); o.n.add(n); o.w += w;
  }
  return [...all.values()].filter(o => o.w && (o.b[2] - o.b[0]) * (o.b[3] - o.b[1]) > .003)
    .map(o => ({ x: (o.b[0] + o.b[2]) / 2, y: (o.b[1] + o.b[3]) / 2, text: place(p, o.at.divideScalar(o.w), o.n.normalize()) }));
}
// Name a piece by where it sits and which way it faces, because the game calls most of them "Paint" or "Body".
function place(p, at, n) {
  const m = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3()), end = at.z - m.z > s.z * .12 ? 'front' : at.z - m.z < -s.z * .12 ? 'rear' : '';
  if (/door|hood|trunk|roof|bumper/i.test(p.name)) return side(p);
  if (Math.abs(n.y) > .75) return at.y > box.min.y + s.y * .8 ? 'roof' : end === 'front' ? 'hood / front top' : end === 'rear' ? 'trunk / rear top' : 'top';
  if (Math.abs(n.x) > .6) return `${n.x > 0 ? 'left' : 'right'} side${end ? ` ${end}` : ''}`;
  return end || p.name;
}
const template = guide => { if (!car) return say('Pick a vehicle first.', true); const s = +$('tsize').value; drawTemplate(guide, s).toBlob(b => save(b, `${file(car.name)}_${file(car.materials[matIndex].name)}_${guide ? 'map' : 'overlay'}_${s}.png`)); };
$('tlines').onclick = () => template(false); $('tguide').onclick = () => template(true);
$('torig').onclick = async () => {
  if (!car) return say('Pick a vehicle first.', true);
  const m = car.materials[matIndex].tex; save(await (await api('texture', { file: m.file, id: m.id })).blob(), `${file(car.name)}_${file(car.materials[matIndex].name)}_original.png`);
};
const modNames = new Map(); // what the user typed, kept apart for each vehicle and for "all vehicles"
const changed = () => [...garage].filter(([, e]) => e.size);
const scope = () => $('m-scope').value === 'all' ? changed() : [[car.name, edits]];
const scopeKey = () => $('m-scope').value === 'all' ? '*' : car.name;
function describeMod() {
  confirmReplace = ''; const all = $('m-scope').value === 'all';
  $('m-name').value = modNames.get(scopeKey()) ?? (all ? 'My department' : `${car.name} livery`);
  $('m-info').textContent = `${scope().map(([name, e]) => `${name}: ${[...e.keys()].join(', ')}`).join(' · ')}. Game mods folder: ${modsDir}`;
}
$('m-scope').onchange = describeMod;
$('m-name').oninput = () => modNames.set(scopeKey(), $('m-name').value);
$('export').onclick = () => {
  const n = changed().length, opt = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; return o; };
  const opts = edits.size ? [opt('one', `Only ${car.name}`)] : [];
  if (n > 1 || !edits.size) opts.push(opt('all', n === 1 ? changed()[0][0] : n === 2 ? 'Both changed vehicles' : `All ${n} changed vehicles`));
  $('m-scope').replaceChildren(...opts); describeMod();
  $('dlg').returnValue = 'cancel'; $('dlg').showModal();
};
async function makeMod(to, replace) {
  const cars = scope(), blobs = cars.flatMap(([, e]) => [...e.values()].map(x => x.blob));
  const head = new TextEncoder().encode(JSON.stringify({ to, replace, author: $('m-author').value, name: $('m-name').value, size: $('m-size').value,
    vehicles: cars.map(([name, e]) => ({ name, materials: [...e].map(([material, x]) => ({ material, bytes: x.blob.size })) })) }));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, head.length, true);
  return api('mod', {}, { method: 'POST', body: new Blob([len, head, ...blobs]) });
}
$('dlg').onclose = async () => {
  const to = $('dlg').returnValue; if (to !== 'zip' && to !== 'game') return;
  say('Making the mod…');
  try {
    const key = `${$('m-author').value}|${$('m-name').value}`, r = await makeMod(to, confirmReplace === key);
    if (to === 'zip') return save(await r.blob(), `${r.headers.get('X-Name')}.zip`, 'Unzip it into the Mods folder to use it.');
    const j = await r.json();
    if (j.exists) {
      confirmReplace = key; $('m-info').textContent = `You already have this mod at ${j.exists}. Press “Put it in my game” again to replace it, or change the name.`;
      $('dlg').returnValue = 'cancel'; say(''); return $('dlg').showModal();
    }
    say(`Saved to ${j.saved}. Restart the game to see it.`);
  } catch (e) { say(`Could not make the mod: ${e.message}`, true); }
};

// ---- mods already in the game -----------------------------------------------------
function showMods(mods) {
  $('mods-none').hidden = mods.length > 0;
  $('mods-list').replaceChildren(...mods.map(m => {
    const row = document.createElement('div'), text = document.createElement('div'), name = document.createElement('strong'), info = document.createElement('span'), b = document.createElement('button');
    name.textContent = m.name; info.textContent = `${m.vehicles.join(', ')} · by ${m.author}`; text.append(name, info);
    b.type = 'button'; b.textContent = 'Remove'; b.ariaLabel = `Remove ${m.name}`;
    b.onclick = async () => {
      if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Really remove?'; return; }
      b.disabled = true;
      try { const j = await (await api('remove', { id: m.id }, { method: 'POST' })).json(); showMods(j.mods); $('mods-info').textContent = `Moved “${m.name}” to the Recycle Bin. Restart the game to get the original paint back.`; }
      catch (e) { b.disabled = false; $('mods-info').textContent = `Could not remove it: ${e.message}`; }
    };
    b.onblur = () => { if (!b.disabled) { b.classList.remove('sure'); b.textContent = 'Remove'; } };
    row.append(text, b); return row;
  }));
}
$('mymods').onclick = async () => {
  try { showMods((await (await api('mymods')).json()).mods); $('mods-info').textContent = `Only mods made with Livery Studio are listed. Folder: ${modsDir}`; $('mods').showModal(); }
  catch (e) { say(`Could not list your mods: ${e.message}`, true); }
};

new ResizeObserver(resize).observe($('view3d')); new ResizeObserver(resize).observe($('view2d'));
async function start() {
  busy('Reading the vehicle list… the first time after a game update takes a little longer');
  try {
    const j = await (await api('vehicles')).json(); busy(); $('missing').hidden = !j.missing; $('choose').hidden = !j.canChoose;
    if (j.missing) return;
    vehicles = j.vehicles; modsDir = j.mods; $('m-author').value = j.author; list(); say('Pick a vehicle on the left.');
  } catch (e) { busy(); say(`Could not read the game: ${e.message}`, true); }
}
$('choose').onclick = async () => {
  try { busy('Reading the vehicle list…'); await api('folder', {}, { method: 'POST' }); await start(); }
  catch (e) { say(e.message, true); } finally { busy(); }
};
start();
window.studio = { loadCar, look, setHover, drawTemplate, overlaps, makeMod, selectMaterial, api, fromBlob, get car() { return car; } };

// Model inspector: find which component numbers belong to which element,
// then paste the generated `components: [...]` line into config.js.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { CONFIG } from './config.js';
import { loadSTL, splitComponents, expandIndices, compactIndices, positionsOnly, normalizeGeometries } from './stl-utils.js';

const STEP_COLORS = ['#4fb3ff', '#5ee08a', '#ffd23d', '#c792ff', '#ff6b8b', '#3fe0d0', '#ffa94d', '#9bb0ff', '#e0e36a', '#ff9de2'];
const FREE_COLOR = '#c3c9d0';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(`inspect.${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`inspect.${k}`, JSON.stringify(v)); } catch {} },
};

// ------------------------------------------------------------------ scene

const viewport = $('viewport');
const canvas = $('scene');
let renderer;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
scene.add(camera);
const headlight = new THREE.DirectionalLight(0xffffff, 2.2);
headlight.position.set(1, 2, 1);
camera.add(headlight);
scene.add(new THREE.HemisphereLight(0xeef3ff, 0x30343a, 1.1));

let controls;
const HOME = { pos: new THREE.Vector3(1.9, 1.3, 2.4), target: new THREE.Vector3() };

const items = [];      // { index, name, mesh, edges, color, steps[], hidden, label, anchor, occluded }
const selected = new Set();
let hot = -1;          // hovered item index
let mode = 'components';

// ------------------------------------------------------------------ loading

async function loadItems() {
  const { model, steps } = CONFIG;
  let geoms, names;
  if (model.file) {
    geoms = splitComponents(await loadSTL(model.file));
    names = geoms.map((_, i) => String(i));
    $('source').textContent = `${model.file} · ${geoms.length} bodies`;
  } else {
    mode = 'files';
    const files = [...new Set(steps.flatMap((s) => (s.file ? [].concat(s.file) : [])))];
    geoms = await Promise.all(files.map(async (f) => positionsOnly(await loadSTL(f))));
    names = files;
    $('source').textContent = `${files.length} files from config.js`;
  }

  // Which steps already use each item
  const usage = geoms.map(() => []);
  steps.forEach((s, si) => {
    const idx = mode === 'files'
      ? [].concat(s.file ?? []).map((f) => names.indexOf(f))
      : expandIndices(s.components);
    idx.forEach((i) => usage[i]?.push(si));
  });

  normalizeGeometries(geoms, model.upAxis);

  geoms.forEach((g, i) => {
    const geom = toCreasedNormals(g, THREE.MathUtils.degToRad(model.creaseAngle ?? 35));
    const color = usage[i].length ? STEP_COLORS[usage[i][0] % STEP_COLORS.length] : FREE_COLOR;
    const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({
      color, roughness: 0.55, metalness: 0.1, emissive: 0x000000,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    }));
    mesh.userData.item = i;
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geom, 30),
      new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35 }),
    );
    mesh.add(edges);
    scene.add(mesh);

    // Sample vertices once; used to anchor the label on a visible bit of surface.
    const pos = geom.attributes.position;
    const stride = Math.max(1, Math.floor(pos.count / 300));
    const samples = [];
    for (let v = 0; v < pos.count; v += stride) samples.push(new THREE.Vector3().fromBufferAttribute(pos, v));
    geom.computeBoundingBox();

    items.push({
      index: i, name: names[i], mesh, color, steps: usage[i], hidden: false,
      tris: pos.count / 3, center: geom.boundingBox.getCenter(new THREE.Vector3()),
      samples, anchor: new THREE.Vector3(), occluded: false, label: null, row: null,
    });
  });
}

// ------------------------------------------------------------------ panel

function buildPanel() {
  const legend = $('legend');
  CONFIG.steps.forEach((s, si) => {
    const span = document.createElement('span');
    span.innerHTML = '<i></i>';
    span.style.setProperty('--c', STEP_COLORS[si % STEP_COLORS.length]);
    span.append(s.title);
    legend.appendChild(span);
  });
  const free = document.createElement('span');
  free.innerHTML = '<i></i>not used yet';
  free.style.setProperty('--c', FREE_COLOR);
  legend.appendChild(free);

  const list = $('list');
  const labels = $('labels');
  for (const it of items) {
    const li = document.createElement('li');
    li.style.setProperty('--c', it.color);
    li.innerHTML = '<span class="sw"></span><span class="idx"></span><span class="step"></span><span class="tris"></span><button class="eye" title="Hide / show">◉</button>';
    li.querySelector('.idx').textContent = mode === 'files' ? `${it.index}` : `#${it.index}`;
    li.querySelector('.step').textContent = it.steps.length
      ? it.steps.map((si) => CONFIG.steps[si].title).join(', ')
      : (mode === 'files' ? it.name : '—');
    li.querySelector('.step').title = mode === 'files' ? it.name : '';
    li.querySelector('.tris').textContent = `${it.tris.toLocaleString()} ▲`;
    li.addEventListener('click', (e) => { if (!e.target.closest('.eye')) toggleSelect(it.index); });
    li.addEventListener('dblclick', (e) => { if (!e.target.closest('.eye')) focusOn(it.index); });
    li.addEventListener('mouseenter', () => setHot(it.index));
    li.addEventListener('mouseleave', () => setHot(-1));
    li.querySelector('.eye').addEventListener('click', () => setHidden([it.index], !it.hidden));
    list.appendChild(li);
    it.row = li;

    const b = document.createElement('b');
    b.textContent = it.index;
    b.style.setProperty('--chip', it.color);
    labels.appendChild(b);
    it.label = b;
  }

  $('btn-hide').onclick = hideSelected;
  $('btn-isolate').onclick = isolateSelected;
  $('btn-show').onclick = () => setHidden(items.map((it) => it.index), false);
  $('btn-reset').onclick = resetView;
  $('btn-clear').onclick = clearSelection;
  $('btn-copy').onclick = copySelection;

  const size = $('opt-size');
  size.value = store.get('labelSize', 16);
  const applySize = () => { document.documentElement.style.setProperty('--label-size', `${size.value}px`); store.set('labelSize', +size.value); };
  size.oninput = applySize;
  applySize();

  const showLabels = $('opt-labels');
  showLabels.checked = store.get('labels', true);
  showLabels.onchange = () => { labels.hidden = !showLabels.checked; store.set('labels', showLabels.checked); };
  labels.hidden = !showLabels.checked;

  const occ = $('opt-occluded');
  occ.checked = store.get('occluded', false);
  occ.onchange = () => { store.set('occluded', occ.checked); dirty = true; };

  addEventListener('keydown', (e) => {
    if (e.target.matches('input')) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') clearSelection();
    else if (k === 'h') hideSelected();
    else if (k === 'i') isolateSelected();
    else if (k === 'a') setHidden(items.map((it) => it.index), false);
    else if (k === 'r') resetView();
  });
  updateSelectionUI();
}

function setHot(i) {
  if (hot === i) return;
  if (hot >= 0) { items[hot].row.classList.remove('hot'); items[hot].label.classList.remove('hot'); }
  hot = i;
  if (hot >= 0) { items[hot].row.classList.add('hot'); items[hot].label.classList.add('hot'); }
  paintMaterials();
}

function toggleSelect(i) {
  selected.has(i) ? selected.delete(i) : selected.add(i);
  updateSelectionUI();
}
function clearSelection() { selected.clear(); updateSelectionUI(); }

function hideSelected() { if (selected.size) { setHidden([...selected], true); clearSelection(); } }
function isolateSelected() {
  if (!selected.size) return;
  setHidden(items.filter((it) => !selected.has(it.index)).map((it) => it.index), true);
  setHidden([...selected], false);
}

function setHidden(indices, hidden) {
  for (const i of indices) {
    const it = items[i];
    it.hidden = hidden;
    it.mesh.visible = !hidden;
    it.row.classList.toggle('hidden-part', hidden);
    it.row.querySelector('.eye').textContent = hidden ? '○' : '◉';
  }
  dirty = true;
}

function selectionText() {
  const sel = [...selected].sort((a, b) => a - b);
  if (mode === 'files') {
    const files = sel.map((i) => `'${items[i].name}'`);
    return `file: ${files.length === 1 ? files[0] : `[${files.join(', ')}]`},`;
  }
  return `components: ${compactIndices(sel)},`;
}

function updateSelectionUI() {
  for (const it of items) {
    const on = selected.has(it.index);
    it.row.classList.toggle('sel', on);
    it.label.classList.toggle('sel', on);
  }
  const n = selected.size;
  $('sel-count').textContent = n ? `${n} selected · ${[...selected].reduce((t, i) => t + items[i].tris, 0).toLocaleString()} triangles` : 'Nothing selected — click bodies or rows';
  $('sel-code').textContent = selectionText();
  $('btn-copy').disabled = !n;
  paintMaterials();
}

function paintMaterials() {
  for (const it of items) {
    const m = it.mesh.material;
    m.color.set(selected.has(it.index) ? '#ff8a3d' : it.color);
    if (it.index === hot) { m.emissive.set('#ffffff'); m.emissiveIntensity = 0.25; }
    else m.emissive.set('#000000');
  }
}

async function copySelection() {
  const text = selectionText();
  const btn = $('btn-copy');
  try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied ✓'; }
  catch {
    getSelection().selectAllChildren($('sel-code'));
    btn.textContent = 'Press Ctrl+C to copy';
  }
  setTimeout(() => { btn.textContent = 'Copy for config.js'; }, 1400);
}

// ------------------------------------------------------------------ camera

let tween = null;
function resetView() { animateTo(HOME.pos.clone(), HOME.target.clone()); }
function focusOn(i) {
  const c = items[i].center.clone();
  const offset = camera.position.clone().sub(controls.target);
  animateTo(c.clone().add(offset), c);
}
function animateTo(pos, target) {
  tween = { t: 0, fromPos: camera.position.clone(), fromTarget: controls.target.clone(), pos, target };
}

// ------------------------------------------------------------------ picking

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let down = null;

function pick(e) {
  const r = canvas.getBoundingClientRect();
  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(items.filter((it) => !it.hidden).map((it) => it.mesh), false)[0];
  return hit ? hit.object.userData.item : -1;
}

function bindPointer() {
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || e.button !== 0) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    if (moved < 5 && performance.now() - down.t < 500) {
      const i = pick(e);
      if (i >= 0) { toggleSelect(i); items[i].row.scrollIntoView({ block: 'nearest' }); }
    }
    down = null;
  });
  canvas.addEventListener('dblclick', (e) => { const i = pick(e); if (i >= 0) focusOn(i); });
  let pending = false;
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons || pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; setHot(pick(e)); });
  });
  canvas.addEventListener('pointerleave', () => setHot(-1));
}

// ------------------------------------------------------------------ labels

// Put each label on a visible spot of its own body; dim it only if no such spot exists.
const dir = new THREE.Vector3();
let visibleMeshes = [];

function isVisible(it, point) {
  dir.copy(point).sub(camera.position);
  const dist = dir.length();
  raycaster.set(camera.position, dir.normalize());
  raycaster.far = dist + 1e-3;
  const first = raycaster.intersectObjects(visibleMeshes, false)[0];
  raycaster.far = Infinity;
  return !first || first.object === it.mesh || first.distance >= dist - 2e-3;
}

function placeLabels() {
  visibleMeshes = items.filter((it) => !it.hidden).map((it) => it.mesh);
  for (const it of items) {
    if (it.hidden) continue;
    // First choice: where a ray towards the body's centre hits the body itself.
    dir.copy(it.center).sub(camera.position).normalize();
    raycaster.set(camera.position, dir);
    const own = raycaster.intersectObject(it.mesh, false)[0];
    const candidates = own ? [own.point] : [];
    // Fallbacks: surface samples, nearest to the centre first.
    candidates.push(...[...it.samples].sort((a, b) => a.distanceToSquared(it.center) - b.distanceToSquared(it.center))
      .filter((_, k, arr) => k % Math.max(1, Math.floor(arr.length / 20)) === 0));
    const spot = candidates.find((p) => isVisible(it, p));
    it.anchor.copy(spot ?? candidates[0] ?? it.center);
    it.occluded = !spot;
  }
}

const v = new THREE.Vector3();
function drawLabels(w, h) {
  const showOccluded = $('opt-occluded').checked;
  for (const it of items) {
    const b = it.label;
    v.copy(it.anchor).project(camera);
    const off = it.hidden || v.z > 1 || (it.occluded && !showOccluded && !selected.has(it.index) && hot !== it.index);
    b.style.display = off ? 'none' : '';
    if (off) continue;
    b.classList.toggle('occluded', it.occluded);
    b.style.transform = `translate(${(v.x * 0.5 + 0.5) * w}px, ${(-v.y * 0.5 + 0.5) * h}px) translate(-50%, -50%)`;
  }
}

// ------------------------------------------------------------------ loop

let dirty = true;
let needsPlace = false;
let lastChange = 0;
function resize() {
  const { clientWidth: w, clientHeight: h } = viewport;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  dirty = true;
}

function frame(now) {
  if (tween) {
    tween.t = Math.min(1, tween.t + 0.06);
    const e = 1 - Math.pow(1 - tween.t, 3);
    camera.position.lerpVectors(tween.fromPos, tween.pos, e);
    controls.target.lerpVectors(tween.fromTarget, tween.target, e);
    if (tween.t >= 1) tween = null;
    dirty = true;
  }
  controls.update();
  // Re-anchor labels once the camera settles (raycasting every frame would be slow on big models).
  if (dirty) { lastChange = now; dirty = false; needsPlace = true; }
  if (needsPlace && now - lastChange > 120) { placeLabels(); needsPlace = false; }
  drawLabels(viewport.clientWidth, viewport.clientHeight);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

async function main() {
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  } catch (err) {
    console.error(err);
    $('status').classList.add('error');
    $('status').textContent = 'This browser has WebGL turned off, so the model can\'t be shown.';
    return;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x0d1014);
  camera.position.copy(HOME.pos);
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.minDistance = 0.1;
  controls.maxDistance = 12;
  controls.addEventListener('change', () => { dirty = true; });
  new ResizeObserver(resize).observe(viewport);
  resize();

  try {
    await loadItems();
  } catch (err) {
    console.error(err);
    $('status').classList.add('error');
    $('status').textContent = location.protocol === 'file:'
      ? 'Browsers block loading model files from file://. Start a local server in this folder (python3 -m http.server) and open it through http://localhost.'
      : `Could not load the model: ${err.message}`;
    return;
  }
  buildPanel();
  bindPointer();
  $('status').remove();
  requestAnimationFrame(frame);
}

main();

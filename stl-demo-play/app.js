import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { CONFIG } from './config.js';
import { loadSTL, splitComponents, expandIndices, normalizeGeometries } from './stl-utils.js';
import { principalAxes, meshVolume, CardanRig } from './rig.js';

const SCREENS_PER_UNIT = 1.5;   // scroll length of one timeline unit, in viewport heights
const INTRO_MS = 2800;          // blueprint → metal scan at load
const SPIN_SPEED = 1.1;         // input shaft, rad/s

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const deg = THREE.MathUtils.degToRad;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const isNarrow = () => innerWidth < 760 || innerWidth / innerHeight < 0.9;

const STEPS = CONFIG.steps;
const N = STEPS.length;

// ------------------------------------------------------------------ timeline (in scroll units)

const SEGMENTS = [['hero', 1], ['explode', 1.4], ...STEPS.map((_, i) => [`step${i}`, 1]), ['assemble', 1], ['play', 1.8], ['outro', 0.9]];
const SEG = {};
let UNITS = 0;
for (const [name, len] of SEGMENTS) { SEG[name] = { start: UNITS, len }; UNITS += len; }
const at = (name, s) => (s - SEG[name].start) / SEG[name].len;

// ------------------------------------------------------------------ scene

let renderer;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
let camDist = 4;
const scanPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), -10);

const scanBar = new THREE.Mesh(
  new THREE.PlaneGeometry(0.24, 3.4),
  new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
    uniforms: { color: { value: new THREE.Color(CONFIG.look.line) }, alpha: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 color; uniform float alpha; varying vec2 vUv;
      void main() {
        float x = abs(vUv.x - 0.5) * 2.0;
        float core = exp(-x * x * 120.0), halo = exp(-x * x * 7.0) * 0.32;
        float y = 1.0 - pow(abs(vUv.y - 0.5) * 2.0, 4.0);
        gl_FragColor = vec4(color * (core * 1.8 + halo), (core + halo) * y * alpha);
      }`,
  }),
);
scanBar.renderOrder = 20;

function initRenderer() {
  renderer = new THREE.WebGLRenderer({ canvas: $('scene'), antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.localClippingEnabled = true;
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  const key = new THREE.DirectionalLight(0xffffff, 1.5);
  key.position.set(3, 5, 4);
  const rim = new THREE.DirectionalLight(0x7fd8ff, 1.6);
  rim.position.set(-4, 2, -3);
  scene.add(key, rim, new THREE.HemisphereLight(0xdfe8ff, 0x0b1422, 0.35), scanBar);
}

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer?.setSize(w, h, false);
  camera.aspect = w / h;
  const halfV = deg(camera.fov / 2);
  const halfH = Math.atan(Math.tan(halfV) * camera.aspect);
  camDist = 1.2 / Math.sin(Math.min(halfV, halfH));
  const el = deg(CONFIG.look.elevation ?? 18);
  camera.position.set(0, Math.sin(el) * camDist, Math.cos(el) * camDist);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  layoutTrack();
}

// ------------------------------------------------------------------ model → parts + rig

const items = [];     // one per body
const stepInfo = [];  // per step: instances, show, anchor, qty, mass, measured specs
let rig;
const qBase = new THREE.Quaternion();   // turns the model so its bend faces the camera

function bboxCenter(g) { g.computeBoundingBox(); return g.boundingBox.getCenter(new THREE.Vector3()); }

async function build() {
  const comps = splitComponents(await loadSTL(CONFIG.model.file));

  // Measure in model units (mm) before the model is normalised.
  const stats = comps.map((g) => {
    const pos = g.attributes.position.array;
    return { extents: principalAxes(pos).extents, volume: meshVolume(pos) };
  });

  normalizeGeometries(comps, CONFIG.model.upAxis);
  const axes = comps.map((g) => principalAxes(g.attributes.position.array).axes);
  const centers = comps.map(bboxCenter);

  // Which step / role each body belongs to
  const stepOf = new Map();
  STEPS.forEach((st, si) => expandIndices(st.components).forEach((i) => stepOf.set(i, si)));
  const roleOf = (i) => STEPS[stepOf.get(i)]?.role;

  // Rig
  const R = CONFIG.rig;
  const O = centers[R.cross.find((i) => roleOf(i) === 'block') ?? R.cross[0]];
  const outward = (i) => { const a = axes[i][0].clone(); if (a.dot(centers[i].clone().sub(O)) < 0) a.negate(); return a; };
  const shaftIn = R.input.find((i) => roleOf(i) === 'shaft') ?? R.input[0];
  const shaftOut = R.output.find((i) => roleOf(i) === 'shaft') ?? R.output[0];
  const pinOut = R.cross.find((i) => roleOf(i) === 'pin' && !R.inputPins.includes(i));
  rig = new CardanRig({ O, a1: outward(shaftIn), a2: outward(shaftOut), A0: axes[R.inputPins[0]][0], B0: axes[pinOut][0] });

  // Lay the joint out horizontally with the bend in the screen plane (a "V").
  const n = rig.bendAxis.clone();
  const x = rig.a1.clone().sub(rig.a2);
  x.addScaledVector(n, -x.dot(n)).normalize();
  if (rig.a1.clone().add(rig.a2).dot(new THREE.Vector3().crossVectors(n, x)) < 0) n.negate();
  const y = new THREE.Vector3().crossVectors(n, x);
  qBase.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, n)).invert();

  // Exploded-view offsets, in each group's own frame
  const EXPLODE = { fork: 0.3, bolt: 0.52, shaft: 0.68, collar: 0.9 };
  const groupOf = (i) => (R.input.includes(i) ? 'in' : R.output.includes(i) ? 'out' : R.cross.includes(i) ? 'cross' : 'none');

  const line = new THREE.Color(CONFIG.look.line);
  comps.forEach((g, i) => {
    const center = centers[i];
    const geom = toCreasedNormals(g, deg(CONFIG.model.creaseAngle ?? 35));
    geom.translate(-center.x, -center.y, -center.z);
    geom.computeBoundingSphere();

    const si = stepOf.get(i) ?? -1;
    const mat = new THREE.MeshStandardMaterial({
      color: STEPS[si]?.color ?? CONFIG.look.metal,
      metalness: CONFIG.look.metalness, roughness: CONFIG.look.roughness,
      transparent: true, clippingPlanes: [scanPlane],
    });
    const mesh = new THREE.Mesh(geom, mat);
    const lineMat = new THREE.LineBasicMaterial({ color: line, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom, 25), lineMat));
    scene.add(mesh);

    const group = groupOf(i);
    const role = roleOf(i);
    const ev = new THREE.Vector3();
    if (role === 'pin') ev.copy(outward(i)).multiplyScalar(0.42);
    else if (EXPLODE[role] && group !== 'cross') ev.copy(group === 'in' ? rig.a1 : rig.a2).multiplyScalar(EXPLODE[role]);

    items.push({ index: i, mesh, mat, lineMat, center, group, ev, radius: geom.boundingSphere.radius, step: si, world: new THREE.Vector3() });
  });

  const density = CONFIG.rig.density ?? 7.85;
  const exploded = (i) => items[i].center.clone().add(items[i].ev);
  const anchors = [];
  STEPS.forEach((st, si) => {
    const inst = expandIndices(st.components).filter((i) => items[i]);
    const show = st.show ?? inst[0];
    // Callout anchor: the instance farthest from the anchors already used, so labels spread out.
    let anchor = inst[0], best = -1;
    for (const i of inst) {
      const d = Math.min(Infinity, ...anchors.map((a) => exploded(i).distanceTo(exploded(a))));
      if (d > best) { best = d; anchor = i; }
    }
    anchors.push(anchor);
    const s = stats[show];
    const e = [...s.extents].sort((a, b) => b - a).map((v) => Math.round(v));
    stepInfo[si] = {
      instances: inst,
      show,
      anchor,
      qty: inst.length,
      mass: inst.reduce((t, i) => t + (stats[i].volume / 1000) * density, 0),
      measured: [
        ['Envelope', `${e.join(' × ')} mm`],
        ['Volume', `${(s.volume / 1000).toFixed(1)} cm³`],
        ['Mass', `${Math.round((s.volume / 1000) * density)} g`],
      ],
    };
  });
}

// ------------------------------------------------------------------ copy, callouts, BOM

function renderCopy() {
  const { hero, outro, brand, cta, play, explode } = CONFIG;
  $('brand').textContent = brand;
  $('tb-brand').textContent = brand.toUpperCase();
  for (const id of ['cta-top', 'cta-bottom']) { $(id).textContent = cta.label; $(id).href = cta.href; }
  $('hero-kicker').textContent = hero.kicker;
  $('hero-title').textContent = hero.title;
  $('hero-text').textContent = hero.text;
  $('explode-kicker').textContent = explode.kicker;
  $('explode-title').textContent = explode.title;
  $('play-kicker').textContent = play.kicker;
  $('play-title').textContent = play.title;
  $('play-text').textContent = play.text;
  $('outro-title').textContent = outro.title;
  $('outro-text').textContent = outro.text;

  const rail = $('rail');
  STEPS.forEach((st, i) => {
    const b = document.createElement('button');
    b.innerHTML = '<span></span><i></i>';
    b.querySelector('span').textContent = st.title;
    b.setAttribute('aria-label', `Go to ${st.title}`);
    b.addEventListener('click', () => scrollToUnit(SEG[`step${i}`].start + 0.52));
    rail.appendChild(b);
  });

  const track = $('track');
  [...STEPS.map((st, i) => [SEG[`step${i}`].start + 0.5, st.title, st.body]), [SEG.play.start + 0.5, play.title, play.text]]
    .forEach(([unit, title, body]) => {
      const sec = document.createElement('section');
      sec.dataset.unit = unit;
      const h = document.createElement('h2'); h.textContent = title;
      const p = document.createElement('p'); p.textContent = body;
      sec.append(h, p);
      track.appendChild(sec);
    });
}

const SVG = 'http://www.w3.org/2000/svg';
const callouts = [];
function buildCalloutsAndBom() {
  const svg = $('callouts');
  const tbody = $('bom').querySelector('tbody');
  let total = 0;
  STEPS.forEach((st, i) => {
    const g = document.createElementNS(SVG, 'g');
    const leader = document.createElementNS(SVG, 'polyline'); leader.setAttribute('class', 'leader');
    const dot = document.createElementNS(SVG, 'circle'); dot.setAttribute('class', 'anchor'); dot.setAttribute('r', 2.5);
    const balloon = document.createElementNS(SVG, 'circle'); balloon.setAttribute('class', 'balloon'); balloon.setAttribute('r', 13);
    const num = document.createElementNS(SVG, 'text'); num.setAttribute('class', 'num'); num.textContent = i + 1;
    const name = document.createElementNS(SVG, 'text'); name.setAttribute('class', 'name'); name.textContent = st.title;
    const qty = document.createElementNS(SVG, 'text'); qty.setAttribute('class', 'qty'); qty.textContent = `×${stepInfo[i].qty}`;
    g.append(leader, dot, balloon, num, name, qty);
    svg.appendChild(g);
    callouts.push({ leader, dot, balloon, num, name, qty });

    const tr = document.createElement('tr');
    [String(i + 1).padStart(2, '0'), st.title, stepInfo[i].qty, `${Math.round(stepInfo[i].mass)} g`].forEach((v) => {
      const td = document.createElement('td'); td.textContent = v; tr.appendChild(td);
    });
    tbody.appendChild(tr);
    total += stepInfo[i].mass;
  });
  const tfoot = document.createElement('tfoot');
  tfoot.innerHTML = '<tr><td></td><td>Total, steel</td><td></td><td></td></tr>';
  tfoot.querySelector('td:last-child').textContent = `${(total / 1000).toFixed(2)} kg`;
  $('bom').appendChild(tfoot);
}

const vP = new THREE.Vector3();
function toScreen(v, out = {}) {
  vP.copy(v).project(camera);
  out.x = (vP.x * 0.5 + 0.5) * innerWidth;
  out.y = (-vP.y * 0.5 + 0.5) * innerHeight;
  return out;
}

// Balloons alternate above / below the exploded assembly, at two heights, in left-to-right order.
function drawCallouts() {
  const pts = STEPS.map((_, i) => ({ i, ...toScreen(items[stepInfo[i].anchor].world) })).sort((a, b) => a.x - b.x);
  pts.forEach((a, k) => {
    const c = callouts[a.i];
    const dir = k % 2 ? 1 : -1;
    const by = a.y + dir * (k % 4 < 2 ? 78 : 124);
    const bx = a.x;
    c.leader.setAttribute('points', `${a.x},${a.y} ${bx},${by - dir * 13}`);
    c.dot.setAttribute('cx', a.x); c.dot.setAttribute('cy', a.y);
    c.balloon.setAttribute('cx', bx); c.balloon.setAttribute('cy', by);
    c.num.setAttribute('x', bx); c.num.setAttribute('y', by + 0.5);
    c.name.setAttribute('x', bx + 20); c.name.setAttribute('y', by - 1);
    const nameWidth = c.name.getComputedTextLength?.() ?? 60;
    c.qty.setAttribute('x', bx + 28 + nameWidth); c.qty.setAttribute('y', by);
  });
}

// ------------------------------------------------------------------ step card

let shownStep = -1;
function showStep(i) {
  if (i === shownStep) return;
  shownStep = i;
  [...$('rail').children].forEach((b, j) => b.classList.toggle('active', j === i));
  if (i < 0) return;
  const st = STEPS[i], info = stepInfo[i];
  $('card-index').textContent = `${String(i + 1).padStart(2, '0')} / ${String(N).padStart(2, '0')}`;
  $('card-qty').textContent = `×${info.qty} in the joint`;
  $('card-title').textContent = st.title;
  $('card-body').textContent = st.body;
  const specs = st.specs ?? info.measured;
  $('card-specs').replaceChildren(...specs.map(([k, v]) => {
    const d = document.createElement('div');
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    d.append(dt, dd);
    return d;
  }));
  $('card-measured').hidden = !!st.specs;
}

// ------------------------------------------------------------------ play panel

let bendTarget = 0;
let bendCur = 0;
let curve = [];
let curveBend = -1;

function setupPlay() {
  const slider = $('bend');
  bendTarget = bendCur = rig.restBend;
  slider.value = THREE.MathUtils.radToDeg(rig.restBend).toFixed(1);
  const onInput = () => { bendTarget = deg(+slider.value); $('bend-out').textContent = `${(+slider.value).toFixed(0)}°`; };
  slider.addEventListener('input', onInput);
  onInput();
}

const chartY = (r) => 60 - (r - 1) * 110;
function updateChart() {
  if (Math.abs(curveBend - rig.bend) < deg(0.2)) return;
  curveBend = rig.bend;
  curve = rig.speedCurve(180);
  $('chart-curve').setAttribute('d', curve.map((r, k) => `${k ? 'L' : 'M'}${(k / (curve.length - 1)) * 300},${chartY(r).toFixed(2)}`).join(''));
  const max = Math.max(...curve), min = Math.min(...curve);
  $('ro-swing').textContent = `±${(((max - min) / 2) * 100).toFixed(1)}%`;
}

function updateChartCursor(theta1) {
  const t = ((theta1 % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / (Math.PI * 2);
  const r = curve[Math.round(t * (curve.length - 1))] ?? 1;
  const x = t * 300;
  $('chart-cursor').setAttribute('x1', x); $('chart-cursor').setAttribute('x2', x);
  $('chart-dot').setAttribute('cx', x); $('chart-dot').setAttribute('cy', chartY(r));
  $('ro-now').textContent = `×${r.toFixed(2)}`;
}

// ------------------------------------------------------------------ scroll

function layoutTrack() {
  const track = $('track');
  track.style.height = `${UNITS * SCREENS_PER_UNIT * innerHeight}px`;
  for (const sec of track.querySelectorAll('section')) {
    sec.style.top = `${(sec.dataset.unit / UNITS) * (UNITS * SCREENS_PER_UNIT - 1) * innerHeight}px`;
  }
}
function maxScroll() { return Math.max(1, document.documentElement.scrollHeight - innerHeight); }
function scrollToUnit(u) { scrollTo({ top: (u / UNITS) * maxScroll(), behavior: reducedMotion ? 'auto' : 'smooth' }); }

// ------------------------------------------------------------------ animation

const ONE = new THREE.Vector3(1, 1, 1);
const mRoot = new THREE.Matrix4(), mLocal = new THREE.Matrix4(), mWorld = new THREE.Matrix4();
const qRoot = new THREE.Quaternion(), qFocus = new THREE.Quaternion();
const vOffset = new THREE.Vector3(), vTmp = new THREE.Vector3(), vF = new THREE.Vector3(), ray = new THREE.Vector3();
const pW = new THREE.Vector3(), qW = new THREE.Quaternion(), sW = new THREE.Vector3();
const euler = new THREE.Euler();
const sRoot = new THREE.Vector3();
const pointer = { x: 0, y: 0, sx: 0, sy: 0 };

let s = 0, last = performance.now(), introStart = 0, theta1 = 0;

function screenPoint(nx, ny, out) {
  ray.set(nx, ny, 0.5).unproject(camera).sub(camera.position).normalize();
  return out.copy(camera.position).addScaledVector(ray, camDist);
}

function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const narrow = isNarrow();

  const target = (scrollY / maxScroll()) * UNITS;
  s += (target - s) * (reducedMotion ? 1 : 1 - Math.exp(-dt * 7));

  // --- intro scan
  const scanT = reducedMotion ? 1 : clamp((now - introStart) / INTRO_MS, 0, 1);
  const scanE = 1 - Math.pow(1 - scanT, 2.2);
  const scanX = THREE.MathUtils.lerp(-1.5, 1.5, scanE);
  scanPlane.constant = scanT < 1 ? scanX : 1e3;
  scanBar.position.set(scanX, 0, 0);
  scanBar.quaternion.copy(camera.quaternion);
  scanBar.material.uniforms.alpha.value = Math.sin(Math.PI * clamp(scanT * 1.15, 0, 1));
  const introLines = 0.85 * (1 - smooth(0.75, 1, scanT));

  // --- scroll-driven state
  const e = smooth(0.1, 0.75, at('explode', s)) * (1 - smooth(0.15, 0.8, at('assemble', s)));
  const run = Math.max(1 - smooth(0, 0.15, at('explode', s)), smooth(0.55, 1, at('assemble', s)));
  const heroW = 1 - smooth(SEG.explode.start, SEG.explode.start + 0.6, s);
  const playW = smooth(SEG.assemble.start + 0.3, SEG.play.start + 0.3, s) * (1 - smooth(SEG.outro.start - 0.1, SEG.outro.start + 0.5, s));
  const outroW = smooth(SEG.outro.start - 0.1, SEG.outro.start + 0.5, s);
  const midW = Math.max(0, 1 - heroW - playW - outroW);

  // Steps: which part is out, and how far
  const k = s - SEG.step0.start;
  const active = k >= 0 && k < N ? Math.floor(k) : -1;
  const p = k - active;
  const out = active < 0 ? 0 : smooth(0, 0.32, p) * (1 - smooth(0.72, 1, p));
  showStep(active >= 0 && out > 0.02 ? active : -1);
  const focusIndex = active >= 0 ? stepInfo[active].show : -1;

  // --- joint motion
  theta1 += dt * SPIN_SPEED * run * (reducedMotion ? 0.3 : 1);
  if (run < 1) {
    const rest = Math.round(theta1 / (Math.PI * 2)) * Math.PI * 2;
    theta1 += (rest - theta1) * (1 - run) * Math.min(1, dt * 4);
  }
  bendCur += (bendTarget - bendCur) * Math.min(1, dt * 6);
  if (Math.abs(bendCur - rig.bend) > 1e-4) rig.setBend(bendCur);
  rig.solve(theta1);
  const groupQ = { in: rig.qIn, out: rig.qOut, cross: rig.qCross, none: new THREE.Quaternion() };

  // --- whole-assembly placement
  pointer.sx += (pointer.x - pointer.sx) * Math.min(1, dt * 3);
  pointer.sy += (pointer.y - pointer.sy) * Math.min(1, dt * 3);
  const yaw = deg((CONFIG.look.yaw ?? 60) + (CONFIG.look.turn ?? 40) * (s / UNITS)) + pointer.sx * 0.12 * (1 - out);
  qRoot.setFromEuler(euler.set(pointer.sy * 0.06 * (1 - out), yaw, 0)).multiply(qBase);
  const sc = 1 - 0.32 * e;
  sRoot.set(sc, sc, sc);
  if (narrow) screenPoint(0, 0.2 * heroW + 0.16 * midW + 0.3 * playW + 0.2 * outroW, vOffset);
  else screenPoint(0.24 * heroW + 0.14 * midW + 0.28 * playW, 0.15 * outroW, vOffset);
  mRoot.compose(vOffset, qRoot, sRoot);

  // Focus target on screen
  screenPoint(narrow ? 0 : 0.3, narrow ? 0.3 : 0.02, vF);
  const halfH = Math.tan(deg(camera.fov / 2)) * camDist;
  const focusRadius = narrow ? Math.min(0.4 * halfH, 0.8 * halfH * camera.aspect) : Math.min(0.5 * halfH, 0.34 * halfH * camera.aspect);

  for (const it of items) {
    const q = groupQ[it.group];
    vTmp.copy(it.center).addScaledVector(it.ev, e).sub(rig.O).applyQuaternion(q).add(rig.O);
    mLocal.compose(vTmp, q, ONE);
    mWorld.multiplyMatrices(mRoot, mLocal).decompose(pW, qW, sW);
    it.world.copy(pW);

    const focused = it.index === focusIndex;
    if (focused) {
      const st = STEPS[active];
      const spin = reducedMotion ? 0 : (p - 0.5) * 1.1;
      const [rx, ry, rz] = (st.rotate ?? [12, 0, 0]).map(deg);
      qFocus.setFromEuler(euler.set(rx, ry + spin, rz)).multiply(qW);
      it.mesh.position.lerpVectors(pW, vF, out);
      it.mesh.quaternion.slerpQuaternions(qW, qFocus, out);
      it.mesh.scale.setScalar(THREE.MathUtils.lerp(sW.x, Math.min(10, focusRadius / it.radius), out));
      it.mat.opacity = 1;
      it.mesh.renderOrder = 10;
    } else {
      it.mesh.position.copy(pW);
      it.mesh.quaternion.copy(qW);
      it.mesh.scale.copy(sW);
      it.mat.opacity = 1 - out;
      it.mesh.renderOrder = 0;
    }
    it.mat.visible = it.mat.opacity > 0.002;
    it.mat.depthWrite = it.mat.opacity > 0.98;
    it.lineMat.opacity = Math.max(introLines, focused ? 0 : out * 0.65, 0.14 * e * (1 - out));
  }

  // --- overlays
  const gridO = 0.45 + 0.55 * Math.max(1 - scanT, e);
  $('grid').style.opacity = gridO * (1 - 0.4 * playW);

  const heroO = smooth(0.55, 1, scanT) * (1 - smooth(0.1, 0.55, s));
  $('hero').style.opacity = heroO;
  $('hero').style.visibility = heroO < 0.01 ? 'hidden' : 'visible';

  const leaving = 1 - smooth(0, 0.2, at('step0', s));
  $('explode-head').style.opacity = smooth(0.15, 0.5, at('explode', s)) * leaving;
  const calloutO = smooth(0.6, 0.85, at('explode', s)) * leaving;
  $('callouts').style.opacity = calloutO;
  $('bom').style.opacity = calloutO;
  if (calloutO > 0.001 && !narrow) drawCallouts();

  const card = $('card');
  const cardO = smooth(0.5, 0.92, out);
  card.style.opacity = cardO;
  const dy = (1 - cardO) * 26;
  card.style.transform = narrow ? `translateY(${dy}px)` : `translateY(calc(-50% + ${dy}px))`;

  const play = $('play');
  const playO = smooth(0.1, 0.35, at('play', s)) * (1 - smooth(0.85, 1, at('play', s)));
  play.style.opacity = playO;
  play.style.pointerEvents = playO > 0.5 ? 'auto' : 'none';
  const pdy = (1 - playO) * 26;
  play.style.transform = narrow ? `translateY(${pdy}px)` : `translateY(calc(-50% + ${pdy}px))`;
  if (playO > 0.001) { updateChart(); updateChartCursor(theta1); }

  const outroO = smooth(0.2, 0.6, at('outro', s));
  const outro = $('outro');
  outro.style.opacity = outroO;
  outro.style.pointerEvents = outroO > 0.5 ? 'auto' : 'none';
  outro.style.transform = `translateX(-50%) translateY(${(1 - outroO) * 24}px)`;

  $('progress-bar').style.transform = `scaleX(${clamp(s / UNITS, 0, 1)})`;
  $('tb-angle').textContent = `${Math.round((THREE.MathUtils.radToDeg(theta1) % 360 + 360) % 360)}°`;
  $('tb-bend').textContent = `${THREE.MathUtils.radToDeg(rig.bend).toFixed(1)}°`;

  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ boot

async function main() {
  renderCopy();
  try {
    initRenderer();
  } catch (err) {
    console.error(err);
    $('status').classList.add('error');
    $('status').textContent = 'This browser has WebGL turned off, so the 3D model can\'t be shown.';
    resize();
    return;
  }
  resize();
  addEventListener('resize', resize);
  addEventListener('pointermove', (ev) => {
    pointer.x = (ev.clientX / innerWidth) * 2 - 1;
    pointer.y = (ev.clientY / innerHeight) * 2 - 1;
  });
  try {
    await build();
  } catch (err) {
    console.error(err);
    const st = $('status');
    st.classList.add('error');
    st.textContent = location.protocol === 'file:'
      ? 'Browsers block loading model files from file://. Start a local server in this folder (python3 -m http.server) and open http://localhost:8000.'
      : `Could not load the model: ${err.message}`;
    return;
  }
  buildCalloutsAndBom();
  setupPlay();
  $('status').remove();
  introStart = performance.now();
  last = introStart;
  requestAnimationFrame(frame);
}

main();

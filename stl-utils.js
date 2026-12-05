// Shared by the landing page (app.js) and the model inspector (inspect.js).
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

export async function loadSTL(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new STLLoader().parse(await res.arrayBuffer());
}

// Split a triangle soup into bodies (the shells Fusion exported).
// Vertices are welded by position and triangles sharing a vertex join one group.
// Bodies that merely touch (a shaft seated in a fork) share vertices too, so a
// group is split again when it consists of several separate blocks in the file
// that are each a closed shell: exporters write every body as one block.
// Bodies are numbered in the order they first appear in the file.
export function splitComponents(geometry) {
  const pos = geometry.attributes.position.array;
  geometry.computeBoundingBox();
  const eps = geometry.boundingBox.getSize(new THREE.Vector3()).length() * 1e-6 || 1e-6;

  const vertCount = pos.length / 3;
  const ids = new Uint32Array(vertCount);
  const weld = new Map();
  for (let v = 0; v < vertCount; v++) {
    const key = `${Math.round(pos[3 * v] / eps)},${Math.round(pos[3 * v + 1] / eps)},${Math.round(pos[3 * v + 2] / eps)}`;
    let id = weld.get(key);
    if (id === undefined) { id = weld.size; weld.set(key, id); }
    ids[v] = id;
  }

  const parent = new Int32Array(weld.size).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
  const triCount = vertCount / 3;
  for (let t = 0; t < triCount; t++) { union(ids[3 * t], ids[3 * t + 1]); union(ids[3 * t], ids[3 * t + 2]); }

  // Triangle lists per connected group, in file order.
  const groupOfRoot = new Map();
  const groups = [];
  for (let t = 0; t < triCount; t++) {
    const root = find(ids[3 * t]);
    let g = groupOfRoot.get(root);
    if (g === undefined) { g = groups.length; groupOfRoot.set(root, g); groups.push([]); }
    groups[g].push(t);
  }

  // A shell is closed when every edge is used by an even number of its triangles.
  const isClosed = (tris) => {
    const edges = new Map();
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const a = ids[3 * t + k], b = ids[3 * t + (k + 1) % 3];
        const key = Math.min(a, b) * weld.size + Math.max(a, b);
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    }
    for (const n of edges.values()) if (n % 2) return false;
    return true;
  };

  const bodies = [];
  for (const tris of groups) {
    const blocks = [[tris[0]]];
    for (let k = 1; k < tris.length; k++) {
      if (tris[k] === tris[k - 1] + 1) blocks[blocks.length - 1].push(tris[k]);
      else blocks.push([tris[k]]);
    }
    if (blocks.length > 1 && blocks.every(isClosed)) bodies.push(...blocks);
    else bodies.push(tris);
  }
  bodies.sort((a, b) => a[0] - b[0]);

  return bodies.map((tris) => {
    const a = new Float32Array(tris.length * 9);
    tris.forEach((t, k) => a.set(pos.subarray(9 * t, 9 * t + 9), 9 * k));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(a, 3));
    return g;
  });
}

// '7-34' -> [7..34]; numbers pass through
export function expandIndices(list = []) {
  return list.flatMap((item) => {
    if (typeof item === 'number') return [item];
    const [a, b] = String(item).split('-').map(Number);
    return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i);
  });
}

// [1,2,3,7,9,10] -> "['1-3', 7, '9-10']" style list for config.js
export function compactIndices(indices) {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push(j - i >= 2 ? `'${sorted[i]}-${sorted[j]}'` : sorted.slice(i, j + 1).join(', '));
    i = j;
  }
  return `[${out.join(', ')}]`;
}

export function positionsOnly(g) {
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', g.getAttribute('position'));
  return out;
}

// Rotate to Y-up and fit the whole set into a unit sphere at the origin (in place).
export function normalizeGeometries(geoms, upAxis = 'z') {
  if (upAxis.toLowerCase() === 'z') geoms.forEach((g) => g.rotateX(-Math.PI / 2));
  const box = new THREE.Box3();
  geoms.forEach((g) => { g.computeBoundingBox(); box.union(g.boundingBox); });
  const { center, radius } = box.getBoundingSphere(new THREE.Sphere());
  geoms.forEach((g) => { g.translate(-center.x, -center.y, -center.z); g.scale(1 / radius, 1 / radius, 1 / radius); });
}

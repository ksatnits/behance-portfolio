// Geometry measurements and cardan-joint kinematics for the universal joint.
import * as THREE from 'three';

// ------------------------------------------------------------------ measuring

// Principal axes of a (non-indexed) position buffer: centre, unit axes sorted by spread, and extents.
export function principalAxes(positions) {
  const n = positions.length / 3;
  const c = new THREE.Vector3();
  for (let i = 0; i < n; i++) { c.x += positions[3 * i]; c.y += positions[3 * i + 1]; c.z += positions[3 * i + 2]; }
  c.divideScalar(n);
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) {
    const d = [positions[3 * i] - c.x, positions[3 * i + 1] - c.y, positions[3 * i + 2] - c.z];
    for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) m[r][k] += d[r] * d[k] / n;
  }
  const { values, vectors } = jacobiEigen(m);
  const order = [0, 1, 2].sort((a, b) => values[b] - values[a]);
  const axes = order.map((k) => new THREE.Vector3(vectors[0][k], vectors[1][k], vectors[2][k]).normalize());
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const p = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    p.set(positions[3 * i] - c.x, positions[3 * i + 1] - c.y, positions[3 * i + 2] - c.z);
    axes.forEach((a, k) => { const t = p.dot(a); lo[k] = Math.min(lo[k], t); hi[k] = Math.max(hi[k], t); });
  }
  return { center: c, axes, extents: axes.map((_, k) => hi[k] - lo[k]) };
}

// Symmetric 3×3 eigen-decomposition (cyclic Jacobi). Columns of `vectors` are eigenvectors.
function jacobiEigen(a) {
  a = a.map((r) => r.slice());
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 32; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-18) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = cs * akp - sn * akq; a[k][q] = sn * akp + cs * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = cs * apk - sn * aqk; a[q][k] = sn * apk + cs * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = cs * vkp - sn * vkq; v[k][q] = sn * vkp + cs * vkq;
      }
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: v };
}

// Enclosed volume of a closed, non-indexed triangle mesh (same units³ as the positions).
export function meshVolume(positions) {
  let v6 = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.subarray(i, i + 9);
    v6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return Math.abs(v6) / 6;
}

// ------------------------------------------------------------------ kinematics

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function frameQuat(x, y) {
  const e1 = x.clone().normalize();
  const e2 = y.clone().addScaledVector(e1, -y.dot(e1)).normalize();
  const e3 = new THREE.Vector3().crossVectors(e1, e2);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(e1, e2, e3));
}

// A single cardan joint, all vectors in the assembly's own coordinates.
//   O       joint centre (where the two cross axes meet)
//   a1, a2  input / output shaft axes, pointing away from O
//   A0, B0  cross axes held by the input / output fork
// The model pose is the rest pose: input angle 0, its own bend angle.
export class CardanRig {
  constructor({ O, a1, a2, A0, B0 }) {
    this.O = O.clone();
    this.a1 = a1.clone().normalize();
    this.a2 = a2.clone().normalize();
    this.A0 = A0.clone().addScaledVector(this.a1, -A0.dot(this.a1)).normalize();
    this.B0 = B0.clone().addScaledVector(this.a2, -B0.dot(this.a2)).normalize();
    this.restBend = Math.PI - this.a1.angleTo(this.a2);
    this.bendAxis = new THREE.Vector3().crossVectors(this.a1, this.a2);
    if (this.bendAxis.lengthSq() < 1e-8) this.bendAxis.copy(this.A0);
    this.bendAxis.normalize();
    this.q0 = frameQuat(this.A0, this.B0).invert();

    this.qIn = new THREE.Quaternion();
    this.qOut = new THREE.Quaternion();
    this.qCross = new THREE.Quaternion();
    this.theta2 = 0;
    this.setBend(this.restBend);
  }

  // Bend = angle between the shafts (0 = straight). Turns the output side about the bend axis.
  setBend(bend) {
    this.bend = bend;
    this.qBend = new THREE.Quaternion().setFromAxisAngle(this.bendAxis, this.restBend - bend);
    this.a2b = this.a2.clone().applyQuaternion(this.qBend);
    this.B0b = this.B0.clone().applyQuaternion(this.qBend);
    this.a2xB0 = new THREE.Vector3().crossVectors(this.a2b, this.B0b);
  }

  // Output angle for a given input angle, staying on the branch nearest `prev`.
  outputAngle(theta1, prev) {
    const A = this.A0.clone().applyAxisAngle(this.a1, theta1);
    const c = Math.atan2(-A.dot(this.B0b), A.dot(this.a2xB0));
    const d0 = wrap(c - prev), d1 = wrap(c + Math.PI - prev);
    return prev + (Math.abs(d0) < Math.abs(d1) ? d0 : d1);
  }

  // Pose every group for input angle theta1 (radians).
  solve(theta1) {
    this.theta1 = theta1;
    this.theta2 = this.outputAngle(theta1, this.theta2);
    this.qIn.setFromAxisAngle(this.a1, theta1);
    this.qOut.setFromAxisAngle(this.a2b, this.theta2).multiply(this.qBend);
    const A = this.A0.clone().applyQuaternion(this.qIn);
    const B = this.B0b.clone().applyAxisAngle(this.a2b, this.theta2);
    this.qCross.copy(frameQuat(A, B)).multiply(this.q0);
    return this;
  }

  // |ω_out / ω_in| over one input turn, `samples` points from 0 to 2π.
  speedCurve(samples = 180) {
    const out = [];
    let prev = this.outputAngle(0, 0);
    const h = 1e-3;
    for (let i = 0; i <= samples; i++) {
      const t = (i / samples) * Math.PI * 2;
      const a = this.outputAngle(t - h, prev);
      const b = this.outputAngle(t + h, a);
      prev = this.outputAngle(t, a);
      out.push(Math.abs((b - a) / (2 * h)));
    }
    return out;
  }
}

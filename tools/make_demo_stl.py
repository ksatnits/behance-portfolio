"""Generate a demo mechanical assembly (shaft + gear + pulley on pillow blocks)
as ONE binary STL, the same way Fusion 360 exports a multi-body design:
every body is a separate closed shell inside a single file.

Z-up, millimetres. Prints which connected-component indices belong to which
element, so config.js can map them.

    python3 tools/make_demo_stl.py models/assembly.stl
"""
import struct
import sys

import numpy as np

TAU = 2 * np.pi


def _fix_winding(tris):
    """Flip a closed shell so its normals point outward (positive volume)."""
    t = np.asarray(tris, dtype=np.float64)
    vol = np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum()
    return t[:, [0, 2, 1]] if vol < 0 else t


def _drop_degenerate(t):
    area = np.linalg.norm(np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]), axis=1)
    return t[area > 1e-9]


def box(x0, x1, y0, y1, z0, z1):
    v = np.array([[x, y, z] for z in (z0, z1) for y in (y0, y1) for x in (x0, x1)])
    quads = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    tris = []
    for a, b, c, d in quads:
        tris += [(v[a], v[b], v[c]), (v[a], v[c], v[d])]
    return _fix_winding(tris)


def _place(a, r, ang, axis, origin):
    """Axial coordinate a, radius r, angle -> xyz around an axis through origin."""
    c, s = np.cos(ang), np.sin(ang)
    ox, oy, oz = origin
    if axis == "x":
        return np.array([ox + a, oy + r * c, oz + r * s])
    return np.array([ox + r * c, oy + r * s, oz + a])  # axis == "z"


def revolve(profile, axis="x", origin=(0, 0, 0), segs=48, phase=0.0):
    """Revolve a closed (axial, radius) polygon around an axis."""
    tris = []
    n = len(profile)
    for k in range(n):
        (a0, r0), (a1, r1) = profile[k], profile[(k + 1) % n]
        for j in range(segs):
            t0, t1 = phase + TAU * j / segs, phase + TAU * (j + 1) / segs
            p00, p01 = _place(a0, r0, t0, axis, origin), _place(a0, r0, t1, axis, origin)
            p10, p11 = _place(a1, r1, t0, axis, origin), _place(a1, r1, t1, axis, origin)
            tris += [(p00, p10, p11), (p00, p11, p01)]
    return _fix_winding(_drop_degenerate(np.array(tris)))


def gear(x0, x1, bore, root, tip, teeth, axis_origin, samples_per_tooth=16):
    """Spur gear extruded along X: star-shaped outer profile, round bore."""
    m = teeth * samples_per_tooth
    angs = TAU * np.arange(m) / m
    t = (angs * teeth / TAU) % 1.0
    rise = np.clip(t / 0.18, 0, 1)
    fall = np.clip((0.62 - t) / 0.18, 0, 1)
    outer = root + (tip - root) * np.minimum(rise, fall)
    tris = []
    for j in range(m):
        k = (j + 1) % m
        o = lambda a, r, ang: _place(a, r, ang, "x", axis_origin)
        so0, so1 = o(x0, outer[j], angs[j]), o(x0, outer[k], angs[k])
        eo0, eo1 = o(x1, outer[j], angs[j]), o(x1, outer[k], angs[k])
        si0, si1 = o(x0, bore, angs[j]), o(x0, bore, angs[k])
        ei0, ei1 = o(x1, bore, angs[j]), o(x1, bore, angs[k])
        tris += [(so0, eo0, eo1), (so0, eo1, so1)]  # outer flank
        tris += [(si0, ei1, ei0), (si0, si1, ei1)]  # bore
        tris += [(so0, so1, si1), (so0, si1, si0)]  # front face
        tris += [(eo0, ei1, eo1), (eo0, ei0, ei1)]  # back face
    return _fix_winding(tris)


def ring(a0, a1, r0, r1, **kw):
    return revolve([(a0, r0), (a1, r0), (a1, r1), (a0, r1)], **kw)


# ---------------------------------------------------------------- assembly
SHAFT = dict(axis="x", origin=(0, 0, 60))
elements = {}  # element name -> list of shells

elements["base"] = [box(-110, 110, -55, 55, 0, 12)]

blocks = []
for xc in (-55, 55):
    blocks += [
        box(xc - 20, xc + 20, -38, 38, 12, 26),
        box(xc - 10, xc + 10, -22, 22, 26, 50),
        ring(xc - 12, xc + 12, 14, 24, segs=64, **SHAFT),
    ]
elements["blocks"] = blocks

bearings = []
for xc in (-55, 55):
    bearings += [
        ring(xc - 9, xc + 9, 12.8, 14, segs=64, **SHAFT),
        ring(xc - 9, xc + 9, 10, 11.2, segs=64, **SHAFT),
    ]
    for b in range(12):
        ang = TAU * b / 12
        cy, cz = 12 * np.cos(ang), 60 + 12 * np.sin(ang)
        sphere = [(0.75 * np.cos(p), 0.75 * np.sin(p)) for p in np.linspace(np.pi, 0, 9)]
        bearings.append(revolve(sphere, axis="x", origin=(xc, cy, cz), segs=12))
elements["bearings"] = bearings

elements["shaft"] = [
    revolve([(-80, 0), (-80, 10), (118, 10), (118, 8), (125, 8), (125, 0)], segs=64, **SHAFT)
]

elements["gear"] = [
    gear(-9, 9, bore=10, root=34, tip=41, teeth=26, axis_origin=(0, 0, 60)),
    ring(-16, 16, 10, 18, segs=64, **SHAFT),
]

pulley_profile = [
    (88, 10), (112, 10), (112, 38), (110, 38), (107.5, 31), (104.5, 31), (102, 38),
    (98, 38), (95.5, 31), (92.5, 31), (90, 38), (88, 38),
]
elements["pulley"] = [revolve(pulley_profile, segs=72, **SHAFT)]

bolts = []
for xc in (-55, 55):
    for yc in (-31, 31):
        o = (xc, yc, 0)
        bolts += [
            revolve([(2, 0), (2, 3.5), (25.9, 3.5), (25.9, 0)], axis="z", origin=o, segs=20),
            ring(26, 27.5, 3.6, 7.5, axis="z", origin=o, segs=32),
            revolve([(27.5, 0), (27.5, 6.4), (33, 6.4), (33, 0)], axis="z", origin=o, segs=6,
                    phase=TAU / 12),
        ]
elements["bolts"] = bolts


# ---------------------------------------------------------------- output
def write_stl(path, shells):
    tris = np.concatenate(shells).astype(np.float32)
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    with open(path, "wb") as f:
        f.write(b"demo assembly".ljust(80, b" "))
        f.write(struct.pack("<I", len(tris)))
        rec = np.zeros(len(tris), dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])
        rec["n"], rec["v"] = n, tris
        f.write(rec.tobytes())
    return len(tris)


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else "models/assembly.stl"
    order, i = [], 0
    for name, shells in elements.items():
        order.append((name, list(range(i, i + len(shells)))))
        i += len(shells)
    count = write_stl(out, [s for shells in elements.values() for s in shells])
    print(f"wrote {out}: {count} triangles, {i} bodies")
    for name, idx in order:
        print(f"  {name:9s} components {idx[0]}..{idx[-1]}")

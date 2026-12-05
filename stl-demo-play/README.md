# STL scroll landing page: play version

An experimental copy tuned for the universal joint in `models/assembly.stl`:

- **Blueprint scan intro:** a laser line sweeps across a line drawing of the joint and leaves polished metal behind.
- **Real kinematics:** the joint actually runs. The input shaft spins, the centre block wobbles and the output follows with true cardan motion (`rig.js`).
- **Exploded view:** parts move apart along their real axes, with drawing-style balloon callouts and a bill of materials whose masses are measured from the STL.
- **Blueprint ghosting:** while one part is presented, the rest of the joint turns into a glowing line drawing. Its size, volume and mass are measured live.
- **Bend it:** a slider bends the running joint, with a live chart of the output speed swing.

`config.js` holds the rig (which bodies turn together), the part types and all text.
Everything below describes the shared base project.

---

# STL scroll landing page

Scroll-driven product page: each element of an STL assembly flies out of the
model to the centre of the screen, the rest fades to a ghost, and a card
describes the element. Plain HTML + three.js, no build step.

```
index.html   landing page (markup)
style.css    landing page look & layout
app.js       landing page animation
inspect.html / inspect.css / inspect.js   model inspector: find body numbers
stl-utils.js STL loading + splitting into bodies (shared by both pages)
config.js    ← the only file you edit: model path + text for every element
models/      STL files
tools/make_demo_stl.py   generates the demo model
```

## Run

```bash
python3 -m http.server 8000
```

Open http://localhost:8000. A server is needed because browsers block loading
model files from `file://`.

## Use your Fusion 360 model

**Option A: one STL (easiest)**
1. In Fusion, go to File → Export… (or right-click the root component → Save as Mesh), choose STL (binary) and the "One file" structure, then select every body.
2. Save it as `models/assembly.stl`.
3. Open http://localhost:8000/inspect.html. Every body gets a numbered label, and bodies are
   coloured by the step that already uses them (grey = not used yet). Drag to rotate, click
   bodies (or list rows) to select, `H` hides the selection so you can reach inner parts.
4. Press **Copy for config.js** and paste the `components: [...]` line into that step.
5. Set `upAxis: 'y'` if the model lies on its side. Fusion's default design orientation is Y-up.

**Option B: one STL per body**
Export with structure "One file per body". Then drop `model.file` and give each step `file: 'models/<name>.stl'`.

> The page detects bodies as separate closed shells. If two bodies were
> *combined* (joined) in Fusion, they become one shell. Export them as separate
> bodies, or use option B.

Text, specs, colours and the extra viewing angle (`rotate`) for each element
are set per step in `config.js`. Timing constants (`SCREENS_PER_STEP`,
`GHOST_OPACITY`) are at the top of `app.js`.

// Play version: tuned for the universal joint in models/assembly.stl.
//
// RIG — which bodies move together when the joint turns
//   input / output: everything rigidly attached to each fork (fork, shaft, collar, bolts)
//   cross:          the centre block and the pins that sit on its two axes
//   inputPins:      the pins held by the input fork's eyes (tells the rig which cross axis is which)
//
// STEPS — one per part type, in the order they are presented
//   components: every body of that type (all instances, used for the parts list and the inspector)
//   show:       which instance flies out to the centre (default: the first)
//   role:       how it moves in the exploded view: fork | shaft | collar | bolt | pin | block
//   specs:      optional; when left out, size / volume / mass are measured from the STL

export const CONFIG = {
  model: {
    file: 'models/assembly.stl',
    upAxis: 'z',
    creaseAngle: 35,
  },

  rig: {
    input: [1, 17, 7, 8, 10, 11, 12],
    output: [2, 18, 9, 13, 14, 15, 16],
    cross: [3, 0, 4, 5, 6],
    inputPins: [5, 6],
    density: 7.85,        // g/cm³, steel — used for the measured mass
  },

  look: {
    metal: '#b4bcc6',
    metalness: 0.9,
    roughness: 0.28,
    line: '#5fd4ff',      // blueprint line colour
    yaw: -24,             // turn of the assembly away from straight-on, degrees
    elevation: 16,
    turn: 30,             // extra turn over the whole scroll
  },

  brand: 'Keyzitti',
  cta: { label: 'More projects on Behance', href: 'https://www.behance.net/e2b188e9' },

  hero: {
    kicker: 'Universal joint · Fusion 360',
    title: 'Two forks,\none crossing axis.',
    text: 'It turns a corner and keeps on turning. Scroll to take it apart.',
  },

  explode: {
    kicker: 'Exploded view',
    title: '19 bodies, 6 part types.',
  },

  steps: [
    {
      title: 'Fork',
      components: [1, 2],
      role: 'fork',
      body: 'Two identical forks carry the torque. Each ends in a U-shaped yoke with cross-drilled eyes, so the second axis can pivot freely. The forks face each other at 90°.',
      color: '#c9d1da',
      rotate: [15, -30, 0],
    },
    {
      title: 'Centre block',
      components: [3],
      role: 'block',
      body: 'A small block with two perpendicular cross holes sits in the middle of the joint. It links the two forks and lets them tilt relative to each other.',
      color: '#3f8fd6',
      rotate: [20, 50, 0],
    },
    {
      title: 'Pins',
      components: [0, 4, 5, 6],
      show: 5,
      role: 'pin',
      body: 'Pins pass through the fork eyes into the centre block. Two of them form each pivot axis, and they hold the joint together while it moves.',
      color: '#d8dde3',
      rotate: [10, 40, 0],
    },
    {
      title: 'Bolts',
      components: [8, 10, 11, 12, 13, 14, 15, 16],
      show: 8,
      role: 'bolt',
      body: 'Four bolts on each side lock the shaft to its fork. They keep the assembly rigid along its axis while the joint moves.',
      color: '#c9a45c',
      rotate: [10, 60, 0],
    },
    {
      title: 'Bushings',
      components: [7, 9],
      show: 7,
      role: 'collar',
      body: 'Bushings separate the moving surfaces, so the parts turn smoothly without wearing each other. They are the easiest elements to replace.',
      color: '#8fa3b8',
      rotate: [20, 30, 0],
    },
    {
      title: 'Shaft',
      components: [17, 18],
      show: 17,
      role: 'shaft',
      body: 'The shafts connect the joint to the rest of the mechanism. A stepped end locates each shaft in the fork and controls the overall length.',
      color: '#aeb6bf',
      rotate: [12, 30, 0],
    },
  ],

  play: {
    kicker: 'Try it',
    title: 'Bend it.',
    text: 'A single cardan joint does not pass rotation on evenly: the bent output speeds up and slows down twice per turn. Drag the slider and watch the output speed.',
  },

  outro: {
    title: 'Six part types. One joint.',
    text: 'Modeled in Autodesk Fusion 360 from a practice exercise, then assembled, rendered and documented with a technical drawing.',
  },
};

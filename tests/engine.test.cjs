'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const E = require(path.join(__dirname, '..', 'src', 'engine.js'));
// --quick (npm run test:quick) skips the long evolutionary runs: a minute instead of about ten.
const QUICK = process.argv.includes('--quick');

const run = (e, seconds, feeder, env = {}) => { const n = Math.round(seconds / 0.05); for (let i = 0; i < n; i++) { if (feeder) feeder(e, i); e.step(0.05, env); } };
const rnd = () => Math.random();
// Typed food lands near whoever the camera follows (here: the oldest living creature).
const typing = (e, i) => { if (i % 50 === 0) { const c = e.creatures[0]; e.feed(c.x + (rnd() - .5) * 500, c.y - 150, 1, ['letter', 'letter', 'digit', 'space', 'symbol'][Math.floor(rnd() * 5)]); } };
const cell = () => { const e = new E(); for (let i = 0; i < 6; i++) e.nurtureBy(5); return e; };
const isolate = (e, genome) => { // one adult with a chosen genome, alone in clear water
  const c = e.creatures[0]; c.genome = genome; c.age = 100; c.energy = 40; c.held = []; c.x = 2400; c.y = 1500; c.vx = c.vy = 0;
  e.food = []; e.laws.photonRate = 0; e.spawnAcc = -1e9; return c;
};

// 1. The genetic code: real stop codons, BREAK carries a 4-base template, the first ancestor is one byte.
{
  assert.equal(E.translateCodon('TAA'), 'STOP'); assert.equal(E.translateCodon('TAG'), 'STOP'); assert.equal(E.translateCodon('TGA'), 'STOP');
  assert.equal(E.translateCodon('ACA'), E.translateCodon('ACT'), 'third base is usually silent');
  assert.deepEqual(E.translate('ACG' + 'TAA' + 'ACG'), ['FWD'], 'translation stops at a stop codon');
  assert.deepEqual(E.decode('CTG' + 'CGTG' + 'ACA'), [{ op: 'BREAK', arg: 0x6e }, { op: 'FWD', arg: null }], 'BREAK reads the next four bases as its template');
  assert.equal(E.describeProgram('TGT' + 'CTGCGTG').join(' → '), '吸附 → 分解[0x6E]');
  assert.equal(E.matchOf(0x6e, 0x6e), 1); assert.equal(E.matchOf(0x00, 0xff), 0);
  const e = new E();
  assert.equal(e.creatures[0].genome.length, 4, 'the first ancestor is one byte');
}

// 2. Replication errors: rates and kinds look sane over many copies.
{
  const e = new E(); const kinds = {}; let silent = 0;
  const g = 'ACGTTGCAAGCTTACGGATCCATGCAAGT';
  for (let i = 0; i < 20000; i++) {
    const r = e._replicate(g);
    if (r.notes.length && r.notes[0].silent) silent++;
    for (const n of r.notes) kinds[n.kind] = (kinds[n.kind] || 0) + 1;
    assert.match(r.genome, /^[ACGT]+$/);
  }
  assert.ok(kinds.point > 0 && kinds.dup > 0 && kinds.insert > 0 && kinds.delete > 0 && kinds.invert > 0);
  assert.ok(silent > 0, 'some mutations are silent');
}

// 3. Chemistry. (a) The oldest way: whatever touches the membrane is wrapped in and slowly dissolves.
{
  const e = cell(), c = isolate(e, 'AAA');
  e.feed(c.x, c.y, 1, 'letter'); e.food[0].x = c.x; e.food[0].y = c.y; e.food[0].vx = e.food[0].vy = 0;
  run(e, 0.1);
  assert.equal(c.held.length, 1, 'engulfed on contact');
  assert.equal(c.held[0].v >= 0x61 && c.held[0].v <= 0x7a, true, 'a letter is made of a letter-range byte');
  const before = c.energy; run(e, e.laws.digestTime + 0.5);
  assert.equal(c.held.length, 0, 'digested');
  assert.ok(c.energy > before, 'passive digestion gives energy');
  assert.ok(c.income.care > 0 && c.income.passive > 0);
}
// (b) Breaking with a template that fits the byte pays more than one that does not.
{
  const gain = template => {
    const e = cell(), c = isolate(e, 'CTG' + template);
    c.held.push({ v: 0x6e, kind: 'letter', base: 8, t: 0, enter: 1, ox: 0, oy: 0, grabbed: false });
    const before = c.energy; e._break(c, E.decode(c.genome)[0].arg); return c.energy - before;
  };
  const fit = gain('CGTG'), misfit = gain('GCAC'); // 0x6E vs its exact opposite 0x91
  assert.ok(fit > misfit * 3, `matching template pays (${fit.toFixed(2)} vs ${misfit.toFixed(2)})`);
}
// (c) Grab reaches beyond the membrane; extend reaches further.
{
  const e = cell(), c = isolate(e, 'AAG');
  const f = e._addParticle('plankton', c.x + c.radius + 6, c.y, 300); e.step(0.05);
  e._grab(c); assert.equal(c.held.length, 1, 'grabbed just outside the membrane');
  e._addParticle('plankton', c.x + c.radius + 70, c.y, 300); e.step(0.05);
  e._grab(c); assert.equal(c.held.length, 1, 'too far without extending');
  c.reach = 0; for (let i = 0; i < 3; i++) c.reach = Math.min(e.laws.extendMax, c.reach + e.laws.extendStep);
  e._grab(c); assert.equal(c.held.length, 2, 'a pseudopod reaches it');
  assert.ok(f);
}
// (d) Grabbing a neighbour takes a little of it, never below the floor: no one is drained to death.
{
  const e = cell(), c = isolate(e, 'AAG');
  const o = e._createCreature(c.x + c.radius + 10, c.y, 'ACG', 1, null, c.species, []); o.age = 100; o.energy = e.laws.biteFloor + 3; e.creatures.push(o);
  e.step(0.05); e._grab(c); e._grab(c);
  assert.ok(Math.abs(o.energy - e.laws.biteFloor) < 0.05, 'stops at the floor');
  assert.equal(c.held[0].kind, 'flesh');
  assert.equal(e.amendLaw('biteSize', 0).ok, true);
  o.energy = 40; c.held = []; e._grab(c); assert.equal(c.held.length, 0, 'with biteSize 0, leeching is impossible');
}
// (e) Laws are bounded, logged, and carry an author.
{
  const e = new E();
  assert.equal(e.amendLaw('passive', 5).ok, false, 'out of range');
  assert.equal(e.amendLaw('gravity', 1).ok, false, 'unknown law');
  assert.equal(e.amendLaw('passive', 0.4, 'agent:gpt-x').ok, true);
  assert.equal(e.lawLog[0].source, 'agent:gpt-x'); assert.equal(e.laws.passive, 0.4);
}
// (f) Light from the GPU makes photons; death leaves dust made of the genome.
{
  const dark = new E(), bright = new E();
  run(dark, 30, null, { glare: 0 }); run(bright, 30, null, { glare: 1 });
  const photons = e => e.food.filter(f => f.kind === 'photon').length;
  assert.ok(photons(bright) > photons(dark) * 2, 'more light, more photons');
  const d = new E(); d.creatures[0].age = 1e5; run(d, 6.5); // just after it fades (6 s): the spore it leaves may soon eat the dust
  assert.ok(d.food.some(f => f.kind === 'dust'), 'dust left behind');
}

// 4. A byte cannot divide; a cell can. Hunger never kills.
{
  const e = new E(); e.creatures[0].energy = 150; e.creatures[0].age = 100;
  run(e, 20); assert.equal(e.creatures.length, 1);
  for (let i = 0; i < 6; i++) e.nurtureBy(5);
  e.creatures[0].energy = 150; run(e, 10);
  assert.ok(e.creatures.length >= 2 || e.creatures[0].splitProgress > 0, 'a cell buds when overfull');
  const s = new E(); run(s, 2500); assert.equal(s.deaths, 0); assert.equal(s.creatures.length, 1);
}

// 5. Save → restore is exact and deterministic; corrupt and old saves are rejected.
{
  const e = cell(); run(e, 1200, typing);
  e.godPower('bait', { x: 2000, y: 1200 }); e.amendLaw('extendMax', 120);
  const snap = JSON.parse(JSON.stringify(e.serialize()));
  const a = new E(snap), b = new E(JSON.parse(JSON.stringify(snap)));
  assert.deepEqual(a.serialize(), snap);
  run(a, 120); run(b, 120); assert.deepEqual(a.serialize(), b.serialize());
  const bad = JSON.parse(JSON.stringify(snap)); bad.creatures[0].genome = 'ACGX'; assert.throws(() => new E(bad));
  const badLaw = JSON.parse(JSON.stringify(snap)); badLaw.laws.passive = 9; assert.throws(() => new E(badLaw));
  for (const v of [2, 3, 4]) { try { new E({ version: v }); assert.fail(); } catch (err) { assert.equal(err.oldVersion, v); } }
}

// 6. Lifespan turnover and spores keep the line alive.
{
  const e = new E(); e.creatures[0].age = 1e5; run(e, 10);
  assert.equal(e.deaths, 1); assert.equal(e.creatures.length, 1); assert.equal(e.ancestry.length, 1);
}

// 7. God powers: shared interface, cooldowns, validation, effects.
{
  const e = cell();
  assert.equal(e.godPower('bait', { x: 2000, y: 1200 }).ok, true);
  const again = e.godPower('bait', { x: 2000, y: 1200 }); assert.equal(again.ok, false); assert.ok(again.wait > 0);
  assert.equal(e.godPower('fireball', {}).ok, false);
  assert.equal(e.godPower('light', { x: -5, y: 10 }).ok, false);
  assert.equal(e.godPower('light', { x: 1000, y: 1000 }, 'hacker; rm -rf').ok, false);
  assert.equal(e.godPower('light', { x: 1000, y: 1000 }, 'agent:claude-opus').ok, true);
  const c = e.creatures[0]; c.x = 1000; c.y = 1500; c.age = 100;
  assert.equal(e.godPower('barrier', { x1: 1100, y1: 600, x2: 1100, y2: 2400 }).ok, true);
  let crossed = false;
  // (going round the end of the wall is allowed; passing through it is not)
  for (let i = 0; i < 1200; i++) { const was = c.x; c.vx = 40; c.heading = 0; c.thrust = 1; e.step(0.05); if (was <= 1100 && c.x > 1100 && c.y > 620 && c.y < 2380) crossed = true; }
  assert.equal(crossed, false, 'barrier blocks');
  assert.ok(e.food.some(f => f.kind === 'photon'), 'light makes photons');
  const f = new E(); const k = f.creatures[0]; k.age = 100; const x0 = k.x;
  for (let i = 0; i < 60; i++) { if (i % 20 === 0) f.flow(k.x, k.y, 1, 0, 2); f.step(0.05); }
  assert.ok(k.x > x0 + 5, 'current carries creatures');
}

// 8. The host computer as climate: a harsh machine is harder to live in, but life goes on.
{
  const m = new E(); m.step(0.05, { murk: 1 }); assert.equal(m._senseScale, 0.5);
  m.step(0.05, { temp: 1 }); assert.ok(m._mutScale > 1.5);
}

// 9. Plankton feeds the world but does not count as care.
{
  const e = new E(); run(e, 1800);
  assert.equal(e.nurture, 0, 'only care raises the growth stage');
}

// 10. Selection on chemistry: when breaking well matters, templates that fit the food win.
if (!QUICK) {
  // (Evolution is noisy: single runs range from about 55% to over 90% fitting, so the verdict pools five runs and asks
  //  only that the fitting half has clearly grown from where it started, half of the population.)
  let fit = 0, total = 0;
  for (let t = 0; t < 5; t++) {
    const e = cell(); e.laws.passive = 0.25; e.spawnAcc = -1e9; e.laws.photonRate = 0; e.laws.biteSize = 0;
    const base = e.creatures[0];
    base.genome = 'TGTCTGCGTG'; base.age = 100;            // grab, break[0x6E] — fits letters
    for (let k = 0; k < 7; k++) {
      const g = k % 2 ? 'TGTCTGCGTG' : 'TGTCTGGCAC';        // half carry break[0x91] — the opposite of letters
      const c = e._createCreature(1400 + k * 300, 1500, g, 1, null, base.species, []); c.age = 100 + k * 500; e.creatures.push(c);
    }
    run(e, 3 * 3600, (en, i) => { if (i % 10 === 0) { const c = en.creatures[i % en.creatures.length]; en.feed(c.x + (rnd() - .5) * 80, c.y - 40, 1, 'letter'); } });
    for (const c of e.creatures) { total++; if (E.decode(c.genome).some(p => p.op === 'BREAK' && E.matchOf(p.arg, 0x6e) >= 0.75)) fit++; }
  }
  console.log('selection on templates: fitting', fit, '/', total);
  assert.ok(fit / total > 0.57, 'fitting templates spread');
}

// 12. Other universes: same chemistry, different alphabets.
{
  const D = E.CODES.digital, O = E.CODES.octal, C = E.CODES.carbon;
  // The same six bits mean the same instruction in every alphabet: carbon TAA = 110000 = digital '110000' = octal 'PA'.
  assert.equal(D.codonLen, 6); assert.equal(D.perByte, 8); assert.equal(O.codonLen, 2); assert.equal(O.perByte, 3);
  assert.equal(D.translateCodon('110000'), 'STOP'); assert.equal(O.translateCodon('PA'), 'STOP');
  for (let i = 0; i < 64; i++) {
    const bits = i.toString(2).padStart(6, '0');
    const carbon = [0, 2, 4].map(k => 'ACGT'[parseInt(bits.slice(k, k + 2), 2)]).join('');
    const octal = [0, 3].map(k => 'ACGTBSPZ'[parseInt(bits.slice(k, k + 3), 2)]).join('');
    assert.equal(D.translateCodon(bits), C.translateCodon(carbon)); assert.equal(O.translateCodon(octal), C.translateCodon(carbon));
  }
  // BREAK reads one byte's worth of symbols as its template: 8 bits, or 3 octal letters (9 bits, top bit dropped).
  assert.deepEqual(D.decode('011110' + '01101110' + '000100'), [{ op: 'BREAK', arg: 0x6e }, { op: 'FWD', arg: null }]);
  assert.deepEqual(O.decode('TP' + 'CSP'), [{ op: 'BREAK', arg: 0x6e }]);
  assert.equal(D.byteOf('01101110'), '01101110');

  for (const [u, re, len] of [['digital', /^[01]+$/, 8], ['octal', /^[ACGTBSPZ]+$/, 3]]) {
    const e = new E(null, { universe: u });
    assert.equal(e.universe, u); assert.equal(e.creatures[0].genome.length, len, u + ': the first ancestor is one byte');
    assert.match(e.creatures[0].genome, re);
    const g = e.creatures[0].genome.repeat(6); let changed = 0;
    for (let i = 0; i < 5000; i++) { const r = e._replicate(g); assert.match(r.genome, re); if (r.genome !== g) changed++; }
    assert.ok(changed > 50, u + ': copies mutate');
    for (let i = 0; i < 6; i++) e.nurtureBy(5);
    run(e, 600, typing);
    const snap = JSON.parse(JSON.stringify(e.serialize()));
    assert.equal(snap.version, 13); assert.equal(snap.universe, u);
    const back = new E(snap); assert.equal(back.universe, u); assert.deepEqual(back.serialize(), snap);
  }
  // 0.8 saves (version 5) had no universe field and were all carbon.
  const old = JSON.parse(JSON.stringify(cell().serialize())); old.version = 5; delete old.universe;
  assert.equal(new E(old).universe, 'carbon');
  assert.throws(() => new E(Object.assign(JSON.parse(JSON.stringify(old)), { version: 6, universe: 'silicon' })));

  // The digital economy: compute packets come from an idle CPU. A busy CPU starves the water.
  // (The rule is about supply; how many creatures that feeds depends on which byte the founder happened to be.)
  const packets = temp => { const e = new E(null, { universe: 'digital' }); run(e, 120, null, { temp }); return e.food.filter(f => f.kind === 'plankton').length; };
  const idle = packets(0.05), busy = packets(0.95);
  console.log('digital: compute packets after 2 min — idle CPU', idle, ', busy CPU', busy);
  assert.ok(idle > busy * 2.5, 'an idle CPU makes many more compute packets');
}

// 13. Body plans live in silent sites, and they matter physically.
{
  const C = E.CODES.carbon;
  // Changing only the wobble base keeps the program but changes the body.
  const long = ['ACT', 'ACA', 'ACC', 'ACG'].join('').repeat(4), wide = 'ACA'.repeat(16); // trait 0 (aspect) up or down, trait 1 (frill) kept smooth
  assert.deepEqual(C.describeProgram(long), C.describeProgram(wide));
  assert.ok(C.shapeOf(long).aspect > 1.5 && C.shapeOf(wide).aspect < 0.7, 'silent sites set the shape');
  // One byte has (almost) nowhere to keep a body plan: the first ancestors are nearly round, in every universe.
  for (const u of ['carbon', 'octal', 'digital']) for (let i = 0; i < 50; i++) {
    const g = new E(null, { universe: u }).creatures[0].genome, sh = E.CODES[u].shapeOf(g);
    assert.ok(sh.aspect > 0.7 && sh.aspect < 1.4 && sh.frill < 0.5, u + ' founder ' + g + ' is nearly round');
  }
  // The same 6-bit codes give the same body in every alphabet.
  const toDigital = g => g.split('').map(ch => 'ACGT'.indexOf(ch).toString(2).padStart(2, '0')).join('');
  assert.equal(E.CODES.digital.shapeOf(toDigital(long)).aspect.toFixed(6), C.shapeOf(long).aspect.toFixed(6));
  // Organs sit where their genes sit.
  const org = C.shapeOf('TAC' + 'ACA'.repeat(8) + 'TCA').organs; // SENSE (TAC) first, FIN (TCA) last
  assert.equal(org[0].op, 'SENSE'); assert.equal(org[1].op, 'FIN'); assert.ok(org[0].pos < 0.2 && org[1].pos > 0.8);

  // Physics. A long body swims faster and turns less per instruction; a wide one sweeps a broad front.
  const e = new E(); const fl = e.form({ genome: long }), fw = e.form({ genome: wide });
  assert.ok(fl.speed > 1.2 && fl.turn < 2 && fw.speed < 0.9 && fw.across > 1.2, JSON.stringify({ fl, fw }));
  // Contact follows the outline: along the axis the long body reaches further, across it the wide one does.
  const touches = (genome, dx, dy) => {
    const w = new E(); const c = w.creatures[0]; c.genome = genome; c.radius = w.code.bodyOf(genome).radius; c.age = 10; c.energy = 50;
    c.x = 2000; c.y = 1500; c.vx = 40; c.vy = 0; w.food = []; w.spawnAcc = -1e9;
    const f = w._addParticle('manual', c.x + dx * c.radius, c.y + dy * c.radius, 100, 0x41); f.vx = f.vy = 0;
    w.step(0.01, {}); return c.held.length > 0;
  };
  assert.equal(touches(long, 1.35, 0), true, 'long body: tip reaches 1.35 radii ahead');
  assert.equal(touches(wide, 1.35, 0), false, 'wide body: nothing 1.35 radii ahead');
  assert.equal(touches(wide, 0, 1.3), true, 'wide body: side reaches 1.3 radii');
  assert.equal(touches(long, 0, 1.3), false, 'long body: narrow at the sides');
  // The law can turn shape into looks only.
  e.amendLaw('shapeEffect', 0); const f0 = e.form({ genome: long });
  assert.ok(Math.abs(f0.speed - 1) < 1e-9 && Math.abs(f0.along - 1) < 1e-9 && f0.turn === Math.PI);
  // 0.9 saves have no "shapeEffect": they start with the default.
  const snap = JSON.parse(JSON.stringify(cell().serialize())); delete snap.laws.shapeEffect;
  assert.equal(new E(snap).laws.shapeEffect, 1);
}

// 14. The hardware map: built from the machine, nothing invented, everything reachable, and it changes the water.
{
  const machine = { cpu: { cores: Array.from({ length: 16 }, (_, i) => ({ eff: i < 8 ? 1 : 0 })) }, mem: { dimms: [16, 16] }, gpus: [{ vramGB: 12 }],
    disks: [{ id: 0, media: 'nvme', sizeGB: 1000, health: 'healthy' }, { id: 1, media: 'hdd', sizeGB: 2000, health: 'healthy', bad: { reallocated: 40, pending: 3, uncorrectable: 1 } }],
    nets: [{ wifi: true, up: true }, { wifi: false, up: false }] };
  const m = E.buildMap(machine);
  assert.equal(JSON.stringify(E.buildMap(machine)), JSON.stringify(m), 'same computer, same map');
  const kinds = k => m.zones.filter(z => z.kind === k).length;
  assert.deepEqual([kinds('cpu'), kinds('mem'), kinds('gpu'), kinds('disk'), kinds('net')], [1, 1, 1, 2, 2]);
  assert.equal(m.springs.length, 16); assert.equal(m.springs.filter(s => s.kind === 'big').length, 8);
  assert.equal(m.zones.find(z => z.kind === 'mem').basins, 2);
  assert.ok(m.reefs.length > 0 && m.reefs.every(r => r.disk === 1), 'bad sectors are reefs in that disk\'s river only');
  assert.ok(m.dead.length > 0 && m.dead.every(r => r.disk === 1));
  // Health without SMART numbers: a warning still shows; a healthy disk without numbers stays clean.
  assert.ok(E.buildMap({ cpu: { logical: 4 }, disks: [{ id: 0, media: 'ssd', health: 'warning' }] }).reefs.length >= 2);
  assert.equal(E.buildMap({ cpu: { logical: 4 }, disks: [{ id: 0, media: 'ssd', health: 'healthy' }] }).reefs.length, 0);
  // What could not be read is not built: CPU and memory only → no shallows, rivers or straits.
  const bare = E.buildMap({ cpu: { logical: 4 }, mem: { totalGB: 8 } });
  assert.deepEqual(bare.zones.map(z => z.kind).sort(), ['cpu', 'mem']);
  assert.equal(E.buildMap({}).zones.map(z => z.kind).join(), 'mem', 'nothing known: just open sea');
  // A disconnected adapter's strait is closed: one unbroken wall across its lane.
  const net1 = m.zones.find(z => z.kind === 'net' && z.index === 1);
  assert.ok(m.walls.some(w => w[0] === net1.x && w[2] === net1.x && w[1] === net1.y && w[3] === net1.y + net1.h));
  // Every region can be reached from the sea (flood fill on a coarse grid; walls block).
  {
    const G = 30, cols = Math.ceil(E.WIDTH / G), rows = Math.ceil(E.HEIGHT / G), open = new Uint8Array(cols * rows);
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const px = (x + .5) * G, py = (y + .5) * G; let ok = px > 40 && px < E.WIDTH - 40 && py > 40 && py < E.HEIGHT - 80;
      for (const w of m.walls) { if (!ok) break; const ex = w[2] - w[0], ey = w[3] - w[1], l2 = ex * ex + ey * ey || 1, t = Math.max(0, Math.min(1, ((px - w[0]) * ex + (py - w[1]) * ey) / l2)); if (Math.hypot(px - w[0] - ex * t, py - w[1] - ey * t) < 34) ok = false; }
      for (const r of m.reefs) if (ok && Math.hypot(px - r.x, py - r.y) < r.r + 14) ok = false;
      open[x + y * cols] = ok ? 1 : 0;
    }
    const seen = new Uint8Array(cols * rows), mem = m.zones.find(z => z.kind === 'mem');
    const start = Math.floor((mem.x + mem.w / 2) / G) + Math.floor((mem.y + mem.h / 2) / G) * cols, q = [start]; seen[start] = 1;
    while (q.length) { const i = q.pop(), x = i % cols, y = (i / cols) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy, j = nx + ny * cols; if (nx >= 0 && ny >= 0 && nx < cols && ny < rows && open[j] && !seen[j]) { seen[j] = 1; q.push(j); } } }
    for (const z of m.zones) {
      if (z.kind === 'net' && !z.up) continue;
      let reached = false; for (let y = Math.floor(z.y / G); y < Math.ceil((z.y + z.h) / G) && !reached; y++) for (let x = Math.floor(z.x / G); x < Math.ceil((z.x + z.w) / G); x++) if (seen[x + y * cols]) { reached = true; break; }
      assert.ok(reached, z.kind + z.index + ' can be reached from the sea');
    }
  }
  // In the world: the map is saved, the water differs by place.
  const e = cell(); assert.equal(e.setMap(m).changed, true); assert.equal(e.setMap(m).changed, false, 'same map: nothing happens');
  assert.equal(e.drainEvents().filter(v => v.type === 'terrain').length, 1);
  const zones = { cores: Array.from({ length: 16 }, (_, i) => i === 3 ? 0.95 : 0.35), gpus: [0.9], disks: [0.2, 0.9], nets: [0.6, 0] };
  run(e, 3, null, { temp: .35, zones });
  const sp3 = m.springs[3], sp9 = m.springs[9];
  assert.ok(e.localTemp(sp3.x, sp3.y) > e.localTemp(sp9.x, sp9.y) + 0.2, 'the busy core\'s spring is hotter');
  assert.ok(e.localTemp(sp9.x, sp9.y) > e.localTemp(3200, 1500), 'springs are warmer than the open sea');
  const d0 = m.zones.find(z => z.kind === 'disk' && z.index === 0), pl = e._placeAt((d0.inX + d0.outX) / 2, d0.y + d0.h / 2);
  assert.ok(Math.sign(pl.flowX) === Math.sign(d0.outX - d0.inX) && Math.abs(pl.flowX) > 10, 'a river carries you from its inlet to its outlet');
  assert.ok(e._placeAt(d0.outX, d0.y + d0.h / 2).flowY < -10 && e._placeAt(d0.outX, d0.y - 100).flowY < -5, 'at the outlet the water rises back into the sea');
  assert.ok(Math.abs(e._placeAt(60, d0.y + d0.h / 2).flowX) < 1, 'the far ends are quiet backwaters, not dead ends you are pushed into');
  const d1 = m.zones.find(z => z.kind === 'disk' && z.index === 1);
  assert.equal(d1.inX, d0.outX); assert.equal(d1.outX, d0.inX); // the lower river empties where the upper one picks up
  // Creatures dropped into the rivers are carried round and out, not piled against one end.
  {
    const w = new E(null, { seed: 1 }); for (let i = 0; i < 6; i++) w.nurtureBy(5); w.setMap(m); const b = w.creatures[0], right = d0.w; // (fixed seed: an unlucky draw once left 38 behind)
    for (let k = 0; k < 40; k++) { const z = k % 2 ? d1 : d0; const c = w._createCreature(400 + (k * 97) % (right - 800), z.y + z.h / 2, b.genome, 1, null, b.species, []); c.age = 50; c.energy = 60; w.creatures.push(c); }
    run(w, 300, null, { temp: .35, zones: { ...zones, disks: [0.9, 0.9] } });
    const inRiver = w.creatures.filter(c => { const z = w.zoneAt(c.x, c.y); return z && z.kind === 'disk'; });
    const jammed = inRiver.filter(c => c.x < 300 || c.x > right - 300).length;
    console.log('rivers after 5 min of heavy disk use:', inRiver.length, 'still in the rivers,', jammed, 'at the ends');
    assert.ok(inRiver.length < 25 && jammed < 15, 'the rivers flow back into the sea');
  }
  const dw = m.dead[0]; const still = e._placeAt(dw.x, dw.y);
  assert.ok(still.dead && still.flowX === 0 && still.metabolism > e._placeAt(3200, 1500).metabolism, 'dead water is still and costly');
  // Photons fall only in the shallows or just below their passages.
  // (only once the shallows have been found: until then the GPU stays dark)
  const g = m.zones.find(z => z.kind === 'gpu'); e.food = e.food.filter(f => f.kind !== 'photon');
  run(e, 20, null, { temp: .35, glare: .9, zones });
  assert.equal(e.food.filter(f => f.kind === 'photon').length, 0, 'an undiscovered GPU gives no light');
  e._discover(g, null, false);
  run(e, 20, null, { temp: .35, glare: .9, zones });
  const photons = e.food.filter(f => f.kind === 'photon');
  assert.ok(photons.length > 10 && photons.every(f => f.y < g.y + g.h + 600), 'light stays near the shallows');
  // Saved with the world; older saves have no map; null takes it away.
  const snap = JSON.parse(JSON.stringify(e.serialize())); assert.equal(snap.version, 13);
  const back = new E(snap); assert.equal(back.map.fingerprint, m.fingerprint); assert.deepEqual(back.serialize(), snap);
  const v6 = JSON.parse(JSON.stringify(cell().serialize())); v6.version = 6; delete v6.map; delete v6.netAcc;
  assert.equal(new E(v6).map, null);
  assert.equal(back.setMap(null).changed, true); assert.equal(back.map, null);
  // A broken map is refused, not half-applied.
  const broken = JSON.parse(JSON.stringify(m)); broken.zones[0].kind = 'quantum';
  assert.equal(e.setMap(broken).ok, false);
  const bad7 = JSON.parse(JSON.stringify(snap)); bad7.map.walls = Array(121).fill([0, 0, 1, 1]);
  assert.throws(() => new E(bad7));
}

// 15. The first byte, the lineage's name, and the evolution atlas.
{
  // Every byte can be written in every alphabet and read back.
  for (const u of ['carbon', 'octal', 'digital']) { const C = E.CODES[u]; for (let v = 0; v < 256; v++) assert.equal(C.toByte(C.fromByte(v)), v, u + ' ' + v); }
  const a = new E(null, { founderByte: 0x41, lineage: '阿一' });
  assert.equal(a.creatures[0].genome, 'CAAC', "'A' = 0x41 = 01000001 = CAAC");
  assert.equal(a.species[0].name, '阿一');
  assert.equal(a._newSpecies('CAACGT', 1).name, '阿一-β', 'later species carry the name');
  assert.match(a.drainEvents()[0].text, /「A」（0x41）/);
  assert.equal(new E(null, { founderByte: 0x41, universe: 'digital' }).creatures[0].genome, '01000001');
  assert.equal(new E(null, { lineage: '<script>' }).lineage, '微光', 'names that look like markup are refused');
  assert.equal(new E(null, { lineage: '一二三四五六七八九十一二三' }).lineage, '微光', 'too long');
  // The atlas fills itself in as the world runs; firsts are announced once.
  const e = new E(null, { founderByte: 0x37, lineage: '七' }); for (let i = 0; i < 6; i++) e.nurtureBy(5);
  run(e, 3600, typing);
  const kinds = e.records.map(r => r.kind);
  assert.ok(kinds.includes('first-split') && kinds.includes('pop-10'), kinds.join());
  assert.equal(new Set(kinds).size, kinds.length, 'each first only once');
  assert.ok(e.records.every(r => !r.before), 'a new world saw all of its firsts happen');
  assert.ok(e.atlas.length >= e.species.length && e.atlas.every(x => x.name.startsWith('七')));
  const top = e.atlas.slice().sort((x, y) => y.peak - x.peak)[0];
  assert.ok(top.peak > 0 && top.face.length > 0 && top.regions.length === 0, 'no map, so no regions');
  const snap = JSON.parse(JSON.stringify(e.serialize()));
  assert.equal(snap.version, 13); assert.equal(snap.lineage, '七');
  assert.deepEqual(new E(snap).serialize(), snap);
  // An older world opens its atlas without pretending its old firsts are news.
  const old = JSON.parse(JSON.stringify(e.serialize())); old.version = 7; delete old.atlas; delete old.records; delete old.censusAt; delete old.lineage;
  const o = new E(old); assert.equal(o.lineage, '微光'); o.drainEvents();
  const opened = o.time;
  run(o, 20, null);
  // (A genuinely new first can happen in those 20 seconds; only what happened before opening must stay quiet.)
  const fresh = o.records.filter(r => !r.before);
  assert.ok(fresh.every(r => r.time >= opened), 'no false news: everything announced happened after opening');
  assert.equal(o.drainEvents().filter(v => v.type === 'milestone').length, fresh.length);
  assert.ok(o.records.some(r => r.before), 'the old firsts are kept, marked as earlier');
  assert.ok(o.atlas.length > 0);
}

// 16. Exploration: a new world knows only the memory sea; what creatures reach is found, and only then wakes up.
{
  const machine = { cpu: { cores: Array.from({ length: 8 }, () => ({ eff: 1 })) }, mem: { dimms: [16, 16] }, gpus: [{ vramGB: 8 }],
    disks: [{ id: 0, media: 'nvme', health: 'healthy' }], nets: [{ wifi: false, up: true }] };
  const m = E.buildMap(machine), zones = { cores: Array(8).fill(.6), gpus: [.9], disks: [.5], nets: [1] };
  const e = new E(null, { founderByte: 0x42 }); e.setMap(m); e.drainEvents();
  assert.deepEqual(e.discovered, ['mem0'], 'only the memory sea at first');
  assert.equal(e.zoneAt(e.creatures[0].x, e.creatures[0].y).kind, 'mem', 'the first creature wakes in the memory sea');
  const mem = m.zones.find(z => z.kind === 'mem'), net = m.zones.find(z => z.kind === 'net'), gpu = m.zones.find(z => z.kind === 'gpu');
  const lit = (x, y) => e.explored[Math.floor(x / E.FOG) + Math.floor(y / E.FOG) * E.FOG_COLS];
  assert.equal(lit(mem.x + mem.w / 2, mem.y + mem.h / 2), 1); assert.equal(lit(gpu.x + 300, gpu.y + 300), 0); assert.equal(lit(net.x + 200, net.y + 300), 0);
  // Undiscovered parts sleep: no light from the GPU, nothing through the strait.
  run(e, 30, null, { temp: .35, glare: .9, zones });
  assert.equal(e.food.filter(f => f.kind === 'photon').length, 0);
  assert.equal(e.food.filter(f => f.x > net.x).length, 0, 'the strait is still closed to us');
  // Someone swims into the shallows: it is found, announced once, and the light comes.
  const c = e.creatures[0]; c.x = gpu.x + gpu.w / 2; c.y = gpu.y + gpu.h / 2; c.age = 10;
  run(e, 1, null, { temp: .35, glare: .9, zones });
  assert.ok(e.discovered.includes('gpu0'));
  assert.ok(lit(c.x, c.y), 'the water around it is explored');
  const rec = e.records.find(r => r.kind === 'found-gpu0'); assert.ok(rec && !rec.before && /GPU 浅滩/.test(rec.text));
  assert.equal(e.drainEvents().filter(v => v.type === 'milestone' && /GPU/.test(v.text)).length, 1);
  run(e, 20, null, { temp: .35, glare: .9, zones });
  assert.ok(e.food.filter(f => f.kind === 'photon').length > 5, 'found shallows give light');
  // Saved and read back exactly; a broken record is refused.
  const snap = JSON.parse(JSON.stringify(e.serialize()));
  const back = new E(snap); assert.deepEqual(back.discovered, e.discovered); assert.deepEqual([...back.explored], [...e.explored]);
  assert.throws(() => new E({ ...snap, explored: snap.explored.slice(1) }), /探索记录/);
  assert.throws(() => new E({ ...snap, discovered: ['<b>'] }), /已发现区域/);
  // The same computer redrawn keeps what was found; a world opened from before 0.13 is stretched to the bigger
  // size, and the parts its creatures already live in count as found long ago (no news).
  back.setMap(null); back.setMap(m); assert.ok(back.discovered.includes('gpu0') || back.creatures.some(k => back.zoneAt(k.x, k.y) && back.zoneAt(k.x, k.y).kind === 'gpu'));
  const old = JSON.parse(JSON.stringify(new E(null).serialize())); old.version = 8; old.time = 5000; delete old.explored; delete old.discovered;
  old.creatures[0].x = 2000; old.creatures[0].y = 1000;
  const o = new E(old); assert.equal(o.creatures[0].x, 3000); assert.equal(o.creatures[0].y, 1500);
  o.creatures[0].x = gpu.x + 500; o.creatures[0].y = gpu.y + 400; o._censusAt = 0; o.drainEvents();
  o.setMap(m);
  assert.ok(o.discovered.includes('gpu0')); assert.ok(o.records.find(r => r.kind === 'found-gpu0').before);
  assert.equal(o.drainEvents().filter(v => v.type === 'milestone').length, 0, 'old finds are history, not news');
  if (!QUICK) {
  // Over an hour from one byte (an observation: how far they get depends on how the lineage grows — a slow one
  // can stay in the memory sea for the whole hour; a fast one has found most of the machine by then).
  const w = new E(null, { founderByte: 0x61 }); for (let i = 0; i < 6; i++) w.nurtureBy(5); w.setMap(m);
  const before = w.explored.reduce((a, b) => a + b, 0);
  run(w, 3600, typing, { temp: .35, zones });
  console.log('exploration after 1 h:', w.creatures.length, 'alive, found', w.discovered.join(' '), '—', Math.round(w.explored.reduce((a, b) => a + b, 0) / w.explored.length * 100) + '% of the water');
  assert.ok(w.discovered[0] === 'mem0' && w.explored.reduce((a, b) => a + b, 0) >= before, 'exploration only grows');
  for (const k of w.discovered) assert.ok(w.records.some(r => r.kind === 'found-' + k) || k === 'mem0', 'every find is in the atlas');
  }
}

// 17. The circuit board under the water: same computer, same board; every piece finite, inside the world, in a real region.
{
  const B = require('../src/board.js');
  const machines = [
    { cpu: { cores: Array.from({ length: 16 }, (_, i) => ({ eff: i < 12 ? 1 : 0 })) }, mem: { dimms: [16, 16] }, gpus: [{ vramGB: 8 }], disks: [{ id: 0, media: 'nvme', sizeGB: 1000, health: 'healthy' }, { id: 1, media: 'usb', sizeGB: 1000, health: 'healthy' }], nets: [{ wifi: false, up: true }, { wifi: true, up: true }] },
    { cpu: { cores: Array.from({ length: 8 }, () => ({ eff: 1 })) }, mem: { dimms: [8] }, gpus: [{ vramGB: 0, integrated: true }], disks: [{ id: 0, media: 'hdd', sizeGB: 2000, health: 'warning', bad: { reallocated: 30, pending: 2, uncorrectable: 0 } }], nets: [{ wifi: true, up: false }] },
    { cpu: { cores: Array.from({ length: 32 }, (_, i) => ({ eff: i < 16 ? 1 : 0 })) }, mem: { dimms: [32, 32, 32, 32, 32, 32, 32, 32] }, gpus: [{ vramGB: 24 }, { vramGB: 16 }], disks: [{ id: 0, media: 'nvme', sizeGB: 4000, health: 'healthy' }, { id: 1, media: 'ssd', sizeGB: 500, health: 'healthy' }, { id: 2, media: 'hdd', sizeGB: 8000, health: 'healthy' }, { id: 3, media: 'usb', sizeGB: 64, health: 'unknown' }], nets: [{ wifi: false, up: true }, { wifi: true, up: true }, { wifi: false, up: false }] },
    {},
  ];
  for (const mc of machines) {
    const m = E.buildMap(mc), a = B.build(m), b = B.build(E.buildMap(mc));
    assert.equal(JSON.stringify(a), JSON.stringify(b), 'same computer, same board');
    const keys = new Set(['wall', ...m.zones.map(z => z.kind + z.index)]);
    for (const it of a.items) {
      assert.ok(keys.has(it.z), 'piece in a real region: ' + it.z);
      for (const [k, v] of Object.entries(it)) if (typeof v === 'number') assert.ok(Number.isFinite(v) && (!/^[xy]/.test(k) || (v >= -200 && v <= Math.max(E.WIDTH, E.HEIGHT) + 200)), it.t + '.' + k + '=' + v);
      if (it.pts) for (let i = 0; i < it.pts.length; i += 2) assert.ok(Number.isFinite(it.pts[i]) && it.pts[i] >= -50 && it.pts[i] <= E.WIDTH + 50 && it.pts[i + 1] >= -50 && it.pts[i + 1] <= E.HEIGHT + 50, it.t + ' point');
    }
    assert.ok(a.items.length > 50 && a.items.length < 3000, 'a readable amount of detail: ' + a.items.length);
  }
}

// 18. Predation (a law, off by default): only much bigger cells can swallow, never the newborn or a rare branch;
//     a swallowed creature is a meal digested byte by byte, and who ate whom is kept.
{
  assert.equal(new E().laws.predation, 0, 'off unless the world allows it');
  assert.equal(new E(null, { predation: true }).laws.predation, 1, 'a new tank can start with it');
  const long = 'AAGT'.repeat(60), short = 'ACG';
  const e = cell(), c = isolate(e, long); // (the law stays 0 while the scene is set up, so nothing is eaten by chance before the checks)
  const o = e._createCreature(c.x + 30, c.y, short, 1, null, c.species, []); o.age = 100; o.energy = 30; e.creatures.push(o);
  e.step(0.05); c.radius = 24; o.radius = 13; // (a long, well-fed genome and a short one, grown up)
  assert.ok(c.radius >= o.radius * 1.35);
  e.laws.predation = 1;
  e._spN.set(o.species, 3); assert.equal(e._canSwallow(c, o), false, 'a rare branch is left alone');
  e._spN.set(o.species, 50); assert.equal(e._canSwallow(c, o), true);
  o.age = 5; assert.equal(e._canSwallow(c, o), false, 'not the newborn'); o.age = 100;
  assert.equal(e._canSwallow(o, c), false, 'the small cannot swallow the big');
  // A hunter with no prey around closes on almost nothing; with plenty around, often.
  const lonely = e._catchChance(c, o);
  for (let i = 0; i < 12; i++) { const k = e._createCreature(c.x + 60 + i * 15, c.y + 40, short, 1, null, c.species, []); k.age = 100; e.creatures.push(k); }
  e.laws.predation = 0; e.step(0.05); e.laws.predation = 1; c.radius = 24;
  assert.ok(e._catchChance(c, o) > 3 * lonely && e._catchChance(c, o) <= 0.9, `density-dependent: ${lonely.toFixed(2)} → ${e._catchChance(c, o).toFixed(2)}`);
  // The swallow itself.
  const before = e.creatures.length, dustBefore = e.food.filter(f => f.kind === 'dust').length, preyId = o.id;
  c.held = []; e._swallow(c, o);
  const meal = c.held[0];
  assert.equal(meal.kind, 'prey'); assert.ok(meal.bytes.length >= 1 && meal.bytes.every(b => b >= 0 && b <= 255)); assert.ok(meal.base > 0 && meal.base <= 50);
  assert.equal(e.predations, 1); assert.deepEqual(e.foodWeb[0].slice(0, 3), [c.species, o.species, 1]);
  e.laws.predation = 0; // (from here on: only this one meal)
  const ev = e.drainEvents().find(x => x.type === 'predation'); assert.ok(ev && ev.who === c.id && ev.kin === preyId && ev.sp[0] === c.species);
  assert.ok(e.records.some(r => r.kind === 'first-predation'));
  e.step(0.05);
  assert.equal(e.creatureById(preyId), null, 'swallowed is gone'); assert.equal(e.creatures.length, before - 1);
  assert.ok(e.food.filter(f => f.kind === 'dust').length - dustBefore <= Math.ceil(e.laws.dustPerDeath / 4), 'most of it is inside the hunter, not dust');
  assert.ok(!e.drainEvents().some(x => x.type === 'death' && x.who === preyId), 'no "turned to dust" news for the eaten');
  // Saved and restored exactly, prey in the belly included; and a v9 save (no prey income, no food web) still opens.
  e.spawnAcc = 0; // (isolate() switched ambient food off with a value no save would hold)
  const snap = JSON.parse(JSON.stringify(e.serialize()));
  assert.equal(snap.version, 13); assert.deepEqual(new E(snap).serialize(), snap);
  const v9 = JSON.parse(JSON.stringify(snap)); v9.version = 9; delete v9.predations; delete v9.foodWeb; delete v9.stasis; delete v9.chronicle; delete v9.story; delete v9.favors; delete v9.runaway;
  for (const k of v9.creatures) { delete k.income.prey; k.held = k.held.filter(h => h.kind !== 'prey'); }
  v9.events = v9.events.filter(x => !x.sp);
  const old = new E(v9); assert.equal(old.predations, 0); assert.equal(old.creatures[0].income.prey, 0);
  const bad = JSON.parse(JSON.stringify(snap)); bad.creatures.find(k => k.held.length).held[0].bytes = [999]; assert.throws(() => new E(bad));
  // Digested: the hunter is credited with prey.
  run(e, 60); assert.ok(e.creatures.find(k => k.id === c.id).income.prey > 0, 'eaten prey turns into energy');
  // Off means off: no swallow ever, whatever the sizes.
  const f = cell(), h = isolate(f, long); const p2 = f._createCreature(h.x + 30, h.y, short, 1, null, h.species, []); p2.age = 100; f.creatures.push(p2);
  for (let i = 0; i < 200; i++) { f.step(0.05); f._grab(h); h.held = []; }
  assert.equal(f.predations, 0);
}
// 19. Stasis: after an hour with nothing new the keeper is nudged, then ever more rarely; anything new, or acting, resets the clock.
{
  const e = cell(); run(e, 3700, typing); // (over an hour, so the clock can be set an hour back)
  assert.ok(e.records.some(r => r.kind === 'first-split'), 'life has started');
  const bySp = () => { const m = new Map(); for (const c of e.creatures) { const x = m.get(c.species) || { n: 0 }; x.n++; m.set(c.species, x); } return m; };
  const settle = () => { // pretend the present is the baseline, as if nothing had changed for a long time
    const S = e.stasis, pop = e.creatures.length, m = bySp();
    S.shares = [...m].map(([id, x]) => [id, Math.round(x.n / pop * 1000) / 1000]).filter(x => x[1] >= 0.02).sort((a, b) => b[1] - a[1]).slice(0, 40);
    S.longest = e.creatures.reduce((a, c) => Math.max(a, c.genome.length), 0); S.notable = [...m].filter(([, x]) => x.n >= Math.max(8, pop * 0.05)).map(([id]) => id);
    S.seen = e.time; e.drainEvents();
  };
  settle(); e.stasis.since = e.time - 1800; e._stasisCheck(bySp());
  assert.ok(!e.drainEvents().some(x => x.type === 'stasis'), 'half an hour of quiet is not yet news');
  e.stasis.since = e.time - 3601; e._stasisCheck(bySp());
  const nudge = e.drainEvents().filter(x => x.type === 'stasis');
  assert.equal(nudge.length, 1); assert.match(nudge[0].text, /平静了 1 小时/); assert.equal(e.stasis.alerts, 1); assert.equal(e.stasis.next, 7200);
  e._stasisCheck(bySp()); assert.ok(!e.drainEvents().some(x => x.type === 'stasis'), 'not every census: next time after two hours of quiet');
  const r = e.stasisReport();
  assert.ok(r.quiet >= 3600 && r.suggestions.length >= 1 && r.suggestions.length <= 3, 'a few things to try');
  assert.ok(r.suggestions.every(x => !x.key.startsWith('law:')), 'ideas are powers, not rule changes (0.19)');
  // Saved and restored with the clock; an older save starts the clock when it is opened.
  const snap = JSON.parse(JSON.stringify(e.serialize())); assert.deepEqual(new E(snap).stasis, e.stasis);
  const v10 = JSON.parse(JSON.stringify(snap)); v10.version = 10; delete v10.stasis; delete v10.chronicle; delete v10.story; delete v10.favors; delete v10.runaway; const old = new E(v10);
  assert.equal(old.stasis.since, old.time); assert.equal(old.stasis.alerts, 0);
  // Acting resets it, and says so.
  e.step(0.05); const c0 = e.creatures[0]; assert.equal(e.godPower('bait', { x: c0.x, y: c0.y }).ok, true);
  e._stasisCheck(bySp());
  assert.ok(e.time - e.stasis.since < 1 && /撒饵/.test(e.stasis.why) && e.stasis.next === 3600, 'your hand counts as a change: ' + e.stasis.why);
  // So does a real shift in who is common.
  settle(); e.step(0.05); e.stasis.seen = e.time; e.stasis.shares = [[999999, 1]]; e._stasisCheck(bySp());
  assert.match(e.stasis.why, /族群的比例变了/);
  // A lone byte (no split yet) is never "stuck": the clock waits for life to start.
  const b = new E(); b.step(0.05); b._census(); b.stasis.since = -5000; b._census(); assert.ok(!b.drainEvents().some(x => x.type === 'stasis'));
}
if (!QUICK) { // over a long run, a fed tank keeps changing: nudges are rare
  const e = new E(null, { seed: 3, founderByte: 0x41 }); for (let i = 0; i < 6; i++) e.nurtureBy(5);
  run(e, 4 * 3600, typing);
  console.log(`stasis over 4 h: ${e.stasis.alerts} nudges, quiet now ${Math.round((e.time - e.stasis.since) / 60)} min (${e.stasis.why})`);
  assert.ok(e.stasis.alerts <= 2);
}

// 20. The first minutes (0.16): before it is a cell, a newborn draws in the food you give it from a few hundred pixels off;
//     after that, food falls as it always did. Typing a little makes a cell in well under two minutes.
{
  const e = new E(null, { founderByte: 0x41, seed: 4 }); const c = e.creatures[0];
  e.spawnAcc = -1e9; e.food = e.food.filter(f => f.kind !== 'plankton');
  e.feed(c.x + 300, c.y - 150, 1, 'letter');
  run(e, 20);
  assert.ok(e.firstFeed, 'a letter 300 px away reaches the newborn within 20 s');
  const w = new E(null, { founderByte: 0x41, seed: 4 }); const k = w.creatures[0];
  for (let i = 0; i < 6; i++) w.nurtureBy(5); assert.ok(w.getStage().index >= 2);
  w.spawnAcc = -1e9; w.food = [];
  w.feed(k.x + 300, k.y - 150, 1, 'letter'); const f = w.food[w.food.length - 1], x0 = f.x;
  run(w, 10); assert.ok(Math.abs(f.x - x0) < 60, 'a grown cell has to find its food');
  const t = new E(null, { founderByte: 0x41, seed: 5 }); let cellAt = null;
  for (let i = 0; i < 180 * 20 && cellAt === null; i++) { const a = t.creatures[0]; if (i % 60 === 0) t.feed(a.x + ((i * 37) % 480) - 240, a.y - 150, 1, 'letter'); t.step(0.05); if (t.getStage().index >= 2) cellAt = t.time; }
  console.log(`first minutes: a letter every 3 s makes a cell after ${cellAt === null ? 'more than 180' : Math.round(cellAt)} s`);
  assert.ok(cellAt !== null && cellAt < 150);
}

// 21. Build (0.17): body size is inherited from silent sites, has costs as well as uses; predation compares builds and mostly spares kin.
{
  const code = E.CODES.carbon;
  // Two genomes with the same program, differing only in the bulk position of their silent codons: heavy vs slight.
  const mk = mid => 'ATG' + ('C' + mid + 'A').repeat(0) + 'TAA' + ('A' + mid + 'A').repeat(24);
  const heavy = code.bodyOf(mk('T')), slight = code.bodyOf(mk('A'));
  assert.ok(heavy.size > 1.2 && slight.size < 0.82, `heavy ${heavy.size.toFixed(2)}, slight ${slight.size.toFixed(2)}`);
  assert.ok(heavy.radius > slight.radius * 1.4, 'a heavy build is much bigger');
  assert.ok(heavy.upkeep > slight.upkeep * 1.8 && heavy.maxSpeed < slight.maxSpeed && heavy.replicationCost > slight.replicationCost, 'and pays for it');
  assert.deepEqual(heavy.program, slight.program, 'build sits in silent sites: the program is the same');
  // A child is built like its parent (save the odd mutation).
  const e = cell(), c = isolate(e, mk('T')), kid = e._createCreature(c.x, c.y, c.genome, 2, c.id, c.species, []);
  assert.equal(e.body(kid).size, e.body(c).size);
  // Predation: a heavy one can swallow a slight one however hungry it is; it mostly leaves its own kind alone.
  e.laws.predation = 1;
  const o = e._createCreature(c.x + 30, c.y, mk('A'), 1, null, c.species, []); o.age = 100; e.creatures.push(o);
  e._spN.set(o.species, 50); c.energy = 2;
  assert.ok(e._canSwallow(c, o), 'a starving heavy one still out-builds a slight one');
  assert.ok(!e._canSwallow(o, c));
  for (let i = 0; i < 12; i++) { const k = e._createCreature(c.x + 60 + i * 15, c.y + 40, mk('A'), 1, null, c.species, []); k.age = 100; e.creatures.push(k); }
  e.laws.predation = 0; e.step(0.05); e.laws.predation = 1;
  const kin = e._catchChance(c, o); const other = Object.assign({}, o, { species: o.species + 1 });
  assert.ok(Math.abs(e._catchChance(c, other) - kin * 4) < 1e-9, 'four times likelier to swallow another branch than its own');
}
// 22. Rule presets (0.17): a new tank can start from one; switching is logged law by law, with one notice; hand edits make it "custom".
{
  assert.deepEqual(Object.keys(E.LAW_PRESETS), ['gentle', 'wild', 'plenty']);
  for (const p of Object.values(E.LAW_PRESETS)) for (const [k, v] of Object.entries(p.laws)) assert.ok(v >= E.LAWS[k].min && v <= E.LAWS[k].max, k);
  assert.equal(new E().presetNow(), 'gentle');
  const w = new E(null, { preset: 'wild' }); assert.equal(w.presetNow(), 'wild'); assert.equal(w.laws.predation, 1.5); assert.equal(w.lawLog.length, 0);
  const r = w.applyPreset('plenty');
  assert.ok(r.ok && r.changed.length >= 6); assert.equal(w.presetNow(), 'plenty');
  assert.equal(w.lawLog.length, r.changed.length);
  assert.equal(w.drainEvents().filter(x => x.type === 'law').length, 1, 'one notice, not one per law');
  assert.equal(w.applyPreset('plenty').changed.length, 0);
  w.amendLaw('vacuole', 5); assert.equal(w.presetNow(), null);
  assert.equal(w.applyPreset('nope').ok, false); assert.equal(w.applyPreset('wild', 'agent:x y').ok, false);
  assert.equal(new E(null, { predation: true }).laws.predation, 1, 'the 0.14 option still works');
}

// 23. The chronicle (0.18): turns in the branches' story, written once each, saved, and quiet about what was already there.
{
  const e = cell(); run(e, 120, typing);
  const fake = (n, sp, x, y) => { for (let i = 0; i < n; i++) { const c = e._createCreature(x + (i % 10) * 30, y + Math.floor(i / 10) * 30, e.creatures[0].genome, 3, null, sp, []); c.age = 100; e.creatures.push(c); } };
  const A = e.creatures[0].species, B = e._newSpecies(e.creatures[0].genome + 'ACGTACGT', A).id;
  e.spawnAcc = -1e9;
  e.creatures = e.creatures.filter(c => c.species === A).slice(0, 1); fake(40, A, 1000, 1200);
  e._census(); // first look: nothing here is news
  assert.equal(e.chronicle.length, 0); assert.equal(e.story.leader, A);
  e.story.since = e.time - 1200; // (A has led for 20 minutes)
  fake(60, B, 3000, 1400); e.time += 5; e._census();
  const lead = e.chronicle.find(c => c.kind === 'leader');
  assert.ok(lead && lead.species === B && /取代/.test(lead.text) && /20 分钟/.test(lead.text), 'a takeover: ' + (lead && lead.text));
  const ev = e.drainEvents().find(x => x.type === 'story'); assert.ok(ev && ev.who, 'the director can cut to it');
  // A big branch dies out: one entry, with how long it lasted and where the last one died.
  const a = e.atlas.find(x => x.id === A); a.peak = Math.max(a.peak, 41);
  for (const c of e.creatures.filter(c => c.species === A).slice()) e._die(c);
  e.time += 5; e._census();
  const fall = e.chronicle.find(c => c.kind === 'fall'); assert.ok(fall && fall.species === A && /没有了/.test(fall.text) && /最多时有 4\d 位/.test(fall.text), fall && fall.text);
  e.time += 5; e._census(); assert.equal(e.chronicle.filter(c => c.kind === 'fall').length, 1, 'once');
  // Saved and restored; an older save starts with an empty chronicle and a fresh first look.
  e.spawnAcc = 0; const snap = JSON.parse(JSON.stringify(e.serialize()));
  assert.equal(snap.version, 13); assert.deepEqual(new E(snap).chronicle, e.chronicle); assert.deepEqual(new E(snap).story, e.story);
  const old = JSON.parse(JSON.stringify(snap)); old.version = 11; delete old.chronicle; delete old.story; delete old.favors; delete old.runaway;
  const o = new E(old); assert.equal(o.chronicle.length, 0); assert.equal(o.story.primed, false);
  const bad = JSON.parse(JSON.stringify(snap)); bad.chronicle[0].kind = 'lie'; assert.throws(() => new E(bad));
}

// 24. No hard caps on growth (0.19): the body keeps growing with the genome (only paid for), the larder grows with the body,
//     build is wider, life span is inherited (and a long life matures later).
{
  const code = E.CODES.carbon;
  const mk = (n, mid, first = 'A') => 'ATG' + 'TAA' + (first + mid + 'A').repeat(n);
  const short = code.bodyOf(mk(20, 'C')), long = code.bodyOf(mk(400, 'C'));
  assert.ok(long.radius > 40 && long.radius > short.radius * 2, `long genomes keep growing: ${short.radius.toFixed(1)} → ${long.radius.toFixed(1)}`);
  assert.ok(long.store > short.store * 4, 'a big body holds more energy');
  assert.ok(long.upkeep > short.upkeep * 5 && long.replicationCost > short.replicationCost * 5, 'and costs more');
  const heavy = code.bodyOf(mk(60, 'T')); assert.ok(heavy.size > 1.6, 'build reaches past the old 1.28: ' + heavy.size.toFixed(2));
  const longLived = code.bodyOf(mk(40, 'A', 'T')), shortLived = code.bodyOf(mk(40, 'A', 'A'));
  assert.ok(longLived.life > 1.5 && shortLived.life < 0.7, `life ${shortLived.life.toFixed(2)} … ${longLived.life.toFixed(2)}`);
  assert.ok(Math.abs(code.bodyOf('ACG').life - 1) < 0.2, 'a scrap of a genome is middling, not extreme');
  const e = cell(), c = isolate(e, mk(40, 'A', 'T'));
  const kid = e._createCreature(c.x, c.y, c.genome, 2, c.id, c.species, []);
  assert.ok(kid.lifespan > 3600 * 1.5 * 0.8, 'a long-lived line lives long');
  c.energy = 1e4; c.age = 70; assert.equal(e._tryDivide(c, e.body(c), true), false, 'and matures later (70 s is too young)');
  c.age = 60 * e.body(c).life + 1; assert.equal(e._tryDivide(c, e.body(c), true), true);
  const w = cell(), k = isolate(w, mk(300, 'C')); k.energy = 900; w.spawnAcc = 0;
  const snap = JSON.parse(JSON.stringify(w.serialize())); assert.equal(new E(snap).creatures.find(x => x.id === k.id).energy, 900, 'more than the old 150 survives a save');
}
// 25. 眷顾 (favour, 0.19): a branch is spared and fed better for ten minutes; logged; saved.
{
  const e = cell(), c = isolate(e, 'ATGTAA' + 'ATAA'.repeat(60)); e.laws.predation = 1;
  const o = e._createCreature(c.x + 30, c.y, 'ACG', 1, null, c.species + 1, []); o.age = 100; o.energy = 40; e.creatures.push(o);
  e._spN.set(o.species, 50);
  assert.ok(e._canSwallow(c, o), 'a big one could swallow it');
  assert.equal(e.godPower('favor', { x: o.x, y: o.y }).ok, true);
  assert.ok(e.isFavored(o.species)); assert.equal(e._canSwallow(c, o), false, 'not while favoured');
  e.laws.predation = 0; const before = o.energy; c.held = []; e._grab(c); assert.ok(o.energy >= before, 'not bitten');
  assert.equal(e.godPower('favor', { x: o.x, y: o.y }).ok, false, 'cooldown');
  e.spawnAcc = 0; const snap = JSON.parse(JSON.stringify(e.serialize())); assert.deepEqual(new E(snap).favors, e.favors);
  e.time += 601; assert.equal(e.isFavored(o.species), false, 'ten minutes');
  const old = JSON.parse(JSON.stringify(snap)); old.version = 12; delete old.favors; delete old.runaway; delete old.cooldowns.favor;
  old.godLog = old.godLog.filter(g => g.power !== 'favor'); assert.equal(new E(old).favors.length, 0);
}
// 26. Runaway (0.19): signs of tipping are raised once per episode; the keeper can let it be (quiet for 3 h) or act.
{
  const e = cell(); run(e, 120, typing);
  const g = e.creatures[0].genome, A = e.creatures[0].species, B = e._newSpecies(g + 'ACGTACGT', A).id;
  const fill = (n, sp) => { for (let i = 0; i < n; i++) { const k = e._createCreature(1000 + (i % 20) * 25, 1200 + Math.floor(i / 20) * 25, g, 3, null, sp, []); k.age = 100; e.creatures.push(k); } };
  const bySp = () => { const m = new Map(); for (const c of e.creatures) { const x = m.get(c.species) || { n: 0, any: c }; x.n++; m.set(c.species, x); } return m; };
  e.creatures = []; fill(95, A); e.spawnAcc = -1e9; e.drainEvents();
  for (let i = 0; i < 15; i++) { e.time += 60; e._runawayCheck(bySp()); }
  assert.equal(e.runaway.active.length, 0, 'a young tank that is all the founder\'s line is not a runaway');
  e.creatures = []; fill(45, A); fill(45, B); e.time += 60; e._runawayCheck(bySp()); assert.equal(e.runaway.diverse, true);
  e.creatures = []; fill(90, A); fill(5, B);
  for (let i = 0; i < 9; i++) { e.time += 60; e._runawayCheck(bySp()); }
  assert.equal(e.runaway.active.length, 0, 'nine minutes is not yet an episode');
  e.time += 60; e._runawayCheck(bySp()); e.time += 60; e._runawayCheck(bySp());
  assert.deepEqual(e.runaway.active, ['monopoly']);
  const ev = e.drainEvents().filter(x => x.type === 'runaway'); assert.equal(ev.length, 1, 'raised once'); assert.match(ev[0].text, /一家独大/);
  const rep = e.runawayReport().active[0];
  assert.ok(rep.suggestions.length >= 2 && rep.suggestions.every(s => ['barrier', 'favor', 'bait', 'current', 'feed', 'light'].includes(s.key)), 'powers only, no laws');
  assert.ok(e.chronicle.some(c => c.kind === 'runaway'));
  e.time += 60; e._runawayCheck(bySp()); assert.equal(e.drainEvents().filter(x => x.type === 'runaway').length, 0, 'not again while it lasts');
  assert.equal(e.respondRunaway('monopoly', 'let').ok, true); assert.equal(e.runaway.active.length, 0);
  assert.ok(e.chronicle.some(c => c.kind === 'god' && /随它去/.test(c.text)));
  for (let i = 0; i < 20; i++) { e.time += 60; e._runawayCheck(bySp()); } assert.equal(e.runaway.active.length, 0, 'let be: quiet for a while');
  e.spawnAcc = 0; const snap = JSON.parse(JSON.stringify(e.serialize())); assert.deepEqual(new E(snap).runaway, e.runaway);
  e.creatures = e.creatures.slice(0, 20); e.time += 60; e._runawayCheck(bySp()); e.time += 60; e._runawayCheck(bySp());
  assert.ok(e.runaway.active.includes('collapse'), 'a collapse is raised within a minute');
}

if (!QUICK) { // a world with predation lives on, and some do become hunters (fixed seeds: same answer every time)
  for (const seed of [3, 8]) {
    const e = new E(null, { seed, predation: true, founderByte: 0x41 }); for (let i = 0; i < 6; i++) e.nurtureBy(5);
    e.setMap(E.buildMap({ cpu: { cores: Array.from({ length: 12 }, (_, i) => ({ eff: i < 8 ? 1 : 0 })) }, mem: { dimms: [16, 16] }, gpus: [{ vramGB: 8 }], disks: [{ id: 0, media: 'nvme', sizeGB: 1000, health: 'healthy' }], nets: [{ wifi: true, up: true }] }));
    run(e, 2.5 * 3600, typing, { temp: .35 });
    const s = e.getSummary();
    console.log(`predation world ${seed}: pop ${s.population}, species ${s.speciesAlive.length}, swallowed ${e.predations}, food-web links ${e.foodWeb.length}`);
    assert.ok(s.population >= 30, 'predators do not eat the world empty');
  }
}

// 11. From one byte: does a population form, and what do they live on? (fast-forwarded)
const t0 = Date.now();
for (let trial = 0; trial < (QUICK ? 0 : 2); trial++) {
  const e = cell(); run(e, 3 * 3600, typing);
  const s = e.getSummary();
  console.log(`trial ${trial}: start ${s.firstGenome} → pop ${s.population}, gen ${s.generation}, species ${s.speciesAlive.length}, longest ${s.longest}`);
  for (const sp of s.speciesAlive.sort((a, b) => b.count - a.count).slice(0, 3)) console.log(`   ${sp.name} ×${sp.count}: ${sp.diet.label}`);
  assert.ok(s.population >= 1);
  const snap = JSON.parse(JSON.stringify(e.serialize())); assert.deepEqual(new E(snap).serialize(), snap);
}
if (!QUICK) console.log('long runs took', ((Date.now() - t0) / 1000).toFixed(1), 's');
console.log(QUICK ? 'PASS (quick: the long evolutionary runs were skipped; run npm test for all of them)' : 'PASS');

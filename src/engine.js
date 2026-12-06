/* Bitling life engine v5 — byte chemistry.
 *
 * Every creature carries a DNA string of A/C/G/T. The first ancestor starts with 4 bases: one byte.
 * A fixed genetic code reads it 3 bases at a time into generic operations (move, sense, extend, grab, break,
 * expel, divide…). Everything in the water is made of bytes, and energy comes from breaking bytes apart:
 * how much depends on how well a template carried in the genome matches the byte, like an enzyme and its
 * substrate. No way of feeding is designed in. Pseudopods, filter feeding, specialised diets, living on
 * light or on the dust of the dead, leeching from neighbours: any of these may or may not evolve.
 * The rules themselves live in a table of laws that a person (or, later, an agent) may rewrite.
 *
 *
 * Pure simulation: no DOM, no storage, no network. Works in browsers, Electron and Node. */
(function (root, factory) {
  'use strict';
  const Engine = factory();
  if (typeof module === 'object' && module.exports) module.exports = Engine;
  if (root) root.BitlingEngine = Engine;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MAX_ATLAS = 400, MAX_RECORDS = 200, MAX_CHRONICLE = 200;
  // The chronicle (0.18): turns in the story of the branches, written as they happen — who took over, who moved where,
  // who died out after a long run, who came back from the brink, who started living on whom, how long a line has lasted.
  const PLACE_NAMES = { cpu: '核心温泉', gpu: 'GPU 浅滩', disk: '硬盘水道', net: '网络海峡', mem: '内存之海', dead: '死水' };
  const LINE_AGES = [3600, 3 * 3600, 6 * 3600, 12 * 3600, 24 * 3600, 48 * 3600];
  // Runaway (0.19): signs the tank is tipping — one branch taking everything, the population falling apart, a feeding
  // frenzy, a giant still growing. Watched once a minute; the keeper is told once per episode and chooses: act, or let it be.
  const RUNAWAY = {
    monopoly: { name: '一家独大' },
    collapse: { name: '濒临全灭' },
    devour: { name: '吃光' },
    giant: { name: '巨物失控' }
  };
  const RUNAWAY_LET = 3 * 3600; // ("let it be": that kind is not raised again for three hours)
  const freshRunaway = () => ({ samples: [], held: {}, active: [], muted: {}, info: {}, diverse: false }); // (diverse: has the biggest branch ever been at most half? Before that a young tank is all one line, which is no news)
  const freshStory = () => ({ leader: null, since: 0, low: [], went: [], aged: 0, lastAt: -1e9, primed: false });
  const span = sec => { sec = Math.round(sec); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60); return h ? (m ? `${h} 小时 ${m} 分钟` : `${h} 小时`) : `${Math.max(1, m)} 分钟`; };
  const FOG = 150, FOG_COLS = Math.ceil(7200 / FOG), FOG_ROWS = Math.ceil(4500 / FOG); // the explored-water grid (one cell = 150 px)
  const LINEAGE_RE = /^[^\u0000-\u001f<>"'`\\]{1,12}$/; // a name for the first lineage: up to 12 characters, nothing that could be markup
  const W = 7200, H = 4500, MAX_CREATURES = 600, MAX_FOOD = 3000, AMBIENT_CAP = 2250, MAX_ANCESTRY = 600, MAX_SPECIES = 300;
  const CELL = 120, AMBIENT_RATE = 5, VENTS = 4;
  const MAX_GENOME = 600, TICK = 0.2, OPS_PER_TICK = 4;
  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const BASES = 'ACGT';
  const STATES = ['drift', 'swim', 'rest', 'dormant', 'divide', 'fade'];
  const EFFECTS = ['birth', 'eat', 'ripple', 'split', 'dust', 'spark', 'power', 'devour'];
  const FOOD_KINDS = ['letter', 'digit', 'space', 'symbol', 'manual', 'plankton', 'click', 'light', 'bait', 'photon', 'dust', 'flesh', 'prey'];
  const CARE_KINDS = new Set(['letter', 'digit', 'space', 'symbol', 'manual', 'click', 'light', 'bait']);
  const BASE_ENERGY = { plankton: 6, photon: 3, dust: 4, flesh: 6, prey: 20, letter: 8, digit: 8, space: 8, symbol: 8, manual: 7, click: 7, light: 6, bait: 7 };
  const SYMBOL_BYTES = [...Array(15).keys()].map(i => 0x21 + i).concat([0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x60, 0x7b, 0x7c, 0x7d, 0x7e]);
  const INCOME_KEYS = ['plankton', 'photon', 'dust', 'flesh', 'prey', 'care', 'active', 'passive'];
  // Predation (0.14): a cell can swallow a neighbour only if it is this much larger; the young are left alone for a while;
  // a branch this small is too scarce to be hunted (prey that is rare is hard to find).
  // Stasis (0.15): when nothing new has happened for this long (world seconds), the keeper is nudged; then after 2×, 4×… as long.
  // "New" = a first (any record), a branch growing into a real population or a real one dying out, the longest genome
  // growing by a sixth, the mix of branches shifting by a third, or anyone (you or an agent) using a power or changing a law.
  const EARLY_PULL = 420; // (onboarding: how far a newborn byte reaches for care food)
  const STASIS_ALERT = 3600, STASIS_MAX = 8 * 3600, STASIS_DRIFT = 0.3;
  const freshStasis = t => ({ since: t, why: '', notable: [], shares: [], longest: 0, seen: t, alerts: 0, next: STASIS_ALERT, primed: false });
  const KIN_RESTRAINT = 0.25;
  const PREY_RATIO = 1.25, PREY_MIN_AGE = 12, PREY_REFUGE = 5, MAX_FOODWEB = 300;

  /* ---------- the laws of chemistry ----------
   * Written by a person (or an agent). Every value is bounded so a rewrite can change the world but not break it. */
  const LAWS = {
    passive:      { name: '被动吸收效率', value: 0.7,  min: 0.1, max: 1.0, note: '没被主动分解、自己慢慢化掉的粒子，能拿到多少能量' },
    digestTime:   { name: '被动消化时间', value: 6,    min: 1,   max: 30,  note: '秒' },
    breakBase:    { name: '分解保底',     value: 0.2,  min: 0,   max: 1,   note: '模板完全不匹配时，主动分解也能拿到的比例' },
    breakGain:    { name: '匹配加成',     value: 1.0,  min: 0,   max: 3,   note: '模板与字节完全吻合时额外得到的比例' },
    breakCost:    { name: '分解消耗',     value: 0.03, min: 0,   max: 1,   note: '每次主动分解花的能量' },
    vacuole:      { name: '消化泡容量',   value: 4,    min: 1,   max: 8,   note: '体内同时能装几粒' },
    extendStep:   { name: '伸出幅度',     value: 25,   min: 5,   max: 60,  note: '每次伸出能多够到的距离' },
    extendMax:    { name: '伸出上限',     value: 90,   min: 10,  max: 200, note: '' },
    extendCost:   { name: '伸出消耗',     value: 0.06, min: 0,   max: 1,   note: '' },
    grabCost:     { name: '吸附消耗',     value: 0.02, min: 0,   max: 1,   note: '' },
    biteSize:     { name: '吸附同伴的量', value: 6,    min: 0,   max: 20,  note: '从别的个体身上吸走的能量；设为 0 就禁止了“类寄生”' },
    biteFloor:    { name: '被吸的底线',   value: 10,   min: 0,   max: 50,  note: '能量低于这条线就不会再被吸，所以不会被吸死' },
    photonRate:   { name: '光子产生速度', value: 2.0,  min: 0,   max: 10,  note: '每秒；会乘上 GPU 带来的光照强度' },
    dustPerDeath: { name: '光尘数量',     value: 16,   min: 0,   max: 40,  note: '一个个体寿终时留下多少粒基因组碎片' },
    shapeEffect:  { name: '形态的物理作用', value: 1, min: 0, max: 2,   note: '体形对速度、转向、接触面和维持成本的影响有多大；0 = 形态只是外观' },
    predation:    { name: '捕食',         value: 0, min: 0, max: 2,   note: '0 = 从不吞下同伴；1 = 吸附到天生个头比自己小一圈（半径小约 1/5）的同伴时，有机会把它整个吞下，对自己这一支下手的机会只有四分之一；2 = 更容易得手。刚出生的和太稀少的一支不会被吃' }
  };
  const lawDefaults = () => Object.fromEntries(Object.entries(LAWS).map(([k, v]) => [k, v.value]));
  /** Ready-made sets of laws (0.17). Each changes only a few laws; every other law goes back to its default.
   *  Choosing one is an ordinary amendment of each law it changes (logged, and it counts as the god acting). */
  const LAW_PRESETS = {
    gentle: { name: '温和', note: '默认的规则：不会被吃，压力小，适合放在角落慢慢看。', laws: {} },
    wild: { name: '荒野', note: '捕食开启，吸附更狠，死后留下的光尘更少：竞争更激烈，更可能出现猎手和躲闪的一支，族群起落也更大。',
      laws: { predation: 1.5, biteSize: 10, biteFloor: 4, dustPerDeath: 10, grabCost: 0.01, shapeEffect: 1.5 } },
    plenty: { name: '丰饶', note: '光子和光尘更多，消化更快：吃得饱，压力小，各种变异都更容易留下来，样子更五花八门。',
      laws: { photonRate: 4, dustPerDeath: 24, passive: 0.85, digestTime: 4 } }
  };
  const presetLaws = key => ({ ...lawDefaults(), ...LAW_PRESETS[key].laws });
  const popcount8 = x => { x = x - ((x >> 1) & 0x55); x = (x & 0x33) + ((x >> 2) & 0x33); return (x + (x >> 4)) & 0x0f; };
  /** How well a template byte fits a particle byte: 1 = identical, 0 = every bit differs. */
  const matchOf = (a, b) => 1 - popcount8((a ^ b) & 0xff) / 8;
  /** Four bases → one byte (A=00 C=01 G=10 T=11); missing bases count as A. */
  const basesToByte = s => { let v = 0; for (let i = 0; i < 4; i++) v = (v << 2) | Math.max(0, BASES.indexOf(s[i] || 'A')); return v; }; // carbon only (tests)
  /* God powers: one shared interface for the person and (later) agents, with the same cooldowns and the same log. */
  const POWERS = {
    bait: { name: '撒饵', cooldown: 60 },      // { x, y }: the god's hand scatters a handful of bait into a patch of water
    current: { name: '暖流', cooldown: 120 },  // { vent, x, y }: slowly move one nutrient vent
    light: { name: '光照', cooldown: 180 },    // { x, y }: a sunlit patch full of photons, for 10 minutes
    barrier: { name: '隔离', cooldown: 300 },  // { x1, y1, x2, y2 }: a temporary wall for 30 minutes
    favor: { name: '眷顾', cooldown: 300 }     // { x, y }: the branch of the creature nearest that point is favoured for 10 minutes (0.19)
  };
  const FAVOR_TIME = 600, FAVOR_GAIN = 1.3;
  const SOURCE_RE = /^(user|agent:[A-Za-z0-9_.\-]{1,40})$/;
  const EVENT_TYPES = ['law', 'power', 'stage', 'birth', 'first-feed', 'split', 'mutation', 'transfer', 'species', 'elder', 'death', 'spore', 'longer', 'terrain', 'milestone', 'predation', 'stasis', 'story', 'runaway'];

  /* ---------- the genetic code ----------
   * The first two bases of a codon pick one of 16 families; in most families the third base is silent
   * (like the real "wobble" position), a few families split on it. TAA, TAG and TGA are stop codons, as in real biology.
   * BREAK carries an operand: the next four bases are read as a template byte (the "shape of the enzyme"). */
  const FAMILY = ['NOP', 'FWD', 'LEFT', 'RIGHT', 'SEEK', 'FLEE', 'FLOCK', 'REST',
    'IF_NEAR', 'IF_HUNGRY', 'IF_CROWD', 'IF_RICH', 'SENSE', 'FIN', null, 'DIVIDE'];
  const SPLIT = {
    AAG: 'GRAB', AAT: 'GRAB', CTG: 'BREAK', CTT: 'BREAK', GTG: 'IF_FULL', GTT: 'IF_FULL', TCG: 'EXTEND', TCT: 'EXTEND',
    TGC: 'EXPEL', TGG: 'BREAK', TGT: 'GRAB', TAA: 'STOP', TAG: 'STOP', TGA: 'STOP'
  };
  const OPS = ['NOP', 'FWD', 'LEFT', 'RIGHT', 'SEEK', 'FLEE', 'FLOCK', 'REST', 'IF_NEAR', 'IF_HUNGRY', 'IF_CROWD', 'IF_RICH', 'IF_FULL',
    'SENSE', 'FIN', 'EXTEND', 'GRAB', 'BREAK', 'EXPEL', 'DIVIDE'];
  const OP_NAMES = {
    NOP: '空', FWD: '前进', LEFT: '左转', RIGHT: '右转', SEEK: '朝最近的粒子', FLEE: '躲开同伴', FLOCK: '靠近同伴', REST: '停下',
    IF_NEAR: '若身边有粒子', IF_HUNGRY: '若饿了', IF_CROWD: '若拥挤', IF_RICH: '若能量充足', IF_FULL: '若体内有东西',
    SENSE: '[感知器官]', FIN: '[鳍]', EXTEND: '伸出', GRAB: '吸附', BREAK: '分解', EXPEL: '排出', DIVIDE: '分裂', STOP: '终止'
  };
  const STRUCTURAL = new Set(['SENSE', 'FIN']);
  /* The 64 possible 6-bit codes and what they mean. Defined once (written as A/C/G/T codons for readability);
   * every alphabet reads its symbols into 6-bit codes and looks them up here, so the chemistry is the same,
   * only the "letters" differ. */
  const OP_TABLE = [];
  for (let i = 0; i < 64; i++) {
    const codon = BASES[i >> 4] + BASES[(i >> 2) & 3] + BASES[i & 3];
    OP_TABLE.push(SPLIT[codon] || FAMILY[i >> 2]);
  }
  /* Silent sites: in most families the last two bits of a codon do not change the instruction (the "wobble" position).
   * Those bits, and everything after the first stop codon, are free to mutate without touching behaviour.
   * That is where the body plan lives: shape is a polygenic trait spread over many silent sites. */
  const SILENT = OP_TABLE.map((op, i) => { const b = i & ~3; return op !== 'STOP' && [1, 2, 3].every(k => OP_TABLE[b | k] === OP_TABLE[b]); });
  /** Turn from one heading toward another, by at most maxTurn radians. */
  const turnToward = (from, to, maxTurn) => { let d = ((to - from) % TAU + TAU * 1.5) % TAU - Math.PI; return from + clamp(d, -maxTurn, maxTurn); };
  const hex = v => '0x' + v.toString(16).toUpperCase().padStart(2, '0');

  /* ---------- universes: the constants a world is born with ---------- */
  const UNIVERSES = {
    carbon: { name: '碳基', symbols: 'ACGT', bits: 2, unit: '碱基', desc: '四种碱基 A、C、G、T，三个碱基读成一条指令。模仿地球生命。' },
    octal: { name: '八字母', symbols: 'ACGTBSPZ', bits: 3, unit: '碱基', desc: '八种碱基（借自 2019 年合成的“八字母 DNA”），每个字母装 3 比特，两个字母就是一条指令。' },
    digital: { name: '数字原生', symbols: '01', bits: 1, unit: '比特', desc: '没有字母，只有比特。6 个比特直接就是一条指令，突变就是比特翻转。它们吃的是电脑闲下来的算力：CPU 越空闲，水里的算力包越多。' }
  };
  /** Everything that depends on the alphabet, built once per universe. */
  function makeCode(key) {
    // maxLen is a safety net for the computer (deciding species compares genomes in time ∝ length²), far above where
    // keeping a long genome stops paying; a genome that reaches it is written into the atlas.
    const U = UNIVERSES[key], S = U.symbols, bits = U.bits, codonLen = 6 / bits, perByte = Math.ceil(8 / bits), maxLen = Math.floor(4000 / bits);
    const val = ch => Math.max(0, S.indexOf(ch));
    const toBits = str => { let v = 0; for (let i = 0; i < str.length; i++) v = (v << bits) | val(str[i]); return v; };
    /** A run of symbols as one byte (missing symbols count as the first letter). */
    const toByte = str => { let v = 0; for (let i = 0; i < perByte; i++) v = (v << bits) | val(str[i] || S[0]); return v & 0xff; };
    const translateCodon = codon => OP_TABLE[toBits(codon)];
    function decode(genome) {
      const program = [];
      for (let i = 0; i + codonLen <= genome.length; i += codonLen) {
        const op = translateCodon(genome.slice(i, i + codonLen));
        if (op === 'STOP') break;
        if (op === 'BREAK') { program.push({ op, arg: toByte(genome.slice(i + codonLen, i + codonLen + perByte)) }); i += perByte; }
        else program.push({ op, arg: null });
      }
      return program;
    }
    const describeProgram = genome => decode(genome).map(p => OP_NAMES[p.op] + (p.op === 'BREAK' ? '[' + hex(p.arg) + ']' : ''));
    /** The body plan, read from silent sites. Four traits, each the sum of many small contributions (codon k feeds trait k mod 4):
     *  aspect (long ↔ wide), frill (smooth ↔ ruffled edge), lobes (how many ruffles), taper (blunt ↔ pointed front).
     *  A fifth, bulk (0.17), is read from another position of every silent codon: how big the body is built.
     *  One byte has almost no silent sites, so the first ancestor is nearly round; shape needs a longer genome. */
    function shapeOf(genome) {
      const sum = [0, 0, 0, 0], organs = [];
      let bulk = 0, life = 0;
      let k = 0, coding = true, idx = 0;
      for (let i = 0; i + codonLen <= genome.length; i += codonLen, idx++) {
        const v = toBits(genome.slice(i, i + codonLen)), op = OP_TABLE[v];
        if (coding && op === 'STOP') { coding = false; continue; }
        if (coding && (op === 'FIN' || op === 'SENSE')) organs.push({ op, at: idx });
        if (coding && op === 'BREAK') { i += perByte; continue; } // the template byte belongs to the enzyme
        if (!coding || SILENT[v]) { sum[k & 3] += ((v & 3) - 1.5) / 1.5; bulk += (((v >> 2) & 3) - 1.5) / 1.5; life += (((v >> 4) & 3) - 1.5) / 1.5; k++; }
      }
      const t = sum.map(x => Math.tanh(x / 2));
      const n = Math.max(1, idx);
      return {
        aspect: Math.exp(0.65 * t[0]),                  // 0.52 (wide disc) … 1.92 (long spindle)
        frill: Math.max(0, t[1]),                       // 0 smooth … 1 deeply ruffled
        lobes: 3 + Math.min(5, Math.floor((t[2] + 1) * 3)),
        taper: t[3],                                    // -1 blunt front … 1 pointed front
        // Build and life are proportions — how many of its silent codons say "heavy" or "long-lived" — shrunk toward 0
        // when there are only a few (one codon is not a constitution). A proportion is bounded by nature, not by a cap.
        bulk: bulk / (k + 4),                           // -1 slight … 1 heavy-built (see bodyOf)
        life: life / (k + 4),                           // -1 short-lived … 1 long-lived (0.19, see bodyOf)
        sites: k,
        // Where each organ sits follows where its gene sits: earlier genes nearer the front.
        organs: organs.map(o => ({ op: o.op, pos: o.at / n }))
      };
    }
    function bodyOf(genome) {
      const code = decode(genome), program = code.map(p => p.op);
      const count = { SENSE: 0, FIN: 0 };
      for (const op of program) if (count[op] !== undefined) count[op]++;
      const structural = count.SENSE + count.FIN, len = genome.length * bits; // costs follow information (bits), not letters
      const shape = shapeOf(genome);
      // Build (0.17, wider in 0.19): a heritable scale, ×0.55 (all slight) … ×1.82 (all heavy). Bigger reaches and holds
      // more, stores more and can swallow smaller neighbours (when predation is on), but costs more to keep (∝ size^1.5),
      // swims slower and takes more to copy. Size is a trade, not a score.
      // Life (0.19): heritable too, ×0.5 … ×2 — and a long-lived line matures later (it divides only after 60 s × life).
      // Growth itself has no ceiling since 0.19: the body keeps growing with the genome (√length), only paid for.
      const size = Math.exp(0.6 * shape.bulk), life = Math.exp(0.7 * shape.life);
      const radius = (11 + Math.sqrt(len / 2) * 1.1 + structural * 0.4) * size;
      return {
        program, code, count, shape, size, life,
        // Organs: each more helps less (√), and each costs the same: an optimum, not a cap.
        sense: Math.min(1200, 55 + 70 * Math.sqrt(count.SENSE)),
        maxSpeed: Math.min(220, (14 + 13 * Math.sqrt(count.FIN)) / Math.sqrt(size)),
        // Keeping DNA and organs costs energy: length only stays if it pays for itself.
        upkeep: (0.035 + len * 0.0006 + structural * 0.012) * Math.pow(size, 1.5),
        replicationCost: (4 + len * 0.03) * size,
        radius,
        store: 150 * Math.max(1, (radius / 16) ** 2) // how much energy the body can hold: a big body is a bigger larder
      };
    }
    /** The first eight bits. The first ancestor is exactly this byte. */
    const byteOf = genome => toByte(genome.slice(0, perByte)).toString(2).padStart(8, '0');
    /** One byte written in this alphabet (the inverse of toByte): 'A' = 0x41 = 01000001 → carbon CAAC. */
    const fromByte = v => { let str = ''; for (let i = perByte - 1; i >= 0; i--) str += S[(v >> (i * bits)) & ((1 << bits) - 1)]; return str; };
    const re = new RegExp('^[' + S + ']+$');
    return { key, ...U, codonLen, perByte, maxLen, val, toByte, fromByte, translateCodon, decode, translate: g => decode(g).map(p => p.op), describeProgram, bodyOf, shapeOf, byteOf, re,
      transition: ch => S[val(ch) ^ (1 << (bits - 1))] };
  }
  const CODES = Object.fromEntries(Object.keys(UNIVERSES).map(k => [k, makeCode(k)]));
  const CARBON = CODES.carbon;
  const translateCodon = CARBON.translateCodon, decode = CARBON.decode, translate = CARBON.translate, describeProgram = CARBON.describeProgram,
    bodyOf = CARBON.bodyOf, byteOf = CARBON.byteOf;
  function editDistance(a, b) {
    if (a === b) return 0;
    let prev = new Array(b.length + 1), cur = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      [prev, cur] = [cur, prev];
    }
    return prev[b.length];
  }
  const GREEK = ['α', 'β', 'γ', 'δ', 'ε', 'ζ', 'η', 'θ', 'ι', 'κ', 'λ', 'μ', 'ν', 'ξ', 'ο', 'π', 'ρ', 'σ', 'τ', 'υ', 'φ', 'χ', 'ψ', 'ω'];
  const speciesName = n => '微光-' + GREEK[(n - 1) % 24] + (n > 24 ? Math.ceil(n / 24) : '');

  /* Tank growth stages: the whole tank starts as a single byte and grows with care
   * (meals now; agent care can add nurture later through nurtureBy). */
  const STAGES = [{ at: 0, name: '字节' }, { at: 10, name: '聚拢' }, { at: 30, name: '细胞' }, { at: 80, name: '生出触须' }, { at: 200, name: '成熟' }];
  function stageOf(nurture) {
    let i = 0;
    while (i + 1 < STAGES.length && nurture >= STAGES[i + 1].at) i++;
    const next = STAGES[i + 1];
    const progress = next ? (nurture - STAGES[i].at) / (next.at - STAGES[i].at) : 1;
    return { index: i, name: STAGES[i].name, value: i + (next ? progress : 0), next: next ? next.name : null, toNext: next ? next.at - nurture : 0 };
  }

  /* ---------- save validation helpers ---------- */
  function number(value, name, lo, hi, integer) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < lo || value > hi || (integer && !Number.isInteger(value))) throw new Error('存档中的 ' + name + ' 无效。');
    return value;
  }
  function object(value, name, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('存档中的 ' + name + ' 无效。');
    if (Object.keys(value).some(k => !keys.includes(k))) throw new Error('存档中的 ' + name + ' 包含无法识别的字段。');
    return value;
  }
  function oneOf(value, values, name) { if (!values.includes(value)) throw new Error('存档中的 ' + name + ' 无效。'); return value; }
  function array(value, name, min, max) { if (!Array.isArray(value) || value.length < min || value.length > max) throw new Error('存档中的 ' + name + ' 数量无效。'); return value; }
  function bool(value, name) { if (typeof value !== 'boolean') throw new Error('存档中的 ' + name + ' 无效。'); return value; }
  function dna(value, name, code = CARBON) {
    if (typeof value !== 'string' || value.length < 1 || value.length > code.maxLen || !code.re.test(value)) throw new Error('存档中的 ' + name + ' 无效。');
    return value;
  }
  function text(value, name, max) { if (typeof value !== 'string' || value.length > max) throw new Error('存档中的 ' + name + ' 无效。'); return value; }


  /* ---------- the hardware map ----------
   * The world is laid out like the computer it lives in: one hot spring per CPU thread, a sea for memory
   * (one basin per memory module), sunlit shallows for each GPU, a river channel per disk, a strait per
   * network adapter, and walls between them with passages where the buses run. Bad sectors become reefs,
   * failing areas dead water. Only what the desktop shell could actually read is built; nothing is invented.
   * The layout is a pure function of the machine's description, so the same computer always gets the same map. */
  const TIDE = 18, TIDE_PERIOD = 75, TIDE_REACH = 400; // the tide through the buses: px/s, seconds, px either side
  const MAP_VERSION = 3, WALL_R = 22; // v2: rivers circulate; v3: a bigger board, memory sticks as long basins, core tiles
  const MEDIA = ['nvme', 'ssd', 'hdd', 'usb', 'unknown'], HEALTH = ['healthy', 'warning', 'unhealthy', 'unknown'];
  const FLOW = { nvme: 55, ssd: 40, hdd: 20, usb: 28, unknown: 32 };   // how fast each kind of disk's river runs
  const MEDIA_NAMES = { nvme: 'NVMe 固态', ssd: '固态', hdd: '机械硬盘', usb: 'USB 盘', unknown: '硬盘' };
  const hashStr = str => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const seeded = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  /** A 0/1 grid as a short string (base64 of the bits), and back. */
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const packBits = arr => { let out = ''; for (let i = 0; i < arr.length; i += 6) { let v = 0; for (let k = 0; k < 6; k++) v = (v << 1) | (arr[i + k] ? 1 : 0); out += B64[v]; } return out; };
  const unpackBits = (str, n) => { if (str.length !== Math.ceil(n / 6)) return null; const out = new Uint8Array(n); for (let i = 0; i < str.length; i++) { const v = B64.indexOf(str[i]); if (v < 0) return null; for (let k = 0; k < 6; k++) if (i * 6 + k < n) out[i * 6 + k] = (v >> (5 - k)) & 1; } return out; };
  const fin = (v, lo, hi, d) => typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d;

  /** What the shell read about the machine → a few plain numbers (no names, no serial numbers). Missing parts stay missing. */
  function normalizeProfile(p) {
    p = p && typeof p === 'object' ? p : {};
    const cpu = p.cpu && typeof p.cpu === 'object' ? p.cpu : {};
    const cores = Array.isArray(cpu.cores) ? cpu.cores.slice(0, 64).map(c => ({ eff: Math.round(fin(c && c.eff, 0, 3, 0)) })) : [];
    if (!cores.length) for (let i = 0, n = Math.round(fin(cpu.logical, 0, 64, 0)); i < n; i++) cores.push({ eff: 0 });
    const mem = p.mem && typeof p.mem === 'object' ? p.mem : {};
    let dimms = Array.isArray(mem.dimms) ? mem.dimms.slice(0, 16).map(g => fin(g, 0, 4096, 0)).filter(g => g > 0) : [];
    if (!dimms.length && fin(mem.totalGB, 0, 65536, 0) > 0) dimms = [fin(mem.totalGB, 0, 65536, 1)];
    dimms = dimms.map(g => Math.round(g * 10) / 10);
    const gpus = (Array.isArray(p.gpus) ? p.gpus : []).filter(g => g && typeof g === 'object').slice(0, 4)
      .map(g => ({ vramGB: Math.round(fin(g.vramGB, 0, 512, 0) * 10) / 10, integrated: g.integrated === true }));
    const disks = (Array.isArray(p.disks) ? p.disks : []).filter(d => d && typeof d === 'object').slice(0, 4).map(d => {
      const bad = d.bad && typeof d.bad === 'object' ? { reallocated: Math.round(fin(d.bad.reallocated, 0, 1e7, 0)), pending: Math.round(fin(d.bad.pending, 0, 1e7, 0)), uncorrectable: Math.round(fin(d.bad.uncorrectable, 0, 1e7, 0)) } : null;
      return { id: Math.round(fin(d.id, 0, 99, 0)), media: MEDIA.includes(d.media) ? d.media : 'unknown', sizeGB: Math.round(fin(d.sizeGB, 0, 1e6, 0)), health: HEALTH.includes(d.health) ? d.health : 'unknown', bad };
    });
    const nets = (Array.isArray(p.nets) ? p.nets : []).filter(n => n && typeof n === 'object').slice(0, 4).map(n => ({ wifi: n.wifi === true, up: n.up !== false }));
    return { cores, dimms, gpus, disks, nets };
  }

  /** Damage on a disk, as reefs and dead water. SMART counts when we have them, otherwise the drive's own health verdict. */
  function diskDamage(d) {
    let reefs = 0, dead = 0;
    if (d.bad) { reefs = Math.min(10, Math.round(Math.log2(1 + d.bad.reallocated) * 1.5)); dead = Math.min(4, Math.ceil(Math.log2(1 + d.bad.pending + d.bad.uncorrectable))); }
    if (d.health === 'warning') { reefs = Math.max(reefs, 2); dead = Math.max(dead, 1); }
    if (d.health === 'unhealthy') { reefs = Math.max(reefs, 5); dead = Math.max(dead, 2); }
    return { reefs, dead };
  }

  function buildMap(profile) {
    const P = normalizeProfile(profile), key = JSON.stringify(P), rnd = seeded(hashStr(key));
    const R = v => Math.round(v);
    const netW = P.nets.length ? 520 : 0, right = W - netW;
    const gpuH = P.gpus.length ? 820 : 0;
    const nd = P.disks.length, chanH = nd ? clamp(Math.floor(1150 / nd), 260, 380) : 0;
    const top = gpuH, bottom = H - chanH * nd, midH = bottom - top;
    const nc = Math.max(1, P.cores.length);
    const cpuW = P.cores.length ? clamp(900 + 75 * nc, 1400, 2800) : 0;
    const zones = [], walls = [], springs = [], reefs = [], dead = [], tiles = [];
    // GPU shallows along the top, as wide as their memory; they open to the deep water through PCIe passages.
    if (P.gpus.length) {
      const weight = P.gpus.map(g => Math.max(2, g.vramGB)), total = weight.reduce((a, b) => a + b, 0);
      let x = 0, from = 0;
      P.gpus.forEach((g, i) => {
        const w = i === P.gpus.length - 1 ? right - x : R(right * weight[i] / total);
        zones.push({ kind: 'gpu', index: i, x, y: 0, w, h: gpuH, light: g.integrated ? 0.6 : 1 });
        const n = Math.max(1, Math.round(w / 2200)), gap = Math.min(520, w * 0.4 / n);
        for (let k = 0; k < n; k++) { const gx = x + w * (k + 0.5) / n; walls.push([from, top, R(gx - gap / 2), top]); from = R(gx + gap / 2); }
        if (i > 0) walls.push([x, 0, x, R(gpuH * 0.55)]);
        x += w;
      });
      walls.push([from, top, right, top]);
    }
    // CPU: a package of core tiles, each with its hot springs (one per hardware thread). On hybrid CPUs the
    // performance cores come in pairs (two threads each) and the efficiency cores in clusters of four.
    if (P.cores.length) {
      zones.push({ kind: 'cpu', index: 0, x: 0, y: top, w: cpuW, h: midH });
      const best = Math.max(...P.cores.map(c => c.eff)), hybrid = P.cores.some(c => c.eff !== best);
      const groups = []; let cur = null;
      P.cores.forEach((c, i) => {
        const kind = hybrid ? (c.eff === best ? 'big' : 'small') : 'core', size = kind === 'small' ? 4 : 2;
        if (!cur || cur.kind !== kind || cur.cores.length >= size) groups.push(cur = { kind, cores: [] });
        cur.cores.push(i);
      });
      const pad = 140, iw = cpuW - pad * 2, ih = midH - pad * 2;
      const cols = Math.max(1, Math.round(Math.sqrt(groups.length * iw / ih))), rows = Math.ceil(groups.length / cols);
      const cw = iw / cols, ch = ih / rows;
      groups.forEach((g, t) => {
        const gx = pad + (t % cols) * cw, gy = top + pad + Math.floor(t / cols) * ch, tw = cw * 0.78, th = ch * 0.72;
        const tile = { x: R(gx + (cw - tw) / 2), y: R(gy + (ch - th) / 2), w: R(tw), h: R(th), kind: g.kind };
        tiles.push(tile);
        const per = g.cores.length, sc = per > 2 ? 2 : per, sr = Math.ceil(per / sc);
        g.cores.forEach((core, k) => {
          springs.push({ core, tile: t, x: R(tile.x + tile.w * ((k % sc) + 0.5) / sc), y: R(tile.y + tile.h * (Math.floor(k / sc) + 0.5) / sr),
            kind: g.kind, heat: g.kind === 'big' ? 1 : g.kind === 'small' ? 0.6 : 0.85, mineral: (core * 37 + 11) & 255 });
        });
      });
      // The memory bus: three wide openings between the package and the memory.
      const gw = Math.min(480, midH * 0.18); let y0 = top;
      for (const f of [0.2, 0.5, 0.8]) { const gy = top + midH * f; walls.push([cpuW, y0, cpuW, R(gy - gw / 2)]); y0 = R(gy + gw / 2); }
      walls.push([cpuW, y0, cpuW, bottom]);
    }
    // Memory: the sea itself, one long basin per memory stick, stacked like sticks in their slots;
    // a low ridge between neighbouring sticks, open in two places.
    const memX = cpuW, memW = right - cpuW, basins = clamp(P.dimms.length || 1, 1, 8);
    zones.push({ kind: 'mem', index: 0, x: memX, y: top, w: memW, h: midH, basins });
    for (let k = 1; k < basins; k++) {
      const y = R(top + midH * k / basins), gap = 520, a = memX + memW * 0.3, b = memX + memW * 0.72;
      walls.push([memX, y, R(a - gap / 2), y], [R(a + gap / 2), y, R(b - gap / 2), y], [R(b + gap / 2), y, right, y]);
    }
    // Disks: one river each. It draws water in through one opening, runs the channel and returns it through
    // the other; neighbouring rivers run opposite ways, so the stack is one circulation back to the sea.
    P.disks.forEach((d, i) => {
      const y = bottom + i * chanH, gap = 460, a = R(right * 0.25), b = R(right * 0.75);
      const inX = i % 2 === 0 ? a : b, outX = i % 2 === 0 ? b : a;
      zones.push({ kind: 'disk', index: i, x: 0, y, w: right, h: chanH, media: d.media, health: d.health, flow: FLOW[d.media], inX, outX });
      walls.push([0, y, R(a - gap / 2), y], [R(a + gap / 2), y, R(b - gap / 2), y], [R(b + gap / 2), y, right, y]);
      const dmg = diskDamage(d), clear = x => Math.abs(x - a) > 360 && Math.abs(x - b) > 360;
      for (let k = 0, tries = 0; k < dmg.reefs && tries < 200; tries++) {
        const x = R(200 + rnd() * (right - 400)); if (!clear(x)) continue;
        reefs.push({ disk: i, x, y: R(y + 60 + rnd() * (chanH - 120)), r: R(36 + rnd() * 50) }); k++;
      }
      for (let k = 0, tries = 0; k < dmg.dead && tries < 200; tries++) {
        const x = R(360 + rnd() * (right - 720)); if (!clear(x)) continue;
        dead.push({ disk: i, x, y: R(y + chanH / 2), r: R(150 + rnd() * 110) }); k++;
      }
    });
    // Network: straits down the right edge, one lane per adapter. A disconnected adapter's strait is closed.
    if (P.nets.length) {
      const lane = H / P.nets.length;
      P.nets.forEach((n, j) => {
        const y = R(j * lane), h = R(lane), cy = y + h / 2, open = n.up ? Math.min(h * 0.45, 900) : 0;
        zones.push({ kind: 'net', index: j, x: right, y, w: netW, h, wifi: n.wifi, up: n.up });
        if (open) walls.push([right, y, right, R(cy - open / 2)], [right, R(cy + open / 2), right, y + h]); else walls.push([right, y, right, y + h]);
        if (j > 0) walls.push([right, y, W, y]);
      });
    }
    return { version: MAP_VERSION, fingerprint: hashStr(MAP_VERSION + ':' + key).toString(36), profile: P, zones, walls, springs, tiles, reefs, dead };
  }

  const ZONE_KINDS = ['gpu', 'cpu', 'mem', 'disk', 'net'];
  /** Maps come from the shell and from saves: check every field before trusting it. */
  function checkMap(m) {
    object(m, '地图', ['version', 'fingerprint', 'profile', 'zones', 'walls', 'springs', 'tiles', 'reefs', 'dead']);
    number(m.version, '地图版本', MAP_VERSION, MAP_VERSION, true); text(m.fingerprint, '地图指纹', 20);
    // The profile stored with a map is already in plain form; check that form field by field.
    const pr = object(m.profile, '机器描述', ['cores', 'dimms', 'gpus', 'disks', 'nets']);
    const P = {
      cores: array(pr.cores, '核心', 0, 64).map(c => ({ eff: number(object(c, '核心', ['eff']).eff, '核心', 0, 3, true) })),
      dimms: array(pr.dimms, '内存条', 0, 16).map(g => number(g, '内存条', 0, 65536)),
      gpus: array(pr.gpus, 'GPU', 0, 4).map(g => { object(g, 'GPU', ['vramGB', 'integrated']); return { vramGB: number(g.vramGB, '显存', 0, 512), integrated: bool(g.integrated, 'GPU') }; }),
      disks: array(pr.disks, '硬盘', 0, 4).map(d => {
        object(d, '硬盘', ['id', 'media', 'sizeGB', 'health', 'bad']);
        let bad = null;
        if (d.bad !== null) { object(d.bad, '坏扇区', ['reallocated', 'pending', 'uncorrectable']); bad = { reallocated: number(d.bad.reallocated, '坏扇区', 0, 1e7, true), pending: number(d.bad.pending, '坏扇区', 0, 1e7, true), uncorrectable: number(d.bad.uncorrectable, '坏扇区', 0, 1e7, true) }; }
        return { id: number(d.id, '硬盘', 0, 99, true), media: oneOf(d.media, MEDIA, '硬盘类型'), sizeGB: number(d.sizeGB, '硬盘', 0, 1e6), health: oneOf(d.health, HEALTH, '硬盘健康'), bad };
      }),
      nets: array(pr.nets, '网卡', 0, 4).map(n => { object(n, '网卡', ['wifi', 'up']); return { wifi: bool(n.wifi, '网卡'), up: bool(n.up, '网卡') }; })
    };
    const xy = (v, n) => number(v, n, -10, Math.max(W, H) + 10);
    const zones = array(m.zones, '地图区域', 1, 24).map(z => {
      object(z, '地图区域', ['kind', 'index', 'x', 'y', 'w', 'h', 'light', 'basins', 'media', 'health', 'flow', 'inX', 'outX', 'wifi', 'up']);
      const out = { kind: oneOf(z.kind, ZONE_KINDS, '区域类型'), index: number(z.index, '区域序号', 0, 64, true), x: xy(z.x, '区域'), y: xy(z.y, '区域'), w: number(z.w, '区域', 1, W), h: number(z.h, '区域', 1, H) };
      if (z.kind === 'gpu') out.light = number(z.light, '光照', 0, 1);
      if (z.kind === 'mem') out.basins = number(z.basins, '海域', 1, 8, true);
      if (z.kind === 'disk') { out.media = oneOf(z.media, MEDIA, '硬盘类型'); out.health = oneOf(z.health, HEALTH, '硬盘健康'); out.flow = number(z.flow, '水流', 0, 100); out.inX = xy(z.inX, '入水口'); out.outX = xy(z.outX, '出水口'); }
      if (z.kind === 'net') { out.wifi = bool(z.wifi, '无线'); out.up = bool(z.up, '连接'); }
      return out;
    });
    const walls = array(m.walls, '墙', 0, 120).map(w => { array(w, '墙', 4, 4); return w.map(v => xy(v, '墙')); });
    const springs = array(m.springs, '温泉', 0, 64).map(sp => {
      object(sp, '温泉', ['core', 'tile', 'x', 'y', 'kind', 'heat', 'mineral']);
      return { core: number(sp.core, '核心', 0, 63, true), tile: number(sp.tile, '核心块', 0, 63, true), x: xy(sp.x, '温泉'), y: xy(sp.y, '温泉'), kind: oneOf(sp.kind, ['core', 'big', 'small'], '核心类型'), heat: number(sp.heat, '热量', 0, 1), mineral: number(sp.mineral, '矿物', 0, 255, true) };
    });
    const circles = (list, name) => array(list, name, 0, 60).map(c => { object(c, name, ['disk', 'x', 'y', 'r']); return { disk: number(c.disk, name, 0, 7, true), x: xy(c.x, name), y: xy(c.y, name), r: number(c.r, name, 5, 400) }; });
    const tiles = array(m.tiles, '核心块', 0, 64).map(t => { object(t, '核心块', ['x', 'y', 'w', 'h', 'kind']); return { x: xy(t.x, '核心块'), y: xy(t.y, '核心块'), w: number(t.w, '核心块', 1, W), h: number(t.h, '核心块', 1, H), kind: oneOf(t.kind, ['core', 'big', 'small'], '核心块') }; });
    return { version: MAP_VERSION, fingerprint: m.fingerprint, profile: P, zones, walls, springs, tiles, reefs: circles(m.reefs, '暗礁'), dead: circles(m.dead, '死水') };
  }
  /** One line about a map, for the story. */
  function describeMap(m) {
    const P = m.profile, parts = [];
    if (P.cores.length) parts.push(P.cores.length + ' 眼核心温泉');
    const basins = (m.zones.find(z => z.kind === 'mem') || {}).basins || 1;
    parts.push(basins > 1 ? basins + ' 片内存海' : '一片内存海');
    if (P.gpus.length) parts.push(P.gpus.length + ' 片 GPU 浅滩');
    if (P.disks.length) parts.push(P.disks.length + ' 条硬盘水道');
    if (P.nets.length) parts.push(P.nets.length + ' 道网络海峡');
    let text = parts.join('、');
    if (m.reefs.length || m.dead.length) text += '；水道里有 ' + [m.reefs.length ? m.reefs.length + ' 处暗礁' : '', m.dead.length ? m.dead.length + ' 片死水' : ''].filter(Boolean).join('、') + '（硬盘的伤）';
    return text;
  }

  /* Uniform grid so neighbour queries stay cheap with hundreds of creatures and food. */
  function gridBuild(items) {
    const g = new Map();
    for (const it of items) {
      const k = Math.floor(it.x / CELL) + Math.floor(it.y / CELL) * 4096;
      let a = g.get(k); if (!a) { a = []; g.set(k, a); } a.push(it);
    }
    return g;
  }
  function gridEach(g, x, y, r, fn) {
    const x0 = Math.floor((x - r) / CELL), x1 = Math.floor((x + r) / CELL), y0 = Math.floor((y - r) / CELL), y1 = Math.floor((y + r) / CELL);
    for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) {
      const a = g.get(gx + gy * 4096); if (a) for (const it of a) fn(it);
    }
  }

  const CREATURE_KEYS = ['id', 'parentId', 'species', 'genome', 'born', 'x', 'y', 'vx', 'vy', 'heading', 'thrust', 'radius', 'energy',
    'age', 'lifespan', 'phase', 'state', 'generation', 'splitProgress', 'eaten', 'children', 'pc', 'tickTimer', 'transferCooldown',
    'fade', 'elder', 'mutations', 'reach', 'held', 'flash', 'income'];

  class BitlingEngine {
    constructor(savedState = null, options = {}) {
      this.creatures = []; this.food = []; this.effects = []; this.ancestry = []; this.species = [];
      this.atlas = []; this.records = []; this._censusAt = 0;
      this.chronicle = []; this.story = freshStory(); this._lastDeath = new Map(); this.runaway = freshRunaway();
      this._events = []; this._disturbances = []; this._bodies = new Map(); this.vents = []; this.spawnAcc = 0;
      this.map = null; this.netAcc = 0; this.loads = { cores: [], gpus: [], disks: [], nets: [] }; this._heat = null; this._heatAt = -1e9;
      this.explored = new Uint8Array(FOG_COLS * FOG_ROWS); this.discovered = []; this._exploreAt = 0;
      this._cGrid = new Map(); this._fGrid = new Map(); this._reserved = 0;
      this.climate = { temp: 0.3, murk: 0.3, glare: 0.3, turb: 0, flux: 0.2 }; this._climateDerive();
      this.cooldowns = { bait: 0, current: 0, light: 0, barrier: 0, favor: 0 }; this.baits = []; this.lights = []; this.barriers = []; this.godLog = []; this.favors = [];
      this.laws = lawDefaults(); this.photonAcc = 0; this.lawLog = [];
      this.predations = 0; this.foodWeb = []; this._spN = new Map(); // foodWeb: [predator species, prey species, times, first, last]
      this.stasis = freshStasis(0);
      this.universe = options && UNIVERSES[options.universe] ? options.universe : 'carbon';
      this.code = CODES[this.universe];
      if (savedState !== null && savedState !== undefined) { this._restore(savedState); return; }
      const bytes = new Uint32Array(1);
      if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues(bytes);
      else bytes[0] = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
      this.seed = (options && Number.isInteger(options.seed) && options.seed > 0 ? options.seed >>> 0 : bytes[0]) || 0x6b17a91d; // (a fixed seed only for experiments)
      this._rng = this.seed;
      this.time = 0; this._nextId = 1; this.consumed = 0; this.totalFed = 0; this.deaths = 0; this.mutations = 0;
      this.transfers = 0; this.nurture = 0; this.firstFeed = false; this.longest = this.code.perByte;
      // Nutrient vents: slow-drifting patches where plankton grows. They give the world geography.
      for (let i = 0; i < VENTS; i++) this.vents.push({
        cx: this._range(W * 0.15, W * 0.85), cy: this._range(H * 0.2, H * 0.8), ax: this._range(200, 700), ay: this._range(150, 450),
        fx: this._range(0.00008, 0.0003), fy: this._range(0.00008, 0.0003), phase: this._range(0, TAU), share: this._range(0.6, 1.4), tx: null, ty: null,
        mineral: this._int(256) // each vent's plankton is made of bytes close to its own mineral byte
      });
      // The first byte: one the keeper dropped in (any single-byte character), or one the water rolled.
      this.lineage = typeof options.lineage === 'string' && LINEAGE_RE.test(options.lineage.trim()) ? options.lineage.trim() : '微光';
      if (typeof options.preset === 'string' && LAW_PRESETS[options.preset]) this.laws = presetLaws(options.preset);
      if (options.predation === true && !this.laws.predation) this.laws.predation = 1;
      const chosen = Number.isInteger(options.founderByte) && options.founderByte >= 0 && options.founderByte <= 255 ? options.founderByte : null;
      let genome = '';
      if (chosen !== null) genome = this.code.fromByte(chosen);
      else for (let i = 0; i < this.code.perByte; i++) genome += this.code.symbols[this._int(this.code.symbols.length)];
      this.firstGenome = genome;
      const sp = this._newSpecies(genome, null);
      const home = this.ventPosition(this.vents[0]); // (a single byte cannot swim far to find food: it wakes beside a vent)
      const c = this._createCreature(home.x, home.y, genome, 1, null, sp.id, []);
      this.creatures.push(c);
      this._effect('birth', c.x, c.y, sp.hue, 3.4);
      const ch = chosen !== null && chosen >= 0x20 && chosen < 0x7f ? '「' + String.fromCharCode(chosen) + '」' : '';
      this._emit('birth', (chosen !== null ? '你投下的字节' + ch + '（0x' + chosen.toString(16).toUpperCase().padStart(2, '0') + '）在这里醒来：' : '一个字节在这里醒来：') + genome + (this.universe === 'digital' ? '' : '（' + this.code.byteOf(genome) + '）') + '。');
    }

    /* ---------- randomness ---------- */
    _random() { let x = this._rng; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this._rng = x >>> 0; return this._rng / 4294967296; }
    _range(a, b) { return a + (b - a) * this._random(); }
    _int(n) { return Math.floor(this._random() * n); }

    describeProgram(genome) { return this.code.describeProgram(genome); }
    byteOf(genome) { return this.code.byteOf(genome); }
    body(c) {
      let b = this._bodies.get(c.genome);
      if (!b) { b = this.code.bodyOf(c.genome); if (this._bodies.size > 500) this._bodies.clear(); this._bodies.set(c.genome, b); }
      return b;
    }
    /** What the body plan does physically, scaled by the law "shapeEffect" (0 = looks only).
     *  Long bodies are fast but turn slowly and present a narrow front; wide discs sweep a broad path but are slow;
     *  ruffles add catching and absorbing surface, but drag and cost. Nothing here says which is better. */
    form(c, b = this.body(c)) {
      const k = this.laws.shapeEffect;
      if (b._formK === k) return b._form;
      const sh = b.shape, aspect = Math.pow(sh.aspect, k), frill = Math.min(1, sh.frill * k), taper = sh.taper * k;
      const along = Math.sqrt(aspect), across = 1 / along, edge = 1 + 0.3 * frill;
      b._formK = k;
      b._form = {
        along: along * edge, across: across * edge,               // half-length and half-width of the catching outline, in radii
        speed: Math.sqrt(aspect) * (1 - 0.3 * frill) * (1 + 0.1 * clamp(taper, -1, 1)),
        turn: clamp(Math.PI * Math.pow(1 / aspect, 1.2), 0.45, Math.PI),  // largest turn per instruction (round: unlimited)
        glide: clamp(Math.pow(1 / aspect, 0.5), 0.6, 1.3),        // how quickly it changes velocity
        absorb: 1 + 0.5 * frill,                                  // ruffles digest faster (more membrane)
        drift: 1 + 0.8 * frill,                                   // and catch more of the current
        upkeep: 0.008 * frill + 0.006 * Math.abs(Math.log(aspect))
      };
      return b._form;
    }
    /* ---------- the evolution atlas ----------
     * Every species gets a page (kept after it dies out), and every "first" the world reaches is written down:
     * the first long body, the first creature to reach the GPU shallows, the first time 100 live at once...
     * Nothing here changes how life works; it only notices. A census runs every 5 seconds of world time. */
    _atlasEntry(sp) {
      if (this.atlas.some(a => a.id === sp.id)) return;
      this.atlas.push({ id: sp.id, name: sp.name, parent: sp.parent, hue: sp.hue, born: sp.born, died: null, peak: 0, peakAt: sp.born, face: sp.founder, regions: [], diet: '' });
      if (this.atlas.length > MAX_ATLAS) { // forget the least notable extinct lines first
        let drop = -1;
        for (let i = 0; i < this.atlas.length; i++) if (this.atlas[i].died !== null && (drop < 0 || this.atlas[i].peak < this.atlas[drop].peak)) drop = i;
        if (drop >= 0) this.atlas.splice(drop, 1);
      }
    }
    _record(kind, text, who = null, species = null, past = false) {
      if (this.records.some(r => r.kind === kind)) return false;
      const before = past || this._censusAt < 0; // found while opening the atlas on an older world: it happened before we were watching
      this.records.push({ kind, time: this.time, species, text, before });
      if (this.records.length > MAX_RECORDS) this.records.shift();
      if (!before) this._emit('milestone', text, who);
      return true;
    }
    /* ---------- stasis: has anything new happened lately? ---------- */
    _stasisCheck(bySp) {
      const S = this.stasis, pop = this.creatures.length, now = this.time;
      if (!pop) return;
      const nm = id => '「' + ((this.speciesOf(id) || {}).name || '?') + '」';
      const shares = [...bySp].map(([id, e]) => [id, Math.round(e.n / pop * 1000) / 1000]).filter(x => x[1] >= 0.02).sort((a, b) => b[1] - a[1]).slice(0, 40);
      const longest = this.creatures.reduce((m, c) => Math.max(m, c.genome.length), 0);
      const living = this.records.some(r => r.kind === 'first-split'); // (a lone byte or cell has nothing to be stuck in yet)
      const big = Math.max(8, pop * 0.05);
      if (!S.primed || !living) { // first look (a new world, or an older one just opened): what is here now is the baseline
        S.primed = true; S.shares = shares; S.longest = longest; S.seen = now; if (!living) S.since = now;
        S.notable = [...bySp].filter(([, e]) => e.n >= big).map(([id]) => id).slice(0, 400); return;
      }
      let why = null;
      const rec = this.records.filter(r => r.time > S.seen && !r.before).pop() || this.chronicle.filter(r => r.time > S.seen).pop();
      if (rec) why = rec.text.replace(/。$/, '');
      const act = [...this.godLog, ...this.lawLog].filter(g => g.time > S.seen).pop();
      if (act) why = (act.source === 'user' ? '你' : act.source.replace(/^agent:/, '')) + (act.power ? '用了「' + POWERS[act.power].name + '」' : '改了定律「' + LAWS[act.law].name + '」');
      for (const [id, e] of bySp) if (e.n >= big && !S.notable.includes(id)) { S.notable.push(id); if (S.notable.length > 400) S.notable.shift(); why = why || `${nm(id)}长成了一支像样的族群（${e.n} 位）`; }
      for (const id of S.notable.slice()) if (!bySp.has(id)) { S.notable.splice(S.notable.indexOf(id), 1); why = why || `${nm(id)}这一支没有了`; }
      if (!why && longest >= S.longest * 1.15 && longest >= S.longest + 6) why = `最长的基因组长到了 ${longest} 个${this.code.unit}`;
      if (!why) { // the mix of branches: half the summed difference in shares (0 = the same, 1 = nothing in common)
        const was = new Map(S.shares), ids = new Set([...was.keys(), ...shares.map(x => x[0])]), now_ = new Map(shares);
        let d = 0, most = null, md = 0;
        for (const id of ids) { const x = Math.abs((was.get(id) || 0) - (now_.get(id) || 0)); d += x; if (x > md) { md = x; most = id; } }
        if (d / 2 >= STASIS_DRIFT) why = `族群的比例变了：${nm(most)}从 ${Math.round((was.get(most) || 0) * 100)}% 变成了 ${Math.round((now_.get(most) || 0) * 100)}%`;
      }
      S.seen = now;
      if (why) { S.since = now; S.why = why.slice(0, 200); S.shares = shares; S.longest = longest; S.next = STASIS_ALERT; return; }
      if (now - S.since >= S.next) {
        S.alerts++; S.next = Math.min(STASIS_MAX, S.next * 2);
        const r = this.stasisReport(), q = Math.round(r.quiet / 60), h = Math.floor(q / 60), m = q % 60;
        this._emit('stasis', `鱼缸已经平静了${h ? ' ' + h + ' 小时' : ''}${m ? ' ' + m + ' 分钟' : ''}：没有新的“第一次”，没有新的一支站稳，族群的比例也没怎么变（上一次变化：${S.why || '开头'}）。也许该上帝出手了。`);
      }
    }
    /** How long the tank has been quiet, why the clock last reset, and a few things the keeper (or an agent) could try. */
    stasisReport() {
      const S = this.stasis, pop = this.creatures.length, nm = id => '「' + ((this.speciesOf(id) || {}).name || '?') + '」';
      const counts = new Map(); for (const c of this.creatures) counts.set(c.species, (counts.get(c.species) || 0) + 1);
      let top = null, tn = 0; for (const [id, n] of counts) if (n > tn) { tn = n; top = id; }
      const sug = [];
      if (pop < 40) sug.push(['feed', '多打打字、点点鼠标喂它们：族群越大，新变化越多。']);
      if (top !== null && tn / Math.max(1, pop) > 0.6) sug.push(['barrier', `用「隔离」在${nm(top)}最密的地方中间划一道墙：被隔开的两半各自变异，久了常常分成两支。`]);
      if (this.map && this.map.zones.some(z => !this.isFound(z.kind, z.index))) sug.push(['bait', '在还没点亮的部件附近「撒饵」，引一支过去开荒。']);
      { const small = [...counts].sort((a, b) => a[1] - b[1]).find(([, n]) => n >= 3);
        if (small && counts.size > 1) sug.push(['favor', `「眷顾」一支小的（比如「${(this.speciesOf(small[0]) || {}).name || '?'}」，${small[1]} 位）：十分钟里吃得更饱、不会被吃，让它有机会长起来。`, small[0]]); }
      if (this.map && this.map.zones.some(z => z.kind === 'gpu' && this.isFound('gpu', z.index)) && this.laws.photonRate > 0) sug.push(['light', '在 GPU 浅滩打一束「光照」，看看有没有一支学会追光。']);
      sug.push(['current', '用「暖流」把一口营养泉挪到别处，逼它们迁移、适应新的水。']);
      return { quiet: this.time - S.since, since: S.since, why: S.why, alerts: S.alerts, threshold: STASIS_ALERT, nextAt: S.since + S.next,
        suggestions: sug.slice(0, 3).map(([key, text, species]) => ({ key, text, species: species === undefined ? null : species })) };
    }
    /* ---------- runaway ---------- */
    _runawayCheck(bySp) {
      const R_ = this.runaway, pop = this.creatures.length, now = this.time, nm = id => '「' + ((this.speciesOf(id) || {}).name || '?') + '」';
      const radii = this.creatures.map(c => this.body(c).radius).sort((a, b) => a - b), median = radii.length ? radii[radii.length >> 1] : 0;
      let big = null; for (const c of this.creatures) if (!big || this.body(c).radius > this.body(big).radius) big = c;
      const maxR = big ? this.body(big).radius : 0;
      R_.samples.push([now, pop, bySp.size, this.predations, Math.round(maxR * 10) / 10]);
      if (R_.samples.length > 61) R_.samples.shift();
      const ago = min => { let best = null; for (const s of R_.samples) if (now - s[0] >= min * 60 - 1) best = s; return best; };
      let top = null, tn = 0, second = 0;
      for (const [id, e] of bySp) { if (e.n > tn) { second = tn; tn = e.n; top = id; } else if (e.n > second) second = e.n; }
      const seen = {}; // kind → [text, species, creature]
      if (pop >= 30 && tn / pop <= 0.5) R_.diverse = true;
      // One branch has (nearly) everything — after the tank has once been mixed (a young tank is all the founder's line)
      if (R_.diverse && pop >= 60 && tn / pop >= 0.7 && second / pop < 0.1) seen.monopoly = [`${nm(top)}已经占了 ${Math.round(tn / pop * 100)}%，其他支都很小`, top, bySp.get(top).any];
      // Falling apart
      const recent = R_.samples.slice(-31), peak = Math.max(...recent.map(s => s[1])), spPeak = Math.max(...R_.samples.map(s => s[2]));
      if (peak >= 60 && pop <= peak * 0.4) seen.collapse = [`半小时里种群从 ${peak} 掉到了 ${pop}`, top, top !== null ? bySp.get(top).any : null];
      else if (spPeak >= 8 && bySp.size <= 2 && pop > 0) seen.collapse = [`物种只剩 ${bySp.size} 个了（一小时里最多时有 ${spPeak} 个）`, top, bySp.get(top).any];
      // A feeding frenzy
      const t10 = ago(10);
      if (t10 && this.predations - t10[3] >= 40 && pop < t10[1] * 0.85) {
        const hunters = new Map(); for (const w of this.foodWeb) if (w[4] >= now - 600) hunters.set(w[0], (hunters.get(w[0]) || 0) + w[2]);
        let h = null, hn = 0; for (const [id, n] of hunters) if (n > hn && bySp.has(id)) { hn = n; h = id; }
        seen.devour = [`十分钟里有 ${this.predations - t10[3]} 只被吞掉，种群从 ${t10[1]} 掉到了 ${pop}${h !== null ? '，吞得最多的是' + nm(h) : ''}`, h, h !== null ? bySp.get(h).any : null];
      }
      // A giant that keeps growing
      if (big && maxR >= 45 && maxR >= median * 3 && t10 && maxR > t10[4] + 0.5) seen.giant = [`${nm(big.species)}里长出了一只巨物：半径 ${Math.round(maxR)}，是普通个体的 ${(maxR / median).toFixed(1)} 倍，还在长`, big.species, big];
      const NEED = { monopoly: 10, collapse: 1, devour: 1, giant: 5 }; // (minutes it must hold before it counts)
      for (const k of Object.keys(RUNAWAY)) {
        if (!seen[k]) { // over: after five quiet minutes the episode ends (and the next one can be raised again)
          if (R_.held[k] !== undefined && now - (R_.info[k] ? R_.info[k].last : 0) >= 300) { delete R_.held[k]; delete R_.info[k]; R_.active = R_.active.filter(x => x !== k); }
          continue;
        }
        if (R_.held[k] === undefined) R_.held[k] = now;
        const [text, species, who] = seen[k];
        R_.info[k] = { text, species: species === null || species === undefined ? null : species, last: now };
        if (R_.active.includes(k) || now - R_.held[k] < NEED[k] * 60 - 1 || (R_.muted[k] || 0) > now) continue;
        R_.active.push(k);
        const msg = `鱼缸开始失衡（${RUNAWAY[k].name}）：${text}。要不要出手，由你决定。`;
        this._emit('runaway', msg, who ? who.id : null, null, species ? [species, species] : null);
        this._tell('runaway', `鱼缸开始失衡（${RUNAWAY[k].name}）：${text}。`, species || null, null, true);
      }
    }
    /** The keeper's answer to a runaway: "let" = let it be (not raised again for three hours). Acting is just using a power. */
    respondRunaway(kind, choice, source = 'user') {
      if (typeof source !== 'string' || !SOURCE_RE.test(source)) return { ok: false, reason: '来源无效' };
      if (!RUNAWAY[kind] || choice !== 'let') return { ok: false, reason: '无效的选择' };
      const R_ = this.runaway;
      if (!R_.active.includes(kind)) return { ok: false, reason: '现在没有这种失衡' };
      R_.muted[kind] = this.time + RUNAWAY_LET; R_.active = R_.active.filter(x => x !== kind);
      this._tell('god', `面对「${RUNAWAY[kind].name}」，${source === 'user' ? '你' : source.slice(6)}选择了随它去。`, R_.info[kind] ? R_.info[kind].species : null, null, true);
      return { ok: true };
    }
    /** What is tipping now, and what could be done about it (with powers only: no law is suggested). */
    runawayReport() {
      const R_ = this.runaway, nm = id => '「' + ((this.speciesOf(id) || {}).name || '?') + '」', out = [];
      const counts = new Map(); for (const c of this.creatures) counts.set(c.species, (counts.get(c.species) || 0) + 1);
      const small = [...counts].filter(([id]) => true).sort((a, b) => a[1] - b[1]).find(([, n]) => n >= 3);
      for (const k of R_.active) {
        const info = R_.info[k] || {}, sp = info.species, ideas = [];
        if (k === 'monopoly') {
          ideas.push(['barrier', `用「隔离」在${nm(sp)}最密的地方划一道墙，把它一分为二：两半各自变异，久了常常分成两支。`, sp]);
          if (small) ideas.push(['favor', `「眷顾」一支小的（比如${nm(small[0])}，${small[1]} 位），给它十分钟喘口气。`, small[0]]);
          ideas.push(['bait', `在远处「撒饵」，引走一群${nm(sp)}，让别的支有地方长。`, sp]);
        } else if (k === 'collapse') {
          if (sp) ideas.push(['favor', `「眷顾」剩下最多的${nm(sp)}：十分钟里不会被吃，吃得更饱。`, sp]);
          ideas.push(['bait', '在它们身边「撒饵」。', sp]);
          ideas.push(['feed', '多打打字、点点鼠标喂它们。']);
        } else if (k === 'devour') {
          const prey = new Map(); for (const w of this.foodWeb) if (w[4] >= this.time - 600) prey.set(w[1], (prey.get(w[1]) || 0) + w[2]);
          let pz = null, pn = 0; for (const [id, n] of prey) if (n > pn && counts.has(id)) { pn = n; pz = id; }
          if (pz !== null) ideas.push(['favor', `「眷顾」被吃得最多的${nm(pz)}：十分钟里它们不会被吞。`, pz]);
          if (sp) ideas.push(['barrier', `用「隔离」把猎手${nm(sp)}隔开。`, sp]);
          ideas.push(['current', '用「暖流」把营养泉挪走，让它们散开。']);
        } else if (k === 'giant') {
          ideas.push(['barrier', `用「隔离」把那只巨物圈在一边。`, sp]);
          if (small) ideas.push(['favor', `「眷顾」一支小的（比如${nm(small[0])}）。`, small[0]]);
          ideas.push(['bait', '在别处「撒饵」，把小个子们引开。']);
        }
        out.push({ kind: k, name: RUNAWAY[k].name, text: info.text || '', species: sp === undefined ? null : sp, since: R_.held[k], suggestions: ideas.slice(0, 3).map(([key, text, species]) => ({ key, text, species: species === undefined ? null : species })) });
      }
      return { active: out };
    }
    /* ---------- the chronicle ---------- */
    /** Write a turn of the story. Urgent ones (a takeover, a death, a comeback, a hunt) always; slower news at most once a minute. */
    _tell(kind, text, species, who = null, urgent = false) {
      if (!urgent && this.time - this.story.lastAt < 60) return false;
      this.story.lastAt = this.time;
      this.chronicle.push({ time: this.time, kind, text, species: species || null });
      if (this.chronicle.length > MAX_CHRONICLE) this.chronicle.shift();
      this._emit('story', text, who ? who.id : null, null, species ? [species, species] : null);
      return true;
    }
    placeOf(x, y) {
      if (!this.map) return '水里';
      if (this.map.dead.some(d => (x - d.x) ** 2 + (y - d.y) ** 2 < d.r * d.r)) return '死水里';
      if (this.map.reefs.some(r => (x - r.x) ** 2 + (y - r.y) ** 2 < (r.r + 90) ** 2)) return '暗礁边';
      const z = this.zoneAt(x, y);
      return z ? PLACE_NAMES[z.kind] : '两片水域之间';
    }
    _storyFall(a) {
      const lived = this.time - a.born, last = this._lastDeath.get(a.id);
      if (a.peak < 30 && !(lived >= 3600 && a.peak >= 10)) return;
      const at = last && this.placeOf(last.x, last.y), where = last ? (last.eaten ? '，最后一只被吞掉了' : '，最后一只死在' + (/^[A-Za-z]/.test(at) ? ' ' : '') + at) : '';
      this._tell('fall', `「${a.name}」这一支没有了：延续了 ${span(lived)}，最多时有 ${a.peak} 位${where}。`, a.id, null, true);
      if (this.story.leader === a.id) this.story.leader = null;
    }
    _storyCensus(bySp) {
      const T = this.story, pop = this.creatures.length, nm = id => '「' + ((this.speciesOf(id) || {}).name || '?') + '」';
      if (!pop) return;
      if (!T.primed) { // first look (a new world, or an older one just opened): what is here now is not news
        T.primed = true;
        for (const [id, e] of bySp) for (const r of Object.keys(e.inRegion)) T.went.push(id + ':' + r, '*:' + r);
        let first = null; for (const id of bySp.keys()) { const sp = this.speciesOf(id); if (sp && (!first || sp.born < first.born)) first = sp; }
        while (first && T.aged < LINE_AGES.length && this.time - first.born >= LINE_AGES[T.aged]) T.aged++;
        return;
      }
      // Who is biggest now (a takeover needs a real lead, and the old leader to have held on a while)
      let top = null, tn = 0, second = 0;
      for (const [id, e] of bySp) { if (e.n > tn) { second = tn; tn = e.n; top = id; } else if (e.n > second) second = e.n; }
      if (T.leader === null || !bySp.has(T.leader)) { if (tn >= 20) { T.leader = top; T.since = this.time; } }
      else if (top !== T.leader && tn >= 30 && tn >= (bySp.get(T.leader).n) * 1.15) {
        const held = this.time - T.since, old = T.leader;
        T.leader = top; T.since = this.time;
        if (held >= 600) this._tell('leader', `${nm(top)}取代${nm(old)}，成了鱼缸里最大的一支（${tn} 位）。${nm(old)}当了 ${span(held)}的老大。`, top, bySp.get(top).any, true);
      }
      for (const [id, e] of bySp) {
        const sp = this.speciesOf(id); if (!sp) continue;
        const age = this.time - sp.born, a = this.atlas.find(x => x.id === id);
        // Brink and back
        if (a && a.peak >= 20 && e.n <= 3 && !T.low.includes(id)) { T.low.push(id); if (T.low.length > 100) T.low.shift(); }
        if (e.n >= 30 && T.low.includes(id)) { T.low.splice(T.low.indexOf(id), 1); this._tell('comeback', `${nm(id)}一度只剩几只，又重新繁盛起来（${e.n} 位）。`, id, e.any, true); }
        // Moving into new water (not where it was born: regions seen in its first minute count as home)
        for (const [r, n] of Object.entries(e.inRegion)) {
          const key = id + ':' + r;
          if (T.went.includes(key)) continue;
          if (!T.went.includes('*:' + r)) { T.went.push('*:' + r, key); continue; } // (the first to get there at all: that is a discovery, already in the atlas)
          if (age < 60 || r === 'mem' && age < 600) { T.went.push(key); continue; }
          if (n >= 5 && e.n >= 10) {
            if (this._tell('move', `${nm(id)}有一群游进了${/^[A-Za-z]/.test(PLACE_NAMES[r]) ? ' ' : ''}${PLACE_NAMES[r]}${r === 'dead' ? '，在那里住了下来' : ''}，这是这一支第一次到那里。`, id, this.creatures.find(c => c.species === id && (r === 'dead' ? true : (this.zoneAt(c.x, c.y) || {}).kind === r)) || e.any)) {
              T.went.push(key); if (T.went.length > 400) T.went.shift();
            }
          }
        }
      }
      // How long the oldest living line has lasted
      let oldest = null; for (const id of bySp.keys()) { const sp = this.speciesOf(id); if (sp && (!oldest || sp.born < oldest.born)) oldest = sp; }
      if (oldest && T.aged < LINE_AGES.length && this.time - oldest.born >= LINE_AGES[T.aged]) {
        if (this._tell('age', `${nm(oldest.id)}已经延续了 ${span(LINE_AGES[T.aged])}，是现在活着的最古老的一支（${bySp.get(oldest.id).n} 位）。`, oldest.id, bySp.get(oldest.id).any)) T.aged++;
      }
    }
    _census() {
      const firstRun = this._censusAt < 0;
      this._censusAt = firstRun ? -1 : this.time;
      const C = this.code, bySp = new Map(), sp = id => this.speciesOf(id), nm = c => '「' + ((sp(c.species) || {}).name || '?') + '」';
      let maxGen = 0, maxBits = 0;
      const once = (kind, test, text) => { if (this.records.some(r => r.kind === kind)) return; const c = this.creatures.find(test); if (c) this._record(kind, text(c), c.id, c.species); };
      for (const c of this.creatures) {
        let e = bySp.get(c.species);
        if (!e) bySp.set(c.species, e = { n: 0, genomes: new Map(), regions: new Set(), income: {}, inRegion: {}, any: c });
        e.n++; e.genomes.set(c.genome, (e.genomes.get(c.genome) || 0) + 1);
        for (const k in c.income) e.income[k] = (e.income[k] || 0) + c.income[k];
        if (this.map) {
          const z = this.zoneAt(c.x, c.y), dead = this.map.dead.some(d => (c.x - d.x) ** 2 + (c.y - d.y) ** 2 < d.r * d.r);
          if (z) { e.regions.add(z.kind); e.inRegion[z.kind] = (e.inRegion[z.kind] || 0) + 1; }
          if (dead) { e.regions.add('dead'); e.inRegion.dead = (e.inRegion.dead || 0) + 1; }
        }
        maxGen = Math.max(maxGen, c.generation); maxBits = Math.max(maxBits, c.genome.length * C.bits);
      }
      for (const a of this.atlas) {
        const e = bySp.get(a.id);
        if (!e) {
          if (a.died === null && (a.peak > 0 || firstRun)) { a.died = this.time; if (!firstRun) this._storyFall(a); }
          continue;
        } // (peak 0: gone before the atlas began)
        a.died = null;
        if (e.n > a.peak) { // a new high: remember what the species looked like then
          a.peak = e.n; a.peakAt = this.time;
          let best = a.face, bn = 0; for (const [g, n] of e.genomes) if (n > bn) { bn = n; best = g; }
          a.face = best; a.diet = dietOf(e.income).label;
        }
        for (const r of e.regions) if (!a.regions.includes(r)) a.regions.push(r);
      }
      // Firsts. Thresholds are round numbers; the words are ours, the events are theirs.
      // (On an older world some firsts are already in the past: anything beyond generation 1 means someone has divided.)
      if (this.creatures.some(c => c.generation > 1) || this.ancestry.length) this._record('first-split', '第一次分裂：一个生命变成了两个。');
      const child = this.species.find(x => x.parent !== null);
      if (child) this._record('first-species', '第一个新物种诞生了：「' + child.name + '」。', null, child.id);
      const pop = this.creatures.length, alive = bySp.size;
      for (const n of [10, 50, 100, 200, 400]) if (pop >= n) this._record('pop-' + n, `第一次有 ${n} 个生命同时活在水里。`);
      for (const n of [10, 50, 100, 200]) if (maxGen >= n) { const c = this.creatures.find(x => x.generation >= n); this._record('gen-' + n, `血脉传到了第 ${n} 代：${nm(c)}。`, c.id, c.species); }
      for (const n of [2, 5, 10, 20]) if (alive >= n) this._record('species-' + n, `第一次有 ${n} 个物种同时存在。`);
      for (const n of [32, 64, 128, 256, 512]) if (maxBits >= n) { const c = this.creatures.find(x => x.genome.length * C.bits >= n); this._record('genome-' + n, `基因组第一次长过 ${n} 比特：${nm(c)}。`, c.id, c.species); }
      const grown = c => c.age > 5, body = c => this.body(c);
      once('form-long', c => grown(c) && body(c).shape.aspect > 1.4, c => `第一个长梭形的身体出现了：${nm(c)}。`);
      once('form-wide', c => grown(c) && body(c).shape.aspect < 0.72, c => `第一个扁圆盘一样的身体出现了：${nm(c)}。`);
      once('form-frill', c => grown(c) && body(c).shape.frill > 0.45, c => `第一圈深深的褶边长了出来：${nm(c)}。`);
      once('form-pointed', c => grown(c) && body(c).shape.taper > 0.5, c => `第一个前端尖尖的身体出现了：${nm(c)}。`);
      once('organ-eye', c => grown(c) && body(c).count.SENSE >= 1, c => `第一只眼点睁开了：${nm(c)}。`);
      once('organ-eyes3', c => grown(c) && body(c).count.SENSE >= 3, c => `第一次有生物长出三只以上的眼点：${nm(c)}。`);
      once('organ-fin', c => grown(c) && body(c).count.FIN >= 1, c => `第一根鳍摆动起来：${nm(c)}。`);
      once('organ-fins3', c => grown(c) && body(c).count.FIN >= 3, c => `第一次有生物长出三根以上的鳍：${nm(c)}。`);
      once('reach', c => c.reach > 40, c => `第一次有生物伸出长长的伪足去够食物：${nm(c)}。`);
      once('elder', c => c.elder, c => `第一个活到老年的生命：${nm(c)}。`);
      const share = (c, k) => { let t = 0; for (const v of Object.values(c.income)) t += v; return t > 40 ? (c.income[k] || 0) / t : 0; };
      once('diet-active', c => share(c, 'active') > 0.5, c => `第一个主动出击、靠抓取为生的生命：${nm(c)}。`);
      once('diet-flesh', c => share(c, 'flesh') > 0.3, c => `第一个以同类遗骸为食的生命：${nm(c)}。`);
      once('diet-photon', c => share(c, 'photon') > 0.4, c => `第一个追着光过活的生命：${nm(c)}。`);
      once('diet-dust', c => share(c, 'dust') > 0.3, c => `第一个靠吃光尘过活的生命：${nm(c)}。`);
      once('diet-prey', c => share(c, 'prey') > 0.3, c => `第一个以捕食为生的生命：${nm(c)}。`);
      once('ceiling', c => c.genome.length >= this.code.maxLen, c => `第一次有基因组长到了 ${this.code.maxLen} 个${this.code.unit}：这是为了让电脑算得动才设的一道安全网，${nm(c)}顶到了它。`);
      if (!firstRun) this._storyCensus(bySp);
      if (!firstRun && this.time - (this.runaway.samples.length ? this.runaway.samples[this.runaway.samples.length - 1][0] : -1e9) >= 60) this._runawayCheck(bySp);
      this._stasisCheck(bySp);
      if (this.map) {
        once('dead-water', c => this.map.dead.some(d => (c.x - d.x) ** 2 + (c.y - d.y) ** 2 < d.r * d.r), c => `第一次有生命游进了死水：${nm(c)}。`);
        once('hot-spring', c => this.map.springs.some(s => this._load('cores', s.core) > 0.75 && (c.x - s.x) ** 2 + (c.y - s.y) ** 2 < 140 * 140), c => `第一次有生命待在最忙的核心温泉旁：${nm(c)}。`);
      }
      if (firstRun) this._censusAt = this.time;
    }
    _newSpecies(genome, parentSpecies) {
      const id = this.species.length ? this.species[this.species.length - 1].id + 1 : 1;
      const parent = parentSpecies ? this.species.find(s => s.id === parentSpecies) : null;
      const hue = parent ? (parent.hue + 40 + this._range(0, 200)) % 360 : 168;
      const sp = { id, name: this.lineage === '微光' ? speciesName(id) : id === 1 ? this.lineage : this.lineage + '-' + GREEK[(id - 1) % 24] + (id > 24 ? Math.ceil(id / 24) : ''), founder: genome, parent: parentSpecies, hue, born: this.time };
      this.species.push(sp);
      this._atlasEntry(sp);
      if (this.species.length > MAX_SPECIES) {
        const alive = new Set(this.creatures.map(c => c.species));
        const drop = this.species.findIndex(s => !alive.has(s.id) && s.id !== id);
        if (drop !== -1) this.species.splice(drop, 1);
      }
      return sp;
    }
    speciesOf(id) { return this.species.find(s => s.id === id) || null; }

    _createCreature(x, y, genome, generation, parentId, species, mutations) {
      return {
        id: this._nextId++, parentId, species, genome, born: this.time, x, y, vx: 0, vy: 0,
        heading: this._range(0, TAU), thrust: 0, radius: this.code.bodyOf(genome).radius, energy: 40, age: 0,
        lifespan: 3600 * this.code.bodyOf(genome).life * this._range(0.8, 1.2), phase: this._range(0, TAU), state: 'drift', generation,
        splitProgress: 0, eaten: 0, children: 0, pc: 0, tickTimer: this._range(0, TICK), transferCooldown: 120,
        fade: 0, elder: false, mutations, reach: 0, held: [], flash: 0,
        income: { plankton: 0, photon: 0, dust: 0, flesh: 0, prey: 0, care: 0, active: 0, passive: 0 }
      };
    }
    _emit(type, text, who = null, kin = null, sp = null) { const e = { type, text, time: this.time, who, kin }; if (sp) e.sp = sp; this._events.push(e); if (this._events.length > 200) this._events.shift(); }
    _effect(type, x, y, hue, life) { this.effects.push({ type, x, y, hue, age: 0, life }); if (this.effects.length > 300) this.effects.shift(); }

    /* ---------- replication with errors ---------- */
    _replicate(genome, ms = this._mutScale) {
      const C = this.code, S = C.symbols, bits = C.bits;
      let g = genome;
      const notes = [];
      const len0 = g.length;
      // Point substitutions (rates are per bit, so every alphabet carries the same error per unit of information).
      // Flipping a symbol's top bit is the "transition" (A<->G, C<->T in carbon) and is twice as likely as the others.
      let out = '';
      for (let i = 0; i < g.length; i++) {
        let b = g[i];
        if (this._random() < 0.005 * bits * ms) {
          const tr = C.transition(b);
          let nb = tr;
          if (S.length > 2 && this._random() >= 2 / 3) { const others = S.split('').filter(x => x !== b && x !== tr); nb = others[this._int(others.length)]; }
          notes.push({ kind: 'point', pos: i + 1, from: b, to: nb });
          b = nb;
        }
        out += b;
      }
      g = out;
      // Small insertions and deletions (frame shifts when not a multiple of a codon).
      if (this._random() < (0.0015 * bits * g.length + 0.004) * ms) {
        const pos = this._int(g.length + 1), base = S[this._int(S.length)];
        g = g.slice(0, pos) + base + g.slice(pos); notes.push({ kind: 'insert', pos: pos + 1, to: base });
      }
      if (g.length > 3 && this._random() < 0.0015 * bits * g.length * ms) {
        const pos = this._int(g.length);
        notes.push({ kind: 'delete', pos: pos + 1, from: g[pos] }); g = g.slice(0, pos) + g.slice(pos + 1);
      }
      // Segment duplication: the main way genomes grow; the spare copy is free to change later.
      if (this._random() < 0.1) {
        const len = 1 + this._int(Math.min(Math.round(18 / bits), g.length)), start = this._int(g.length - len + 1);
        g = g.slice(0, start + len) + g.slice(start, start + len) + g.slice(start + len);
        notes.push({ kind: 'dup', pos: start + 1, end: start + len });
      }
      // Inversion: a segment flipped end to end.
      if (g.length >= 4 && this._random() < 0.01) {
        const len = 2 + this._int(Math.min(Math.round(16 / bits), g.length - 1)), start = this._int(g.length - len + 1);
        g = g.slice(0, start) + g.slice(start, start + len).split('').reverse().join('') + g.slice(start + len);
        notes.push({ kind: 'invert', pos: start + 1, end: start + len });
      }
      if (g.length > C.maxLen) g = g.slice(0, C.maxLen);
      if (!g.length) g = genome;
      if (!notes.length) return { genome: g, notes: [] };
      const before = C.translate(genome).join(','), after = C.translate(g).join(',');
      const silent = before === after;
      const frame = notes.some(n => n.kind === 'insert' || n.kind === 'delete') && (g.length - len0) % C.codonLen !== 0;
      return { genome: g, notes: notes.map(n => ({ ...n, silent, frame })) };
    }
    static describeMutation(n) {
      const tail = n.silent ? '（沉默，行为没变）' : n.frame ? '（移码，后面全读歪了）' : '（行为改变）';
      if (n.kind === 'point') return '第 ' + n.pos + ' 位 ' + n.from + '→' + n.to + tail;
      if (n.kind === 'insert') return '第 ' + n.pos + ' 位插入 ' + n.to + tail;
      if (n.kind === 'delete') return '第 ' + n.pos + ' 位丢了 ' + n.from + tail;
      if (n.kind === 'dup') return '第 ' + n.pos + '–' + n.end + ' 位被多复制了一份' + tail;
      if (n.kind === 'invert') return '第 ' + n.pos + '–' + n.end + ' 位颠倒了' + tail;
      if (n.kind === 'transfer') return '从邻居那里得到一段 ' + n.to + '，插在第 ' + n.pos + ' 位' + tail;
      return '';
    }
    _assignSpecies(genome, parentSpecies) {
      const sp = this.speciesOf(parentSpecies);
      if (!sp) return this._newSpecies(genome, null).id;
      const edits = editDistance(genome, sp.founder), d = edits / Math.max(genome.length, sp.founder.length), bits = this.code.bits;
      if (genome.length * bits >= 18 && edits * bits >= 12 && d > 0.4) {
        const ns = this._newSpecies(genome, sp.id);
        this._emit('species', '一支血脉和祖先差得太远，成了新的物种「' + ns.name + '」。', null, null);
        this._record('first-species', '第一个新物种诞生了：「' + ns.name + '」，从「' + sp.name + '」分出来。', null, ns.id);
        this._lastNewSpecies = ns.id;
        return ns.id;
      }
      return sp.id;
    }

    /** Add anonymous food. `kind` is only a key category; no keystroke content ever enters the engine.
     *  Kinds behave differently in water, so a typing style shapes the environment. */
    feed(x, y, amount = 1, kind = 'manual') {
      if (![x, y, amount].every(v => typeof v === 'number' && Number.isFinite(v))) return 0;
      const want = clamp(Math.floor(amount), 0, 16);
      // Your food always lands: if the water is full, the oldest drifting plankton makes way.
      for (let over = this.food.length + want - MAX_FOOD; over > 0; over--) {
        let oldest = -1; for (let i = 0; i < this.food.length; i++) if (this.food[i].kind === 'plankton' && (oldest < 0 || this.food[i].age > this.food[oldest].age)) oldest = i;
        if (oldest < 0) break; this.food.splice(oldest, 1);
      }
      const count = Math.min(MAX_FOOD - this.food.length, want);
      const k = FOOD_KINDS.includes(kind) ? kind : (kind === 'input' ? 'letter' : 'manual');
      for (let i = 0; i < count; i++) {
        this.food.push({
          id: this._nextId++, x: clamp(x + this._range(-17, 17), 35, W - 35), y: clamp(y + this._range(-10, 10), 30, H - 110),
          vx: this._range(-3, 3) + (k === 'symbol' ? this._range(-6, 6) : 0), vy: this._range(2.5, 4.5),
          age: 0, life: 120, kind: k, rotation: this._range(0, TAU), v: this._byteFor(k)
        });
      }
      this.totalFed += count;
      return count;
    }
    /** The byte a particle is made of. Typed food only knows its key category: a random byte from that range. */
    _byteFor(kind, hint = 0) {
      switch (kind) {
        case 'letter': return 0x61 + this._int(26);
        case 'digit': return 0x30 + this._int(10);
        case 'space': return [0x20, 0x0a, 0x09][this._int(3)];
        case 'symbol': return SYMBOL_BYTES[this._int(SYMBOL_BYTES.length)];
        case 'click': return 0xc0 + this._int(16);
        case 'light': return 0xe0 + this._int(16);
        case 'photon': return 0xf0 + this._int(16);
        case 'bait': case 'plankton': return this._random() < 0.5 ? hint : hint ^ (1 << this._int(8)); // close to its source
        default: return this._int(256);
      }
    }
    disturb(x, y, strength = 1) {
      if (![x, y, strength].every(v => typeof v === 'number' && Number.isFinite(v))) return false;
      x = clamp(x, 0, W); y = clamp(y, 0, H);
      this._disturbances.push({ x, y, strength: clamp(strength, 0, 3), age: 0, life: 2.2, dx: 0, dy: 0 });
      if (this._disturbances.length > 12) this._disturbances.shift();
      this._effect('ripple', x, y, 180, 2.1);
      return true;
    }
    /** A directed current (e.g. from the mouse wheel): water near (x, y) flows along (dx, dy) for a few seconds. */
    flow(x, y, dx, dy, strength = 1) {
      if (![x, y, dx, dy, strength].every(v => typeof v === 'number' && Number.isFinite(v))) return false;
      const len = Math.hypot(dx, dy); if (len < 1e-6) return false;
      this._disturbances.push({ x: clamp(x, 0, W), y: clamp(y, 0, H), strength: clamp(strength, 0, 3), age: 0, life: 3, dx: dx / len, dy: dy / len });
      if (this._disturbances.length > 12) this._disturbances.shift();
      return true;
    }

    /** Use a god power. Returns { ok, reason?, wait? }. Every use is logged with its source ('user' or 'agent:<name>'). */
    godPower(name, params = {}, source = 'user') {
      if (typeof source !== 'string' || !SOURCE_RE.test(source)) return { ok: false, reason: '来源无效' };
      const def = POWERS[name];
      if (!def) return { ok: false, reason: '没有这种神力' };
      if (this.cooldowns[name] > 0) return { ok: false, reason: '还在冷却', wait: Math.ceil(this.cooldowns[name]) };
      const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
      const p = params && typeof params === 'object' ? params : {};
      let text = '', logged = {};
      if (name === 'bait') {
        if (!num(p.x, 0, W) || !num(p.y, 0, H)) return { ok: false, reason: '位置无效' };
        this.baits.push({ x: p.x, y: p.y, left: 40, acc: 0, v: this._int(256) }); if (this.baits.length > 4) this.baits.shift();
        this._effect('power', p.x, p.y, 42, 4); text = '一把饵料撒进了水里，慢慢沉了下去。'; logged = { x: Math.round(p.x), y: Math.round(p.y) };
      } else if (name === 'current') {
        if (!Number.isInteger(p.vent) || p.vent < 0 || p.vent >= this.vents.length || !num(p.x, 0, W) || !num(p.y, 0, H)) return { ok: false, reason: '参数无效' };
        const v = this.vents[p.vent]; v.tx = clamp(p.x, 200, W - 200); v.ty = clamp(p.y, 200, H - 300);
        if (this.map) { const mem = this.map.zones.find(z => z.kind === 'mem'); v.tx = clamp(p.x, mem.x + 120, mem.x + mem.w - 120); v.ty = clamp(p.y, mem.y + 120, mem.y + mem.h - 120); }
        this._effect('power', p.x, p.y, 40, 4); text = '一股暖流推着营养泉，慢慢向新的地方漂去。'; logged = { vent: p.vent, x: Math.round(p.x), y: Math.round(p.y) };
      } else if (name === 'light') {
        if (!num(p.x, 0, W) || !num(p.y, 0, H)) return { ok: false, reason: '位置无效' };
        this.lights.push({ x: p.x, y: p.y, r: 450, left: 600 }); if (this.lights.length > 3) this.lights.shift();
        this._effect('power', p.x, p.y, 55, 4); text = '一束光照进了水里，那里聚满了光子。'; logged = { x: Math.round(p.x), y: Math.round(p.y) };
      } else if (name === 'barrier') {
        if (![p.x1, p.x2].every(v => num(v, 0, W)) || ![p.y1, p.y2].every(v => num(v, 0, H))) return { ok: false, reason: '位置无效' };
        const len = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
        if (len < 150 || len > 2000) return { ok: false, reason: '屏障太短或太长' };
        this.barriers.push({ x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, left: 1800 }); if (this.barriers.length > 3) this.barriers.shift();
        this._effect('power', (p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2, 180, 4); text = '水里立起了一道光墙，把两边暂时隔开了。';
        logged = { x1: Math.round(p.x1), y1: Math.round(p.y1), x2: Math.round(p.x2), y2: Math.round(p.y2) };
      } else if (name === 'favor') {
        if (!num(p.x, 0, W) || !num(p.y, 0, H)) return { ok: false, reason: '位置无效' };
        let who = null, bd = 140;
        for (const c of this.creatures) { const d = Math.hypot(c.x - p.x, c.y - p.y); if (d < bd) { bd = d; who = c; } }
        if (!who) return { ok: false, reason: '那里没有生命' };
        const sp = who.species, nm = (this.speciesOf(sp) || {}).name || '?';
        this.favors = this.favors.filter(f => f.species !== sp && f.until > this.time);
        this.favors.push({ species: sp, until: this.time + FAVOR_TIME }); if (this.favors.length > 3) this.favors.shift();
        this._effect('power', who.x, who.y, 48, 4);
        text = `「${nm}」受到了眷顾：接下来十分钟，它们不会被吞、不会被吸，吃下去的也更顶饱。`; logged = { x: Math.round(p.x), y: Math.round(p.y), species: sp };
      }
      this.cooldowns[name] = def.cooldown;
      this.godLog.push({ time: this.time, source, power: name, params: logged });
      if (this.godLog.length > 300) this.godLog.shift();
      const who = source === 'user' ? '你' : source.slice(6);
      this._emit('power', who + '使用了「' + def.name + '」：' + text);
      // Facing a runaway, the god's hand is part of the story.
      const facing = this.runaway.active.map(k => RUNAWAY[k].name);
      if (facing.length) this._tell('god', `面对「${facing.join('」「')}」，${who}用了「${def.name}」。`, logged.species || null, null, true);
      return { ok: true };
    }
    isFavored(species) { return this.favors.length > 0 && this.favors.some(f => f.species === species && f.until > this.time); }

    _nearestFood(c, range) {
      let best = null, bd = range;
      gridEach(this._fGrid, c.x, c.y, range, f => { if (f.eaten) return; const d = Math.hypot(f.x - c.x, f.y - c.y); if (d < bd) { bd = d; best = f; } });
      return best;
    }
    _nearestKin(c, range) {
      let best = null, bd = range;
      gridEach(this._cGrid, c.x, c.y, range, o => { if (o === c) return; const d = Math.hypot(o.x - c.x, o.y - c.y); if (d < bd) { bd = d; best = o; } });
      return best;
    }
    /* Climate → physiology. Called whenever the climate changes. */
    _climateDerive() {
      const { temp, murk, flux } = this.climate;
      const digital = this.universe === 'digital'; // (undefined during construction → carbon defaults)
      // In a digital world a busy CPU means less to eat (see step), not hotter water.
      this._metabolism = (digital ? 1 : 0.85 + 0.4 * temp) * (1 + 0.5 * murk); // warm water and low oxygen both raise the cost of living
      this._senseScale = 1 - 0.5 * murk;                          // murky water: shorter sight
      this._mutScale = digital ? 1 : 0.6 + 1.2 * temp;            // heat raises the error rate of copying DNA (digital: bit flips at a steady rate)
      this._transferScale = 0.5 + 2 * flux;                       // more foreign DNA drifting in the water
    }
    _turbulence(x, y) {
      const t = this.time;
      return { x: Math.sin(y * 0.004 + t * 0.9) + Math.sin(x * 0.0031 - t * 1.3), y: Math.cos(x * 0.0042 - t * 0.8) + Math.sin(y * 0.0023 + t * 1.1) };
    }
    _pushOutOfBarriers(o, radius) {
      for (const w of this.barriers) {
        const ex = w.x2 - w.x1, ey = w.y2 - w.y1, l2 = ex * ex + ey * ey;
        const t = clamp(((o.x - w.x1) * ex + (o.y - w.y1) * ey) / l2, 0, 1);
        const px = w.x1 + ex * t, py = w.y1 + ey * t, dx = o.x - px, dy = o.y - py, d = Math.hypot(dx, dy), min = radius + 5;
        if (d < min) {
          const nx = d > 1e-6 ? dx / d : -ey / Math.sqrt(l2), ny = d > 1e-6 ? dy / d : ex / Math.sqrt(l2);
          o.x = px + nx * min; o.y = py + ny * min;
          const vn = o.vx * nx + o.vy * ny; if (vn < 0) { o.vx -= 1.6 * vn * nx; o.vy -= 1.6 * vn * ny; }
        }
      }
    }
    ventPosition(v, t = this.time) {
      const x = v.cx + Math.sin(t * v.fx * TAU + v.phase) * v.ax, y = v.cy + Math.cos(t * v.fy * TAU + v.phase * 1.3) * v.ay;
      if (this.map) { const b = this._basinOf(this.vents.indexOf(v)); return { x: clamp(x, b.x0, b.x1), y: clamp(y, b.y0, b.y1) }; }
      return { x: clamp(x, 80, W - 80), y: clamp(y, 80, H - 160) };
    }

    /* ---------- the hardware map in the world ---------- */
    /** Put the world on a map of this computer (or a changed computer). Returns what changed. */
    setMap(raw) {
      if (raw === null) { // back to open water
        if (!this.map) return { ok: true, changed: false };
        this.map = null; this._heat = null; this.discovered = [];
        this._emit('terrain', '地形慢慢沉了下去，水又连成了一片。');
        return { ok: true, changed: true };
      }
      let m;
      try { m = checkMap(raw); } catch (err) { return { ok: false, reason: err.message }; }
      if (this.map && this.map.fingerprint === m.fingerprint) return { ok: true, changed: false };
      const first = !this.map, keep = new Set(this.discovered);
      this.map = m; this._heatAt = -1e9; this._gapCache = null;
      if (this.story) this.story.primed = false; // (new terrain: where everyone now stands is the new baseline, not a migration)
      // Exploration. A brand-new world knows only the memory sea; an older world also knows wherever its creatures
      // already are (those finds are history, not news). A changed computer keeps the parts that still exist.
      const fresh = this.time < 5 && this.creatures.length <= 1;
      this.discovered = ['mem0', ...m.zones.map(z => z.kind + z.index).filter(k => keep.has(k) && k !== 'mem0')];
      const mem = m.zones.find(z => z.kind === 'mem');
      this._exploreRect(mem.x, mem.y, mem.w, mem.h);
      if (!fresh) for (const c of this.creatures) { this._exploreAround(c.x, c.y, 2); const z = this.zoneAt(c.x, c.y); if (z) this._discover(z, c, true); }
      for (let i = 0; i < this.vents.length; i++) { const v = this.vents[i], b = this._basinOf(i); v.cx = (b.x0 + b.x1) / 2; v.cy = (b.y0 + b.y1) / 2; v.ax = Math.min(v.ax, (b.x1 - b.x0) / 2); v.ay = Math.min(v.ay, (b.y1 - b.y0) / 2); v.tx = null; v.ty = null; }
      // A world that has only just begun: its first creature wakes in the memory sea, where every world starts,
      // beside a nutrient vent (a single byte cannot swim far to find one).
      if (fresh && first) for (const c of this.creatures) { const p = this.ventPosition(this.vents[0]); c.x = p.x; c.y = p.y; c.vx = c.vy = 0; }
      for (const c of this.creatures) for (let k = 0; k < 3; k++) this._pushOutOfMap(c, c.radius);
      this._emit('terrain', (first ? '鱼缸照着这台电脑的样子长出了地形：' : '电脑变了，地形也跟着变了：') + describeMap(m) + '。');
      return { ok: true, changed: true, first };
    }
    /* ---------- exploration ---------- */
    isFound(kind, index) { return !this.map || this.discovered.includes(kind + index); }
    _exploreRect(x, y, w, h) {
      for (let gy = Math.max(0, Math.floor(y / FOG)); gy < Math.min(FOG_ROWS, Math.ceil((y + h) / FOG)); gy++)
        for (let gx = Math.max(0, Math.floor(x / FOG)); gx < Math.min(FOG_COLS, Math.ceil((x + w) / FOG)); gx++) this.explored[gx + gy * FOG_COLS] = 1;
    }
    _exploreAround(x, y, r) {
      const cx = Math.floor(x / FOG), cy = Math.floor(y / FOG);
      for (let gy = cy - r; gy <= cy + r; gy++) for (let gx = cx - r; gx <= cx + r; gx++)
        if (gx >= 0 && gy >= 0 && gx < FOG_COLS && gy < FOG_ROWS && (gx - cx) ** 2 + (gy - cy) ** 2 <= r * r + 1) this.explored[gx + gy * FOG_COLS] = 1;
    }
    /** Every half second: the water around each creature is explored; entering a new part of the computer finds it. */
    _explore() {
      this._exploreAt = this.time;
      for (const c of this.creatures) {
        if (c.age < 1) continue;
        this._exploreAround(c.x, c.y, 1);
        const z = this.zoneAt(c.x, c.y);
        if (z && !this.discovered.includes(z.kind + z.index)) this._discover(z, c, false);
      }
    }
    _discover(z, c, past) {
      const key = z.kind + z.index; if (this.discovered.includes(key)) return;
      this.discovered.push(key);
      const P = this.map.profile, names = { cpu: '核心温泉', gpu: 'GPU 浅滩', disk: '硬盘水道', net: '网络海峡', mem: '内存之海' };
      const nth = (z.kind === 'disk' || z.kind === 'net' || (z.kind === 'gpu' && P.gpus.length > 1)) ? ` ${z.index + 1}` : '';
      const what = names[z.kind] + nth, sp = c ? (this.speciesOf(c.species) || {}).name : null;
      const wakes = { cpu: '温泉开始冒出东西了。', gpu: '浅滩亮了起来，光照进了水里。', net: '海峡通了，外面的字节会随水流进来。', disk: '', mem: '' }[z.kind];
      this._record('found-' + key, `${what}${nth ? ' ' : ''}被发现了${sp ? '：最先游进去的是「' + sp + '」' : ''}。${wakes}`, c ? c.id : null, c ? c.species : null, past);
    }
    /** Which part of the computer a point is in: { kind, index, ... } or null. */
    zoneAt(x, y) {
      if (!this.map) return null;
      for (const z of this.map.zones) if (x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h) return z;
      return null;
    }
    _load(kind, i) { const a = this.loads[kind]; return a && a[i] !== undefined ? a[i] : 0; }
    _basinOf(i) {
      const mem = this.map.zones.find(z => z.kind === 'mem'), k = ((i % mem.basins) + mem.basins) % mem.basins;
      return { x0: mem.x + 140, x1: mem.x + mem.w - 140, y0: mem.y + mem.h * k / mem.basins + 110, y1: mem.y + mem.h * (k + 1) / mem.basins - 110 };
    }
    _pickZone(kind, weight) {
      let total = 0; const zs = this.map.zones.filter(z => z.kind === kind), ws = zs.map((z, i) => { const w = Math.max(0, weight(z, z.index)); total += w; return w; });
      if (!zs.length || total <= 0) return null;
      let pick = this._random() * total;
      for (let i = 0; i < zs.length; i++) { pick -= ws[i]; if (pick <= 0) return zs[i]; }
      return zs[zs.length - 1];
    }
    /** The openings in the floor of a GPU's shallows (cached per map). */
    _gapsBelow(z) {
      this._gapCache = this._gapCache && this._gapCache.map === this.map ? this._gapCache : { map: this.map, byZone: new Map() };
      let gaps = this._gapCache.byZone.get(z);
      if (!gaps) {
        const floor = this.map.walls.filter(w => w[1] === z.y + z.h && w[3] === z.y + z.h).map(w => [Math.min(w[0], w[2]), Math.max(w[0], w[2])]).sort((a, b) => a[0] - b[0]);
        gaps = []; let x = z.x;
        for (const [a, b] of floor) { if (a > x + 10 && a <= z.x + z.w) gaps.push({ x0: Math.max(x, z.x), x1: Math.min(a, z.x + z.w) }); x = Math.max(x, b); }
        if (x < z.x + z.w - 10) gaps.push({ x0: x, x1: z.x + z.w });
        this._gapCache.byZone.set(z, gaps);
      }
      return gaps;
    }
    _pickSpring(weight) {
      const sp = this.map.springs; if (!sp.length) return null;
      let total = 0; const ws = sp.map(s => { const w = Math.max(0, weight(s.core)) * s.heat; total += w; return w; });
      if (total <= 0) return null;
      let pick = this._random() * total;
      for (let i = 0; i < sp.length; i++) { pick -= ws[i]; if (pick <= 0) return sp[i]; }
      return sp[sp.length - 1];
    }
    /** Water temperature from the springs: each busy core warms the water around it. Refreshed once a second on a coarse grid. */
    localTemp(x, y) {
      if (!this.map) return this.climate.temp;
      const G = 150, cols = Math.ceil(W / G), rows = Math.ceil(H / G);
      if (!this._heat || this.time - this._heatAt >= 1) {
        this._heat = this._heat || new Float32Array(cols * rows); this._heatAt = this.time;
        const sp = this.map.springs, loads = sp.map(s => this._load('cores', s.core) * s.heat);
        const mean = loads.length ? loads.reduce((a, b) => a + b, 0) / loads.length : this.climate.temp;
        // Near the springs the water takes the temperature of the nearest cores; far away, a milder share of the average.
        for (let gy = 0; gy < rows; gy++) for (let gx = 0; gx < cols; gx++) {
          const cx = (gx + 0.5) * G, cy = (gy + 0.5) * G; let wsum = 0, hsum = 0;
          for (let i = 0; i < sp.length; i++) { const dx = cx - sp[i].x, dy = cy - sp[i].y, d2 = dx * dx + dy * dy; if (d2 < 640000) { const w = Math.exp(-d2 / 135200); wsum += w; hsum += w * loads[i]; } }
          const near = Math.min(1, wsum), local = wsum > 0 ? hsum / wsum : 0;
          this._heat[gx + gy * cols] = clamp((1 - near) * 0.85 * mean + near * (0.15 + 1.1 * local), 0, 1);
        }
      }
      return this._heat[clamp(Math.floor(x / G), 0, cols - 1) + clamp(Math.floor(y / G), 0, rows - 1) * cols];
    }
    _glareAt(x, y) {
      const z = this.zoneAt(x, y);
      if (!z || z.kind !== 'gpu') return { level: 0, depth: 1 };
      return { level: z.light * this._load('gpus', z.index), depth: (y - z.y) / z.h };
    }
    /** Everything local about a point of water: how warm, how stirred, which way it flows, whether it is dead. */
    _placeAt(x, y) {
      const z = this.zoneAt(x, y), digital = this.universe === 'digital', murk = this.climate.murk;
      let turb = 0, flowX = 0, flowY = 0, dead = false;
      if (z && z.kind === 'disk') {
        const load = this._load('disks', z.index), v = z.flow * (0.35 + 0.65 * load), dir = Math.sign(z.outX - z.inX);
        turb = Math.max(0, load - 0.15) * (z.media === 'hdd' ? 1.3 : 1);
        // Full current on the reach between the two openings; beyond them the ends are quiet backwaters.
        const lo = Math.min(z.inX, z.outX), hi = Math.max(z.inX, z.outX);
        const reach = x < lo ? Math.max(0, 1 - (lo - x) / 350) : x > hi ? Math.max(0, 1 - (x - hi) / 350) : 1;
        flowX = dir * v * reach;
        // At the outlet the water rises out of the river; at the inlet it comes down into it.
        const nearOut = Math.max(0, 1 - Math.abs(x - z.outX) / 300), nearIn = Math.max(0, 1 - Math.abs(x - z.inX) / 300);
        if (nearOut > 0) { flowY -= v * 1.1 * nearOut; flowX *= 1 - 0.7 * nearOut; }
        if (nearIn > 0) flowY += v * 0.5 * nearIn * ((z.y + z.h - y) / z.h);
        if (z.media === 'hdd') flowY += Math.sin(x / 280 + this.time * 0.2) * z.flow * 0.25 * reach; // an old spinning disk's river meanders
        for (const d of this.map.dead) if (d.disk === z.index && (x - d.x) ** 2 + (y - d.y) ** 2 < d.r * d.r) { dead = true; break; }
        if (dead) { turb = 0; flowX = 0; flowY = 0; }
      } else if (z && z.kind === 'net' && z.up) {
        const level = this._load('nets', z.index);
        flowX = -40 * level * (z.wifi ? 0.7 + 0.6 * Math.abs(Math.sin(this.time * 1.7 + y * 0.01)) : 1); // Wi-Fi gusts, a cable flows steadily
        turb = z.wifi ? level * 0.5 : 0;
      }
      // The buses: through every other opening the water sways back and forth, a slow tide of traffic between two parts.
      // Whoever drifts close to an opening is sometimes carried through it; so the more of them there are, and the
      // further they spread, the sooner the next part of the computer is found. (Nothing pulls them out of the middle
      // of the sea: an earlier version also turned the whole sea slowly, and young populations, swept away from their
      // food, stayed at a handful.)
      if (!dead) for (const g of this._busGaps()) {
        if (x < g.x0 || x > g.x1 || y < g.y0 || y > g.y1) continue;
        const along = g.h ? x - g.mid : y - g.mid, perp = g.h ? y - g.at : x - g.at;
        const k = (1 - Math.abs(perp) / TIDE_REACH) * Math.min(1, (g.len / 2 + 60 - Math.abs(along)) / 120), tide = TIDE * Math.sin(this.time * TAU / TIDE_PERIOD + g.phase) * k;
        if (g.h) flowY += tide; else flowX += tide;
      }
      // Just above a river's openings: an upwelling over the outlet, a gentle downdraught over the inlet.
      if (!dead) for (const d of this.map.zones) {
        if (d.kind !== 'disk' || y > d.y || y < d.y - 320) continue;
        const v = d.flow * (0.35 + 0.65 * this._load('disks', d.index)), fall = 1 - (d.y - y) / 320;
        const o = Math.max(0, 1 - Math.abs(x - d.outX) / 240), n = Math.max(0, 1 - Math.abs(x - d.inX) / 240);
        flowY += (-v * 0.9 * o + v * 0.45 * n) * fall;
      }
      const temp = this.localTemp(x, y);
      const metabolism = (digital ? 1 : 0.85 + 0.4 * temp) * (1 + 0.5 * murk) * (dead ? 1.5 : 1); // dead water is stale: living there costs more
      return { zone: z, temp, turb, flowX, flowY, dead, metabolism };
    }
    /** The openings between collinear pieces of wall (except a river's own inlet and outlet), once per map. */
    _busGaps() {
      if (this._busCache && this._busCache.map === this.map) return this._busCache.gaps;
      const lines = new Map(), gaps = [];
      for (const w of this.map.walls) {
        const h = w[1] === w[3]; if (!h && w[0] !== w[2]) continue;
        const key = (h ? 'h' : 'v') + (h ? w[1] : w[0]); if (!lines.has(key)) lines.set(key, []);
        lines.get(key).push(h ? [Math.min(w[0], w[2]), Math.max(w[0], w[2])] : [Math.min(w[1], w[3]), Math.max(w[1], w[3])]);
      }
      for (const [key, segs] of lines) {
        const h = key[0] === 'h', at = +key.slice(1);
        if (h && this.map.zones.some(z => z.kind === 'disk' && z.y === at)) continue;
        segs.sort((p, q) => p[0] - q[0]);
        let end = segs[0][1];
        for (let i = 1; i < segs.length; i++) {
          const a = end, b = segs[i][0]; end = Math.max(end, segs[i][1]); if (b - a <= 80) continue;
          const mid = (a + b) / 2, len = b - a, ext = len / 2 + 60;
          gaps.push({ h, at, mid, len, phase: (hashStr(key + ':' + mid) % 628) / 100,
            x0: h ? mid - ext : at - TIDE_REACH, x1: h ? mid + ext : at + TIDE_REACH, y0: h ? at - TIDE_REACH : mid - ext, y1: h ? at + TIDE_REACH : mid + ext });
        }
      }
      this._busCache = { map: this.map, gaps };
      return gaps;
    }
    /** Walls and reefs near a point, from a coarse index built once per map (a 300 px grid). */
    _wallsNear(x, y) {
      let g = this._wallIdx;
      if (!g || g.map !== this.map) {
        const C = 300, M = 110, cols = Math.ceil(W / C), rows = Math.ceil(H / C), walls = Array.from({ length: cols * rows }, () => []), reefs = Array.from({ length: cols * rows }, () => []);
        const add = (list, item, x0, y0, x1, y1) => {
          for (let gy = clamp(Math.floor((y0 - M) / C), 0, rows - 1); gy <= clamp(Math.floor((y1 + M) / C), 0, rows - 1); gy++)
            for (let gx = clamp(Math.floor((x0 - M) / C), 0, cols - 1); gx <= clamp(Math.floor((x1 + M) / C), 0, cols - 1); gx++) list[gx + gy * cols].push(item);
        };
        for (const w of this.map.walls) add(walls, w, Math.min(w[0], w[2]), Math.min(w[1], w[3]), Math.max(w[0], w[2]), Math.max(w[1], w[3]));
        for (const r of this.map.reefs) add(reefs, r, r.x - r.r, r.y - r.r, r.x + r.r, r.y + r.r);
        g = this._wallIdx = { map: this.map, C, cols, rows, walls, reefs };
      }
      const i = clamp(Math.floor(x / g.C), 0, g.cols - 1) + clamp(Math.floor(y / g.C), 0, g.rows - 1) * g.cols;
      return [g.walls[i], g.reefs[i]];
    }
    _pushOutOfMap(o, radius) {
      const [walls, reefs] = this._wallsNear(o.x, o.y);
      for (const w of walls) {
        const ex = w[2] - w[0], ey = w[3] - w[1], l2 = ex * ex + ey * ey || 1;
        const t = clamp(((o.x - w[0]) * ex + (o.y - w[1]) * ey) / l2, 0, 1);
        const px = w[0] + ex * t, py = w[1] + ey * t, dx = o.x - px, dy = o.y - py, d = Math.hypot(dx, dy), min = radius * 0.7 + WALL_R;
        if (d < min) {
          const nx = d > 1e-6 ? dx / d : -ey / Math.sqrt(l2), ny = d > 1e-6 ? dy / d : ex / Math.sqrt(l2);
          o.x = px + nx * min; o.y = py + ny * min;
          const vn = o.vx * nx + o.vy * ny; if (vn < 0) { o.vx -= 1.5 * vn * nx; o.vy -= 1.5 * vn * ny; }
        }
      }
      for (const r of reefs) {
        const dx = o.x - r.x, dy = o.y - r.y, d = Math.hypot(dx, dy), min = r.r + radius * 0.7;
        if (d < min) { const nx = d > 1e-6 ? dx / d : 1, ny = d > 1e-6 ? dy / d : 0; o.x = r.x + nx * min; o.y = r.y + ny * min; const vn = o.vx * nx + o.vy * ny; if (vn < 0) { o.vx -= 1.5 * vn * nx; o.vy -= 1.5 * vn * ny; } }
      }
    }
    _spawnPlankton() {
      let x, y;
      if (this.map) {
        // Memory basins feed most of it; the CPU's springs feed the rest — hot (busy) springs in carbon-like worlds,
        // idle ones in a digital world, where spare compute is the food.
        const digital = this.universe === 'digital', r = this._random();
        const sp = r < (digital ? 0.45 : 0.2) && this.isFound('cpu', 0) ? this._pickSpring(i => digital ? 1 - this._load('cores', i) : 0.1 + this._load('cores', i)) : null;
        if (sp) {
          const a = this._range(0, TAU), d = Math.abs(this._range(-1, 1) + this._range(-1, 1)) * 110;
          this._addParticle('plankton', sp.x + Math.cos(a) * d, sp.y + Math.sin(a) * d, 300, this._byteFor('plankton', sp.mineral));
          return;
        }
        if (r > 0.9) {
          const mem = this.map.zones.find(z => z.kind === 'mem');
          this._addParticle('plankton', this._range(mem.x + 60, mem.x + mem.w - 60), this._range(mem.y + 60, mem.y + mem.h - 60), 300, this._int(256));
          return;
        }
      }
      if (this.map || this._random() < 0.8) {
        const total = this.vents.reduce((a, v) => a + v.share, 0);
        let pick = this._random() * total, v = this.vents[0];
        for (const vv of this.vents) { pick -= vv.share; if (pick <= 0) { v = vv; break; } }
        const p = this.ventPosition(v), a = this._range(0, TAU), r = Math.abs(this._range(-1, 1) + this._range(-1, 1)) * 260;
        x = p.x + Math.cos(a) * r; y = p.y + Math.sin(a) * r;
        this._addParticle('plankton', x, y, 300, this._byteFor('plankton', v.mineral));
        return;
      }
      x = this._range(60, W - 60); y = this._range(60, H - 160);
      this._addParticle('plankton', x, y, 300, this._int(256));
    }
    _addParticle(kind, x, y, life, v = this._byteFor(kind)) {
      if (this.food.length >= MAX_FOOD) return null;
      const f = { id: this._nextId++, x: clamp(x, 35, W - 35), y: clamp(y, 30, H - 110), vx: this._range(-2, 2), vy: this._range(-0.5, 0.5),
        age: 0, life, kind, rotation: this._range(0, TAU), v };
      this.food.push(f);
      return f;
    }
    creatureById(id) { return this.creatures.find(c => c.id === id) || null; }
    childrenOf(id) { return this.creatures.filter(c => c.parentId === id); }
    /** Living creature nearest to a world point (for picking with the mouse). */
    nearestTo(x, y, range) {
      let best = null, bd = range;
      for (const c of this.creatures) { const d = Math.hypot(c.x - x, c.y - y); if (d < bd) { bd = d; best = c; } }
      return best;
    }

    /** Run a few instructions of the creature's own program. Conditions skip the next instruction when false. */
    _think(c, b) {
      const code = b.code;
      if (!code.length) return;
      const sense = b.sense * this._senseScale; // murky water: everyone sees less far
      const L = this.laws, fm = this.form(c, b);
      let skip = false;
      for (let n = 0; n < OPS_PER_TICK; n++) {
        const ins = code[c.pc % code.length];
        c.pc = (c.pc + 1) % code.length;
        if (skip) { skip = false; continue; }
        c.energy = Math.max(0, c.energy - 0.002); // thinking is not free
        switch (ins.op) {
          case 'FWD': c.thrust = 1; break;
          case 'LEFT': c.heading -= Math.min(0.55, fm.turn); break;
          case 'RIGHT': c.heading += Math.min(0.55, fm.turn); break;
          case 'REST': c.thrust = 0; break;
          case 'SEEK': { const f = this._nearestFood(c, sense); if (f) { c.heading = turnToward(c.heading, Math.atan2(f.y - c.y, f.x - c.x), fm.turn); c.thrust = Math.max(c.thrust, 0.6); } break; }
          case 'FLEE': { const o = this._nearestKin(c, sense); if (o) c.heading = turnToward(c.heading, Math.atan2(c.y - o.y, c.x - o.x), fm.turn); break; }
          case 'FLOCK': { const o = this._nearestKin(c, sense * 1.5); if (o) c.heading = turnToward(c.heading, Math.atan2(o.y - c.y, o.x - c.x), fm.turn); break; }
          case 'IF_NEAR': skip = !this._nearestFood(c, c.radius + c.reach + 30); break;
          case 'IF_HUNGRY': skip = c.energy >= 30; break;
          case 'IF_CROWD': skip = !this._nearestKin(c, 70); break;
          case 'IF_RICH': skip = c.energy < 60; break;
          case 'IF_FULL': skip = c.held.length === 0; break;
          case 'EXTEND': { const grow = Math.min(L.extendMax, c.reach + L.extendStep) - c.reach; c.reach += grow; c.energy = Math.max(0, c.energy - L.extendCost * grow / L.extendStep); break; }
          case 'GRAB': this._grab(c); break;
          case 'BREAK': this._break(c, ins.arg); break;
          case 'EXPEL': this._expel(c); break;
          case 'DIVIDE': this._tryDivide(c, b, true); break;
          default: break; // NOP and structural genes do nothing when read
        }
      }
      c.heading = ((c.heading % TAU) + TAU) % TAU;
    }

    /* ---------- chemistry: engulf, grab, break, expel, passive digestion ---------- */
    _engulf(c, f, grabbed = false) {
      f.eaten = true;
      c.held.push({ v: f.v, kind: f.kind, base: BASE_ENERGY[f.kind] || 6, t: 0, enter: 0, ox: f.x - c.x, oy: f.y - c.y, grabbed });
      c.eaten = Math.min(1000000, c.eaten + 1);
      this.consumed++;
      // Only food that came from someone (typing, clicks, bait, later agents) counts as care.
      if (CARE_KINDS.has(f.kind)) this._addNurture(1);
      if (!this.firstFeed) { this.firstFeed = true; this._emit('first-feed', '它碰到了第一粒食物，把它包了进去。', c.id); }
    }
    _grab(c) {
      const L = this.laws;
      if (c.held.length >= L.vacuole) return;
      const f = this._nearestFood(c, c.radius + c.reach + 8);
      // Reaching costs a little even when it misses; a successful grab costs the full amount.
      c.energy = Math.max(0, c.energy - (f ? L.grabCost : L.grabCost * 0.2));
      if (f) { this._engulf(c, f, true); return; }
      if (L.biteSize <= 0) return;
      // Nothing loose within reach: the grab lands on a neighbour instead and pulls a little of it away.
      const o = this._nearestKin(c, c.radius + c.reach + 40);
      if (!o || Math.hypot(o.x - c.x, o.y - c.y) > c.radius + c.reach + o.radius + 2) return;
      if (o.devoured || o.fade > 0 || o.splitProgress > 0) return;
      if (L.predation > 0 && this._canSwallow(c, o) && this._random() < this._catchChance(c, o)) { this._swallow(c, o); return; }
      if (o.energy <= L.biteFloor || this.isFavored(o.species)) return;
      const bite = Math.min(L.biteSize, o.energy - L.biteFloor);
      o.energy -= bite;
      const pos = this._int(Math.max(1, o.genome.length - this.code.perByte + 1));
      c.held.push({ v: this.code.toByte(o.genome.slice(pos, pos + this.code.perByte)), kind: 'flesh', base: bite, t: 0, enter: 0, ox: o.x - c.x, oy: o.y - c.y, grabbed: true });
      this._effect('spark', (c.x + o.x) / 2, (c.y + o.y) / 2, 340, 1.2);
    }
    /* ---------- predation (a law, off unless the world allows it) ---------- */
    _canSwallow(c, o) {
      return this.body(c).radius >= this.body(o).radius * PREY_RATIO && o.age >= PREY_MIN_AGE && (this._spN.get(o.species) || 0) > PREY_REFUGE && !this.isFavored(o.species);
    }
    /** The chance a grab closes on prey: higher where prey is plentiful (a hunter finds and corners it), low where it is rare. */
    _catchChance(c, o) {
      let n = 0;
      const r = this.body(c).radius / PREY_RATIO;
      gridEach(this._cGrid, c.x, c.y, 320, k => { if (k !== c && !k.devoured && this.body(k).radius <= r) n++; });
      // Kin restraint (0.17): its own kind is mostly left alone, so hunting happens between branches more than within one.
      return Math.min(0.9, this.laws.predation * 0.6 * (n * n) / (n * n + 16) * (o.species === c.species ? KIN_RESTRAINT : 1));
    }
    /** Swallow a neighbour whole. Its genome, broken into bytes, becomes one meal: how much the hunter gets from it depends
     *  on how well its own templates fit those bytes (so prey can evolve to be hard to digest). */
    _swallow(c, o) {
      const pb = this.code.perByte, n = Math.max(1, Math.floor(o.genome.length / pb)), take = Math.min(24, n), bytes = [];
      for (let i = 0; i < take; i++) { const at = Math.floor(i * n / take) * pb; bytes.push(this.code.toByte(o.genome.slice(at, at + pb))); }
      const base = Math.min(50, BASE_ENERGY.prey * 0.6 + 0.3 * o.energy + 0.6 * n);
      c.held.push({ v: bytes[0], bytes, kind: 'prey', base, t: 0, enter: 0, ox: o.x - c.x, oy: o.y - c.y, grabbed: true });
      c.energy = Math.max(0, c.energy - this.laws.grabCost * 4);
      c.eaten = Math.min(1000000, c.eaten + 1);
      o.devoured = c.id;
      this.predations++;
      const key = this.foodWeb.find(w => w[0] === c.species && w[1] === o.species);
      if (key) { key[2]++; key[4] = this.time; if (key[2] === 12 && c.species !== o.species) this._tell('prey', `「${(this.speciesOf(c.species) || {}).name || '?'}」开始以「${(this.speciesOf(o.species) || {}).name || '?'}」为食：已经吞下了 12 只。`, c.species, c, true); }
      else {
        this.foodWeb.push([c.species, o.species, 1, this.time, this.time]);
        if (this.foodWeb.length > MAX_FOODWEB) { this.foodWeb.sort((a, b) => b[2] - a[2]); this.foodWeb.length = MAX_FOODWEB; }
      }
      const hue = (this.speciesOf(o.species) || { hue: 168 }).hue, nm = id => (this.speciesOf(id) || {}).name || '?';
      this._effect('devour', o.x, o.y, hue, 2.2);
      const what = c.species === o.species ? `「${nm(c.species)}」里有一只吞下了同类` : `「${nm(c.species)}」吞下了一只「${nm(o.species)}」`;
      this._emit('predation', what + '。', c.id, o.id, [c.species, o.species]);
      this._record('first-predation', '第一次有生命把另一只整个吞了下去：' + what + '。', c.id, c.species);
    }
    _gain(c, h, amount, active) {
      if (this.isFavored(c.species)) amount *= FAVOR_GAIN; // (眷顾: what it eats goes further)
      c.energy = Math.min(this.body(c).store, c.energy + amount);
      const src = CARE_KINDS.has(h.kind) ? 'care' : h.kind;
      if (c.income[src] !== undefined) c.income[src] += amount;
      c.income[active ? 'active' : 'passive'] += amount;
    }
    _break(c, template) {
      const L = this.laws;
      const i = c.held.findIndex(h => h.enter >= 1);
      if (i < 0) return; // nothing inside to break: no cost
      c.energy = Math.max(0, c.energy - L.breakCost);
      const h = c.held.splice(i, 1)[0], m = h.bytes ? h.bytes.reduce((a, b) => a + matchOf(b, template), 0) / h.bytes.length : matchOf(h.v, template);
      this._gain(c, h, h.base * (L.breakBase + L.breakGain * m * m), true);
      c.flash = 1;
    }
    _expel(c) {
      if (!c.held.length) return;
      const h = c.held.shift();
      const f = this._addParticle(h.kind === 'flesh' || h.kind === 'prey' ? 'dust' : h.kind, c.x + Math.cos(c.heading) * (c.radius + 12), c.y + Math.sin(c.heading) * (c.radius + 12), 200, h.v);
      if (f) { f.vx = Math.cos(c.heading) * 12; f.vy = Math.sin(c.heading) * 12; }
      c.energy = Math.max(0, c.energy - 0.01);
    }
    _digest(c, dt) {
      const L = this.laws, absorb = this.form(c).absorb;
      for (let i = c.held.length - 1; i >= 0; i--) {
        const h = c.held[i];
        h.enter = Math.min(1, h.enter + dt / 0.6);
        h.t += dt * absorb / L.digestTime;
        if (h.t >= 1) { c.held.splice(i, 1); this._gain(c, h, h.base * L.passive, h.grabbed); } // grabbed food counts as actively won
      }
      c.flash = Math.max(0, c.flash - dt * 1.5);
      c.reach = c.reach > 0.5 ? c.reach * Math.exp(-dt * 0.8) : 0;
    }

    /** Rewrite one law of chemistry. Same rules for a person and an agent: bounded, logged, announced. */
    amendLaw(name, value, source = 'user') {
      if (typeof source !== 'string' || !SOURCE_RE.test(source)) return { ok: false, reason: '来源无效' };
      const def = LAWS[name];
      if (!def) return { ok: false, reason: '没有这条定律' };
      if (typeof value !== 'number' || !Number.isFinite(value) || value < def.min || value > def.max) return { ok: false, reason: '超出范围（' + def.min + '–' + def.max + '）' };
      if (name === 'vacuole' && !Number.isInteger(value)) return { ok: false, reason: '必须是整数' };
      const from = this._setLaw(name, value, source);
      this._emit('law', (source === 'user' ? '你' : source.slice(6)) + '改写了定律「' + def.name + '」：' + from + ' → ' + value + '。');
      return { ok: true };
    }
    _setLaw(name, value, source) {
      const from = this.laws[name];
      this.laws[name] = value;
      this.lawLog.push({ time: this.time, source, law: name, from, to: value });
      if (this.lawLog.length > 200) this.lawLog.shift();
      return from;
    }
    /** Switch to a ready-made set of laws (see LAW_PRESETS): every law it differs on is amended and logged; one notice. */
    applyPreset(key, source = 'user') {
      if (typeof source !== 'string' || !SOURCE_RE.test(source)) return { ok: false, reason: '来源无效' };
      const p = LAW_PRESETS[key];
      if (!p) return { ok: false, reason: '没有这套规则' };
      const want = presetLaws(key), changed = [];
      for (const k of Object.keys(LAWS)) if (Math.abs(this.laws[k] - want[k]) > 1e-9) { this._setLaw(k, want[k], source); changed.push(k); }
      if (changed.length) this._emit('law', (source === 'user' ? '你' : source.slice(6)) + '把规则换成了「' + p.name + '」（改了 ' + changed.length + ' 条定律）。');
      return { ok: true, changed };
    }
    /** Which ready-made set the laws are now exactly (null: changed by hand). */
    presetNow() {
      for (const key of Object.keys(LAW_PRESETS)) { const want = presetLaws(key); if (Object.keys(LAWS).every(k => Math.abs(this.laws[k] - want[k]) < 1e-9)) return key; }
      return null;
    }

    _tryDivide(c, b, chosen) {
      // A cell may divide when it chooses to (DIVIDE) with enough energy, or buds anyway when overfull.
      const need = chosen ? 45 + b.replicationCost : 60 + b.replicationCost;
      if (c.splitProgress > 0 || c.energy < need || c.age < 60 * b.life || c.elder || c.fade > 0) return false;
      if (stageOf(this.nurture).index < 2) return false;
      if (this.creatures.length + this._reserved >= MAX_CREATURES) return false;
      c.splitProgress = 0.00001; c.thrust = 0; this._reserved++;
      return true;
    }

    /** env: number (activity 0..1) or { activity, hour }. */
    step(dt, env = 0) {
      if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;
      dt = Math.min(dt, 0.05);
      const envObj = typeof env === 'object' && env ? env : { activity: env };
      const activity = typeof envObj.activity === 'number' && Number.isFinite(envObj.activity) ? clamp(envObj.activity, 0, 1) : 0;
      // The computer is the climate: CPU load warms the water (faster metabolism), memory use enriches it (more plankton).
      // The host computer is the climate. Each pressure is 0..1, already smoothed and relative to this machine's normal.
      const read = (k, d) => typeof envObj[k] === 'number' && Number.isFinite(envObj[k]) ? clamp(envObj[k], 0, 1) : d;
      this.climate = { temp: read('temp', 0.3), murk: read('murk', 0.3), glare: read('glare', 0.3), turb: read('turb', 0), flux: read('flux', 0.2) };
      this._climateDerive();
      const { glare, turb, temp } = this.climate;
      // Per-part readings (each core, GPU, disk, adapter; 0.35 = this machine's normal). Missing ones fall back to the overall climate.
      if (this.map) {
        const zs = envObj.zones && typeof envObj.zones === 'object' ? envObj.zones : {}, P = this.map.profile;
        const list = (k, n, d) => { const a = Array.isArray(zs[k]) ? zs[k] : []; const out = []; for (let i = 0; i < n; i++) out.push(typeof a[i] === 'number' && Number.isFinite(a[i]) ? clamp(a[i], 0, 1) : d); return out; };
        this.loads = { cores: list('cores', P.cores.length, temp), gpus: list('gpus', P.gpus.length, glare), disks: list('disks', P.disks.length, turb), nets: list('nets', P.nets.length, this.climate.flux) };
      }
      this.time += dt;
      for (const k in this.cooldowns) this.cooldowns[k] = Math.max(0, this.cooldowns[k] - dt);
      for (const v of this.vents) {
        if (v.tx === null) continue;
        const dx = v.tx - v.cx, dy = v.ty - v.cy, d = Math.hypot(dx, dy), step = 6 * dt;
        if (d <= step) { v.cx = v.tx; v.cy = v.ty; v.tx = null; v.ty = null; } else { v.cx += dx / d * step; v.cy += dy / d * step; }
      }
      for (let i = this.baits.length - 1; i >= 0; i--) {
        const r = this.baits[i];
        r.acc += dt * 40 / 4; // the handful lands within a few seconds
        while (r.acc >= 1 && r.left > 0 && this.food.length < MAX_FOOD) {
          r.acc -= 1; r.left--;
          const a = this._range(0, TAU), d = Math.sqrt(this._random()) * 240;
          this.food.push({ id: this._nextId++, x: clamp(r.x + Math.cos(a) * d, 35, W - 35), y: clamp(r.y + Math.sin(a) * d * 0.5 - 160, 30, H - 110),
            vx: this._range(-1.5, 1.5), vy: this._range(2, 4), age: 0, life: 150, kind: 'bait', rotation: this._range(0, TAU), v: this._byteFor('bait', r.v) });
          this.totalFed++;
        }
        if (r.left <= 0 || this.food.length >= MAX_FOOD) this.baits.splice(i, 1);
      }
      for (let i = this.lights.length - 1; i >= 0; i--) {
        const l = this.lights[i];
        l.left -= dt;
        if (l.left <= 0) { this.lights.splice(i, 1); continue; }
        if (this._random() < dt * 1.5 && this.food.length < MAX_FOOD) {
          const a = this._range(0, TAU), d = Math.sqrt(this._random()) * l.r;
          this._addParticle('photon', l.x + Math.cos(a) * d, l.y + Math.sin(a) * d, 30);
        }
      }
      for (let i = this.barriers.length - 1; i >= 0; i--) { this.barriers[i].left -= dt; if (this.barriers[i].left <= 0) this.barriers.splice(i, 1); }
      for (let i = this.effects.length - 1; i >= 0; i--) { this.effects[i].age += dt; if (this.effects[i].age >= this.effects[i].life) this.effects.splice(i, 1); }
      for (let i = this._disturbances.length - 1; i >= 0; i--) { this._disturbances[i].age += dt; if (this._disturbances[i].age >= this._disturbances[i].life) this._disturbances.splice(i, 1); }
      // Carbon-like worlds: light (GPU) feeds the plankton. Digital natives live on spare compute: the idler the CPU, the more packets.
      this.spawnAcc += dt * AMBIENT_RATE * (this.universe === 'digital' ? 0.25 + 1.5 * (1 - temp) : 0.7 + 0.9 * glare);
      // Drifting plankton may fill at most three quarters of the water, so there is always room for what you (or an agent) drop in.
      while (this.spawnAcc >= 1) { this.spawnAcc -= 1; if (this.food.length < AMBIENT_CAP) this._spawnPlankton(); }
      // Light from above (the GPU) releases photons into the upper water — on a map, into each GPU's own shallows.
      this.photonAcc += dt * this.laws.photonRate * (0.3 + 1.5 * glare);
      while (this.photonAcc >= 1) {
        this.photonAcc -= 1;
        const z = this.map ? this._pickZone('gpu', (zz, i) => this.isFound('gpu', i) ? zz.light * (0.15 + this._load('gpus', i)) : 0) : null;
        // Most light stays in the shallows; some falls through the passages into the water below them.
        if (z && this._random() < 0.35) { const gaps = this._gapsBelow(z); if (gaps.length) { const g = gaps[this._int(gaps.length)]; this._addParticle('photon', this._range(g.x0, g.x1), z.y + z.h + this._range(20, 520), 30); continue; } }
        if (z) this._addParticle('photon', this._range(z.x + 40, z.x + z.w - 40), this._range(30, z.h * 0.8), 30);
        else if (!this.map || !this.map.zones.some(zz => zz.kind === 'gpu')) this._addParticle('photon', this._range(60, W - 60), this._range(40, H * 0.35), 30);
        // (an undiscovered GPU stays dark: its light only reaches the water once someone has found it)
      }
      // Traffic through a network adapter washes foreign bytes in through its strait.
      if (this.map) for (const z of this.map.zones) {
        if (z.kind !== 'net' || !z.up || !this.isFound('net', z.index)) continue;
        this.netAcc = Math.min(5, this.netAcc + dt * 1.6 * this._load('nets', z.index));
        while (this.netAcc >= 1 && this.food.length < MAX_FOOD - 50) {
          this.netAcc -= 1;
          const f = this._addParticle('plankton', W - 40, this._range(z.y + z.h * 0.3, z.y + z.h * 0.7), 240, this._int(256));
          if (f) f.vx = -this._range(12, 20); // (the strait's current carries it further in)
        }
      }
      let expired = false;
      // Onboarding (0.16): until it is a cell, the newborn draws in what you give it from a little way off,
      // so the first meals come within seconds of typing instead of waiting for a letter to sink onto it.
      const early = stageOf(this.nurture).index < 2 && this.creatures.length <= 4;
      for (let i = 0; i < this.food.length; i++) {
        const f = this.food[i];
        f.age += dt;
        if (early && CARE_KINDS.has(f.kind)) {
          let best = null, bd = EARLY_PULL;
          for (const c of this.creatures) { const d = Math.hypot(c.x - f.x, c.y - f.y); if (d < bd) { bd = d; best = c; } }
          if (best && bd > 1) { const sp = 40 * (1 - 0.5 * bd / EARLY_PULL) * dt; f.x += (best.x - f.x) / bd * sp; f.y += (best.y - f.y) / bd * sp; }
        }
        if (f.age >= f.life) { f.eaten = true; expired = true; continue; }
        // Letters sink slowly, digits fall fast, spaces float near the top, symbols wander sideways; plankton hovers.
        const terminal = f.kind === 'digit' ? 4 : f.kind === 'bait' ? 2.2 : f.kind === 'space' ? 0.35 : f.kind === 'plankton' ? 0.1 : f.kind === 'photon' ? 0.15 : f.kind === 'dust' ? 0.5 : f.kind === 'light' ? 0.6 : 1.6;
        for (const r of this._disturbances) {
          if (!r.dx && !r.dy) continue;
          const d = Math.hypot(f.x - r.x, f.y - r.y);
          if (d < 400) { const k = (1 - d / 400) * (1 - r.age / r.life) * r.strength * 30 * dt; f.x += r.dx * k; f.y += r.dy * k; }
        }
        f.x += (f.vx + Math.sin(this.time * 0.39 + f.id * 2.3) * 2.6) * dt;
        if (this.map) {
          const pl = this._placeAt(f.x, f.y);
          if (pl.turb > 0.05) { const n = this._turbulence(f.x, f.y); f.x += n.x * pl.turb * 22 * dt; f.y += n.y * pl.turb * 14 * dt; }
          f.x += pl.flowX * 0.8 * dt; f.y += pl.flowY * 0.8 * dt;
          if (pl.dead) { f.vx *= Math.exp(-dt * 2); f.vy *= Math.exp(-dt * 2); } // dead water: nothing moves
        } else if (turb > 0.05) { const n = this._turbulence(f.x, f.y); f.x += n.x * turb * 22 * dt; f.y += n.y * turb * 14 * dt; }
        f.y += f.vy * dt;
        f.vy += (terminal - f.vy) * (1 - Math.exp(-dt * 0.4));
        f.vx *= Math.exp(-dt * (f.kind === 'symbol' ? 0.05 : 0.3));
        f.rotation = (f.rotation + dt * 0.24) % TAU;
        if (f.y > H - 110) { f.y = H - 110; f.vy = 0; }
        if (f.x < 32 || f.x > W - 32) { f.x = clamp(f.x, 32, W - 32); f.vx *= -0.8; }
      }

      if (expired) this.food = this.food.filter(f => !f.eaten);
      this._fGrid = gridBuild(this.food);
      this._cGrid = gridBuild(this.creatures);
      this._reserved = 0;
      for (const c of this.creatures) if (c.splitProgress > 0) this._reserved++;
      const dying = [];
      if (this.laws.predation > 0) { this._spN.clear(); for (const c of this.creatures) this._spN.set(c.species, (this._spN.get(c.species) || 0) + 1); }
      for (const c of this.creatures.slice()) {
        if (c.devoured) continue;
        const b = this.body(c);
        c.age += dt;
        c.phase = (c.phase + dt * 0.8) % TAU;
        c.transferCooldown = Math.max(0, c.transferCooldown - dt);
        const desiredR = b.radius + clamp(c.energy / (b.store * 2 / 3), 0, 1) * 3; // (well fed looks a little fuller; the build is in b.radius)
        c.radius += (desiredR - c.radius) * (1 - Math.exp(-dt * 1.5));
        this._digest(c, dt);
        if (c.age < 2) continue;
        if (!c.elder && c.age > c.lifespan * 0.85) { c.elder = true; this._emit('elder', '它的光慢慢变柔了，已经很老了。', c.id); }
        if (c.fade > 0 || c.age >= c.lifespan) {
          c.fade = Math.min(1, c.fade + dt / 6); c.state = 'fade';
          c.vx *= Math.exp(-dt * 1.5); c.vy = c.vy * Math.exp(-dt * 1.5) - dt * 2;
          c.x = clamp(c.x + c.vx * dt, 20, W - 20); c.y = clamp(c.y + c.vy * dt, 30, H - 70);
          if (c.fade >= 1) dying.push(c);
          continue;
        }
        // Living costs energy. At zero a cell goes dormant instead of dying: it can still drift into food.
        const fm = this.form(c, b);
        const here = this.map ? this._placeAt(c.x, c.y) : null;
        c.energy = Math.max(0, c.energy - dt * (b.upkeep + fm.upkeep) * (here ? here.metabolism : this._metabolism));
        // Very strong light burns near the surface (top third of the world).
        if (this.map) { const g = this._glareAt(c.x, c.y); if (g.level > 0.7 && g.depth < 0.6) c.energy = Math.max(0, c.energy - dt * (g.level - 0.7) * 0.6 * (1 - g.depth / 0.6)); }
        else if (glare > 0.7 && c.y < H * 0.3) c.energy = Math.max(0, c.energy - dt * (glare - 0.7) * 0.6 * (1 - c.y / (H * 0.3)));
        if (c.splitProgress > 0) {
          c.splitProgress = Math.min(1, c.splitProgress + dt / 3.8); c.state = 'divide';
          c.vx *= Math.exp(-dt * 3); c.vy *= Math.exp(-dt * 3); c.x += c.vx * dt; c.y += c.vy * dt;
          if (c.splitProgress >= 1) this._finishSplit(c, b);
          continue;
        }
        const dormant = c.energy <= 0.5;
        c.tickTimer -= dt;
        if (c.tickTimer <= 0) {
          c.tickTimer += TICK;
          if (!dormant) this._think(c, b);
          if (!b.program.includes('DIVIDE')) this._tryDivide(c, b, false);
        }
        c.state = dormant ? 'dormant' : c.thrust > 0.05 ? 'swim' : b.program.length ? 'rest' : 'drift';
        const speed = dormant ? 0 : c.thrust * b.maxSpeed * fm.speed * (c.elder ? 0.7 : 1);
        let desiredX = Math.cos(c.heading) * speed, desiredY = Math.sin(c.heading) * speed;
        if (speed > 0) c.energy = Math.max(0, c.energy - dt * c.thrust * (0.02 + 0.004 * b.count.FIN));
        // Everyone is carried by the water, whatever their genes say.
        desiredX += Math.sin(c.y * 0.013 + this.time * 0.17 + c.id) * (3 + activity * 1.5);
        desiredY += Math.cos(c.x * 0.009 - this.time * 0.19 + c.id) * 2;
        // Disk activity stirs turbulence; fins help hold a course against it.
        const turbHere = here ? here.turb : turb;
        if (turbHere > 0.05) { const n = this._turbulence(c.x, c.y), k = turbHere * 50 * fm.drift / (1 + 0.35 * b.count.FIN); desiredX += n.x * k; desiredY += n.y * k; }
        if (here) { desiredX += here.flowX * fm.drift; desiredY += here.flowY * fm.drift; } // rivers and straits carry everyone along
        const margin = 70;
        if (c.x < margin) desiredX += (margin - c.x) * 0.6;
        if (c.x > W - margin) desiredX -= (c.x - W + margin) * 0.6;
        if (c.y < margin) desiredY += (margin - c.y) * 0.6;
        if (c.y > H - margin - 40) desiredY -= (c.y - H + margin + 40) * 0.6;
        gridEach(this._cGrid, c.x, c.y, 110, o => {
          if (o === c) return;
          const dx = c.x - o.x, dy = c.y - o.y, d = Math.hypot(dx, dy), space = (c.radius + o.radius) * 1.5 + 12;
          if (d > 0.01 && d < space) {
            const force = (1 - d / space) * 26; desiredX += dx / d * force; desiredY += dy / d * force;
            if (d < space * 0.85) this._maybeTransfer(c, o);
          }
        });
        for (const r of this._disturbances) {
          if (r.dx || r.dy) {
            const d = Math.hypot(c.x - r.x, c.y - r.y);
            if (d < 400) { const f = (1 - d / 400) * (1 - r.age / r.life) * r.strength * 40; desiredX += r.dx * f; desiredY += r.dy * f; }
            continue;
          }
          const dx = c.x - r.x, dy = c.y - r.y, d = Math.hypot(dx, dy);
          if (d > 1 && d < 150) { const f = (1 - d / 150) * (1 - r.age / r.life) * r.strength * 22; desiredX += dx / d * f; desiredY += dy / d * f; }
        }
        const mix = 1 - Math.exp(-dt * 1.6 * fm.glide);
        c.vx = clamp(c.vx + (desiredX - c.vx) * mix, -300, 300); c.vy = clamp(c.vy + (desiredY - c.vy) * mix, -300, 300);
        c.x += c.vx * dt; c.y += c.vy * dt;
        if (this.barriers.length) this._pushOutOfBarriers(c, c.radius);
        if (this.map) this._pushOutOfMap(c, c.radius);
        if (c.x < 32 || c.x > W - 32) { c.x = clamp(c.x, 32, W - 32); c.vx *= -0.4; c.heading = Math.PI - c.heading; }
        if (c.y < 30 || c.y > H - 70) { c.y = clamp(c.y, 30, H - 70); c.vy *= -0.4; c.heading = -c.heading; }
        c.heading = ((c.heading % TAU) + TAU) % TAU;
        // The oldest way of eating: whatever touches the membrane is wrapped in and slowly dissolves (if there is room).
        // The membrane is not a circle: contact is tested against the body's own outline, lying along its direction of travel.
        if (c.held.length < this.laws.vacuole) {
          let meal = null;
          const A = c.radius * fm.along + 4, B = c.radius * fm.across + 4, o = Math.atan2(c.vy, c.vx), co = Math.cos(o), so = Math.sin(o);
          gridEach(this._fGrid, c.x, c.y, Math.max(A, B), f => {
            if (meal || f.eaten) return;
            const dx = f.x - c.x, dy = f.y - c.y, u = (dx * co + dy * so) / A, w = (dy * co - dx * so) / B;
            if (u * u + w * w < 1) meal = f;
          });
          if (meal) this._engulf(c, meal);
        }
      }
      if (this.food.some(f => f.eaten)) this.food = this.food.filter(f => !f.eaten);
      for (const c of dying) if (!c.devoured) this._die(c);
      for (const c of this.creatures.slice()) if (c.devoured) this._die(c, 'eaten');
      if (this.time - this._censusAt >= 5) this._census();
      if (this.map && this.time - this._exploreAt >= 0.5) this._explore();
    }

    _maybeTransfer(a, b) {
      // Horizontal gene transfer: a short stretch of DNA passes from one cell into another.
      if (a.transferCooldown > 0 || b.transferCooldown > 0 || a.splitProgress > 0 || b.splitProgress > 0 || a.fade > 0 || b.fade > 0) return;
      if (a.age < 60 || b.age < 60) return;
      if (this._random() > 0.012 * this._transferScale) { a.transferCooldown = b.transferCooldown = 5; return; } // network traffic: more DNA in the water
      const [donor, rec] = this._random() < 0.5 ? [a, b] : [b, a];
      const len = Math.min(donor.genome.length, Math.max(1, Math.round((6 + 2 * this._int(7)) / this.code.bits))), start = this._int(donor.genome.length - len + 1);
      const piece = donor.genome.slice(start, start + len), pos = this._int(rec.genome.length + 1);
      const before = this.code.translate(rec.genome).join(',');
      rec.genome = (rec.genome.slice(0, pos) + piece + rec.genome.slice(pos)).slice(0, this.code.maxLen);
      const silent = before === this.code.translate(rec.genome).join(',');
      rec.mutations = rec.mutations.concat([{ kind: 'transfer', pos: pos + 1, to: piece, silent, frame: piece.length % this.code.codonLen !== 0 }]).slice(-12);
      a.transferCooldown = b.transferCooldown = 300;
      this.transfers++;
      this._effect('spark', (a.x + b.x) / 2, (a.y + b.y) / 2, (this.speciesOf(rec.species) || { hue: 168 }).hue, 1.8);
      this._emit('transfer', '两只碰了碰，一段 DNA（' + piece + '）从一只传给了另一只。', rec.id, donor.id);
      this._checkLongest(rec.genome);
    }

    _checkLongest(genome) {
      if (genome.length <= this.longest) return;
      // Announce growth one byte at a time, not every single symbol.
      const bytes = n => Math.floor(n * this.code.bits / 8);
      if (bytes(genome.length) > bytes(this.longest)) this._emit('longer', '最长的基因组长到了 ' + genome.length + ' 个' + this.code.unit + '（' + bytes(genome.length) + ' 个字节）。');
      this.longest = genome.length;
    }

    _finishSplit(c, b) {
      c.splitProgress = 0;
      if (this.creatures.length >= MAX_CREATURES) return;
      c.energy = Math.max(0, c.energy - b.replicationCost);
      // Copying errors follow the water where the parent divides: near a busy core, DNA copies less faithfully.
      const { genome, notes } = this._replicate(c.genome, this.map && this.universe !== 'digital' ? 0.6 + 1.2 * this.localTemp(c.x, c.y) : this._mutScale);
      const species = this._assignSpecies(genome, c.species);
      const angle = c.heading + Math.PI / 2, sep = 22;
      const child = this._createCreature(clamp(c.x + Math.cos(angle) * sep, 42, W - 42), clamp(c.y + Math.sin(angle) * sep, 40, H - 80),
        genome, c.generation + 1, c.id, species, notes.slice(0, 12));
      child.age = 2;
      child.energy = c.energy / 2; c.energy /= 2;
      child.heading = angle; child.vx = Math.cos(angle) * 9; child.vy = Math.sin(angle) * 9;
      c.x = clamp(c.x - Math.cos(angle) * sep * 0.6, 42, W - 42); c.y = clamp(c.y - Math.sin(angle) * sep * 0.6, 40, H - 80);
      c.vx = -child.vx; c.vy = -child.vy; c.children++;
      this.creatures.push(child);
      const hue = (this.speciesOf(species) || { hue: 168 }).hue;
      this._effect('split', (c.x + child.x) / 2, (c.y + child.y) / 2, hue, 4);
      if (notes.length) {
        this.mutations += notes.length;
        const loud = notes.find(n => !n.silent);
        this._emit('mutation', '新生的第 ' + child.generation + ' 代带着复制错误：' + BitlingEngine.describeMutation(loud || notes[0]) + (notes.length > 1 ? ' 等 ' + notes.length + ' 处' : '') + '。', c.id, child.id);
        this._checkLongest(genome);
      } else this._emit('split', '它分裂了，多了一个和它一模一样的孩子（第 ' + child.generation + ' 代）。', c.id, child.id);
      this._record('first-split', '第一次分裂：一个生命变成了两个。', c.id, c.species);
    }

    _addNurture(points) {
      const before = stageOf(this.nurture).index;
      this.nurture = Math.min(1e9, this.nurture + points);
      const after = stageOf(this.nurture);
      if (after.index > before) {
        const lines = ['', '比特们开始向中心聚拢了。', '一层薄膜合上了——它成了一个真正的细胞，从此可以分裂。', '它们的样子开始由基因显露出来。', '它们的光完全展开了。'];
        this._emit('stage', lines[after.index]);
        for (const c of this.creatures) this._effect('birth', c.x, c.y, (this.speciesOf(c.species) || { hue: 168 }).hue, 3.4);
      }
    }
    /** Care from outside the tank (e.g. an agent). Bounded so it cannot skip the whole life story at once. */
    nurtureBy(points) {
      if (typeof points !== 'number' || !Number.isFinite(points) || points <= 0) return 0;
      const p = Math.min(points, 5); this._addNurture(p); return p;
    }
    getStage() { return stageOf(this.nurture); }

    _die(c, cause = 'age') {
      const i = this.creatures.indexOf(c);
      if (i === -1) return;
      this.creatures.splice(i, 1);
      this.deaths++;
      const eaten = cause === 'eaten'; delete c.devoured;
      this.ancestry.push({ id: c.id, parentId: c.parentId, species: c.species, genome: c.genome, generation: c.generation, born: c.born, died: this.time, eaten: c.eaten, children: c.children });
      this._lastDeath.set(c.species, { x: c.x, y: c.y, eaten });
      if (this.ancestry.length > MAX_ANCESTRY) this.ancestry.shift();
      const hue = (this.speciesOf(c.species) || { hue: 168 }).hue;
      this._effect('dust', c.x, c.y, hue, 5);
      // What is left is its genome, broken into bytes, drifting in the water: food for whoever can use it.
      const pb = this.code.perByte, pieces = Math.min(eaten ? Math.ceil(this.laws.dustPerDeath / 4) : this.laws.dustPerDeath, Math.ceil(c.genome.length / pb) + 2); // (swallowed: most of it is inside the hunter)
      for (let i = 0; i < pieces; i++) {
        const at = (i * pb) % Math.max(1, c.genome.length);
        this._addParticle('dust', c.x + this._range(-30, 30), c.y + this._range(-30, 30), 400, this.code.toByte(c.genome.slice(at, at + pb)));
      }
      if (this.creatures.length === 0) {
        const { genome, notes } = this._replicate(c.genome);
        const spore = this._createCreature(c.x, clamp(c.y, 60, H - 90), genome, c.generation + 1, c.id, this._assignSpecies(genome, c.species), notes);
        spore.energy = 40;
        this.mutations += notes.length;
        this._checkLongest(genome);
        this.creatures.push(spore);
        this._effect('birth', spore.x, spore.y, hue, 3.4);
        this._emit('spore', '最后一只化成光尘之前，留下了一粒孢子。新的生命从这里接着走。', c.id, spore.id);
      } else if (!eaten) this._emit('death', '它化成了光尘（第 ' + c.generation + ' 代，留下 ' + c.children + ' 个孩子）。', c.id);
    }

    getSummary() {
      const lengths = this.creatures.map(c => c.genome.length);
      const alive = new Map(), incomes = new Map();
      for (const c of this.creatures) {
        alive.set(c.species, (alive.get(c.species) || 0) + 1);
        let inc = incomes.get(c.species); if (!inc) { inc = Object.fromEntries(INCOME_KEYS.map(k => [k, 0])); incomes.set(c.species, inc); }
        for (const k of INCOME_KEYS) inc[k] += c.income[k];
      }
      return {
        population: this.creatures.length, consumed: this.consumed, totalFed: this.totalFed,
        generation: Math.max(...this.creatures.map(c => c.generation)), age: this.time,
        deaths: this.deaths, mutations: this.mutations, transfers: this.transfers, nurture: this.nurture, stage: stageOf(this.nurture),
        firstFeed: this.firstFeed, firstGenome: this.firstGenome, longest: this.longest, universe: this.universe, unit: this.code.unit,
        meanLength: lengths.reduce((a, b) => a + b, 0) / lengths.length,
        speciesAlive: [...alive.entries()].map(([id, n]) => ({ ...(this.speciesOf(id) || { id, name: '?', hue: 168 }), count: n, diet: dietOf(incomes.get(id)) })),
        particles: this.food.length,
        speciesTotal: this.species.length ? this.species[this.species.length - 1].id : 0,
        splitProgress: Math.max(...this.creatures.map(c => c.splitProgress))
      };
    }
    drainEvents() { const e = this._events; this._events = []; return e; }

    serialize() {
      return {
        version: 13, favors: this.favors, runaway: this.runaway, chronicle: this.chronicle, story: this.story, stasis: this.stasis, predations: this.predations, foodWeb: this.foodWeb, universe: this.universe, lineage: this.lineage, explored: this.map ? packBits(this.explored) : '', discovered: this.discovered, map: this.map, netAcc: this.netAcc, atlas: this.atlas, records: this.records, censusAt: this._censusAt, seed: this.seed, rng: this._rng, time: this.time, nextId: this._nextId, consumed: this.consumed,
        totalFed: this.totalFed, deaths: this.deaths, mutations: this.mutations, transfers: this.transfers, nurture: this.nurture,
        vents: this.vents.map(v => ({ ...v })), spawnAcc: this.spawnAcc, photonAcc: this.photonAcc, cooldowns: { ...this.cooldowns },
        laws: { ...this.laws }, lawLog: this.lawLog.map(l => ({ ...l })),
        baits: this.baits.map(r => ({ ...r })), lights: this.lights.map(l => ({ ...l })), barriers: this.barriers.map(b => ({ ...b })),
        godLog: this.godLog.map(g => ({ ...g, params: { ...g.params } })),
        firstFeed: this.firstFeed, firstGenome: this.firstGenome, longest: this.longest,
        creatures: this.creatures.map(c => ({ ...c, mutations: c.mutations.map(m => ({ ...m })), held: c.held.map(h => ({ ...h })), income: { ...c.income } })),
        food: this.food.filter(f => !f.eaten).map(f => ({ ...f })), effects: this.effects.map(e => ({ ...e })),
        disturbances: this._disturbances.map(d => ({ ...d })), events: this._events.map(e => ({ ...e })),
        ancestry: this.ancestry.map(a => ({ ...a })), species: this.species.map(s => ({ ...s }))
      };
    }

    _restore(s) {
      if (s && s.version === 4) {
        const err = new Error('这是 0.7 版的存档。新版换成了“字节化学”，生命会从一个字节重新开始。旧存档会被原样保留。');
        err.oldVersion = 4; throw err;
      }
      if (s && s.version === 3) {
        const err = new Error('这是 0.4 版小鱼缸的存档，新版换成了更大的世界，生命会从一个字节重新开始。旧存档会被原样保留。');
        err.oldVersion = 3; throw err;
      }
      if (s && (s.version === 1 || s.version === 2)) {
        const err = new Error('这是旧版（v' + s.version + '）的存档，新版的生命从一个字节重新开始。旧存档会被原样保留。');
        err.oldVersion = s.version; throw err;
      }
      object(s, '根节点', ['version', 'favors', 'runaway', 'chronicle', 'story', 'stasis', 'predations', 'foodWeb', 'seed', 'rng', 'time', 'nextId', 'consumed', 'totalFed', 'deaths', 'mutations', 'universe', 'lineage', 'explored', 'discovered', 'map', 'netAcc', 'atlas', 'records', 'censusAt', 'transfers', 'nurture', 'vents', 'spawnAcc', 'photonAcc', 'laws', 'lawLog', 'cooldowns', 'baits', 'rains', 'lights', 'barriers', 'godLog',
        'firstFeed', 'firstGenome', 'longest', 'creatures', 'food', 'effects', 'disturbances', 'events', 'ancestry', 'species']);
      if (![5, 6, 7, 8, 9, 10, 11, 12, 13].includes(s.version)) throw new Error('这份存档的版本暂时无法读取。');
      // 0.8 saves (version 5) were all carbon worlds.
      this.universe = s.version === 5 ? 'carbon' : oneOf(s.universe, Object.keys(UNIVERSES), '宇宙类型');
      // 0.11 (version 7) worlds may live on a map of their computer.
      // A map drawn by an older version is dropped; the desktop app redraws it from the same machine at once.
      this.map = s.version >= 7 && s.map !== null && s.map.version === MAP_VERSION ? checkMap(s.map) : null;
      this.netAcc = s.version >= 7 ? number(s.netAcc, '海峡', 0, 5) : 0;
      this.lineage = s.version >= 8 ? text(s.lineage, '血脉名', 12) : '微光';
      // 0.14 (version 10): how often something was swallowed, and who ate whom.
      this.predations = 0; this.foodWeb = []; this._spN = new Map();
      if (s.version >= 10) {
        this.predations = number(s.predations, '捕食次数', 0, 1e9, true);
        this.foodWeb = array(s.foodWeb, '食物网', 0, MAX_FOODWEB).map(w => {
          const a = array(w, '食物网', 5, 5);
          return [number(a[0], '食物网', 1, 1e9, true), number(a[1], '食物网', 1, 1e9, true), number(a[2], '食物网', 1, 1e9, true), number(a[3], '食物网', 0, 1e12), number(a[4], '食物网', 0, 1e12)];
        });
      }
      // 0.13 (version 9): which water has been explored, and which parts of the computer found.
      this.explored = new Uint8Array(FOG_COLS * FOG_ROWS); this.discovered = []; this._exploreAt = 0;
      if (s.version >= 9 && this.map) {
        const bits = unpackBits(text(s.explored, '探索记录', 4096), FOG_COLS * FOG_ROWS); if (!bits) throw new Error('存档中的 探索记录 无效。');
        this.explored = bits;
        this.discovered = array(s.discovered, '已发现区域', 0, 24).map(k => { text(k, '已发现区域', 12); if (!/^(gpu|cpu|mem|disk|net)\d{1,2}$/.test(k)) throw new Error('存档中的 已发现区域 无效。'); return k; });
      }
      if (!LINEAGE_RE.test(this.lineage)) throw new Error('存档中的 血脉名 无效。');
      this.code = CODES[this.universe];
      const dnaV = (v, n) => dna(v, n, this.code), MAXG = this.code.maxLen;
      this.seed = number(s.seed, '种子', 1, 0xffffffff, true);
      this._rng = number(s.rng, '随机状态', 1, 0xffffffff, true);
      this.time = number(s.time, '经过时间', 0, 1e10);
      this.stasis = freshStasis(this.time); // (older worlds: the quiet clock starts when they are opened)
      this.chronicle = []; this.story = freshStory(); this._lastDeath = new Map();
      this.favors = []; this.runaway = freshRunaway();
      if (s.version >= 13) {
        this.favors = array(s.favors, '眷顾', 0, 3).map(raw => { const f = object(raw, '眷顾', ['species', 'until']); return { species: number(f.species, '眷顾', 1, 1e9, true), until: number(f.until, '眷顾', 0, this.time + FAVOR_TIME + 1) }; });
        const r = object(s.runaway, '失衡记录', ['samples', 'held', 'active', 'muted', 'info', 'diverse']), kinds = Object.keys(RUNAWAY);
        const byKind = (o, f) => { const x = object(o, '失衡记录', kinds), out = {}; for (const k of Object.keys(x)) out[k] = f(x[k]); return out; };
        this.runaway = {
          samples: array(r.samples, '失衡记录', 0, 61).map(v => { const a = array(v, '失衡记录', 5, 5); return [number(a[0], '失衡记录', 0, this.time + 0.001), number(a[1], '失衡记录', 0, MAX_CREATURES, true), number(a[2], '失衡记录', 0, 1e6, true), number(a[3], '失衡记录', 0, 1e9, true), number(a[4], '失衡记录', 0, 1e5)]; }),
          held: byKind(r.held, v => number(v, '失衡记录', 0, this.time + 0.001)),
          active: array(r.active, '失衡记录', 0, kinds.length).map(v => oneOf(v, kinds, '失衡种类')),
          muted: byKind(r.muted, v => number(v, '失衡记录', 0, this.time + RUNAWAY_LET + 1)),
          info: byKind(r.info, v => { const i = object(v, '失衡记录', ['text', 'species', 'last']); return { text: text(i.text, '失衡记录', 300), species: i.species === null ? null : number(i.species, '失衡记录', 1, 1e9, true), last: number(i.last, '失衡记录', 0, this.time + 0.001) }; }),
          diverse: bool(r.diverse, '失衡记录')
        };
      }
      if (s.version >= 12) {
        this.chronicle = array(s.chronicle, '纪事', 0, MAX_CHRONICLE).map(raw => {
          const c = object(raw, '纪事', ['time', 'kind', 'text', 'species']);
          return { time: number(c.time, '纪事时间', 0, this.time + 0.001), kind: oneOf(c.kind, ['leader', 'move', 'fall', 'comeback', 'prey', 'age', 'runaway', 'god'], '纪事种类'),
            text: text(c.text, '纪事文字', 300), species: c.species === null ? null : number(c.species, '纪事物种', 1, 1e9, true) };
        });
        const t = object(s.story, '纪事状态', ['leader', 'since', 'low', 'went', 'aged', 'lastAt', 'primed']), ids = (v, n) => array(v, '纪事状态', 0, n);
        this.story = { leader: t.leader === null ? null : number(t.leader, '纪事状态', 1, 1e9, true), since: number(t.since, '纪事状态', 0, this.time + 0.001),
          low: ids(t.low, 100).map(v => number(v, '纪事状态', 1, 1e9, true)), went: ids(t.went, 400).map(v => text(v, '纪事状态', 24)),
          aged: number(t.aged, '纪事状态', 0, LINE_AGES.length, true), lastAt: number(t.lastAt, '纪事状态', -1e9, this.time + 0.001), primed: bool(t.primed, '纪事状态') };
      }
      if (s.version >= 11) {
        const t = object(s.stasis, '平静记录', ['since', 'why', 'notable', 'shares', 'longest', 'seen', 'alerts', 'next', 'primed']);
        this.stasis = { since: number(t.since, '平静记录', 0, this.time + 0.001), why: text(t.why, '平静记录', 200, true),
          notable: array(t.notable, '平静记录', 0, 400).map(v => number(v, '平静记录', 1, 1e9, true)),
          shares: array(t.shares, '平静记录', 0, 40).map(x => { const a = array(x, '平静记录', 2, 2); return [number(a[0], '平静记录', 1, 1e9, true), number(a[1], '平静记录', 0, 1)]; }),
          longest: number(t.longest, '平静记录', 0, 1e6, true), seen: number(t.seen, '平静记录', 0, this.time + 0.001), alerts: number(t.alerts, '平静记录', 0, 1e6, true),
          next: number(t.next, '平静记录', STASIS_ALERT, STASIS_MAX), primed: bool(t.primed, '平静记录') };
      }
      this._nextId = number(s.nextId, '编号', 2, 1e12, true);
      this.consumed = number(s.consumed, '进食计数', 0, 1e12, true);
      this.totalFed = number(s.totalFed, '投喂计数', 0, 1e12, true);
      this.deaths = number(s.deaths, '寿终计数', 0, 1e12, true);
      this.mutations = number(s.mutations, '突变计数', 0, 1e12, true);
      this.transfers = number(s.transfers, '转移计数', 0, 1e12, true);
      this.nurture = number(s.nurture, '成长值', 0, 1e9);
      this.spawnAcc = number(s.spawnAcc, '环境食物', 0, 50);
      this.photonAcc = number(s.photonAcc, '光子', 0, 50);
      const lw = object(s.laws, '定律', Object.keys(LAWS));
      // Laws added in later versions are missing from older saves: they start at their default.
      this.laws = {}; for (const [k, def] of Object.entries(LAWS)) this.laws[k] = lw[k] === undefined ? def.value : number(lw[k], '定律「' + def.name + '」', def.min, def.max, k === 'vacuole');
      this.lawLog = array(s.lawLog, '定律记录', 0, 200).map(raw => { const l = object(raw, '定律记录', ['time', 'source', 'law', 'from', 'to']);
        if (typeof l.source !== 'string' || !SOURCE_RE.test(l.source)) throw new Error('存档中的定律来源无效。');
        return { time: number(l.time, '定律时间', 0, this.time + 0.001), source: l.source, law: oneOf(l.law, Object.keys(LAWS), '定律'), from: number(l.from, '定律', -1e6, 1e6), to: number(l.to, '定律', -1e6, 1e6) }; });
      // 0.6.0 called the bait power 'rain'; old saves are read with the new name.
      const cd = object(s.cooldowns, '神力冷却', Object.keys(POWERS));
      this.cooldowns = {}; for (const k of Object.keys(POWERS)) this.cooldowns[k] = number(k === 'favor' && cd[k] === undefined ? 0 : cd[k], '神力冷却', 0, 1000); // (眷顾 came in 0.19)
      this.baits = array(s.baits, '撒饵', 0, 4).map(raw => { const r = object(raw, '撒饵', ['x', 'y', 'left', 'acc', 'v']);
        return { x: number(r.x, '撒饵', 0, W), y: number(r.y, '撒饵', 0, H), left: number(r.left, '撒饵', 0, 40, true), acc: number(r.acc, '撒饵', 0, 50), v: number(r.v, '撒饵', 0, 255, true) }; });
      this.lights = array(s.lights, '光照', 0, 3).map(raw => { const l = object(raw, '光照', ['x', 'y', 'r', 'left']);
        return { x: number(l.x, '光照', 0, W), y: number(l.y, '光照', 0, H), r: number(l.r, '光照', 1, 2000), left: number(l.left, '光照', 0, 600) }; });
      this.barriers = array(s.barriers, '屏障', 0, 3).map(raw => { const b = object(raw, '屏障', ['x1', 'y1', 'x2', 'y2', 'left']);
        return { x1: number(b.x1, '屏障', 0, W), y1: number(b.y1, '屏障', 0, H), x2: number(b.x2, '屏障', 0, W), y2: number(b.y2, '屏障', 0, H), left: number(b.left, '屏障', 0, 1800) }; });
      this.godLog = array(s.godLog, '神力记录', 0, 300).map(raw => { const g = object(raw, '神力记录', ['time', 'source', 'power', 'params']);
        if (typeof g.source !== 'string' || !SOURCE_RE.test(g.source)) throw new Error('存档中的神力来源无效。');
        const prm = object(g.params, '神力参数', ['x', 'y', 'vent', 'x1', 'y1', 'x2', 'y2', 'species']), out = {};
        for (const k of Object.keys(prm)) out[k] = number(prm[k], '神力参数', -1, k === 'species' ? 1e9 : 1e5);
        return { time: number(g.time, '神力时间', 0, this.time + 0.001), source: g.source, power: oneOf(g.power, Object.keys(POWERS), '神力'), params: out }; });
      this.vents = array(s.vents, '营养泉', VENTS, VENTS).map(raw => {
        const v = object(raw, '营养泉', ['cx', 'cy', 'ax', 'ay', 'fx', 'fy', 'phase', 'share', 'tx', 'ty', 'mineral']);
        const target = v.tx === null || v.tx === undefined ? { tx: null, ty: null } : { tx: number(v.tx, '营养泉', 0, W), ty: number(v.ty, '营养泉', 0, H) };
        return { ...target, cx: number(v.cx, '营养泉', 0, W), cy: number(v.cy, '营养泉', 0, H), ax: number(v.ax, '营养泉', 0, W), ay: number(v.ay, '营养泉', 0, H),
          fx: number(v.fx, '营养泉', 0, 0.01), fy: number(v.fy, '营养泉', 0, 0.01), phase: number(v.phase, '营养泉', 0, TAU + 0.001), share: number(v.share, '营养泉', 0.1, 5), mineral: number(v.mineral, '营养泉矿物', 0, 255, true) };
      });
      this.firstFeed = bool(s.firstFeed, '进食记录');
      this.firstGenome = dnaV(s.firstGenome, '始祖基因');
      this.longest = number(s.longest, '最长基因组', 1, MAXG, true);
      const maxId = this._nextId - 1;
      this.species = array(s.species, '物种', 1, MAX_SPECIES).map(raw => {
        const sp = object(raw, '物种', ['id', 'name', 'founder', 'parent', 'hue', 'born']);
        return { id: number(sp.id, '物种编号', 1, 1e9, true), name: text(sp.name, '物种名', 40), founder: dnaV(sp.founder, '物种祖先'),
          parent: sp.parent === null ? null : number(sp.parent, '物种来源', 1, 1e9, true), hue: number(sp.hue, '物种颜色', 0, 360), born: number(sp.born, '物种出现时间', 0, this.time + 0.001) };
      });
      // 0.12 (version 8): the evolution atlas. Older worlds start one from the species they still remember.
      if (s.version >= 8) {
        this.atlas = array(s.atlas, '图册', 0, MAX_ATLAS).map(raw => {
          const a = object(raw, '图册条目', ['id', 'name', 'parent', 'hue', 'born', 'died', 'peak', 'peakAt', 'face', 'regions', 'diet']);
          return { id: number(a.id, '图册物种', 1, 1e9, true), name: text(a.name, '图册物种名', 40), parent: a.parent === null ? null : number(a.parent, '图册祖先', 1, 1e9, true),
            hue: number(a.hue, '图册颜色', 0, 360), born: number(a.born, '图册时间', 0, this.time + 0.001), died: a.died === null ? null : number(a.died, '图册时间', 0, this.time + 0.001),
            peak: number(a.peak, '图册数量', 0, 100000, true), peakAt: number(a.peakAt, '图册时间', 0, this.time + 0.001), face: dnaV(a.face, '图册基因'),
            regions: array(a.regions, '图册栖息地', 0, 8).map(r => oneOf(r, ['mem', ...ZONE_KINDS.filter(k => k !== 'mem'), 'dead'], '栖息地')), diet: text(a.diet, '图册食性', 40, true) };
        });
        this.records = array(s.records, '里程碑', 0, MAX_RECORDS).map(raw => {
          const r = object(raw, '里程碑', ['kind', 'time', 'species', 'text', 'before']);
          return { kind: text(r.kind, '里程碑类型', 40), time: number(r.time, '里程碑时间', 0, this.time + 0.001), species: r.species === null ? null : number(r.species, '里程碑物种', 1, 1e9, true),
            text: text(r.text, '里程碑', 200), before: bool(r.before, '里程碑') };
        });
        this._censusAt = number(s.censusAt, '普查时间', 0, this.time + 0.001);
      } else { this.atlas = []; this.records = []; this._censusAt = -1; for (const sp of this.species) this._atlasEntry(sp); }
      const mutation = raw => {
        const m = object(raw, '突变记录', ['kind', 'pos', 'end', 'from', 'to', 'silent', 'frame']);
        return { kind: oneOf(m.kind, ['point', 'insert', 'delete', 'dup', 'invert', 'transfer'], '突变种类'), pos: number(m.pos, '突变位置', 1, MAXG + 1, true),
          ...(m.end !== undefined ? { end: number(m.end, '突变位置', 1, MAXG + 1, true) } : {}),
          ...(m.from !== undefined ? { from: dnaV(m.from, '突变碱基') } : {}), ...(m.to !== undefined ? { to: dnaV(m.to, '突变碱基') } : {}),
          silent: bool(m.silent, '突变标记'), frame: bool(m.frame, '突变标记') };
      };
      this.creatures = array(s.creatures, '生命', 1, MAX_CREATURES).map(raw => {
        const c = object(raw, '生命', CREATURE_KEYS);
        return {
          id: number(c.id, '生命编号', 1, maxId, true), parentId: c.parentId === null ? null : number(c.parentId, '亲代编号', 1, maxId, true),
          species: number(c.species, '物种', 1, 1e9, true), genome: dnaV(c.genome, '基因组'), born: number(c.born, '出生时间', 0, this.time + 0.001),
          x: number(c.x, '横坐标', 0, W), y: number(c.y, '纵坐标', 0, H), vx: number(c.vx, '速度', -500, 500), vy: number(c.vy, '速度', -500, 500),
          heading: number(c.heading, '朝向', 0, TAU + 0.001), thrust: number(c.thrust, '推力', 0, 1), radius: number(c.radius, '体积', 4, 60),
          energy: number(c.energy, '能量', 0, 1e7), age: number(c.age, '年龄', 0, 1e10), lifespan: number(c.lifespan, '寿命', 60, 1e6),
          phase: number(c.phase, '呼吸', 0, TAU + 0.001), state: oneOf(c.state, STATES, '状态'), generation: number(c.generation, '代数', 1, 1e9, true),
          splitProgress: number(c.splitProgress, '分裂进度', 0, 1), eaten: number(c.eaten, '个体进食', 0, 1000000, true),
          children: number(c.children, '子代数', 0, 1e9, true), pc: number(c.pc, '程序位置', 0, MAXG, true),
          tickTimer: number(c.tickTimer, '节拍', -1, 1), transferCooldown: number(c.transferCooldown, '转移间隔', 0, 300),
          fade: number(c.fade, '光尘', 0, 1), elder: bool(c.elder, '年长标记'), mutations: array(c.mutations, '突变记录', 0, 12).map(mutation),
          reach: number(c.reach, '伸出', 0, 200), flash: number(c.flash, '闪光', 0, 1),
          held: array(c.held, '消化泡', 0, 8).map(raw => { const h = object(raw, '消化泡', ['v', 'bytes', 'kind', 'base', 't', 'enter', 'ox', 'oy', 'grabbed']);
            const out = { v: number(h.v, '字节', 0, 255, true), kind: oneOf(h.kind, FOOD_KINDS, '粒子种类'), base: number(h.base, '粒子能量', 0, 50), t: number(h.t, '消化进度', 0, 1),
              enter: number(h.enter, '吞入进度', 0, 1), ox: number(h.ox, '吞入位置', -500, 500), oy: number(h.oy, '吞入位置', -500, 500), grabbed: bool(h.grabbed, '吞入方式') };
            if (h.bytes !== undefined) out.bytes = array(h.bytes, '猎物的字节', 1, 24).map(b => number(b, '猎物的字节', 0, 255, true)); // a swallowed creature
            return out; }),
          income: (() => { const inc = object(c.income, '能量来源', INCOME_KEYS), out = {}; for (const k of INCOME_KEYS) out[k] = number(k === 'prey' && inc[k] === undefined ? 0 : inc[k], '能量来源', 0, 1e9); return out; })()
        };
      });
      this.food = array(s.food, '食物', 0, MAX_FOOD).map(raw => {
        const f = object(raw, '食物', ['id', 'x', 'y', 'vx', 'vy', 'age', 'life', 'kind', 'rotation', 'v']);
        return { id: number(f.id, '食物编号', 1, maxId, true), x: number(f.x, '食物位置', 0, W), y: number(f.y, '食物位置', 0, H),
          vx: number(f.vx, '食物速度', -20, 20), vy: number(f.vy, '食物速度', -20, 20), age: number(f.age, '食物时间', 0, 400),
          life: number(f.life, '食物寿命', 1, 400), kind: oneOf(f.kind, FOOD_KINDS, '食物种类'), rotation: number(f.rotation, '食物方向', 0, TAU + 0.001), v: number(f.v, '字节', 0, 255, true) };
      });
      const ids = [...this.creatures, ...this.food].map(a => a.id);
      if (new Set(ids).size !== ids.length) throw new Error('存档中的编号重复。');
      this.effects = array(s.effects, '光效', 0, 300).map(raw => {
        const e = object(raw, '光效', ['type', 'x', 'y', 'hue', 'age', 'life']);
        return { type: oneOf(e.type, EFFECTS, '光效种类'), x: number(e.x, '光效位置', 0, W), y: number(e.y, '光效位置', 0, H), hue: number(e.hue, '光效颜色', 0, 360), age: number(e.age, '光效时间', 0, 5), life: number(e.life, '光效寿命', 0.1, 5) };
      });
      this._disturbances = array(s.disturbances, '水流', 0, 12).map(raw => {
        const d = object(raw, '水流', ['x', 'y', 'strength', 'age', 'life', 'dx', 'dy']);
        return { x: number(d.x, '水流位置', 0, W), y: number(d.y, '水流位置', 0, H), strength: number(d.strength, '水流强度', 0, 3), age: number(d.age, '水流时间', 0, 3), life: number(d.life, '水流寿命', 0.1, 3),
          dx: d.dx === undefined ? 0 : number(d.dx, '水流方向', -1, 1), dy: d.dy === undefined ? 0 : number(d.dy, '水流方向', -1, 1) };
      });
      this._events = array(s.events, '记录', 0, 200).map(raw => {
        const e = object(raw, '记录', ['type', 'text', 'time', 'who', 'kin', 'sp']);
        const id = (v, n) => v === null || v === undefined ? null : number(v, n, 1, maxId, true);
        const out = { type: oneOf(e.type, EVENT_TYPES, '记录类型'), text: text(e.text, '记录文字', 300), time: number(e.time, '记录时间', 0, this.time + 0.001), who: id(e.who, '记录对象'), kin: id(e.kin, '记录对象') };
        if (e.sp !== undefined) out.sp = array(e.sp, '记录物种', 2, 2).map(v => number(v, '记录物种', 1, 1e9, true)); // (predation: hunter's and prey's species)
        return out;
      });
      this.ancestry = array(s.ancestry, '族谱', 0, MAX_ANCESTRY).map(raw => {
        const a = object(raw, '族谱', ['id', 'parentId', 'species', 'genome', 'generation', 'born', 'died', 'eaten', 'children']);
        return { id: number(a.id, '族谱编号', 1, maxId, true), parentId: a.parentId === null ? null : number(a.parentId, '族谱亲代', 1, maxId, true),
          species: number(a.species, '族谱物种', 1, 1e9, true), genome: dnaV(a.genome, '族谱基因组'), generation: number(a.generation, '族谱代数', 1, 1e9, true),
          born: number(a.born, '族谱出生', 0, this.time + 0.001), died: number(a.died, '族谱寿终', 0, this.time + 0.001),
          eaten: number(a.eaten, '族谱进食', 0, 1e6, true), children: number(a.children, '族谱子代', 0, 1e9, true) };
      });
      const reserved = this.creatures.filter(c => c.splitProgress > 0).length;
      if (this.creatures.length + reserved > MAX_CREATURES) throw new Error('存档中的分裂数量超出鱼缸容量。');
      // 0.13 made the world 1.5 times wider and taller. An older world is stretched to fill it, so everyone
      // keeps their place relative to the parts of the computer.
      if (s.version < 9) {
        const k = 1.5, fit = (v, max) => clamp(v * k, 0, max);
        for (const a of [...this.creatures, ...this.food, ...this.effects, ...this._disturbances, ...this.baits, ...this.lights]) { a.x = fit(a.x, W); a.y = fit(a.y, H); }
        for (const b of this.barriers) { b.x1 = fit(b.x1, W); b.y1 = fit(b.y1, H); b.x2 = fit(b.x2, W); b.y2 = fit(b.y2, H); }
        for (const v of this.vents) { v.cx = fit(v.cx, W); v.cy = fit(v.cy, H); v.ax = fit(v.ax, W); v.ay = fit(v.ay, H); if (v.tx !== null) { v.tx = fit(v.tx, W); v.ty = fit(v.ty, H); } }
      }
    }
  }

  /** Name a diet only after seeing it: where did this lineage's energy actually come from? */
  function dietOf(inc) {
    if (!inc) return { label: '还没定型', top: null, shares: null, active: 0 };
    const food = inc.plankton + inc.photon + inc.dust + inc.flesh + (inc.prey || 0) + inc.care;
    const active = inc.active / Math.max(1e-9, inc.active + inc.passive);
    if (food < 30) return { label: '还没定型', top: null, shares: null, active };
    const shares = { plankton: inc.plankton / food, photon: inc.photon / food, dust: inc.dust / food, flesh: inc.flesh / food, prey: (inc.prey || 0) / food, care: inc.care / food };
    const top = Object.keys(shares).reduce((a, b) => shares[b] > shares[a] ? b : a);
    const names = { plankton: active > 0.4 ? '浮游猎手' : '随波吸收', photon: '光合者', dust: '食腐者', flesh: '寄生者', prey: '猎食者', care: '靠你喂养' };
    const mix = Object.keys(shares).filter(k => shares[k] >= 0.2).sort((x, y) => shares[y] - shares[x]).map(k => SOURCE_NAMES[k]).join(' + ');
    return { label: shares[top] >= 0.55 ? names[top] : '杂食（' + mix + '）', top, shares, active };
  }
  const SOURCE_NAMES = { plankton: '浮游生物', photon: '光子', dust: '光尘', flesh: '同伴', prey: '猎物', care: '你喂的' };

  Object.assign(BitlingEngine, {
    WIDTH: W, HEIGHT: H, PLACE_NAMES, RUNAWAY, VENTS, POWERS, MAX_CREATURES, MAX_FOOD, MAX_GENOME, OPS, OP_NAMES, STRUCTURAL, STAGES, LAWS, LAW_PRESETS, SOURCE_NAMES, UNIVERSES, CODES,
    translate, translateCodon, decode, describeProgram, bodyOf, byteOf, basesToByte, matchOf, editDistance, stageOf, dietOf, hex,
    buildMap, normalizeProfile, describeMap, MEDIA_NAMES, FOG, FOG_COLS, FOG_ROWS, TIDE_PERIOD, TIDE_REACH
  });
  return BitlingEngine;
});

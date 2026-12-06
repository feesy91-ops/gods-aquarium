/* Bitling renderer: a porthole that follows one lineage, and an observatory for the whole world.
 * Runs the simulation clock, handles feeding, camera, level-of-detail drawing and saves. */
(() => {
  'use strict';
  const E = window.BitlingEngine;
  const host = window.bitlingHost || null; // null when opened in a plain browser for testing
  // The web trial (index.html built by scripts/build-web.cjs sets BITLING_WEB): no corner window, no global keys,
  // the world drawn from what the browser reports, everything kept in this browser.
  const WEB = !host && window.BITLING_WEB === true;
  if (WEB) document.body.classList.add('web');
  const $ = id => document.getElementById(id);
  const canvas = $('aquarium');
  let ctx = canvas.getContext('2d', { alpha: true }); // (let: portraits in the atlas borrow the drawing code with their own canvas)
  const W = E.WIDTH, H = E.HEIGHT;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const rand = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const LETTERS = 'abcdefghijklmnopqrstuvwxyz', SYMBOLS = '.,;:-+=/*';
  const PORTHOLE_ZOOM = 0.6;

  let engine = null, history = [], popHistory = [], highlights = [], speed = 1, globalFeed = true;
  let tank = { id: 'preview', name: WEB ? '我的鱼缸' : '预览缸', universe: new URLSearchParams(location.search).get('universe') || 'carbon' };
  let view = { visible: true, locked: false, away: false, journal: false }, pointerInside = false, interactUntil = 0;
  const isDigital = () => engine && engine.universe === 'digital';
  let mode = 'porthole', followId = null, pickedId = null, freeCam = false;
  // What the camera watches: 'auto' (the director cuts between branches and events), 'species' (one branch, wherever
  // most of it is), 'creature' (one individual, followId; when it dies the camera passes to its child or kin).
  let focus = { mode: 'auto', species: null };
  const cam = { x: W / 2, y: H / 2, z: PORTHOLE_ZOOM };
  let portholeZoom = PORTHOLE_ZOOM;
  const debugSkip = {}; // (drawing layers a benchmark may switch off in the browser preview)
  let width = 1, height = 1, dpr = 1, renderTime = 0, activity = 0, shownStage = -1;
  let lastDrop = 0, lastManual = 0, lastSim = 0, noticeTimer = 0, lastPopRecord = -1;
  let ambient = [], ambientPalette = [];
  // Host-computer climate, as sent by the main process every 5 s (raw readings, pressures 0..1, availability).
  let climate = { raw: { cpu: null, mem: null, gpu: null, disk: null, net: null }, stress: { cpu: .3, mem: .3, gpu: .3, disk: 0, net: .2 },
    available: { cpu: false, mem: false, gpu: false, disk: false, net: false }, enabled: true, present: true };
  const shown = { cpu: .3, mem: .3, gpu: .3, disk: 0, net: .2 }; // eased copies for drawing
  const meterHistory = { cpu: [], mem: [], gpu: [], disk: [], net: [] };
  let companionAcc = 0, mouseFeed = true;
  function receiveClimate(env) {
    if (!env || !env.stress) return;
    const st = {}, av = {};
    for (const k of ['cpu', 'mem', 'gpu', 'disk', 'net']) { st[k] = clamp(Number(env.stress[k]) || 0, 0, 1); av[k] = !!(env.available && env.available[k]); }
    const raw = {}; for (const k of ['cpu', 'mem', 'gpu', 'disk', 'net']) { const v = env.raw && env.raw[k]; raw[k] = Number.isFinite(v) ? v : null; }
    climate = { raw, stress: st, available: av, enabled: env.enabled !== false, present: !!env.present, zones: env.zones && typeof env.zones === 'object' ? env.zones : null };
    for (const k in meterHistory) { meterHistory[k].push(raw[k]); if (meterHistory[k].length > 120) meterHistory[k].shift(); }
  }
  const envForEngine = () => ({ temp: climate.stress.cpu, murk: climate.stress.mem, glare: climate.stress.gpu, turb: climate.stress.disk, flux: climate.stress.net, zones: climate.zones || null });
  let tool = null, toolState = null; // god power being aimed in the observatory
  const trails = new Map();

  /* ---------------- persistence ---------------- */
  const LOCAL_KEY = 'bitling.desktop.preview';
  function packSave() {
    return JSON.stringify({ format: 'bitling-aquarium', version: 4, savedAt: new Date().toISOString(), engine: engine.serialize(),
      history, popHistory, highlights, view: { followId, adopted: focus.mode === 'creature', portholeZoom, focus: { ...focus } } });
  }
  function parseSave(text) {
    const data = JSON.parse(text);
    if (!data || data.format !== 'bitling-aquarium' || ![1, 2, 3, 4].includes(data.version) || !data.engine || typeof data.engine !== 'object' || Array.isArray(data.engine)) throw new Error('format');
    const restored = new E(data.engine);
    const hist = Array.isArray(data.history) ? data.history.slice(-150).filter(h => h && typeof h.text === 'string' && h.text.length < 300 && typeof h.type === 'string' && Number.isFinite(h.time))
      .map(h => ({ type: h.type.slice(0, 30), text: h.text, time: h.time, date: typeof h.date === 'string' ? h.date.slice(0, 40) : new Date().toISOString() })) : [];
    const pops = Array.isArray(data.popHistory) ? data.popHistory.slice(-720).filter(p => p && Number.isFinite(p.t) && Number.isFinite(p.n) && Array.isArray(p.s))
      .map(p => ({ t: p.t, n: p.n, s: p.s.filter(x => Array.isArray(x) && Number.isInteger(x[0]) && Number.isInteger(x[1])).slice(0, 9) })) : [];
    const v = data.view && typeof data.view === 'object' ? data.view : {};
    // Highlights (0.18): small JPEG stills the camera took at big moments. Only well-formed ones come back.
    const shots = Array.isArray(data.highlights) ? data.highlights.slice(-MAX_HIGHLIGHTS).filter(h => h && typeof h.img === 'string' && h.img.startsWith('data:image/jpeg;base64,') && h.img.length < 90000
      && typeof h.text === 'string' && h.text.length < 300 && Number.isFinite(h.t)).map(h => ({ t: h.t, date: typeof h.date === 'string' ? h.date.slice(0, 40) : '', kind: String(h.kind || '').slice(0, 20),
      text: h.text, species: Number.isInteger(h.species) ? h.species : null, img: h.img })) : [];
    return { engine: restored, history: hist, popHistory: pops, highlights: shots,
      view: { followId: Number.isInteger(v.followId) ? v.followId : null, portholeZoom: Number.isFinite(v.portholeZoom) ? clamp(v.portholeZoom, 0.3, 1.4) : PORTHOLE_ZOOM, focus: focusFrom(v) } };
  }
  /** (Saves before 0.14 had only "adopted": a creature you picked yourself. Everything else now goes to the director.) */
  function focusFrom(v) {
    const f = v.focus && typeof v.focus === 'object' ? v.focus : null;
    if (f && f.mode === 'species' && Number.isInteger(f.species)) return { mode: 'species', species: f.species };
    if (f && f.mode === 'creature') return { mode: 'creature', species: null };
    if (f && f.mode === 'auto') return { mode: 'auto', species: null };
    return { mode: v.adopted === true ? 'creature' : 'auto', species: null };
  }
  function adoptLoaded(got) {
    engine = got.engine; history = got.history; popHistory = got.popHistory; highlights = got.highlights || []; pendingShot = null;
    followId = got.view.followId; focus = got.view.focus; portholeZoom = got.view.portholeZoom; director.shot = null; director.refreshAt = 0;
    trails.clear();
  }
  async function loadInitial() {
    if (host) tank = await host.getTank();
    const candidates = host ? await host.loadCandidates() : (localStorage.getItem(LOCAL_KEY) ? [{ name: 'main', text: localStorage.getItem(LOCAL_KEY) }] : []);
    const failed = []; let oldVersion = 0;
    for (const c of candidates) {
      try {
        adoptLoaded(parseSave(c.text));
        if (c.name !== 'main') setTimeout(() => notice(failed.includes('main') ? '主存档读不出来，已从最近的备份接回它们。原文件另存好了。' : '已从备份接回它们。', 9000), 1200);
        break;
      } catch (err) { failed.push(c.name); if (err && err.oldVersion) oldVersion = err.oldVersion; }
    }
    if (!engine) {
      // A new tank: the keeper drops in the first byte (in the browser preview only with ?setup=1).
      const wantSetup = host || WEB || new URLSearchParams(location.search).get('setup') === '1';
      if (wantSetup && !introSeen()) await showIntro('开始');
      const first = wantSetup ? await firstByteSetup() : { byte: null, name: '', preset: new URLSearchParams(location.search).get('preset') || 'gentle' };
      engine = new E(null, { universe: tank.universe, founderByte: first.byte, lineage: first.name || undefined, preset: first.preset || 'gentle' });
      if (first.byte !== null) droppedByte = { ch: first.byte === 0x20 ? '␣' : first.byte >= 0x20 && first.byte < 0x7f ? String.fromCharCode(first.byte) : '·', bits: first.byte.toString(2).padStart(8, '0'), genome: engine.creatures[0].genome, t0: performance.now() + 300, reveal: 0 };
      if (oldVersion) setTimeout(() => notice((oldVersion >= 4 ? '底层换成了“字节化学”。' : '世界变大了。') + '新的生命从一个字节重新开始，旧鱼缸已原样保存在存档文件夹的 damaged 里。', 12000), 1200);
      else if (failed.length) setTimeout(() => notice('旧存档读不出来，已原样另存到 damaged 文件夹。这里先开一缸新的。', 10000), 1200);
    }
    syncTankUniverse();
    // The map of this computer (or, in the browser preview, a made-up one with ?map=demo).
    if (host && host.getHardware) { try { applyHardware(await host.getHardware()); } catch {} host.onHardware(applyHardware); }
    else if (WEB) applyHardware(browserHardware());
    else if (new URLSearchParams(location.search).get('map') === 'demo') applyHardware(DEMO_HARDWARE);
    shownStage = engine.getStage().value;
    ensureFollow(true);
    const c0 = engine.creatureById(followId), t0 = directCamera(true) || c0;
    if (t0) { cam.x = t0.x; cam.y = t0.y; }
    if (WEB) setMode('observatory');
    if (host) host.reportLoad({ failed });
    collectEvents(false);
  }
  /* ---------------- the evolution atlas ----------------
   * One page per species that ever lived (the engine keeps them), each with a portrait drawn from the genome
   * most common at its peak, and a timeline of firsts. Opened from the observatory. */
  const REGION_NAMES = { mem: '内存之海', cpu: '核心温泉', gpu: 'GPU 浅滩', disk: '硬盘水道', net: '网络海峡', dead: '死水' };
  const worldClock = sec => { const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60); return h ? `第 ${h} 小时 ${m} 分` : `第 ${m} 分钟`; };
  const span = sec => { const h = Math.floor(sec / 3600), m = Math.round(sec % 3600 / 60); return h ? (m ? `${h} 小时 ${m} 分` : `${h} 小时`) : `${Math.max(1, m)} 分钟`; };
  const portraits = new Map();
  function drawPortrait(cv, entry) {
    const size = cv.width, g = cv.getContext('2d'), body = engine.code.bodyOf(entry.face);
    const fake = { id: -1e6 - entry.id, species: entry.id, _hue: entry.hue, genome: entry.face, radius: body.radius, energy: 60, age: 100, lifespan: 3600,
      vx: 30, vy: 0, held: [], flash: 0, state: 'swim', phase: 1.3, splitProgress: 0, fade: 0, elder: false, reach: 0, generation: 1, x: 0, y: 0, children: 0 };
    const keepCtx = ctx, keepZ = cam.z, scale = size * .26 / body.radius;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, size, size);
    ctx = g; cam.z = scale;
    try { g.setTransform(scale, 0, 0, scale, size / 2, size / 2); (isDigital() ? drawDigitalCreature : drawCreature)(fake, 2.1, 5); }
    catch {} finally { ctx = keepCtx; cam.z = keepZ; g.setTransform(1, 0, 0, 1, 0, 0); }
  }
  let atlasTab = 'species';
  function openAtlas(tab) { if (mode !== 'observatory') setMode('observatory'); atlasTab = tab || atlasTab; $('atlas').hidden = false; renderAtlas(); }
  function closeAtlas() { $('atlas').hidden = true; }
  function renderAtlas() {
    if ($('atlas').hidden) return;
    document.querySelectorAll('.atlas-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === atlasTab));
    $('atlasAliveOnly').parentElement.style.visibility = atlasTab === 'species' ? 'visible' : 'hidden';
    const body = $('atlasBody'), alive = new Map();
    for (const c of engine.creatures) alive.set(c.species, (alive.get(c.species) || 0) + 1);
    const atlas = engine.atlas, recs = engine.records;
    $('atlasSub').textContent = `${atlas.length} 个物种出现过，现存 ${alive.size} 个 · ${recs.length} 个里程碑 · 现在是这缸的${worldClock(engine.time)}`;
    if (atlasTab === 'records') {
      const list = el('div', 'records'), before = recs.filter(r => r.before), after = recs.filter(r => !r.before);
      if (before.length) { list.append(el('div', 'rec-head', `图册建立之前就已经发生（${before.length} 项）`)); for (const r of before) { const row = el('div', 'rec before'); row.append(el('span', 'when', '更早'), el('span', 'what', r.text.replace(/：「[^」]*」。$/, '。'))); list.append(row); } } // who was first is not known for these
      if (after.length) list.append(el('div', 'rec-head', '之后的每一个「第一次」'));
      for (const r of after) { const row = el('div', 'rec'); row.append(el('span', 'when', worldClock(r.time)), el('span', 'what', r.text)); list.append(row); }
      if (!recs.length) list.append(el('div', 'rec-head', '还什么都没有发生。第一次分裂就是第一页。'));
      body.replaceChildren(list); return;
    }
    const onlyAlive = $('atlasAliveOnly').checked;
    const entries = atlas.filter(a => !onlyAlive || alive.has(a.id)).sort((a, b) => (alive.get(b.id) || 0) - (alive.get(a.id) || 0) || b.peak - a.peak || a.born - b.born);
    const grid = el('div', 'atlas-grid'), byId = new Map(atlas.map(a => [a.id, a])), todo = [];
    for (const a of entries) {
      const n = alive.get(a.id) || 0, card = el('div', 'sp-card ' + (n ? 'alive' : 'gone')), cv = document.createElement('canvas');
      cv.width = cv.height = 176; card.append(cv);
      const info = el('div', 'sp-info'), name = el('div', 'sp-name'), dot = el('i'); dot.style.background = `hsl(${a.hue},60%,65%)`;
      name.append(dot, document.createTextNode(a.name)); info.append(name);
      const line = t => info.append(el('div', '', t));
      if (n) info.append(el('div', 'now', `现存 ${n} 只`));
      else line(a.peak === 0 ? '在图册建立前就已消失' : `已灭绝 · 存续 ${span((a.died ?? engine.time) - a.born)}`);
      line(`出现于${worldClock(a.born)}` + (a.parent ? ` · 来自「${(byId.get(a.parent) || engine.speciesOf(a.parent) || { name: '更早的物种' }).name}」` : ' · 始祖'));
      if (a.peak) line(`巅峰 ${a.peak} 只（${worldClock(a.peakAt)}）`);
      const fakeShape = { genome: a.face }; line(shapeText(fakeShape).replace('体形：', '体形 '));
      if (a.diet) line('食性 ' + a.diet);
      if (a.regions.length) line('到过 ' + a.regions.map(r => REGION_NAMES[r] || r).join('、'));
      line(`基因 ${a.face.length} 个${E.UNIVERSES[engine.universe].unit}`);
      card.append(info);
      if (n) card.addEventListener('click', () => { // go and see them
        const members = engine.creatures.filter(c => c.species === a.id).sort((x, y) => y.age - x.age);
        if (members[0]) { watchSpecies(a.id); closeAtlas(); }
      });
      grid.append(card);
      const key = a.id + ':' + a.face;
      if (portraits.has(key)) cv.getContext('2d').drawImage(portraits.get(key), 0, 0); else todo.push([cv, a, key]);
    }
    body.replaceChildren(grid);
    // Paint portraits a few at a time so opening the atlas stays smooth.
    const paint = () => { for (let i = 0; i < 12 && todo.length; i++) { const [cv, a, key] = todo.shift(); drawPortrait(cv, a); const copy = document.createElement('canvas'); copy.width = copy.height = cv.width; copy.getContext('2d').drawImage(cv, 0, 0); portraits.set(key, copy); } if (todo.length && !$('atlas').hidden) requestAnimationFrame(paint); };
    paint();
  }
  $('obsAtlasBtn').addEventListener('click', () => openAtlas());
  $('atlasClose').addEventListener('click', closeAtlas);
  $('atlasAliveOnly').addEventListener('change', renderAtlas);
  document.querySelectorAll('.atlas-tabs button').forEach(b => b.addEventListener('click', () => { atlasTab = b.dataset.tab; renderAtlas(); }));
  /* ---------------- the first byte ---------------- */
  let droppedByte = null; // the falling glyph, drawn for a moment after the drop
  const SYMBOL_NAMES = { carbon: '碱基', octal: '碱基', digital: '比特' };
  /* A short introduction: what this is, shown once before the very first byte, and again whenever it is asked for
   * (the 这是什么？ link on the first-byte card, or the tray menu). Four small pages so it fits the corner window. */
  const INTRO_PAGES = [
    ['这是什么', '一个住在屏幕角落的赛博鱼缸。里面的生命从<em>一个字节</em>（8 个 0 和 1）开始，会吃、会分裂，复制时偶尔出错，于是慢慢进化出各自的样子。'],
    ['你怎么养它们', '你在任何软件里<em>打字、点鼠标</em>，偶尔会有一粒食物落进水里；你离开电脑，它们也照样活着。怎么进化由它们自己，你只投下第一个字节，偶尔用一点“神力”。'],
    ['这台电脑就是它们的世界', '鱼缸照着你的电脑长出地形：CPU 是温泉，内存是海，显卡是浅滩，硬盘是河，网卡是海峡，电脑忙不忙就是天气。起初只有<em>内存</em>是亮的，它们游到哪里，哪里才亮起来。'],
    ['放心', '它只知道你按的是字母、数字、空格还是符号，<em>不记录内容，也不联网</em>，一切只存在这台电脑上。鼠标移到鱼缸上会出现按钮：「⤢」是观察台，右键是菜单。'],
  ];
  if (WEB) { // (the same four pages, told for the web trial)
    INTRO_PAGES[0] = ['这是什么', '一个赛博鱼缸（这里是网页试玩版，桌面版住在屏幕角落）。里面的生命从<em>一个字节</em>（8 个 0 和 1）开始，会吃、会分裂，复制时偶尔出错，于是慢慢进化出各自的样子。'];
    INTRO_PAGES[1] = ['你怎么养它们', '在这个页面上<em>打字、点鼠标</em>，就会有食物落进水里。怎么进化由它们自己，你只投下第一个字节，偶尔用一点“神力”。<br>桌面版住在屏幕角落，在任何软件里打字都能喂它们。'];
    INTRO_PAGES[2] = ['电脑就是它们的世界', '鱼缸照着电脑长出地形：CPU 是温泉，内存是海，显卡是浅滩，硬盘是河，网卡是海峡。网页版按你浏览器报告的<em>核心数和内存</em>画一台示意电脑（桌面版用真实配置）。起初只有内存是亮的，它们游到哪里，哪里才亮起来。'];
    INTRO_PAGES[3] = ['放心', '网页版只在这个浏览器里运行，存档也只存在这里，<em>不上传任何东西</em>。右边是观察台：物种、族群、定律和神力都在那里；上面可以调时间流速。'];
  }
  const INTRO_KEY = 'bitling.introSeen';
  let introOpen = null;
  function showIntro(last = '知道了') {
    if (introOpen) return introOpen;
    introOpen = new Promise(resolve => {
      const box = $('intro'), next = $('introNext'), skip = $('introSkip');
      let page = 0;
      const render = () => {
        const [title, text] = INTRO_PAGES[page];
        $('introTitle').textContent = title; $('introText').innerHTML = text;
        $('introDots').replaceChildren(...INTRO_PAGES.map((_, i) => el('i', i === page ? 'on' : '')));
        next.textContent = page === INTRO_PAGES.length - 1 ? last : '下一步'; skip.hidden = page === INTRO_PAGES.length - 1;
      };
      const close = () => {
        box.hidden = true; next.onclick = skip.onclick = null; document.removeEventListener('keydown', onKeyDown, true);
        try { localStorage.setItem(INTRO_KEY, '1'); } catch {}
        introOpen = null; resolve();
      };
      const onKeyDown = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'Enter' || e.key === 'ArrowRight') { e.stopPropagation(); next.onclick(); } };
      next.onclick = () => { if (page < INTRO_PAGES.length - 1) { page++; render(); } else close(); };
      skip.onclick = close;
      document.addEventListener('keydown', onKeyDown, true);
      render(); box.hidden = false; setTimeout(() => next.focus(), 50);
    });
    return introOpen;
  }
  const introSeen = () => { try { return localStorage.getItem(INTRO_KEY) === '1'; } catch { return true; } };
  function firstByteSetup() {
    return new Promise(resolve => {
      const box = $('setup'), input = $('setupByte'), read = $('setupRead'), name = $('setupName'), drop = $('setupDrop');
      const code = E.CODES[tank.universe] || E.CODES.carbon;
      let byte = null;
      const show = () => {
        if (byte === null) { read.innerHTML = '打一个字母、数字或符号。<br>它就是始祖的全部基因。'; drop.disabled = true; return; }
        const g = code.fromByte(byte), prog = code.describeProgram(g);
        const shown = byte === 0x20 ? '空格' : String.fromCharCode(byte).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);
        read.innerHTML = `<b>${shown}</b> · 0x${byte.toString(16).toUpperCase().padStart(2, '0')} · ${byte.toString(2).padStart(8, '0')}<br>`
          + (tank.universe === 'digital' ? '' : `→ ${SYMBOL_NAMES[tank.universe]} <b>${g}</b><br>`)
          + `→ 本能：${prog.length ? prog.join(' → ') : '还读不出指令，只能随水漂'}`;
        drop.disabled = false;
      };
      input.addEventListener('input', () => {
        const v = input.value, ch = v.slice(-1);
        if (!ch) { byte = null; show(); return; }
        const cp = ch.codePointAt(0);
        if (cp < 0x20 || cp > 0x7e) { read.innerHTML = '<span class="warn">只能投单字节的字符：字母、数字或符号（中文要占好几个字节）。</span>'; byte = null; drop.disabled = true; input.value = ''; return; }
        input.value = ch; byte = cp; show();
      });
      const finish = b => { box.hidden = true; document.body.classList.remove('setting-up'); resolve({ byte: b, name: name.value.trim().slice(0, 12), preset: $('setupPreset').value }); };
      drop.addEventListener('click', () => { if (byte !== null) finish(byte); });
      $('setupRandom').addEventListener('click', () => finish(null));
      [input, name].forEach(el => el.addEventListener('keydown', e => { if (e.key === 'Enter' && byte !== null) finish(byte); }));
      $('setupHelp').onclick = () => showIntro('回去投放').then(() => input.focus());
      document.body.classList.add('setting-up'); box.hidden = false; show();
      setTimeout(() => input.focus(), 50);
    });
  }
  /* The drop: the character sinks into the water, dissolves into its eight bits, and the bits gather into orbit
   * around the new life (the same eight 0/1 a byte-stage creature carries). About four seconds. */
  function drawDroppedByte(t) {
    const d = droppedByte, c = d && engine.creatures[0];
    if (!d || !c) return;
    const ms = performance.now() - d.t0, px = 1 / cam.z;
    if (ms > 4300) { droppedByte = null; return; }
    const ease = x => 1 - Math.pow(1 - clamp(x, 0, 1), 3), seg = (a, b) => clamp((ms - a) / (b - a), 0, 1);
    const fall = ease(seg(0, 1300)), dissolve = seg(1300, 2300), gather = ease(seg(2300, 3600)), out = seg(3400, 4300);
    d.reveal = out; // the creature itself fades in as the bits settle
    ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const cy = c.y - (1 - fall) * viewH() * 0.42;
    if (dissolve < 1) { // the character, sinking, then coming apart
      const size = 40 * px, a = 1 - dissolve;
      ctx.font = `600 ${size}px ui-monospace, Consolas, monospace`;
      const glow = ctx.createRadialGradient(c.x, cy, 0, c.x, cy, size * 1.6); glow.addColorStop(0, `rgba(200,245,230,${.25 * a})`); glow.addColorStop(1, 'rgba(200,245,230,0)');
      ctx.fillStyle = glow; ctx.fillRect(c.x - size * 1.6, cy - size * 1.6, size * 3.2, size * 3.2);
      for (let k = 0; k < (dissolve > 0 ? 5 : 1); k++) { // dissolving: the glyph frays into drifting copies
        const jx = dissolve * (rand(k * 7) - .5) * 26 * px, jy = dissolve * (rand(k * 13) - .5) * 26 * px - dissolve * 8 * px * k;
        ctx.fillStyle = `rgba(240,252,246,${a / (k ? 3 : 1)})`; ctx.fillText(d.ch, c.x + jx, cy + jy);
      }
    }
    if (dissolve > 0) { // its eight bits: first a row, then an orbit
      ctx.font = `600 ${13 * px}px ui-monospace, Consolas, monospace`;
      const orbit = Math.max(c.radius * 1.25, 15 * px);
      for (let i = 0; i < 8; i++) {
        const rowX = c.x + (i - 3.5) * 11 * px, rowY = c.y;
        const ang = i / 8 * 6.283 + t * .25 + c.phase, ox = c.x + Math.cos(ang) * orbit, oy = c.y + Math.sin(ang) * orbit;
        const appear = clamp(dissolve * 2 - i * .12, 0, 1), x = rowX + (ox - rowX) * gather, y = rowY + (oy - rowY) * gather + Math.sin(t * 3 + i) * 2 * px * (1 - gather);
        ctx.fillStyle = `rgba(215,245,235,${appear * (1 - out)})`; ctx.fillText(d.bits[i], x, y);
      }
      if (d.genome && d.genome !== d.bits) { // carbon and octal: what those bits spell in this alphabet
        const la = clamp(dissolve * 1.5 - .3, 0, 1) * (1 - gather);
        ctx.font = `${10 * px}px ui-monospace, Consolas, monospace`; ctx.fillStyle = `rgba(160,210,195,${la * .8})`;
        ctx.fillText('→ ' + d.genome, c.x, c.y + 18 * px);
      }
    }
    ctx.restore();
  }
  function syncTankUniverse() { if (engine.universe !== tank.universe) { tank.universe = engine.universe; if (host) host.tankUniverse(engine.universe); } }
  let saveBlocked = false; // (set while the web trial is being cleared, so the page does not save itself back on the way out)
  function save() {
    if (!engine || saveBlocked) return;
    const text = packSave();
    if (host) host.save(text); else try { localStorage.setItem(LOCAL_KEY, text); } catch {}
  }

  /* ---------------- the protagonist ---------------- */
  const nameOf = c => { const sp = engine.speciesOf(c.species); return (sp ? sp.name : '微光') + ' #' + c.id; };
  /** Keep the camera on one lineage: when the followed one is gone, pass to its child, then to its closest kin. */
  function ensureFollow(silent) {
    if (engine.creatureById(followId)) return;
    if (focus.mode !== 'creature') silent = true; // (watching a whole branch: one member more or less is not news)
    const lost = followId;
    const last = engine.ancestry.find(a => a.id === lost);
    let next = null, how = '';
    const kids = lost ? engine.childrenOf(lost).sort((a, b) => b.born - a.born) : [];
    if (kids.length) { next = kids[0]; how = '它的孩子'; }
    if (!next && last) {
      const same = engine.creatures.filter(c => c.species === last.species);
      const near = (list) => list.sort((a, b) => Math.hypot(a.x - cam.x, a.y - cam.y) - Math.hypot(b.x - cam.x, b.y - cam.y))[0];
      if (same.length) { next = near(same); how = '它的近亲'; }
      else { next = near(engine.creatures.slice()); how = '它的邻居'; }
    }
    if (!next) next = engine.creatures.slice().sort((a, b) => a.born - b.born)[0];
    followId = next ? next.id : null;
    if (!silent && lost && next) {
      const hunt = (engine._events || []).find(ev => ev.type === 'predation' && ev.kin === lost); // (not yet drained this tick)
      const by = hunt && Array.isArray(hunt.sp) ? (engine.speciesOf(hunt.sp[0]) || { name: '?' }).name : null;
      const text = (by ? `镜头跟着的那一只被「${by}」吞下了` : '镜头跟着的那一只化成了光尘') + '，镜头交给' + how + ' #' + next.id + '。';
      history.push({ type: 'follow', text, time: engine.time, date: new Date().toISOString() });
      notice(text, 8000);
    }
  }
  const star = () => engine.creatureById(followId);

  /* ---------------- the camera director ----------------
   * After the first byte has spread, what the keeper watches is the population. A branch is shown where most of it
   * is (the densest patch of that species), and in "auto" the director moves between branches — bigger and newer ones
   * more often, none for too long — and cuts away to a new species, a first, or a hunt when one happens. */
  const director = { shot: null, refreshAt: 0, pending: null, lastShown: new Map(), lastHunt: -1e9, target: null, fade: 0, huntNote: -1e9 };
  const CLUSTER_CELL = 500;
  /** Where most of a species is: the 3×3 block of 500 px cells holding the most of it (a little in favour of where the camera already is). */
  function clusterOf(speciesId, prefer) {
    const members = engine.creatures.filter(c => c.species === speciesId && !c.devoured);
    if (!members.length) return null;
    const cells = new Map(), key = (x, y) => x + ',' + y;
    for (const c of members) { const k = key(Math.floor(c.x / CLUSTER_CELL), Math.floor(c.y / CLUSTER_CELL)); cells.set(k, (cells.get(k) || 0) + 1); }
    let best = null, bn = -1;
    for (const k of cells.keys()) {
      const [cx, cy] = k.split(',').map(Number); let n = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) n += cells.get(key(cx + dx, cy + dy)) || 0;
      if (prefer && Math.hypot((cx + .5) * CLUSTER_CELL - prefer.x, (cy + .5) * CLUSTER_CELL - prefer.y) < CLUSTER_CELL * 1.6) n *= 1.4; // don't jump between two similar groups
      if (n > bn) { bn = n; best = [cx, cy]; }
    }
    const near = members.filter(c => Math.abs(Math.floor(c.x / CLUSTER_CELL) - best[0]) <= 1 && Math.abs(Math.floor(c.y / CLUSTER_CELL) - best[1]) <= 1);
    // Within that block, the crowd: the member with the most of its kind close by, and those around it (a block is
    // 1500 px across; the corner window shows about 600, so aiming at the block's middle can land on empty board).
    const CORE = 260, sample = near.length > 160 ? near.filter((_, i) => i % Math.ceil(near.length / 160) === 0) : near;
    let hub = sample[0], hn = -1;
    for (const a of sample) { let n = 0; for (const b of near) if (Math.abs(a.x - b.x) < CORE && Math.abs(a.y - b.y) < CORE && Math.hypot(a.x - b.x, a.y - b.y) < CORE) n++; if (n > hn) { hn = n; hub = a; } }
    const core = near.filter(c => Math.hypot(c.x - hub.x, c.y - hub.y) < CORE);
    const x = core.reduce((a, c) => a + c.x, 0) / core.length, y = core.reduce((a, c) => a + c.y, 0) / core.length;
    let rep = core[0], rd = Infinity; for (const c of core) { const d = Math.hypot(c.x - x, c.y - y); if (d < rd) { rd = d; rep = c; } }
    const spread = Math.sqrt(core.reduce((a, c) => a + (c.x - x) ** 2 + (c.y - y) ** 2, 0) / core.length);
    return { x, y, n: core.length, total: members.length, rep, r: clamp(spread * 1.4 + 50, 80, 420) };
  }
  function speciesCounts() { const m = new Map(); for (const c of engine.creatures) if (!c.devoured) m.set(c.species, (m.get(c.species) || 0) + 1); return m; }
  /** The next branch to show: weighted by size (not linearly: small branches get their turn), by how long since it was
   *  last on screen, and a little by how new it is. */
  function pickBranch(exclude) {
    const counts = speciesCounts(), now = engine.time, opts = []; let total = 0;
    const biggest = Math.max(0, ...counts.values());
    const first = !director.lastShown.size; // (the first shot of a session: the biggest branch)
    for (const [id, n] of counts) {
      const sp = engine.speciesOf(id), young = sp && now - sp.born < 900;
      if (n < biggest && (first || (n < 5 && !(young && n >= 2)))) continue; // a pair in a corner is not much of a shot
      const seen = director.lastShown.get(id);
      let w = Math.pow(n, 0.7) * (seen === undefined ? 2 : Math.min(2, 0.25 + (now - seen) / 400));
      if (young) w *= 1.6;
      if (id === exclude && counts.size > 1) w *= 0.05;
      opts.push([id, w, n]); total += w;
    }
    if (!opts.length) return null;
    let r = Math.random() * total, pick = opts[0];
    for (const o of opts) { r -= o[1]; if (r <= 0) { pick = o; break; } }
    const sp = engine.speciesOf(pick[0]);
    const why = pick[2] === biggest && counts.size > 1 ? '现在最大的一支' : sp && now - sp.born < 900 ? '新出现不久的一支' : counts.size === 1 ? '整个世界都是这一支' : '轮到这一支';
    return { kind: 'branch', species: pick[0], why, hold: 28 + Math.random() * 24 };
  }
  /** Something worth cutting away to (only while the director has the camera). */
  function considerCut(ev) {
    if (focus.mode !== 'auto' || !engine) return;
    const c = engine.creatureById(ev.who);
    let cut = null;
    if (ev.type === 'species') {
      const sp = engine.species[engine.species.length - 1], m = c || (sp && engine.creatures.find(x => x.species === sp.id));
      if (m) cut = { kind: 'event', who: m.id, species: m.species, why: '一个新物种刚刚分出来', label: ev.text, rank: 3, hold: 16 };
    } else if (ev.type === 'milestone' && c) cut = { kind: 'event', who: c.id, species: c.species, why: '一个“第一次”', label: ev.text, rank: 3, hold: 14 };
    else if (ev.type === 'story' && c) cut = { kind: 'event', who: c.id, species: c.species, why: '鱼缸纪事', label: ev.text, rank: 3, hold: 15 };
    else if (ev.type === 'runaway' && c) cut = { kind: 'event', who: c.id, species: c.species, why: '鱼缸开始失衡', label: ev.text.replace(/要不要出手，由你决定。$/, '').replace(/^鱼缸开始失衡（(.+?)）：/, '$1：'), rank: 4, hold: 18 };
    else if (ev.type === 'predation' && c && renderTime - director.lastHunt > 150) { director.lastHunt = renderTime; cut = { kind: 'event', who: c.id, species: c.species, why: '捕食现场', label: ev.text, rank: 2, hold: 12 }; }
    if (cut && (!director.pending || cut.rank >= director.pending.rank)) { director.pending = cut; director.refreshAt = 0; }
  }
  /** Where the camera should be now (null: nowhere in particular). Called every simulation tick; the work is done every 1.5 s. */
  function directCamera(force) {
    if (!engine || !engine.creatures.length) return null;
    if (focus.mode === 'creature') { const s = star(); director.shot = null; return s ? { x: s.x, y: s.y } : null; }
    const now = renderTime;
    if (!force && now < director.refreshAt && director.target) {
      const sh = director.shot, c = sh && sh.kind === 'event' && engine.creatureById(sh.who);
      if (c) director.target = { x: c.x, y: c.y }; // (an event shot stays on the one it is about)
      return director.target;
    }
    director.refreshAt = now + 1.5;
    let shot = director.shot;
    const counts = speciesCounts();
    if (focus.mode === 'species') {
      if (!counts.has(focus.species)) {
        const nm = (engine.speciesOf(focus.species) || { name: '这' }).name;
        focus = { mode: 'auto', species: null }; shot = null; syncButtons();
        if (engine.time > 5) notice(`「${nm}」这一支已经没有了。镜头交给自动导播。`, 8000);
      } else if (!shot || shot.species !== focus.species || shot.kind !== 'branch') shot = { kind: 'branch', species: focus.species, why: '你选的这一支', hold: Infinity, since: now };
    }
    if (focus.mode === 'auto') {
      const p = director.pending;
      const over = !shot || now - shot.since >= shot.hold || !counts.has(shot.species) || (shot.kind === 'event' && !engine.creatureById(shot.who) && now - shot.since > 4);
      if (p && (!shot || now - shot.since >= 6 || over || (p.rank > (shot.rank || 0)))) { shot = { ...p, since: now }; director.pending = null; }
      else if (over) { const b = pickBranch(shot && shot.species); shot = b ? { ...b, since: now } : null; }
    }
    if (!shot) return director.target;
    let target = null;
    if (shot.kind === 'event') {
      const c = engine.creatureById(shot.who);
      if (c) { target = { x: c.x, y: c.y }; followId = c.id; } else target = director.target;
    } else {
      const cl = clusterOf(shot.species, shot === director.shot ? director.target : null);
      if (cl) { target = cl; shot.cluster = cl; followId = cl.rep.id; }
    }
    if (shot !== director.shot) {
      director.lastShown.set(shot.species, engine.time);
      if (shot.kind === 'event' && shot.rank >= 3) queueHighlight(shot.why, shot.label || shot.why, shot.species); // (a big moment, now on screen)
      // A far cut goes through a short dip to dark instead of a long pan across the board.
      if (target && !force && Math.hypot(target.x - cam.x, target.y - cam.y) * cam.z > Math.max(width, height) * 1.2) { director.fade = 1; cam.x = target.x; cam.y = target.y; }
      if (mode === 'observatory') renderPanel(true);
    }
    director.shot = shot; director.target = target || director.target;
    return director.target;
  }
  /* ---------------- highlights: stills of big moments ----------------
   * When the camera lands on a big moment (a new species, a first, a turn in the chronicle) a small JPEG of what is on
   * screen is kept, about 1.6 s later so the scene has settled. The last MAX_HIGHLIGHTS are saved with the tank. */
  const MAX_HIGHLIGHTS = 20;
  let pendingShot = null;
  function queueHighlight(why, text, species) {
    if (pendingShot || !engine) return;
    pendingShot = { at: renderTime + 1.6, why, text: String(text).slice(0, 200), species: Number.isInteger(species) ? species : null, t: engine.time };
  }
  function takeHighlight() {
    const p = pendingShot; pendingShot = null;
    if (!p || document.hidden || !canvas.width) return;
    // Only the water you can see: in the observatory the panel covers the right-hand side.
    const visW = mode === 'observatory' ? Math.max(200, width - 320) : width, sw = Math.round(canvas.width * visW / width);
    const w = 320, h = Math.round(w * canvas.height / sw), off = document.createElement('canvas'); off.width = w; off.height = h;
    let img; try { off.getContext('2d').drawImage(canvas, 0, 0, sw, canvas.height, 0, 0, w, h); img = off.toDataURL('image/jpeg', 0.7); } catch { return; }
    if (!img.startsWith('data:image/jpeg') || img.length >= 90000) return;
    highlights.push({ t: p.t, date: new Date().toISOString(), kind: p.why, text: p.text, species: p.species, img });
    if (highlights.length > MAX_HIGHLIGHTS) highlights.shift();
    if (mode === 'observatory') renderPanel(true);
  }
  /** Hand the camera to a branch, a creature, or the director. */
  function watchSpecies(id) { focus = { mode: 'species', species: id }; freeCam = false; director.shot = null; director.refreshAt = 0; pickedId = null; syncButtons(); renderPanel(true); save(); }
  function watchCreature(c) {
    followId = c.id; focus = { mode: 'creature', species: null }; freeCam = false; director.shot = null; pickedId = null; syncButtons(); renderPanel(true);
    history.push({ type: 'follow', text: '镜头跟上了 ' + nameOf(c) + '。', time: engine.time, date: new Date().toISOString() }); save();
  }
  function watchAuto(say) { focus = { mode: 'auto', species: null }; freeCam = false; director.shot = null; director.refreshAt = 0; syncButtons(); renderPanel(true); save(); if (say) notice('镜头交给自动导播了。'); }
  const focusSpecies = () => focus.mode === 'species' ? focus.species : focus.mode === 'auto' && director.shot ? director.shot.species : null;

  /* ---------------- events, notices ---------------- */
  function notice(text, ms = 5200) {
    const n = $('notice'); n.textContent = text; n.classList.add('visible');
    clearTimeout(noticeTimer); noticeTimer = setTimeout(() => n.classList.remove('visible'), ms);
  }
  const GLOBAL_EVENTS = new Set(['law', 'power', 'stage', 'species', 'longer', 'spore', 'first-feed', 'terrain', 'milestone', 'story']);
  function collectEvents(announce = true) {
    for (const ev of engine.drainEvents()) {
      if (announce) considerCut(ev);
      if (announce && focus.mode !== 'auto' && ['species', 'milestone', 'story'].includes(ev.type)) {
        const c = engine.creatureById(ev.who);
        if (c && visible(c.x, c.y, 0)) queueHighlight(ev.type === 'story' ? '鱼缸纪事' : ev.type === 'species' ? '一个新物种刚刚分出来' : '一个“第一次”', ev.text, c.species);
      }
      if (ev.type === 'runaway') { // the tank is tipping: tell the keeper, who decides (see the engine's runaway)
        history.push({ type: ev.type, text: ev.text, time: ev.time, date: new Date().toISOString() }); if (history.length > 150) history.shift();
        if (announce) {
          notice(ev.text.replace(/要不要出手，由你决定。$/, '') + '要不要出手？', 15000);
          $('runawayBadge').hidden = mode === 'observatory';
          if (host && host.runaway) host.runaway(ev.text);
          renderPanel(true);
        }
        continue;
      }
      if (ev.type === 'stasis') { // the tank has been quiet for a long time: nudge the god (see the engine's stasis)
        history.push({ type: ev.type, text: ev.text, time: ev.time, date: new Date().toISOString() }); if (history.length > 150) history.shift();
        if (announce) onStasis(ev);
        continue;
      }
      let mine;
      if (focus.mode === 'creature') mine = followId !== null && (ev.who === followId || ev.kin === followId);
      else { // watching a population: of its own news, only the hunts (one notice a minute at most) — not every birth and death
        const sp = focusSpecies();
        mine = ev.type === 'predation' && sp !== null && Array.isArray(ev.sp) && ev.sp.includes(sp) && renderTime - director.huntNote > 60;
        if (mine) director.huntNote = renderTime;
      }
      if (!mine && !GLOBAL_EVENTS.has(ev.type)) continue; // the world is big; only keep what matters to the story
      if (ev.type === 'elder' && !mine) continue;
      history.push({ type: ev.type, text: ev.text, time: ev.time, date: new Date().toISOString() });
      if (history.length > 150) history.shift();
      if (announce && ev.type !== 'birth') notice(ev.text, ['mutation', 'species', 'death', 'milestone'].includes(ev.type) ? 7000 : 5000);
      if (announce && (ev.type === 'species' || ev.type === 'milestone')) {
        // Where did it happen? The creature named in the event, else a member of the newest species, else the protagonist.
        let c = engine.creatureById(ev.who);
        if (!c && ev.type === 'species') { const sp = engine.species[engine.species.length - 1]; c = sp && engine.creatures.find(x => x.species === sp.id); }
        c = c || engine.creatureById(followId);
        if (c) bigMoment(c.x, c.y, look(c).hue);
      }
    }
  }

  /* ---------------- stasis: nothing new for a long time ----------------
   * The engine decides when (an hour of quiet, then two, four…); here: a notice, a small badge on the corner window
   * until you look, a tray notification, and in the observatory a card with how long it has been and what you could try. */
  let stasisFlag = false, stasisSince = null;
  function onStasis(ev) {
    stasisFlag = true; stasisSince = engine.stasis.since;
    $('stasisBadge').hidden = mode === 'observatory';
    notice(`鱼缸已经平静了 ${span(engine.stasisReport().quiet)}，也许该你出手了。`, 15000);
    if (host && host.stasis) host.stasis(ev.text);
    renderPanel(true);
  }
  function checkStasisFlag() { // something new happened (or you acted): the badge goes away
    if (stasisFlag && engine.stasis.since !== stasisSince) { stasisFlag = false; $('stasisBadge').hidden = true; }
  }
  function biggestSpecies() { const m = new Map(); let top = null, n = 0; for (const c of engine.creatures) { const k = (m.get(c.species) || 0) + 1; m.set(c.species, k); if (k > n) { n = k; top = c.species; } } return top; }
  /** Point the camera at a place for a suggestion (and stop following, so it stays there). */
  function lookAt(x, y, z) { freeCam = true; cam.x = x; cam.y = y; if (z) cam.z = z; syncButtons(); }
  /** A suggested act (from the stasis or runaway card): take the camera to where it applies and pick up the tool. */
  function stasisAction(key, species = null) {
    if (key === 'feed') { manualFeed(); return; }
    if (mode !== 'observatory') setMode('observatory');
    if (key === 'barrier' || key === 'favor' || (key === 'bait' && species !== null)) {
      const sp = species !== null ? species : biggestSpecies();
      if (sp !== null) { const cl = clusterOf(sp); if (cl) { lookAt(cl.x, cl.y, 0.6); if (key === 'bait') { selectTool('bait'); return; } } }
      if (key === 'favor' || key === 'barrier') { selectTool(key); return; }
    }
    if (key === 'bait' && engine.map) { // the nearest region not yet found
      const z = engine.map.zones.filter(z => !engine.isFound(z.kind, z.index)).sort((a, b) => Math.hypot(a.x + a.w / 2 - cam.x, a.y + a.h / 2 - cam.y) - Math.hypot(b.x + b.w / 2 - cam.x, b.y + b.h / 2 - cam.y))[0];
      if (z) lookAt(z.x + z.w / 2, z.y + z.h / 2, 0.35);
    }
    if (key === 'light' && engine.map) { const z = engine.map.zones.find(z => z.kind === 'gpu' && engine.isFound('gpu', z.index)); if (z) lookAt(z.x + z.w / 2, z.y + z.h / 2, 0.4); }
    selectTool(key);
  }
  /** The observatory's chronicle card: the last few turns of the story and the last few stills. */
  let chronicleKey = '';
  function renderChronicle() {
    const card = $('chronicleCard'), key = engine.chronicle.length + ':' + (engine.chronicle.length ? engine.chronicle[engine.chronicle.length - 1].time : 0) + ':' + highlights.length + ':' + (highlights.length ? highlights[highlights.length - 1].t : 0) + ':' + Math.floor(engine.time / 60);
    if (key === chronicleKey) return; chronicleKey = key;
    card.replaceChildren();
    const h = el('h3', '', '鱼缸纪事'); h.append(el('small', '', '族群的起落，和镜头拍下的瞬间')); card.append(h);
    if (highlights.length) {
      const strip = el('div', 'shots');
      for (const s of highlights.slice(-3).reverse()) {
        const fig = el('figure'), im = document.createElement('img'); im.src = s.img; im.alt = s.text; im.title = s.text + '（' + worldClock(s.t) + '）';
        fig.append(im, el('figcaption', '', worldClock(s.t))); fig.addEventListener('click', openJournal); strip.append(fig);
      }
      card.append(strip);
    }
    const items = engine.chronicle.slice(-4).reverse();
    if (!items.length && !highlights.length) { card.append(el('p', 'meta', '还没有可写的事。等它们开枝散叶，谁取代了谁、谁游去了哪里，都会记在这里。')); return; }
    const ol = el('ol', 'godlog');
    for (const c of items) { const li = el('li'); li.append(el('span', '', dur(Math.max(0, engine.time - c.time)) + '前'), document.createTextNode(c.text)); ol.append(li); }
    card.append(ol);
    if (engine.chronicle.length > 4 || highlights.length > 3) { const more = el('button', 'adopt', '在手记里看全部'); more.addEventListener('click', openJournal); card.append(more); }
  }
  const ACT_LABEL = { feed: '投一点', barrier: '去划一道墙', bait: '去撒饵', light: '去打光', current: '去挪营养泉', favor: '去眷顾' };
  /** The runaway card: what is tipping, a few ways to act (powers only), and "let it be". Hidden when all is well. */
  let runawayKey = '';
  function renderRunaway() {
    const card = $('runawayCard'), r = engine.runawayReport(), key = JSON.stringify(r.active.map(a => [a.kind, a.text]));
    $('runawayBadge').hidden = !r.active.length || mode === 'observatory';
    if (key === runawayKey) return; runawayKey = key;
    card.hidden = !r.active.length; card.replaceChildren();
    if (!r.active.length) return;
    const h = el('h3', '', '⚠ 鱼缸开始失衡'); h.append(el('small', '', '要不要出手，由你决定')); card.append(h);
    for (const a of r.active) {
      const box = el('div', 'kind'); box.append(el('b', '', a.name), el('p', 'meta', a.text + '。'));
      const list = el('ol', 'ideas');
      for (const sg of a.suggestions) {
        const li = el('li', '', sg.text);
        if (ACT_LABEL[sg.key]) { const b = el('button', 'adopt', ACT_LABEL[sg.key]); b.addEventListener('click', () => stasisAction(sg.key, sg.species)); li.append(b); }
        list.append(li);
      }
      const let_ = el('button', 'adopt let', '随它去');
      let_.title = '不干预，看它自己演下去：三小时内不再为这件事提醒你';
      let_.addEventListener('click', () => { const res = engine.respondRunaway(a.kind, 'let', 'user'); if (res.ok) { notice('好，随它去。', 3000); save(); } renderPanel(true); });
      box.append(list, let_); card.append(box);
    }
  }
  function renderStasis() {
    const card = $('stasisCard'); card.replaceChildren();
    const h = el('h3', '', '演化动态'); h.append(el('small', '', '多久没有新变化了')); card.append(h);
    if (!engine.records.some(r => r.kind === 'first-split')) { card.append(el('p', 'meta', '还在等第一次分裂。')); return; }
    const r = engine.stasisReport(), ripe = r.quiet >= r.threshold;
    card.append(el('p', 'meta', `上一次新变化：${r.quiet < 60 ? '刚刚' : dur(r.quiet) + '前'}${r.why ? ' · ' + r.why : ''}`));
    const bar = el('div', 'stasis-bar' + (ripe ? ' ripe' : '')), fill = el('i'); fill.style.width = Math.round(clamp(r.quiet / r.threshold, 0, 1) * 100) + '%'; bar.append(fill); card.append(bar);
    card.append(el('p', 'meta', ripe ? `已经平静了 ${span(r.quiet)}。也许该你出手了：` : `平静满 ${span(r.threshold)} 会提醒你。新的“第一次”、新站稳的一支、族群比例的大变化、你用神力或改定律，都会让它重新计时。`));
    if (!ripe && !stasisFlag) return;
    const list = el('ol', 'ideas');
    for (const sg of r.suggestions) {
      const li = el('li', '', sg.text);
      if (ACT_LABEL[sg.key]) { const b = el('button', 'adopt', ACT_LABEL[sg.key]); b.addEventListener('click', () => stasisAction(sg.key, sg.species)); li.append(b); }
      list.append(li);
    }
    card.append(list);
  }

  /* ---------------- feeding ---------------- */
  // In the observatory the right panel covers part of the canvas, so the camera centre sits left of it.
  const centerX = () => mode === 'observatory' ? Math.max(200, (width - 320) / 2) : width / 2;
  const viewW = () => width / cam.z, viewH = () => height / cam.z;
  function dropFromAbove(kind, amount = 1) {
    // Typed food falls into the water you are looking at; while the first one is still tiny, right next to it.
    const tiny = engine.getStage().index < 2 && star();
    const x = clamp(tiny ? tiny.x + (Math.random() - .5) * 300 : cam.x + (Math.random() - .5) * viewW() * 0.85, 50, W - 50);
    const y = clamp(tiny ? tiny.y - 160 - Math.random() * 80 : cam.y - viewH() * 0.42, 40, H - 120);
    engine.feed(x, y, amount, kind);
  }
  function onKey(kind) {
    if (!engine) return; // (while the first byte is being chosen there is no water yet)
    activity = 1;
    const now = performance.now();
    if (now - lastDrop < 320 || Math.random() > 0.34) return; // roughly one keystroke in three, at most ~3 per second
    lastDrop = now;
    dropFromAbove(kind, 1);
  }
  function onMouse(kind) {
    if (!engine) return;
    activity = Math.max(activity, .6);
    const now = performance.now();
    if (now - lastDrop < 320) return;
    if (kind === 'click' && Math.random() > 0.3) return; // about one click in three
    lastDrop = now;
    dropFromAbove('click', 1);
  }
  function onWheel(w) {
    if (!engine) return;
    // Scrolling somewhere else stirs a current through the water you are looking at.
    const x = cam.x + (Math.random() - .5) * viewW() * .5, y = cam.y + (Math.random() - .5) * viewH() * .5;
    engine.flow(x, y, w.horizontal ? w.dir : 0, w.horizontal ? 0 : w.dir, 1.2);
  }
  function manualFeed() {
    const now = performance.now(); if (now - lastManual < 400) return; lastManual = now;
    const c = star();
    engine.feed(c ? c.x : cam.x, c ? c.y - 120 : cam.y, 4, 'manual');
  }

  /* ---------------- input ---------------- */
  const toWorld = (sx, sy) => ({ x: cam.x + (sx - centerX()) / cam.z, y: cam.y + (sy - height / 2) / cam.z });
  let drag = null, lastDisturb = 0;
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const r = canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (mode === 'observatory' && tool === 'barrier') { const w = toWorld(sx, sy); toolState = { x1: w.x, y1: w.y, x2: w.x, y2: w.y }; canvas.setPointerCapture(e.pointerId); return; }
    if (mode === 'observatory') { drag = { sx, sy, cx: cam.x, cy: cam.y, moved: false }; canvas.setPointerCapture(e.pointerId); return; }
    const now = performance.now(); if (now - lastManual < 250) return; lastManual = now;
    const w = toWorld(sx, sy); engine.feed(w.x, w.y, 2, 'manual');
  });
  canvas.addEventListener('pointermove', e => {
    const r = canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (tool) { const w = toWorld(sx, sy); hover = w; if (tool === 'barrier' && toolState) { toolState.x2 = w.x; toolState.y2 = w.y; } }
    if (drag) {
      const dx = sx - drag.sx, dy = sy - drag.sy;
      if (Math.hypot(dx, dy) > 4) { drag.moved = true; freeCam = true; canvas.classList.add('dragging'); syncButtons(); }
      if (drag.moved) { cam.x = clamp(drag.cx - dx / cam.z, 0, W); cam.y = clamp(drag.cy - dy / cam.z, 0, H); }
      return;
    }
    const now = performance.now(); if (now - lastDisturb < 120 || mode === 'observatory') return; lastDisturb = now;
    const w = toWorld(sx, sy); engine.disturb(w.x, w.y, .12);
  });
  canvas.addEventListener('pointerup', e => {
    const r0 = canvas.getBoundingClientRect(), wx = toWorld(e.clientX - r0.left, e.clientY - r0.top);
    if (tool === 'barrier' && toolState) {
      // Too long a wall is trimmed to the maximum length rather than refused.
      const t = { ...toolState }, len = Math.hypot(t.x2 - t.x1, t.y2 - t.y1);
      if (len > 2000) { t.x2 = t.x1 + (t.x2 - t.x1) / len * 2000; t.y2 = t.y1 + (t.y2 - t.y1) / len * 2000; }
      t.x2 = clamp(t.x2, 0, W); t.y2 = clamp(t.y2, 0, H); t.x1 = clamp(t.x1, 0, W); t.y1 = clamp(t.y1, 0, H);
      usePower('barrier', t); toolState = null; return;
    }
    if (!drag) return;
    const r = canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (!drag.moved && tool) { aimTool(wx); drag = null; return; }
    if (!drag.moved) {
      const w = toWorld(sx, sy), c = engine.nearestTo(w.x, w.y, Math.max(30, 14 / cam.z));
      pickedId = c ? c.id : null; renderPanel(true);
    }
    drag = null; canvas.classList.remove('dragging');
  });
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    const before = toWorld(sx, sy);
    const minZ = mode === 'observatory' ? fitZoom() * 0.6 : 0.3;
    cam.z = clamp(cam.z * Math.exp(-e.deltaY * 0.0015), minZ, 1.6);
    if (mode === 'porthole') portholeZoom = cam.z;
    else { const after = toWorld(sx, sy); cam.x = clamp(cam.x + before.x - after.x, 0, W); cam.y = clamp(cam.y + before.y - after.y, 0, H); }
  }, { passive: false });
  canvas.addEventListener('dblclick', () => { if (mode === 'porthole') setMode('observatory'); });
  canvas.addEventListener('contextmenu', e => { e.preventDefault(); host && host.showMenu(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || mode !== 'observatory') return;
    if (!$('atlas').hidden) { closeAtlas(); return; }
    if (tool) selectTool(null); else setMode('porthole');
  });
  /* ---------------- god powers ---------------- */
  let hover = null;
  const TOOL_HINT = {
    bait: '点一处水面，往那里撒一把饵料',
    current: toolStep => toolStep ? '再点一下：营养泉要漂去的地方' : '先点一处营养泉（发着暖光的那几团）',
    light: '点一处水面，那里会照进一束光，浮游生物长得更快',
    barrier: '按住拖出一道光墙，把两边暂时隔开',
    favor: '点一只生命：它这一支接下来十分钟不会被吞、不会被吸，吃得更饱'
  };
  function selectTool(name) {
    tool = name; toolState = null;
    document.querySelectorAll('#powers button').forEach(b => b.classList.toggle('active', b.dataset.power === tool));
    const h = TOOL_HINT[name];
    $('hint').textContent = name ? (typeof h === 'function' ? h(false) : h) + ' · Esc 取消' : '拖动平移 · 滚轮缩放 · 点一只看看它' + (WEB ? ' · 打字或点水面就是喂食' : ' · Esc 收起');
  }
  function usePower(name, params) {
    const res = engine.godPower(name, params, 'user');
    if (!res.ok) notice(res.wait ? `「${E.POWERS[name].name}」还要 ${res.wait} 秒才能再用。` : '没能使用神力：' + res.reason + '。', 4000);
    selectTool(null);
    renderPanel(true);
    return res;
  }
  function aimTool(w) {
    if (tool === 'bait' || tool === 'light' || tool === 'favor') return usePower(tool, { x: w.x, y: w.y });
    if (tool === 'current') {
      if (!toolState) {
        let best = -1, bd = 700;
        engine.vents.forEach((v, i) => { const p = engine.ventPosition(v), d = Math.hypot(p.x - w.x, p.y - w.y); if (d < bd) { bd = d; best = i; } });
        if (best < 0) { notice('要先点在一处营养泉附近。', 3000); return; }
        toolState = { vent: best }; $('hint').textContent = TOOL_HINT.current(true) + ' · Esc 取消'; return;
      }
      return usePower('current', { vent: toolState.vent, x: w.x, y: w.y });
    }
  }
  document.querySelectorAll('#powers button').forEach(b => b.addEventListener('click', () => selectTool(tool === b.dataset.power ? null : b.dataset.power)));
  function updatePowerButtons() {
    if (mode !== 'observatory' || !engine) return;
    document.querySelectorAll('#powers button').forEach(b => {
      const left = Math.ceil(engine.cooldowns[b.dataset.power]);
      b.disabled = left > 0; b.querySelector('small').textContent = left > 0 ? left + ' 秒' : '可用';
    });
  }
  $('feedBtn').addEventListener('click', manualFeed);
  $('expandBtn').addEventListener('click', () => setMode('observatory'));
  $('collapseBtn').addEventListener('click', () => setMode('porthole'));
  $('followBtn').addEventListener('click', () => { freeCam = !freeCam; if (!freeCam && cam.z < 0.25) cam.z = 0.45; director.refreshAt = 0; syncButtons(); });
  $('runawayBadge').addEventListener('click', () => { setMode('observatory'); setTimeout(() => $('runawayCard').scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 400); });
  $('stasisBadge').addEventListener('click', () => { setMode('observatory'); setTimeout(() => $('stasisCard').scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 400); });
  $('autoBtn').addEventListener('click', () => { if (focus.mode === 'auto' && !freeCam) return; watchAuto(false); if (cam.z < 0.25) cam.z = 0.45; });
  const fitZoom = () => Math.min((width - 340) / W, (height - 60) / H) * 0.95;
  $('fitBtn').addEventListener('click', () => { freeCam = true; cam.x = W / 2; cam.y = H / 2; cam.z = fitZoom(); syncButtons(); });
  const openJournal = () => host ? host.openJournal() : window.open('journal.html');
  if (WEB) {
    const SPEEDS = [1, 4, 16];
    $('webFeedBtn').addEventListener('click', () => { if (engine) { manualFeed(); activity = 1; } });
    $('webSpeedBtn').addEventListener('click', () => { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; $('webSpeedBtn').textContent = speed + '×'; $('webSpeedBtn').classList.toggle('on', speed > 1); });
    let restartArmed = 0; // (a second click within 4 s confirms: some embedded viewers refuse confirm())
    $('webRestartBtn').addEventListener('click', () => {
      const btn = $('webRestartBtn');
      if (Date.now() - restartArmed > 4000) {
        restartArmed = Date.now(); btn.textContent = '再点一次：清空'; btn.classList.add('on');
        setTimeout(() => { if (Date.now() - restartArmed >= 4000) { btn.textContent = '重来'; btn.classList.remove('on'); } }, 4100);
        return;
      }
      try { localStorage.removeItem(LOCAL_KEY); } catch {}
      saveBlocked = true; location.reload();
    });
    // Clicking (or tapping) the water drops food too: on a phone that is the only way to feed.
    canvas.addEventListener('pointerdown', () => { if (!engine) return; const now = performance.now(); if (now - lastDrop < 320) return; lastDrop = now; activity = 1; dropFromAbove('click', 1); });
    const touch = matchMedia('(pointer: coarse)').matches;
    $('webHint').textContent = touch ? '点一点水面，就是在喂它' : '在这个页面上随便打几个字，就是在喂它 ⌨';
    $('hint').textContent = '拖动平移 · 滚轮缩放 · 点一只看看它 · 打字或点水面就是喂食';
    const dashHead = $('envBox').parentElement.querySelector('h3'), small = document.createElement('small'); small.textContent = '网页版读不到电脑的状态，天气保持平常'; dashHead.replaceChildren('示意电脑 ', small);
    $('hint').dataset.web = '1';
    $('webPanelBtn').addEventListener('click', () => document.body.classList.toggle('panel-open')); // (clicking the water is a little food too, as clicks anywhere are on the desktop)
    setInterval(() => { if (engine) $('webHint').hidden = engine.getStage().index >= 2 || mode !== 'observatory'; }, 1000);
  }
  $('journalBtn').addEventListener('click', openJournal);
  $('obsJournalBtn').addEventListener('click', openJournal);
  $('menuBtn').addEventListener('click', () => host && host.showMenu());
  $('obsMenuBtn').addEventListener('click', () => host && host.showMenu());
  const tankEl = $('tank');
  tankEl.addEventListener('mouseenter', () => { pointerInside = true; host && host.hover(true); });
  tankEl.addEventListener('mouseleave', () => { pointerInside = false; host && host.hover(false); });
  // Any hands-on moment (dragging, zooming, aiming a power) earns a second of smooth 60 fps.
  for (const ev of ['pointerdown', 'pointermove', 'wheel']) tankEl.addEventListener(ev, e => { if (ev !== 'pointermove' || e.buttons || tool) interactUntil = performance.now() + 1200; }, { passive: true });
  // In the observatory the tank's name can be edited in place.
  $('title').addEventListener('dblclick', () => { if (mode !== 'observatory') return; const t = $('title'); t.contentEditable = 'true'; t.textContent = tank.name; t.focus(); document.getSelection().selectAllChildren(t); });
  $('title').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('title').blur(); } });
  $('title').addEventListener('blur', () => {
    const t = $('title'); if (t.contentEditable !== 'true') return; t.contentEditable = 'false';
    const name = t.textContent.trim().slice(0, 24); if (name) { tank.name = name; if (host) host.renameTank(name); } caption();
  });
  function syncButtons() { $('followBtn').classList.toggle('on', !freeCam); $('autoBtn').classList.toggle('on', !freeCam && focus.mode === 'auto'); }

  function setMode(m) {
    if (WEB && m === 'porthole') m = 'observatory'; // (no corner window on the web)
    if (m === mode) return;
    mode = m;
    if (m !== 'observatory') $('atlas').hidden = true;
    document.body.classList.toggle('observatory', m === 'observatory');
    if (m === 'observatory') { freeCam = false; cam.z = 0.5; $('stasisBadge').hidden = true; $('runawayBadge').hidden = true; renderPanel(true); updatePowerButtons(); }
    else { selectTool(null); freeCam = false; pickedId = null; cam.z = portholeZoom; const c = star(); if (c) { cam.x = c.x; cam.y = c.y; } if (stasisFlag) $('stasisBadge').hidden = false; if (engine && engine.runaway.active.length) $('runawayBadge').hidden = false; }
    syncButtons();
    if (host) host.setMode(m);
  }

  if (!host) {
    // Browser preview: typing anywhere on the page stands in for the global key listener.
    document.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
      const t = e.target; if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return; // (typing a law value or a name is not feeding)
      onKey(/[a-z]/i.test(e.key) ? 'letter' : /\d/.test(e.key) ? 'digit' : e.key === ' ' ? 'space' : 'symbol');
    });
    window.bitlingDebug = { setClimate: receiveClimate, key: onKey, mouse: onMouse, wheel: onWheel, selectTool, aimTool, usePower, setMode, get engine() { return engine; }, set speed(v) { speed = v; }, cam,
      follow: id => { followId = id; }, skip: debugSkip, fastForward: (sec, care = true) => {
        for (let i = 0; i < sec * 20; i++) { if (care && i % 50 === 0) dropFromAbove(['letter', 'letter', 'digit', 'space', 'symbol'][i % 5]);
          engine.step(0.05, { activity: .3, hour: 14 }); if (i % 1200 === 0) { recordPopulation(true); ensureFollow(false); const c = star(); if (c && !freeCam) { cam.x = c.x; cam.y = c.y; } } }
        collectEvents(false);
      } };
  }

  /* ---------------- drawing ---------------- */
  function resize() {
    const r = canvas.getBoundingClientRect();
    width = Math.max(1, r.width); height = Math.max(1, r.height); dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
  }
  function look(c) {
    const b = engine.body(c), sp = engine.speciesOf(c.species);
    let hash = 0; for (let i = 0; i < c.genome.length; i++) hash = (hash * 31 + c.genome.charCodeAt(i)) % 997;
    return {
      hue: ((c._hue !== undefined ? c._hue : sp ? sp.hue : 168) + (hash % 17) - 8 + 360) % 360,
      glow: Math.min(1, 0.35 + 0.18 * b.count.SENSE), fronds: Math.min(5, b.count.FIN), shape: b.shape,
      lobes: 2 + (c.genome.length % 5), lobeDepth: 0.012 + Math.min(0.035, c.genome.length * 0.0006),
      full: Math.min(1, c.energy / 100)
    };
  }
  const speciesHue = id => { const sp = engine.speciesOf(id); return sp ? sp.hue : 168; };

  /* Screen-space water: deeper water is darker; light beams drift with the camera for parallax. */
  function drawWater() {
    for (const k in shown) shown[k] += (climate.stress[k] - shown[k]) * 0.02; // ease, so the water changes like weather
    const depth = clamp(cam.y / H, 0, 1), pop = engine.creatures.length / E.MAX_CREATURES;
    const g = ctx.createLinearGradient(0, 0, 0, height);
    const l1 = 26 - depth * 10 + pop * 3 + shown.gpu * 3, l2 = 19 - depth * 8 + pop * 2;
    // CPU warms the water's colour; memory clouds it.
    const hue = isDigital() ? 205 : 188 - 34 * shown.cpu, sat = (isDigital() ? 40 : 48) - 22 * shown.mem;
    g.addColorStop(0, `hsl(${hue},${sat}%,${l1}%)`); g.addColorStop(1, `hsl(${hue - 10},${sat - 2}%,${l2}%)`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, width, height);
    ctx.save(); ctx.globalCompositeOperation = 'screen';
    for (let i = 0; i < 4; i++) {
      const x = ((i * 260 - cam.x * cam.z * 0.15) % (width + 400) + width + 400) % (width + 400) - 200;
      const beam = ctx.createLinearGradient(x, 0, x + 120, height);
      beam.addColorStop(0, `rgba(${200 + 40 * shown.gpu},228,198,${0.07 * (1 - depth) * (0.4 + 1.5 * shown.gpu) * (1 - 0.6 * shown.mem)})`); beam.addColorStop(1, 'rgba(181,218,198,0)');
      ctx.fillStyle = beam; ctx.beginPath(); ctx.moveTo(x - 50, 0); ctx.lineTo(x - 15, 0); ctx.lineTo(x + 160, height); ctx.lineTo(x + 40, height); ctx.fill();
    }
    ctx.restore();
  }
  /* Ambient cue: drifting motes whose density and colours follow the whole population, even off-screen. */
  function refreshAmbient() {
    const counts = new Map();
    for (const c of engine.creatures) counts.set(c.species, (counts.get(c.species) || 0) + 1);
    ambientPalette = [...counts.entries()].map(([id, n]) => ({ hue: speciesHue(id), n }));
    const want = Math.min(70, 8 + Math.round(engine.creatures.length / 6));
    while (ambient.length < want) ambient.push({ x: Math.random(), y: Math.random(), p: Math.random() * 6.28, s: .4 + Math.random() * .8, hue: null });
    ambient.length = want;
    const total = ambientPalette.reduce((a, b) => a + b.n, 0) || 1;
    for (const m of ambient) {
      let pick = Math.random() * total; m.hue = 168;
      for (const p of ambientPalette) { pick -= p.n; if (pick <= 0) { m.hue = p.hue; break; } }
    }
  }
  function drawAmbient(t) {
    const shake = shown.disk * 14; // disk activity: the motes tremble
    for (const m of ambient) {
      const x = ((m.x * width + Math.sin(t * .05 + m.p) * 20 + Math.sin(t * 3.1 + m.p * 7) * shake - cam.x * cam.z * .3 * m.s) % width + width) % width;
      const y = ((m.y * height - t * 3 * m.s + Math.cos(t * 2.7 + m.p * 5) * shake - cam.y * cam.z * .3 * m.s) % height + height) % height;
      ctx.fillStyle = `hsla(${m.hue},55%,78%,${.10 + Math.sin(t * .4 + m.p) * .04})`;
      ctx.beginPath(); ctx.arc(x, y, 1 + m.s, 0, 6.28); ctx.fill();
    }
    // Network traffic: foreign DNA glinting in the water.
    const n = Math.round(shown.net * 14);
    for (let i = 0; i < n; i++) {
      const tw = Math.max(0, Math.sin(t * 1.7 + i * 2.3));
      ctx.fillStyle = `rgba(214,236,255,${.35 * tw})`;
      ctx.fillRect((rand(i + Math.floor(t / 4) * 13) * width) | 0, (rand(i * 3 + 1 + Math.floor(t / 4) * 7) * height) | 0, 2, 2);
    }
  }
  /* Memory: the water turns murky over everything inside it. Strong GPU light brightens the surface. */
  function drawMurk() {
    if (shown.mem > 0.32) {
      const a = (shown.mem - 0.32) / 0.68;
      ctx.fillStyle = `rgba(58,66,44,${0.42 * a})`; ctx.fillRect(0, 0, width, height);
    }
    if (shown.gpu > 0.6) {
      const g = ctx.createLinearGradient(0, 0, 0, height * 0.45), a = (shown.gpu - 0.6) / 0.4;
      g.addColorStop(0, `rgba(255,246,210,${0.22 * a})`); g.addColorStop(1, 'rgba(255,246,210,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, width, height * 0.45);
    }
  }
  function worldTransform() { ctx.setTransform(dpr * cam.z, 0, 0, dpr * cam.z, dpr * (centerX() - cam.x * cam.z), dpr * (height / 2 - cam.y * cam.z)); }
  function visible(x, y, pad) { return Math.abs(x - cam.x) < viewW() / 2 + pad && Math.abs(y - cam.y) < viewH() / 2 + pad; }

  function drawWorldScenery(t) {
    // Nutrient vents: warm glows where plankton grows.
    for (const v of engine.vents) {
      const p = engine.ventPosition(v);
      if (!visible(p.x, p.y, 500)) continue;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 420);
      g.addColorStop(0, 'rgba(206,222,160,.07)'); g.addColorStop(1, 'rgba(206,222,160,0)');
      ctx.fillStyle = g; ctx.fillRect(p.x - 420, p.y - 420, 840, 840);
    }
    // Sea floor and plants along the bottom of the world.
    if (visible(cam.x, H - 60, 200)) {
      const riverBed = engine.map && engine.map.zones.some(z => z.kind === 'disk');
      const g = ctx.createLinearGradient(0, H - 160, 0, H);
      g.addColorStop(0, 'rgba(10,30,26,0)'); g.addColorStop(1, 'rgba(10,30,26,.9)');
      ctx.fillStyle = g; ctx.fillRect(Math.max(0, cam.x - viewW()), H - 160, viewW() * 2, 160);
      const x0 = Math.floor((cam.x - viewW() / 2 - 200) / 90), x1 = Math.ceil((cam.x + viewW() / 2 + 200) / 90);
      for (let i = x0; i <= x1; i++) {
        if (riverBed || rand(i) < 0.45) continue;
        const x = i * 90 + rand(i + 7) * 60, len = 80 + rand(i + 50) * 200, bend = (rand(i + 9) - .5) * 60, wave = Math.sin(t * .35 + x * .01) * 8;
        ctx.strokeStyle = `rgba(100,152,117,${.16 + rand(i + 52) * .15})`; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(x, H); ctx.bezierCurveTo(x - bend * .4, H - len * .3, x + bend + wave, H - len * .75, x + bend * .65 + wave, H - len); ctx.stroke();
      }
    }
    // Soft darkness beyond the edges of the world.
    ctx.fillStyle = 'rgba(4,14,18,.55)';
    const L = cam.x - viewW(), R = cam.x + viewW(), T = cam.y - viewH(), B = cam.y + viewH();
    if (L < 0) ctx.fillRect(L, T, -L, B - T);
    if (R > W) ctx.fillRect(W, T, R - W, B - T);
    if (T < 0) ctx.fillRect(Math.max(L, 0), T, Math.min(R, W) - Math.max(L, 0), -T);
    if (B > H) ctx.fillRect(Math.max(L, 0), H, Math.min(R, W) - Math.max(L, 0), B - H);
  }


  /* ---------------- the hardware map ---------------- */
  // A made-up machine, only for the browser preview (?map=demo); the desktop app always uses the real one.
  const DEMO_HARDWARE = { profile: { cpu: { cores: Array.from({ length: 12 }, (_, i) => ({ eff: i < 8 ? 1 : 0 })) }, mem: { dimms: [16, 16] }, gpus: [{ vramGB: 8, integrated: false }],
    disks: [{ id: 0, media: 'nvme', sizeGB: 1000, health: 'healthy' }, { id: 1, media: 'hdd', sizeGB: 2000, health: 'warning', bad: { reallocated: 24, pending: 2, uncorrectable: 0 } }], nets: [{ wifi: true, up: true }, { wifi: false, up: false }] },
    names: { cpu: '示意 CPU', gpus: ['示意显卡'], disks: ['示意固态盘', '示意机械盘'], nets: ['Wi-Fi', '以太网'] } };
  /** The web trial's machine: the core count and memory the browser reports (Chrome rounds memory and caps it at 8 GB;
   *  others say nothing, then 16 GB), the rest from the made-up machine. Nothing here leaves the page. */
  function browserHardware() {
    const n = clamp(Math.round(navigator.hardwareConcurrency || 8), 2, 32), mem = navigator.deviceMemory ? Math.max(4, navigator.deviceMemory) : 16;
    const p = JSON.parse(JSON.stringify(DEMO_HARDWARE));
    p.profile.cpu.cores = Array.from({ length: n }, (_, i) => ({ eff: i < Math.ceil(n * 2 / 3) ? 1 : 0 }));
    p.profile.mem.dimms = [mem / 2, mem / 2];
    p.names.cpu = `你的 CPU（${n} 个逻辑核心）`;
    return p;
  }
  let hwNames = null, lastHardware;
  function applyHardware(h) {
    lastHardware = h;
    if (!engine) return;
    hwNames = h ? h.names || null : null;
    engine.setMap(h ? E.buildMap(h.profile) : null);
  }
  const HEALTH_NAMES = { healthy: '健康', warning: '有警告', unhealthy: '不健康', unknown: '健康状况未知' };
  const fmtSize = gb => gb >= 1000 ? (gb / 1000).toFixed(gb >= 10000 ? 0 : 1) + ' TB' : Math.round(gb) + ' GB';
  function zoneLabel(z) {
    const P = engine.map.profile, N = hwNames || {};
    if (z.kind === 'cpu') {
      const big = engine.map.springs.filter(s => s.kind === 'big').length, small = engine.map.springs.filter(s => s.kind === 'small').length;
      return `核心温泉 · ${P.cores.length} 个线程` + (big ? `（${big} 大核 + ${small} 小核）` : '');
    }
    if (z.kind === 'mem') return '内存之海' + (P.dimms.length ? ' · ' + (P.dimms.length > 1 ? P.dimms.length + ' 条：' : '') + P.dimms.map(g => g + ' GB').join(' + ') : '');
    if (z.kind === 'gpu') { const g = P.gpus[z.index]; return 'GPU 浅滩 · ' + ((N.gpus && N.gpus[z.index]) || (g.integrated ? '核显' : '独显')) + (g.vramGB ? ` · ${g.vramGB} GB` : ''); }
    if (z.kind === 'disk') {
      const d = P.disks[z.index], hurt = engine.map.reefs.filter(r => r.disk === z.index).length, dead = engine.map.dead.filter(r => r.disk === z.index).length;
      return `水道 ${z.index + 1} · ${E.MEDIA_NAMES[d.media]}${d.sizeGB ? ' · ' + fmtSize(d.sizeGB) : ''} · ${HEALTH_NAMES[d.health]}` + (hurt || dead ? `（${[hurt ? hurt + ' 处暗礁' : '', dead ? dead + ' 片死水' : ''].filter(Boolean).join('、')}）` : '') + (N.disks && N.disks[z.index] ? ' · ' + N.disks[z.index] : '');
    }
    const n = P.nets[z.index];
    return '海峡 · ' + ((N.nets && N.nets[z.index]) || (n.wifi ? 'Wi-Fi' : '有线网卡')) + (n.up ? '' : ' · 断开（海峡关闭）');
  }
  /** Where a creature is, in a few words, for the caption and the cards. */
  function placeName(x, y) {
    const z = engine.zoneAt(x, y); if (!z) return '外海';
    if (z.kind === 'cpu') {
      let best = null, bd = 1e9; for (const sp of engine.map.springs) { const d = Math.hypot(sp.x - x, sp.y - y); if (d < bd) { bd = d; best = sp; } }
      return best && bd < 220 ? `核心 ${best.core + 1} 的温泉旁` : '核心温泉区';
    }
    if (z.kind === 'mem') { const k = clamp(Math.floor((y - z.y) / z.h * z.basins), 0, z.basins - 1); return z.basins > 1 ? `内存之海 · 第 ${k + 1} 条内存` : '内存之海'; }
    if (z.kind === 'gpu') return 'GPU 浅滩';
    if (z.kind === 'disk') return `水道 ${z.index + 1}` + (engine.map.dead.some(d => d.disk === z.index && Math.hypot(d.x - x, d.y - y) < d.r) ? '的死水里' : '');
    return '网络海峡';
  }
  const rectVisible = z => z.x < cam.x + viewW() / 2 + 50 && z.x + z.w > cam.x - viewW() / 2 - 50 && z.y < cam.y + viewH() / 2 + 50 && z.y + z.h > cam.y - viewH() / 2 - 50;
  function drawMap(t) {
    const m = engine.map; if (!m) return;
    const px = 1 / cam.z, L = engine.loads, digital = isDigital();
    drawBoard(t);
    if (debugSkip.zones) return;
    for (const z of m.zones) {
      if (!rectVisible(z)) continue;
      const awake = engine.isFound(z.kind, z.index); // an undiscovered part of the computer sleeps: no light, no current
      if (z.kind === 'gpu') { // sunlit shallows: as bright as the GPU is busy
        if (!awake) continue;
        const a = (.04 + .14 * (L.gpus[z.index] ?? .35)) * z.light, g = ctx.createLinearGradient(0, z.y, 0, z.y + z.h);
        g.addColorStop(0, `rgba(225,245,205,${a})`); g.addColorStop(1, 'rgba(225,245,205,0)');
        ctx.fillStyle = g; ctx.fillRect(z.x, z.y, z.w, z.h);
      } else if (z.kind === 'cpu') {
        ctx.fillStyle = digital ? 'rgba(120,220,255,.02)' : 'rgba(255,170,110,.025)'; ctx.fillRect(z.x, z.y, z.w, z.h);
      } else if (z.kind === 'disk') { // a river: darker water; streaks follow the current from inlet to outlet
        const load = L.disks[z.index] ?? .35, v = z.flow * (0.35 + 0.65 * load), hdd = z.media === 'hdd', dir = Math.sign(z.outX - z.inX) || 1;
        const lo = Math.min(z.inX, z.outX), hi = Math.max(z.inX, z.outX);
        const reachAt = x => x < lo ? Math.max(0, 1 - (lo - x) / 350) : x > hi ? Math.max(0, 1 - (x - hi) / 350) : 1;
        ctx.fillStyle = 'rgba(6,22,28,.28)'; ctx.fillRect(z.x, z.y, z.w, z.h);
        ctx.lineWidth = 1.4 * px;
        const x0 = Math.max(z.x, cam.x - viewW() / 2 - 300), x1 = Math.min(z.x + z.w, cam.x + viewW() / 2 + 300);
        for (let lane = 0; lane < 5; lane++) {
          const y = z.y + z.h * (lane + .5) / 5, off = ((t * v * dir + lane * 97) % 260 + 260) % 260;
          for (let x = Math.floor((x0 - off) / 260) * 260 + off; x < x1; x += 260) {
            const k = reachAt(x); if (k < .05) continue;
            const yy = y + (hdd ? Math.sin(x / 280 + t * .2) * z.h * .18 : 0);
            ctx.strokeStyle = `rgba(175,220,230,${(.05 + .08 * load) * k})`;
            ctx.beginPath(); ctx.moveTo(x, yy); ctx.lineTo(x + dir * 60 * k, yy + (hdd ? Math.cos(x / 280) * 8 : 0)); ctx.stroke();
          }
        }
        // The two openings: water wells up out of the outlet and is drawn down into the inlet.
        ctx.strokeStyle = `rgba(185,230,240,${.08 + .1 * load})`;
        ctx.beginPath();
        for (let k = 0; k < 7; k++) {
          const ph = (t * (.25 + .35 * load) + k / 7) % 1, sx = (k - 3) * 40;
          const yo = z.y + z.h * .6 - ph * (z.h * .6 + 220); ctx.moveTo(z.outX + sx, yo); ctx.lineTo(z.outX + sx, yo - 34);
          const yi = z.y - 200 + ph * (200 + z.h * .45); ctx.moveTo(z.inX + sx, yi); ctx.lineTo(z.inX + sx, yi + 22);
        }
        ctx.stroke();
      } else if (z.kind === 'net') {
        if (!z.up) { ctx.fillStyle = 'rgba(30,38,44,.35)'; ctx.fillRect(z.x, z.y, z.w, z.h); continue; }
        if (!awake) continue;
        const load = L.nets[z.index] ?? .2;
        ctx.fillStyle = 'rgba(130,170,255,.035)'; ctx.fillRect(z.x, z.y, z.w, z.h);
        ctx.strokeStyle = `rgba(170,200,255,${.05 + .12 * load})`; ctx.lineWidth = 1.4 * px; ctx.beginPath();
        for (let lane = 0; lane < 6; lane++) {
          const y = z.y + z.h * (.3 + .4 * (lane + .5) / 6), off = ((t * 40 * load + lane * 53) % 180 + 180) % 180;
          for (let x = z.x + z.w - off; x > z.x - 40; x -= 180) { const wob = z.wifi ? Math.sin(t * 2 + x * .03 + lane) * 10 : 0; ctx.moveTo(x, y + wob); ctx.lineTo(x - 40, y + wob * .6); }
        }
        ctx.stroke();
      }
    }
    // The bus tide: pulses of traffic ride the traces through every opening, swaying with the water (this is the
    // current that carries drifters from one part of the computer into the next).
    {
      const ink = boardInk(), ph = engine.time * 6.2832 / E.TIDE_PERIOD, sz = Math.max(5, 2 * px);
      ctx.fillStyle = `rgba(${ink.glow},.3)`;
      for (const g of engine._busGaps()) {
        if (!visible(g.h ? g.mid : g.at, g.h ? g.at : g.mid, g.len / 2 + 420)) continue;
        const n = clamp(Math.floor(g.len / 60), 4, 10), off = -Math.cos(ph + g.phase) * 200;
        for (let k = 0; k < n; k++) {
          const a = g.mid + (k - (n - 1) / 2) * 24, b = g.at + off + ((k * 53) % 90 - 45);
          if (g.h) ctx.fillRect(a - sz / 2, b - sz, sz, sz * 2); else ctx.fillRect(b - sz, a - sz / 2, sz * 2, sz);
        }
      }
    }
    // Hot springs: each glows with its own core's load. (In a digital world an idle core is the rich one.)
    const coresAwake = engine.isFound('cpu', 0);
    for (const sp of m.springs) {
      if (!visible(sp.x, sp.y, 320)) continue;
      if (!coresAwake) { ctx.fillStyle = 'rgba(14,26,28,.6)'; ctx.beginPath(); ctx.ellipse(sp.x, sp.y, 13, 8, 0, 0, 6.28); ctx.fill(); continue; }
      const load = L.cores[sp.core] ?? .35, heat = clamp(load * sp.heat, 0, 1), rich = digital ? 1 - load : heat;
      const r = 60 + 170 * rich, g = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, r);
      if (digital) { g.addColorStop(0, `rgba(150,235,255,${.08 + .18 * rich})`); g.addColorStop(1, 'rgba(150,235,255,0)'); }
      else { g.addColorStop(0, `hsla(${30 - 20 * heat},90%,${60 + 10 * heat}%,${.06 + .22 * heat})`); g.addColorStop(1, 'hsla(20,90%,60%,0)'); }
      ctx.fillStyle = g; ctx.fillRect(sp.x - r, sp.y - r, r * 2, r * 2);
      const mouth = sp.kind === 'big' ? 16 : sp.kind === 'small' ? 10 : 13;
      ctx.fillStyle = 'rgba(14,26,28,.75)'; ctx.beginPath(); ctx.ellipse(sp.x, sp.y, mouth, mouth * .6, 0, 0, 6.28); ctx.fill();
      ctx.strokeStyle = digital ? `rgba(160,235,255,${.25 + .4 * rich})` : `hsla(25,80%,70%,${.25 + .5 * heat})`; ctx.lineWidth = 1.5 * px; ctx.stroke();
      for (let k = 0; k < 3; k++) { // rising shimmer
        const ph = (t * (.25 + .5 * rich) + k / 3 + sp.core * .37) % 1, bx = sp.x + Math.sin(ph * 9 + k + sp.core) * 8, by = sp.y - ph * (60 + 80 * rich);
        ctx.fillStyle = `rgba(235,245,240,${(1 - ph) * (.1 + .25 * rich)})`; ctx.beginPath(); ctx.arc(bx, by, (1.5 + k) * Math.max(1, px), 0, 6.28); ctx.fill();
      }
      if (cam.z > .55) {
        ctx.font = `${10 * px}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(220,235,228,.45)';
        ctx.fillText(`核心 ${sp.core + 1}${sp.kind === 'big' ? ' · 大核' : sp.kind === 'small' ? ' · 小核' : ''}`, sp.x, sp.y + mouth + 14 * px);
      }
    }
    // Dead water: grey, still, a few motionless specks.
    for (const d of m.dead) {
      if (!visible(d.x, d.y, d.r)) continue;
      const g = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r);
      g.addColorStop(0, 'rgba(70,72,66,.38)'); g.addColorStop(.8, 'rgba(60,62,58,.22)'); g.addColorStop(1, 'rgba(60,62,58,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, 6.28); ctx.fill();
      ctx.fillStyle = 'rgba(160,160,150,.25)';
      for (let k = 0; k < 9; k++) { const a = rand(d.x + k) * 6.28, rr = rand(d.y + k * 3) * d.r * .8; ctx.fillRect(d.x + Math.cos(a) * rr, d.y + Math.sin(a) * rr, 2 * px, 2 * px); }
    }
    // Walls: dark rock ridges with a faint lit edge. The gaps are the buses between the parts.
    // (Walls are the board's ground planes: a dark band, copper along both edges, a fence of vias down the middle.)
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(8,20,24,.9)'; ctx.lineWidth = 44; ctx.beginPath();
    for (const w of m.walls) { ctx.moveTo(w[0], w[1]); ctx.lineTo(w[2], w[3]); }
    ctx.stroke(); ctx.lineCap = 'butt';
    const ink = boardInk();
    ctx.strokeStyle = `rgba(${ink.cu},.2)`; ctx.lineWidth = Math.max(1.2 * px, 2.5); ctx.beginPath();
    for (const w of m.walls) {
      if (w[1] === w[3]) { ctx.moveTo(w[0], w[1] - 21); ctx.lineTo(w[2], w[3] - 21); ctx.moveTo(w[0], w[1] + 21); ctx.lineTo(w[2], w[3] + 21); }
      else if (w[0] === w[2]) { ctx.moveTo(w[0] - 21, w[1]); ctx.lineTo(w[2] - 21, w[3]); ctx.moveTo(w[0] + 21, w[1]); ctx.lineTo(w[2] + 21, w[3]); }
    }
    ctx.stroke();
    // Reefs: bad sectors, jagged rock in the river.
    for (const r of m.reefs) {
      if (!visible(r.x, r.y, r.r + 20)) continue;
      ctx.beginPath();
      for (let k = 0; k <= 10; k++) { const a = k / 10 * 6.283, rr = r.r * (.72 + .38 * rand(r.x * 7 + r.y + k)); const x = r.x + Math.cos(a) * rr, y = r.y + Math.sin(a) * rr; k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.closePath(); ctx.fillStyle = 'rgba(22,24,27,.92)'; ctx.fill();
      ctx.strokeStyle = 'rgba(210,130,100,.3)'; ctx.lineWidth = 1.4 * px; ctx.stroke();
    }
  }
  /** Region names, drawn above the fog: found parts by name, the rest only as a question. */
  function drawMapLabels() {
    const m = engine.map; if (!m || mode !== 'observatory' || cam.z >= .9) return;
    const px = 1 / cam.z;
    ctx.font = `600 ${13 * px}px system-ui, sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    for (const z of m.zones) {
      if (!rectVisible(z)) continue;
      const found = engine.isFound(z.kind, z.index);
      if (!found && z.kind === 'net' && !z.up) continue; // a closed strait cannot be reached, so it stays unknown
      // Labels may not run into the next region: shorten to fit.
      let label = found ? zoneLabel(z) : '？？？ · 尚未发现'; const x = z.x + 40, y = z.y + (z.kind === 'disk' ? 14 : 34), room = z.w - 80;
      while (label.length > 6 && ctx.measureText(label).width > room) label = label.slice(0, -2) + '…';
      ctx.fillStyle = 'rgba(4,14,18,.5)'; ctx.fillRect(x - 8 * px, y - 4 * px, ctx.measureText(label).width + 16 * px, 21 * px);
      ctx.fillStyle = !found ? 'rgba(200,214,210,.42)' : z.kind === 'disk' && z.health !== 'healthy' && z.health !== 'unknown' ? 'rgba(240,190,160,.85)' : 'rgba(220,236,228,.75)';
      ctx.fillText(label, x, y);
    }
    ctx.textBaseline = 'alphabetic';
  }

  /* ---------------- the circuit board under the water (0.13) ---------------- */
  // Built once per map by board.js; drawn from Path2D groups (by region and by 1200 px cell), so only what is on
  // screen is drawn when zoomed in, and from one pre-rendered picture of the whole board when zoomed out.
  const BOARD_INK = {
    carbon: { cu: '214,172,116', pad: '228,192,130', edge: '170,206,196', silk: '226,236,228', body: '5,14,16', glow: '255,226,160' },
    octal: { cu: '128,212,178', pad: '160,226,192', edge: '170,206,196', silk: '226,236,228', body: '5,14,16', glow: '200,255,226' },
    digital: { cu: '118,208,245', pad: '150,224,250', edge: '160,214,236', silk: '220,238,246', body: '3,12,18', glow: '200,240,255' },
  };
  const boardInk = () => BOARD_INK[engine.universe] || BOARD_INK.carbon;
  const BCELL = 1200, BOARD_CACHE_SCALE = 0.3;
  let board = null;
  function boardFor(m) {
    if (board && board.map === m) return board;
    const groups = new Map();
    const group = (z, x, y) => {
      const key = z + ':' + Math.floor(x / BCELL) + ',' + Math.floor(y / BCELL); let g = groups.get(key);
      if (!g) groups.set(key, g = { z, x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9, p: {}, texts: [] });
      return g;
    };
    const P = (g, k) => g.p[k] || (g.p[k] = new Path2D());
    const grow = (g, x0, y0, x1, y1) => { g.x0 = Math.min(g.x0, x0); g.y0 = Math.min(g.y0, y0); g.x1 = Math.max(g.x1, x1); g.y1 = Math.max(g.y1, y1); };
    const rr = (path, x, y, w, h, r) => { if (path.roundRect) path.roundRect(x, y, w, h, r); else path.rect(x, y, w, h); };
    const ring = (g, x, y, r) => { const p = P(g, 'via'); p.moveTo(x + r, y); p.arc(x, y, r, 0, 6.2832); grow(g, x - r, y - r, x + r, y + r); };
    const pad = (g, x, y, w, h) => { P(g, 'pad').rect(x, y, w, h); grow(g, x, y, x + w, y + h); };
    for (const it of BitlingBoard.build(m).items) {
      switch (it.t) {
        case 'trace': {
          let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (let i = 0; i < it.pts.length; i += 2) { x0 = Math.min(x0, it.pts[i]); x1 = Math.max(x1, it.pts[i]); y0 = Math.min(y0, it.pts[i + 1]); y1 = Math.max(y1, it.pts[i + 1]); }
          const g = group(it.z, (x0 + x1) / 2, (y0 + y1) / 2), p = P(g, 't' + it.w);
          p.moveTo(it.pts[0], it.pts[1]); for (let i = 2; i < it.pts.length; i += 2) p.lineTo(it.pts[i], it.pts[i + 1]);
          grow(g, x0 - it.w, y0 - it.w, x1 + it.w, y1 + it.w); break;
        }
        case 'via': ring(group(it.z, it.x, it.y), it.x, it.y, it.r); break;
        case 'vias': for (let i = 0; i < it.pts.length; i += 2) ring(group(it.z, it.pts[i], it.pts[i + 1]), it.pts[i], it.pts[i + 1], it.r); break;
        case 'pads': for (let i = 0; i < it.pts.length; i += 2) pad(group(it.z, it.pts[i], it.pts[i + 1]), it.pts[i] - it.s / 2, it.pts[i + 1] - it.s / 2, it.s, it.s); break;
        case 'fence': { const g = group(it.z, it.x + it.w / 2, it.y + it.h / 2); for (let x = it.x; x <= it.x + it.w; x += 24) { ring(g, x, it.y, 4); ring(g, x, it.y + it.h, 4); } for (let y = it.y + 24; y < it.y + it.h; y += 24) { ring(g, it.x, y, 4); ring(g, it.x + it.w, y, 4); } break; }
        case 'chip': {
          const g = group(it.z, it.x + it.w / 2, it.y + it.h / 2);
          P(g, 'body').rect(it.x, it.y, it.w, it.h); P(g, 'edge').rect(it.x, it.y, it.w, it.h); grow(g, it.x - 14, it.y - 14, it.x + it.w + 14, it.y + it.h + 14);
          if (it.grid) { const e = P(g, 'edge'), [c, r] = it.grid; for (let k = 1; k < c; k++) { e.moveTo(it.x + it.w * k / c, it.y + 6); e.lineTo(it.x + it.w * k / c, it.y + it.h - 6); } for (let k = 1; k < r; k++) { e.moveTo(it.x + 6, it.y + it.h * k / r); e.lineTo(it.x + it.w - 6, it.y + it.h * k / r); } }
          if (it.dot) { const p = P(g, 'pad'), r = Math.min(7, it.w * .06 + 2); p.moveTo(it.x + 12 + r, it.y + 12 + r); p.arc(it.x + 12 + r, it.y + 12 + r, r, 0, 6.2832); }
          const n = it.n, sides = it.pins === 'all' ? 'lrtb' : it.pins;
          for (const sd of sides) {
            const along = sd === 'l' || sd === 'r' ? it.h : it.w, step = along / (n + 1), pw = Math.max(4, step * .45), pl = 12;
            for (let k = 1; k <= n; k++) {
              const o = step * k - pw / 2;
              if (sd === 'l') pad(g, it.x - pl, it.y + o, pl, pw); else if (sd === 'r') pad(g, it.x + it.w, it.y + o, pl, pw);
              else if (sd === 't') pad(g, it.x + o, it.y - pl, pw, pl); else pad(g, it.x + o, it.y + it.h, pw, pl);
            }
          }
          break;
        }
        case 'fingers': {
          const g = group(it.z, it.x + it.w / 2, it.y + it.h / 2);
          if (it.dir === 'h') { const step = it.w / it.n; for (let k = 0; k < it.n; k++) pad(g, it.x + step * k + step * .2, it.y, step * .6, it.h); }
          else { const step = it.h / it.n; for (let k = 0; k < it.n; k++) pad(g, it.x, it.y + step * k + step * .2, it.w, step * .6); }
          break;
        }
        case 'smd': { const g = group(it.z, it.x + it.w / 2, it.y + it.h / 2); P(g, 'body').rect(it.x, it.y, it.w, it.h); if (it.w >= it.h) { pad(g, it.x - 2, it.y, it.w * .3, it.h); pad(g, it.x + it.w * .72, it.y, it.w * .3, it.h); } else { pad(g, it.x, it.y - 2, it.w, it.h * .3); pad(g, it.x, it.y + it.h * .72, it.w, it.h * .3); } break; }
        case 'outline': { const g = group(it.z, it.x + it.w / 2, it.y + it.h / 2); rr(P(g, 'silk'), it.x, it.y, it.w, it.h, it.r); grow(g, it.x - 4, it.y - 4, it.x + it.w + 4, it.y + it.h + 4); break; }
        case 'mark': { const g = group(it.z, it.x, it.y), p = P(g, 'silk'); p.moveTo(it.x, it.y); p.lineTo(it.x + it.s, it.y); p.lineTo(it.x, it.y + it.s); p.closePath(); grow(g, it.x, it.y, it.x + it.s, it.y + it.s); break; }
        case 'circle': { const g = group(it.z, it.x, it.y), p = P(g, 'silk'); p.moveTo(it.x + it.r, it.y); p.arc(it.x, it.y, it.r, 0, 6.2832); grow(g, it.x - it.r, it.y - it.r, it.x + it.r, it.y + it.r); break; }
        case 'arc': { const g = group(it.z, (it.x0 + it.x1) / 2, it.y), p = P(g, 'silk'); p.moveTo(it.x0, it.y); p.quadraticCurveTo((it.x0 + it.x1) / 2, it.y - it.sag * 2, it.x1, it.y); grow(g, it.x0, it.y - it.sag * 2, it.x1, it.y + 4); break; }
        case 'arm': {
          const g = group(it.z, (it.x0 + it.x1) / 2, (it.y0 + it.y1) / 2), p = P(g, 'silk'), dx = it.x1 - it.x0, dy = it.y1 - it.y0, l = Math.hypot(dx, dy) || 1, nx = -dy / l * 10, ny = dx / l * 10;
          p.moveTo(it.x0 + nx, it.y0 + ny); p.lineTo(it.x1 + nx * .4, it.y1 + ny * .4); p.lineTo(it.x1 - nx * .4, it.y1 - ny * .4); p.lineTo(it.x0 - nx, it.y0 - ny); p.closePath();
          p.rect(it.x1 - 14, it.y1 - 10, 28, 20); grow(g, Math.min(it.x0, it.x1) - 20, Math.min(it.y0, it.y1) - 20, Math.max(it.x0, it.x1) + 20, Math.max(it.y0, it.y1) + 20); break;
        }
        case 'silk': { const g = group(it.z, it.x, it.y); g.texts.push(it); grow(g, it.x, it.y, it.x + it.text.length * it.size, it.y + it.size); break; }
      }
    }
    board = { map: m, groups: [...groups.values()], cache: null, cacheKey: '' };
    return board;
  }
  /** How strongly a region's board shows: a found part is powered, an unknown one is dark copper. */
  const boardPower = z => z === 'wall' ? .6 : engine.discovered.includes(z) ? 1 : .3;
  function paintBoard(g, view, minText) {
    const ink = boardInk();
    for (const gr of board.groups) {
      if (view && (gr.x1 < view[0] || gr.x0 > view[2] || gr.y1 < view[1] || gr.y0 > view[3])) continue;
      const k = boardPower(gr.z), p = gr.p;
      if (p.body) { g.fillStyle = `rgba(${ink.body},${.36 + .14 * k})`; g.fill(p.body); }
      for (const w of [3, 4, 6, 12]) if (p['t' + w]) { g.strokeStyle = `rgba(${ink.cu},${(.07 + .13 * k) * (w > 6 ? .8 : 1)})`; g.lineWidth = w; g.stroke(p['t' + w]); }
      if (p.via) { g.strokeStyle = `rgba(${ink.cu},${.1 + .18 * k})`; g.lineWidth = 3; g.stroke(p.via); }
      if (p.pad) { g.fillStyle = `rgba(${ink.pad},${.07 + .15 * k})`; g.fill(p.pad); }
      if (p.edge) { g.strokeStyle = `rgba(${ink.edge},${.06 + .12 * k})`; g.lineWidth = 2.5; g.stroke(p.edge); }
      if (p.silk) { g.strokeStyle = `rgba(${ink.silk},${.05 + .08 * k})`; g.lineWidth = 3; g.stroke(p.silk); }
      if (gr.texts.length) {
        g.textAlign = 'left'; g.textBaseline = 'top';
        for (const tx of gr.texts) { if (tx.size < minText) continue; g.font = `600 ${tx.size}px ui-monospace, Consolas, monospace`; g.fillStyle = `rgba(${ink.silk},${.1 + .16 * k})`; g.fillText(tx.text, tx.x, tx.y); }
        g.textBaseline = 'alphabetic';
      }
    }
  }
  function boardCache(b) {
    const key = engine.universe + '|' + engine.discovered.join(',');
    if (b.cache && b.cacheKey === key) return b.cache;
    const cv = b.cache || document.createElement('canvas');
    cv.width = Math.ceil(W * BOARD_CACHE_SCALE); cv.height = Math.ceil(H * BOARD_CACHE_SCALE);
    const g = cv.getContext('2d'); g.setTransform(BOARD_CACHE_SCALE, 0, 0, BOARD_CACHE_SCALE, 0, 0);
    paintBoard(g, null, 22);
    b.cache = cv; b.cacheKey = key; return cv;
  }
  function drawBoard(t) {
    const m = engine.map; if (!m || typeof BitlingBoard === 'undefined' || debugSkip.board) return;
    const b = boardFor(m);
    if (cam.z * dpr <= BOARD_CACHE_SCALE * 1.7) { ctx.imageSmoothingEnabled = true; ctx.drawImage(boardCache(b), 0, 0, W, H); }
    else paintBoard(ctx, [cam.x - viewW() / 2, cam.y - viewH() / 2, cam.x + viewW() / 2, cam.y + viewH() / 2], 7 / cam.z);
  }
  // When a part is found, power runs out through its circuits from where the first creature came in.
  let powerWaves = [], knownFound = null;
  function watchDiscoveries(t) {
    const m = engine.map; if (!m) { knownFound = null; powerWaves = []; return; }
    if (!knownFound || knownFound.map !== m) { knownFound = { map: m, keys: new Set(engine.discovered) }; powerWaves = []; return; }
    for (const k of engine.discovered) {
      if (knownFound.keys.has(k)) continue;
      knownFound.keys.add(k);
      const z = m.zones.find(zz => zz.kind + zz.index === k); if (!z) continue;
      const rec = engine.records.find(r => r.kind === 'found-' + k), c = rec && rec.who ? engine.creatureById(rec.who) : null;
      powerWaves.push({ k, z, x: c ? c.x : z.x + z.w / 2, y: c ? c.y : z.y + z.h / 2, t0: t });
    }
  }
  function drawPowerWaves(t, b) {
    if (!powerWaves.length) return;
    const ink = boardInk();
    // (Drawn above the fog, so the current is seen running out through the still-dark part as it wakes.)
    powerWaves = powerWaves.filter(w => t - w.t0 < 7);
    const px = 1 / cam.z;
    for (const w of powerWaves) {
      const age = t - w.t0, R = 200 + age * 950, band = 700, a = Math.pow(1 - age / 7, 1.3), z = w.z;
      if (!rectVisible(z)) continue;
      ctx.save();
      ctx.beginPath(); ctx.rect(z.x, z.y, z.w, z.h); ctx.clip();
      ctx.beginPath(); ctx.arc(w.x, w.y, R, 0, 6.2832); ctx.arc(w.x, w.y, Math.max(1, R - band), 0, 6.2832, true); ctx.clip();
      ctx.fillStyle = `rgba(${ink.glow},${.07 * a})`; ctx.fillRect(z.x, z.y, z.w, z.h);
      for (const gr of b.groups) {
        if (gr.z !== w.k) continue;
        for (const lw of [3, 4, 6, 12]) if (gr.p['t' + lw]) { ctx.strokeStyle = `rgba(${ink.glow},${.75 * a})`; ctx.lineWidth = Math.max(lw + 4, 2.2 * px); ctx.stroke(gr.p['t' + lw]); }
        if (gr.p.via) { ctx.strokeStyle = `rgba(${ink.glow},${.75 * a})`; ctx.lineWidth = Math.max(4, 1.6 * px); ctx.stroke(gr.p.via); }
        if (gr.p.pad) { ctx.fillStyle = `rgba(${ink.glow},${.65 * a})`; ctx.fill(gr.p.pad); }
        if (gr.p.edge) { ctx.strokeStyle = `rgba(${ink.glow},${.5 * a})`; ctx.lineWidth = Math.max(3, 1.4 * px); ctx.stroke(gr.p.edge); }
      }
      ctx.restore();
    }
  }
  /* ---------------- exploration fog (0.13) ---------------- */
  // Water no creature has been near is dark: deep dark where the part of the computer is still unknown,
  // a thin veil where the part is known but nobody has swum there yet. It lifts gently as they arrive.
  let fog = null, fogAt = 0;
  function updateFog(t) {
    const m = engine.map; if (!m) { fog = null; return; }
    if (!fog || fog.map !== m || fog.engine !== engine) {
      const cols = E.FOG_COLS, rows = E.FOG_ROWS, cv = document.createElement('canvas'); cv.width = cols; cv.height = rows;
      const zoneOf = []; for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) { const z = engine.zoneAt((x + .5) * E.FOG, (y + .5) * E.FOG); zoneOf.push(z ? [z.kind, z.index] : ['mem', 0]); }
      fog = { map: m, engine, cv, g: cv.getContext('2d'), img: cv.getContext('2d').createImageData(cols, rows), a: new Float32Array(cols * rows).fill(-1), zoneOf };
    }
    const dt = clamp(t - fogAt, 0, .5); fogAt = t;
    const ex = engine.explored, f = fog, d = f.img.data; let changed = false;
    for (let i = 0; i < f.a.length; i++) {
      const zk = f.zoneOf[i], target = ex[i] ? 0 : engine.isFound(zk[0], zk[1]) ? .42 : .9, cur = f.a[i];
      let next = cur < 0 ? target : Math.abs(cur - target) < .004 ? target : cur + (target - cur) * Math.min(1, dt * .9);
      if (next !== cur) { f.a[i] = next; changed = true; d[i * 4] = 2; d[i * 4 + 1] = 8; d[i * 4 + 2] = 11; d[i * 4 + 3] = Math.round(next * 255); }
    }
    if (changed) f.g.putImageData(f.img, 0, 0);
  }
  function drawFog() {
    if (!fog || !engine.map || debugSkip.fog) return;
    // Only the part of the fog that is on screen and not already clear (most of a well-explored world is).
    const C = E.FOG, cols = E.FOG_COLS, rows = E.FOG_ROWS, a = fog.a;
    const gx0 = clamp(Math.floor((cam.x - viewW() / 2) / C) - 1, 0, cols - 1), gx1 = clamp(Math.floor((cam.x + viewW() / 2) / C) + 1, 0, cols - 1);
    const gy0 = clamp(Math.floor((cam.y - viewH() / 2) / C) - 1, 0, rows - 1), gy1 = clamp(Math.floor((cam.y + viewH() / 2) / C) + 1, 0, rows - 1);
    let x0 = cols, y0 = rows, x1 = -1, y1 = -1;
    for (let y = gy0; y <= gy1; y++) for (let x = gx0; x <= gx1; x++) if (a[x + y * cols] > .003) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) return;
    x0 = Math.max(0, x0 - 1); y0 = Math.max(0, y0 - 1); x1 = Math.min(cols - 1, x1 + 1); y1 = Math.min(rows - 1, y1 + 1);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(fog.cv, x0, y0, x1 - x0 + 1, y1 - y0 + 1, x0 * C, y0 * C, (x1 - x0 + 1) * C, (y1 - y0 + 1) * C);
  }
  function drawCircuitGrid() {
    if (!isDigital() || engine.map) return; // (with a map, the board itself is the circuit)
    const step = 160, x0 = Math.floor((cam.x - viewW()) / step) * step, y0 = Math.floor((cam.y - viewH()) / step) * step;
    ctx.strokeStyle = 'rgba(120,200,220,.05)'; ctx.lineWidth = 1 / cam.z;
    ctx.beginPath();
    for (let x = x0; x < cam.x + viewW(); x += step) { ctx.moveTo(x, Math.max(0, y0)); ctx.lineTo(x, Math.min(H, cam.y + viewH())); }
    for (let y = y0; y < cam.y + viewH(); y += step) { ctx.moveTo(Math.max(0, x0), y); ctx.lineTo(Math.min(W, cam.x + viewW()), y); }
    ctx.stroke();
  }
  function drawPowers(t) {
    const px = 1 / cam.z;
    for (const l of engine.lights) {
      const a = Math.min(1, l.left / 30) * .5;
      const g = ctx.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r);
      g.addColorStop(0, `rgba(255,236,170,${.09 * a})`); g.addColorStop(.7, `rgba(255,236,170,${.04 * a})`); g.addColorStop(1, 'rgba(255,236,170,0)');
      ctx.fillStyle = g; ctx.fillRect(l.x - l.r, l.y - l.r, l.r * 2, l.r * 2);
    }
    for (const w of engine.barriers) {
      const a = Math.min(1, w.left / 30);
      ctx.strokeStyle = `rgba(190,235,255,${.18 * a})`; ctx.lineWidth = 14 * px; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); ctx.stroke();
      ctx.strokeStyle = `rgba(220,245,255,${(.55 + Math.sin(t * 2) * .15) * a})`; ctx.lineWidth = 2 * px;
      ctx.beginPath(); ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); ctx.stroke();
    }
    // Bait: a soft shadow of the hand above the water while the handful is still landing.
    for (const r of engine.baits) {
      const a = Math.min(1, r.left / 10);
      const g = ctx.createRadialGradient(r.x, r.y - 200, 0, r.x, r.y - 200, 260);
      g.addColorStop(0, `rgba(4,16,20,${.22 * a})`); g.addColorStop(1, 'rgba(4,16,20,0)');
      ctx.fillStyle = g; ctx.fillRect(r.x - 260, r.y - 460, 520, 520);
    }
    if (mode !== 'observatory') return;
    // Vents are always marked in the observatory; while aiming a warm current they are numbered and the target shows.
    engine.vents.forEach((v, i) => {
      const p = engine.ventPosition(v), sel = tool === 'current' && toolState && toolState.vent === i;
      ctx.strokeStyle = `rgba(226,214,150,${tool === 'current' ? (sel ? .9 : .55) : .18})`; ctx.lineWidth = 1.4 * px;
      ctx.setLineDash([6 * px, 6 * px]); ctx.beginPath(); ctx.arc(p.x, p.y, 120, 0, 6.28); ctx.stroke(); ctx.setLineDash([]);
      if (v.tx !== null) {
        ctx.strokeStyle = 'rgba(226,214,150,.45)'; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(v.tx, v.ty); ctx.stroke();
        ctx.fillStyle = 'rgba(226,214,150,.6)'; ctx.beginPath(); ctx.arc(v.tx, v.ty, 4 * px, 0, 6.28); ctx.fill();
      }
      if (tool === 'current') { ctx.fillStyle = 'rgba(240,230,180,.85)'; ctx.font = `500 ${13 * px}px "Segoe UI", "Microsoft YaHei", sans-serif`; ctx.textAlign = 'center'; ctx.fillText('营养泉 ' + (i + 1), p.x, p.y - 130); }
    });
    if (tool === 'barrier' && toolState) {
      ctx.strokeStyle = 'rgba(220,245,255,.6)'; ctx.lineWidth = 2 * px; ctx.setLineDash([8 * px, 6 * px]);
      ctx.beginPath(); ctx.moveTo(toolState.x1, toolState.y1); ctx.lineTo(toolState.x2, toolState.y2); ctx.stroke(); ctx.setLineDash([]);
    }
    if (hover && (tool === 'bait' || tool === 'light' || tool === 'favor' || (tool === 'current' && toolState))) {
      ctx.strokeStyle = tool === 'light' || tool === 'favor' ? 'rgba(255,236,170,.5)' : 'rgba(200,230,240,.5)'; ctx.lineWidth = 1.5 * px; ctx.setLineDash([6 * px, 6 * px]);
      ctx.beginPath(); ctx.arc(hover.x, hover.y, tool === 'light' ? 450 : tool === 'bait' ? 240 : tool === 'favor' ? 140 : 120, 0, 6.28); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  /* Every particle is made of a byte; typed food shows its own character (a random one from its key category). */
  const PARTICLE_COLOR = { plankton: '#c4e0aa', photon: '#fff6d0', dust: '#d2c0ee', flesh: '#f0a6b0', prey: '#f2a99a', bait: '#d9a861', light: '#fff2c8' };
  function drawParticle(kind, v, s) {
    ctx.fillStyle = PARTICLE_COLOR[kind] || '#ecd8a2';
    if (kind === 'letter' || kind === 'digit' || kind === 'symbol') ctx.fillText(String.fromCharCode(v), 0, 0);
    else if (kind === 'space') { ctx.strokeStyle = '#ecd8a2'; ctx.lineWidth = s; ctx.beginPath(); ctx.arc(0, 0, 3 * s, 0, 6.28); ctx.stroke(); }
    else if (kind === 'click') { ctx.beginPath(); ctx.moveTo(0, -3.5 * s); ctx.lineTo(3 * s, 0); ctx.lineTo(0, 3.5 * s); ctx.lineTo(-3 * s, 0); ctx.closePath(); ctx.fill(); }
    else if (kind === 'photon') { ctx.beginPath(); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, rr = (i % 2 ? 1 : 3.2) * s; i ? ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) : ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); } ctx.closePath(); ctx.fill(); }
    else if (kind === 'bait') { ctx.beginPath(); ctx.moveTo(-3 * s, -1.5 * s); ctx.lineTo(2.5 * s, -2.5 * s); ctx.lineTo(3 * s, 1.5 * s); ctx.lineTo(-2 * s, 2.5 * s); ctx.closePath(); ctx.fill(); }
    else if (kind === 'plankton' || kind === 'dust' || kind === 'light') { ctx.beginPath(); ctx.arc(0, 0, (kind === 'light' ? 2.4 : 1.8) * s, 0, 6.28); ctx.fill(); }
    else if (kind === 'flesh') { ctx.beginPath(); ctx.ellipse(0, 0, 2.8 * s, 2.2 * s, .5, 0, 6.28); ctx.fill(); }
    else if (kind === 'prey') { // a whole small creature, curled up in the vacuole
      ctx.globalAlpha *= .8; ctx.beginPath(); ctx.ellipse(0, 0, 5 * s, 3.8 * s, .6, 0, 6.28); ctx.fill();
      ctx.fillStyle = '#7a3f44'; ctx.beginPath(); ctx.arc(.8 * s, -.4 * s, 1.3 * s, 0, 6.28); ctx.fill(); }
    else { ctx.beginPath(); ctx.ellipse(0, 0, 2.6 * s, 2 * s, .4, 0, 6.28); ctx.fill(); }
  }
  function drawFood(t, detail) {
    const px = 1 / cam.z;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `600 ${11 * Math.max(px * 0.85, 1)}px ui-monospace, Consolas, monospace`;
    for (const f of engine.food) {
      if (!visible(f.x, f.y, 20)) continue;
      const a = clamp(Math.min(f.age * 3, (f.life - f.age) * .4), 0, 1);
      if (f.kind === 'plankton' || f.kind === 'dust' || (f.kind === 'photon' && detail < 0.5)) { // the common, small things: cheap dots
        ctx.fillStyle = f.kind === 'plankton' ? `rgba(196,224,170,${.35 * a})` : f.kind === 'dust' ? `rgba(210,192,238,${.45 * a})` : `rgba(255,246,208,${.5 * a * (.6 + .4 * Math.sin(t * 3 + f.id))})`;
        if (isDigital() && f.kind === 'plankton') { const r = Math.max(1.8, 1.4 * px); ctx.fillStyle = `rgba(140,220,235,${.45 * a})`; ctx.fillRect(f.x - r, f.y - r, r * 2, r * 2); continue; }
        ctx.beginPath(); ctx.arc(f.x, f.y, Math.max(1.6, 1.2 * px), 0, 6.28); ctx.fill();
        continue;
      }
      if (detail < 0.5) { ctx.fillStyle = `rgba(239,214,152,${.6 * a})`; ctx.beginPath(); ctx.arc(f.x, f.y, 2 * px, 0, 6.28); ctx.fill(); continue; }
      ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.rotation + Math.sin(t + f.x) * .15);
      const s = Math.max(1, px * 0.85);
      const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 12 * s); glow.addColorStop(0, `rgba(239,214,152,${.25 * a})`); glow.addColorStop(1, 'rgba(239,214,152,0)');
      ctx.fillStyle = glow; ctx.fillRect(-12 * s, -12 * s, 24 * s, 24 * s);
      ctx.globalAlpha = a;
      drawParticle(f.kind, f.v, s);
      ctx.restore();
    }
  }

  /* Eating, as it really happens in the engine: a particle is pulled in (the membrane bulges out to it),
   * then sits in a food vacuole shrinking as it dissolves; breaking one lights the nucleus. */
  function drawFeeding(c, r, h, px, membrane, t) {
    const alpha = ctx.globalAlpha;
    ctx.font = `600 ${9 * px}px ui-monospace, Consolas, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    c.held.forEach((it, i) => {
      const slot = i * 2.4 + c.phase * .3 + t * .15, ix = Math.cos(slot) * r * .46, iy = Math.sin(slot) * r * .46;
      const e = it.enter * it.enter * (3 - 2 * it.enter);
      const x = it.ox + (ix - it.ox) * e, y = it.oy + (iy - it.oy) * e;
      const d = Math.hypot(x, y);
      if (it.enter < 1 && d > r * .85 && membrane > 0) { // pseudopod reaching out and closing around it
        const a = Math.atan2(y, x);
        ctx.lineCap = 'round';
        ctx.strokeStyle = `hsla(${h},55%,70%,${.3 * membrane * alpha})`; ctx.lineWidth = Math.max(3 * px, r * .55 * (1 - e * .6));
        ctx.beginPath(); ctx.moveTo(Math.cos(a) * r * .6, Math.sin(a) * r * .6); ctx.lineTo(x, y); ctx.stroke();
        ctx.strokeStyle = `hsla(${h},58%,86%,${.4 * membrane * alpha})`; ctx.lineWidth = px;
        ctx.beginPath(); ctx.arc(x, y, Math.max(4 * px, r * .25 * (1 - e * .5)), 0, 6.28); ctx.stroke();
      }
      const k = 1 - it.t;
      ctx.strokeStyle = `hsla(${h},60%,88%,${.3 * k * alpha})`; ctx.lineWidth = px;  // the vacuole around it
      ctx.beginPath(); ctx.arc(x, y, (it.kind === 'prey' ? 10 : 6) * px * (.6 + .4 * k), 0, 6.28); ctx.stroke();
      ctx.save(); ctx.translate(x, y); const sc = Math.max(.35, 1 - .75 * it.t); ctx.scale(sc, sc);
      ctx.globalAlpha = alpha * (.15 + .85 * k);
      drawParticle(it.kind, it.v, px * .8);
      ctx.restore();
    });
    ctx.globalAlpha = alpha;
  }

  /* Full-detail creature. Appearance also follows the tank's growth stage (byte → cell). */
  /* Which way a body points. Physics uses its velocity; the picture eases toward it, and holds still when the
   * creature barely moves, so long bodies do not spin on the spot. Kept here, not on the creature (that is saved). */
  const orientations = new Map(), speeds = new Map();
  /** Smoothed swimming speed, for squash-and-stretch and the swimming wave. */
  function speedOf(c) { const v = Math.hypot(c.vx, c.vy), o = speeds.get(c.id); const s = o === undefined ? v : o + (v - o) * .08; speeds.set(c.id, s); if (speeds.size > engine.creatures.length * 2 + 50) speeds.clear(); return s; }
  function orientOf(c) {
    let o = orientations.get(c.id);
    const v = Math.hypot(c.vx, c.vy), target = Math.atan2(c.vy, c.vx);
    if (o === undefined) o = target;
    else if (v > 3) { const d = ((target - o) % 6.2832 + 9.4248) % 6.2832 - 3.1416; o += d * Math.min(1, .05 + v * .004); }
    orientations.set(c.id, o);
    if (orientations.size > engine.creatures.length * 2 + 50) { const alive = new Set(engine.creatures.map(x => x.id)); for (const k of orientations.keys()) if (!alive.has(k)) orientations.delete(k); }
    return o;
  }
  /* ---------------- feedback, in proportion ----------------
   * small: a creature takes something in → a few sparks at its edge;
   * medium: one becomes two → rings and motes (drawn with the engine's split effect);
   * large: a new species, or a first in the atlas → a wide double pulse, and the line in the notice. */
  const feedback = [], heldSeen = new Map();
  function noteFeeding(c, r, h) {
    const prev = heldSeen.get(c.id) || 0, now = c.held.length;
    heldSeen.set(c.id, now);
    if (now > prev && feedback.length < 60) { const a = Math.random() * 6.28; feedback.push({ kind: 'eat', x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r, a, hue: h, t0: performance.now(), life: 380 }); }
  }
  function bigMoment(x, y, hue) { feedback.push({ kind: 'big', x, y, hue, t0: performance.now(), life: 2600 }); }
  function drawFeedback() {
    const now = performance.now(), px = 1 / cam.z;
    for (let i = feedback.length - 1; i >= 0; i--) {
      const f = feedback[i], k = (now - f.t0) / f.life;
      if (k >= 1) { feedback.splice(i, 1); continue; }
      if (f.kind === 'eat') {
        ctx.strokeStyle = `hsla(${f.hue + 30},90%,88%,${(1 - k) * .8})`; ctx.lineWidth = 1.2 * px; ctx.beginPath();
        for (let j = 0; j < 4; j++) { const a = f.a + (j - 1.5) * .5, d0 = 3 + k * 10, d1 = d0 + 5 * (1 - k); ctx.moveTo(f.x + Math.cos(a) * d0, f.y + Math.sin(a) * d0); ctx.lineTo(f.x + Math.cos(a) * d1, f.y + Math.sin(a) * d1); }
        ctx.stroke();
      } else {
        const e = 1 - Math.pow(1 - k, 3);
        for (const [lag, w] of [[0, 2.2], [.18, 1.2]]) {
          const kk = clamp((k - lag) / (1 - lag), 0, 1); if (kk <= 0) continue;
          ctx.strokeStyle = `hsla(${f.hue},80%,88%,${(1 - kk) * .6})`; ctx.lineWidth = w * px * (1 + 2 * (1 - kk));
          ctx.beginPath(); ctx.arc(f.x, f.y, 20 + (1 - Math.pow(1 - kk, 3)) * 420, 0, 6.28); ctx.stroke();
        }
        const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, 160); g.addColorStop(0, `hsla(${f.hue},90%,85%,${(1 - e) * .35})`); g.addColorStop(1, `hsla(${f.hue},90%,85%,0)`);
        ctx.fillStyle = g; ctx.fillRect(f.x - 160, f.y - 160, 320, 320);
      }
    }
  }
  function drawCreature(c, t, stage) {
    const p = look(c), h = p.hue, bits = engine.byteOf(c.genome), px = 1 / cam.z;
    const membrane = smooth(1, 2.2, stage), gather = smooth(0.6, 2, stage), organ = smooth(1.8, 2.6, stage);
    const frondF = smooth(3, 3.8, stage), glowF = 0.55 + 0.45 * smooth(3.4, 4, stage);
    const sat = 45 + p.glow * 25 * glowF;
    const sleep = c.state === 'rest' || c.state === 'dormant' || c.state === 'drift', fade = c.fade || 0;
    const breath = 1 + Math.sin(t * (sleep ? 1.2 : 1.8) + c.phase) * .035;
    const r = c.radius * (0.75 + 0.45 * membrane) * breath;
    const split = c.splitProgress || 0, dividing = split * split * (3 - 2 * split);
    const energyLight = clamp(c.energy / 65, .35, 1) * (c.elder ? .7 : 1) * (c.state === 'dormant' ? .6 : 1);
    ctx.save(); ctx.translate(c.x, c.y);
    ctx.globalAlpha = clamp(c.age / 2, 0, 1) * (1 - fade);
    if (favored.has(c.species)) { // (眷顾: a soft gold ring)
      ctx.strokeStyle = `rgba(255,226,150,${.35 + .2 * Math.sin(t * 2.4 + c.phase)})`; ctx.lineWidth = 1.6 * px;
      ctx.beginPath(); ctx.arc(0, 0, r * 1.9, 0, 6.28); ctx.stroke();
    }
    const halo = ctx.createRadialGradient(0, 0, r * .2, 0, 0, r * 3.2);
    halo.addColorStop(0, `hsla(${h},${sat + 10}%,72%,${(sleep ? .07 : .14) * (.6 + p.glow * .8) * glowF})`); halo.addColorStop(1, `hsla(${h},60%,60%,0)`);
    ctx.fillStyle = halo; ctx.fillRect(-r * 3.2, -r * 3.2, r * 6.4, r * 6.4);
    if (organ < 1) { // the byte: eight 0/1 glyphs from the first four bases, orbiting a tiny core
      ctx.font = `600 ${(10.5 - gather * 2) * px}px ui-monospace, Consolas, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const orbit = Math.max(r * (1.25 - gather * .6), (15 - gather * 7) * px);
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * 6.283 + t * (.25 - gather * .1) + c.phase, flick = .55 + .45 * Math.sin(t * 2.1 + i * 1.7 + c.id);
        ctx.fillStyle = `hsla(${h},70%,${78 + flick * 12}%,${(1 - organ) * (.45 + flick * .55)})`;
        ctx.fillText(bits[i], Math.cos(a) * orbit, Math.sin(a) * orbit);
      }
    }
    const rot = orientOf(c);
    ctx.rotate(rot);
    // The body plan grows in with the membrane: a byte is round; the genes' shape shows as it becomes a cell.
    const sh = p.shape, grow = membrane, A = Math.pow(Math.sqrt(sh.aspect), grow), W = 1 / A;
    const taper = sh.taper * grow, frill = sh.frill * grow;
    /* Procedural motion (presentation only; the physics lives in the engine):
     * - squash and stretch: faster bodies stretch along their path, keeping their area;
     * - wide discs swim like jellyfish, with a rhythmic squeeze;
     * - every body carries a wave from head to tail, strongest at the tail, much stronger in long bodies;
     * - fins beat at twice the body's wave. */
    const vs = speedOf(c), swimming = !sleep && (c.state === 'swim' || vs > 12), go = clamp(vs / 50, 0, 1);
    const stretch = 1 + .12 * go * membrane; ctx.scale(stretch, 1 / stretch);
    const wideK = clamp((1 - sh.aspect) / .4, 0, 1) * membrane;
    if (wideK > 0) { const pulse = Math.pow(Math.max(0, Math.sin(t * (swimming ? 3.2 : 1.1) + c.phase)), 3) * wideK; ctx.scale(1 - .06 * pulse, 1 + .1 * pulse); }
    const longK = clamp((sh.aspect - 1.05) / .6, 0, 1) * grow;
    const waveW = swimming ? 4.2 + 3 * go : 1.4, bendAmp = r * W * (.05 + .22 * longK) * (swimming ? 1 : .45) * membrane;
    const bend = x => { const u = clamp(-x / (r * A), -1, 1); return bendAmp * Math.pow((u + 1) / 2, 1.6) * Math.sin(2.6 * u - waveW * t + c.phase); };
    const outline = (a, wob) => { // a point on the membrane at angle a (0 = front)
      const ca = Math.cos(a), x = ca * r * A * wob * (1 + .08 * taper * ca);
      return [x, Math.sin(a) * r * W * wob * (1 - .34 * taper * ca) + bend(x)];
    };
    // A real pseudopod: only creatures that run "extend" have one, and it is as long as their actual reach.
    if (c.reach > 2 && membrane > 0) {
      const L = c.reach, wob = Math.sin(t * 3 + c.id) * r * .12, tip = r * A * .95, wd = r * W * .26;
      ctx.fillStyle = `hsla(${h},50%,68%,${.22 * membrane})`; ctx.strokeStyle = `hsla(${h},58%,85%,${.45 * membrane})`; ctx.lineWidth = px;
      ctx.beginPath(); ctx.moveTo(tip * .85, -wd);
      ctx.quadraticCurveTo(tip + L * .55, -wd * .55 + wob, tip + L, wob);
      ctx.quadraticCurveTo(tip + L * .55, wd * .55 + wob, tip * .85, wd); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    // Fins (flagella) trail from the back. Each one sits where its gene sits: genes near the start of the genome
    // put their fin on one side, genes near the end on the other.
    const fins = frondF > 0 ? sh.organs.filter(o => o.op === 'FIN').slice(0, 6) : [];
    fins.forEach((o, i) => {
      const off = fins.length === 1 ? 0 : (o.pos - .5) * 1.6, back = Math.PI + off * .9;
      const [bx, by] = outline(back, 1), len = r * (.55 + p.full * .9) * (1 - Math.abs(off) * .2) * frondF * (.8 + .25 * A);
      const dx = Math.cos(back), dy = Math.sin(back) * .6;
      ctx.strokeStyle = `hsla(${h},48%,80%,${(.16 + p.full * .1) * frondF})`; ctx.lineWidth = .9 * px;
      ctx.beginPath(); ctx.moveTo(bx * .95, by * .95);
      const beat = waveW * 2 / 1.6; // twice the body's wave
      ctx.bezierCurveTo(bx + dx * len * .3, by + dy * len * .3 + Math.sin(t * beat * 1.6 + i) * r * .2,
        bx + dx * len * .65, by + dy * len * .65 - Math.sin(t * beat * 1.2 + i) * r * .22,
        bx + dx * len, by + dy * len + Math.sin(t * beat * 1.5 + i) * r * .2);
      ctx.stroke();
    });
    if (membrane > 0) {
      ctx.save(); ctx.scale(1 + dividing * .55, 1 - .12 * dividing); ctx.beginPath();
      const depth = p.lobeDepth * (0.3 + 0.7 * frondF), ruffle = frill > .02 ? .035 + .16 * frill : 0;
      for (let i = 0; i <= 56; i++) {
        const a = i / 56 * 6.283;
        // Ruffles ripple round the edge like beating cilia; everyone also breathes a little.
        const wob = 1 + Math.sin(a * p.lobes + t * .85 + c.phase) * depth * (1 - frill) + Math.sin(a * 5 - t * .7) * .015
          + ruffle * Math.cos(a * sh.lobes + c.phase - t * (sleep ? .5 : 1.4));
        const pinch = split ? 1 - Math.pow(Math.abs(Math.sin(a)), 5) * dividing * .76 : 1;
        const [x, y] = outline(a, wob); i ? ctx.lineTo(x, y * pinch) : ctx.moveTo(x, y * pinch);
      }
      ctx.closePath();
      const mem = ctx.createRadialGradient(-r * .26, -r * .35, 0, 0, 0, r * 1.1 * Math.max(A, W));
      mem.addColorStop(0, `hsla(${h},${sat - 4}%,76%,${.24 * membrane})`); mem.addColorStop(.5, `hsla(${h},${sat - 2}%,60%,${.15 * membrane})`);
      mem.addColorStop(.87, `hsla(${h},${sat + 15}%,79%,${.3 * membrane})`); mem.addColorStop(1, `hsla(${h},${sat + 18}%,89%,${.5 * membrane})`);
      ctx.fillStyle = mem; ctx.fill();
      // A soft outer rim lifts the body off the water behind it (figure over ground).
      ctx.strokeStyle = `hsla(${h},70%,92%,${(sleep ? .08 : .16) * membrane})`; ctx.lineWidth = 3 * px; ctx.stroke();
      ctx.strokeStyle = `hsla(${h},58%,85%,${(sleep ? .33 : .62) * membrane})`; ctx.lineWidth = px; ctx.stroke(); ctx.restore();
      if (organ > 0) {
        ctx.save(); ctx.rotate(-rot);
        ctx.font = `600 ${Math.min(7, Math.max(5, r / px * .28)) * px}px ui-monospace, Consolas, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        for (let i = 0; i < 8; i++) {
          const a = t * (.1 + rand(i + 20) * .07) + i * 2.4 + c.phase, rad = r * (.38 + rand(i + 40) * .3);
          ctx.fillStyle = `hsla(${h + 15},45%,82%,${organ * (.22 + rand(i + 30) * .22)})`; ctx.fillText(bits[i], Math.cos(a) * rad, Math.sin(a) * rad);
        }
        ctx.restore();
      }
    }
    // Sense organs are eyespots on the front half of the rim, placed by their genes.
    if (organ > 0) for (const o of sh.organs) {
      if (o.op !== 'SENSE') continue;
      const [ex, ey] = outline((o.pos - .5) * 2.4, .82);
      ctx.fillStyle = `hsla(18,80%,60%,${.6 * organ})`; ctx.beginPath(); ctx.arc(ex, ey, Math.max(1 * px, r * .075), 0, 6.28); ctx.fill();
      ctx.fillStyle = `hsla(40,95%,85%,${.6 * organ})`; ctx.beginPath(); ctx.arc(ex + r * .02, ey - r * .02, Math.max(.5 * px, r * .035), 0, 6.28); ctx.fill();
    }
    if (c.held.length) { ctx.save(); ctx.rotate(-rot); drawFeeding(c, r, h, px, Math.max(membrane, .3), t); ctx.restore(); }
    if (c.flash > 0) { // breaking a byte apart: a brief light at the centre
      ctx.strokeStyle = `hsla(${h + 20},90%,88%,${.5 * c.flash})`; ctx.lineWidth = 1.5 * px;
      ctx.beginPath(); ctx.arc(0, 0, r * (.3 + .5 * (1 - c.flash)), 0, 6.28); ctx.stroke();
    }
    for (const kc of split > 0 ? [-1, 1] : [0]) {
      const cx = kc * r * split * .44, cy = Math.sin(t * .6 + c.phase) * r * .04, nr = r * (split > 0 ? .18 : .22) * (1.2 - membrane * .2);
      const ng = ctx.createRadialGradient(cx, cy, 0, cx, cy, nr * 3);
      ng.addColorStop(0, `hsla(${h - 5},90%,91%,${Math.min(1, .75 * energyLight + .5 * c.flash)})`); ng.addColorStop(1, `hsla(${h - 5},70%,76%,0)`);
      ctx.fillStyle = ng; ctx.beginPath(); ctx.arc(cx, cy, nr * 3, 0, 6.28); ctx.fill();
      ctx.fillStyle = `hsla(${h - 5},70%,90%,${sleep ? .6 : .95})`; ctx.beginPath(); ctx.ellipse(cx, cy, nr, nr * .9, 0, 0, 6.28); ctx.fill();
    }
    ctx.restore();
  }
  /* Digital natives have no membrane: the body is a block of pixels lit by their own bits (1 = lit, 0 = dark).
   * Before the tank becomes "cells" they are a single row of eight bits; eating, reaching and dividing are drawn in pixels too. */
  function drawDigitalCreature(c, t, stage) {
    const p = look(c), h = p.hue, px = 1 / cam.z, fade = c.fade || 0;
    const assembled = smooth(1, 2.4, stage);
    // The block takes the body plan too: long genes make a long strip, wide ones a broad slab, ruffles stick out as stray pixels.
    const sh = p.shape, shown = Math.min(c.genome.length, 48);
    const aspect = Math.pow(sh.aspect, assembled), cols = Math.max(2, Math.round(Math.sqrt(Math.max(9, shown) * aspect))), rows = Math.max(2, Math.ceil(Math.max(9, shown) / cols));
    const size = c.radius * 1.7, cell = size / Math.sqrt(cols * rows), n = cols * rows;
    const split = c.splitProgress || 0, dividing = split * split * (3 - 2 * split);
    const light = clamp(c.energy / 65, .55, 1) * (c.elder ? .75 : 1) * (c.state === 'dormant' ? .55 : 1);
    ctx.save(); ctx.translate(c.x, c.y);
    ctx.globalAlpha *= clamp(c.age / 2, 0, 1);
    const halo = ctx.createRadialGradient(0, 0, size * .2, 0, 0, size * 1.6);
    halo.addColorStop(0, `hsla(${h},70%,65%,${.12 * light})`); halo.addColorStop(1, `hsla(${h},70%,60%,0)`);
    ctx.fillStyle = halo; ctx.fillRect(-size * 1.6, -size * 1.6, size * 3.2, size * 3.2);
    const rotD = orientOf(c); ctx.rotate(rotD);
    const vsD = speedOf(c), goD = clamp(vsD / 50, 0, 1), stD = 1 + .1 * goD * assembled; ctx.scale(stD, 1 / stD);
    // A real pseudopod is a dotted line of pixels reaching out of the front.
    if (c.reach > 2) {
      const steps = Math.ceil(c.reach / cell);
      ctx.fillStyle = `hsla(${h},70%,75%,${.55 * light})`;
      for (let i = 1; i <= steps; i++) { const d = cols * cell / 2 + i * cell; ctx.fillRect(d - cell * .3, -cell * .3, cell * .6, cell * .6); }
    }
    // Ruffles: a few pixels just outside the edge, blinking in and out like cilia.
    const strays = assembled > .5 ? Math.round(sh.frill * sh.lobes) : 0;
    for (let j = 0; j < strays; j++) {
      const a = j / strays * 6.283 + c.phase, on = Math.sin(t * 2.2 - j * 1.4 + c.id) > -.2;
      if (!on) continue;
      const ex = Math.cos(a), ey = Math.sin(a), k = Math.min((cols * cell / 2 + cell * .9) / Math.max(1e-3, Math.abs(ex)), (rows * cell / 2 + cell * .9) / Math.max(1e-3, Math.abs(ey)));
      ctx.fillStyle = `hsla(${h},80%,78%,${.7 * light * (1 - fade)})`; ctx.fillRect(ex * k - cell * .32, ey * k - cell * .32, cell * .64, cell * .64);
    }
    const glitch = Math.sin(t * 7 + c.id) > .97 ? cell * .5 : 0; // now and then a scanline slips
    for (let i = 0; i < n; i++) {
      const gx = i % cols, gy = Math.floor(i / cols);
      const bit = i < c.genome.length ? c.genome[i] === '1' : false;
      // Grid position once assembled; a single row of 8 while it is still "a byte".
      const rowX = (i - 3.5) * cell * 1.1, rowY = 0;
      // A pointed front narrows the leading columns.
      const narrow = 1 - .3 * sh.taper * assembled * ((gx / Math.max(1, cols - 1)) * 2 - 1);
      let x = (gx - (cols - 1) / 2) * cell + (gy % 2 ? glitch : 0), y = (gy - (rows - 1) / 2) * cell * narrow;
      if (assembled < 1) { if (i >= 8) continue; x = rowX + (x - rowX) * assembled; y = rowY + (y - rowY) * assembled; }
      if (split > 0) x += (gx < cols / 2 ? -1 : 1) * dividing * cell * 1.2;
      if (fade > 0) { const a = rand(i + c.id) * 6.28; x += Math.cos(a) * fade * size * 1.5; y += Math.sin(a) * fade * size * 1.5 - fade * size; }
      // A scan line of light runs from the front to the back as it swims.
      const flick = .7 + .2 * Math.sin(t * 3 + i * 1.3 + c.id) + .25 * goD * Math.max(0, Math.sin(gx / Math.max(1, cols) * -6 + t * 6));
      if (bit) { // a soft bloom behind each lit bit
        ctx.fillStyle = `hsla(${h},90%,70%,${.22 * light * (1 - fade)})`; ctx.fillRect(x - cell * .7, y - cell * .7, cell * 1.4, cell * 1.4);
        ctx.fillStyle = `hsla(${h},85%,${68 + 18 * flick}%,${Math.min(1, .55 + .45 * light + .4 * c.flash) * (1 - fade)})`;
      } else ctx.fillStyle = `hsla(${h},35%,26%,${.4 * (1 - fade)})`;
      ctx.fillRect(x - cell * .42, y - cell * .42, cell * .84, cell * .84);
    }
    if (assembled > .5) { // the frame of the block; flashes when it breaks a byte apart
      ctx.strokeStyle = `hsla(${h},70%,${80 + 15 * c.flash}%,${(.35 + .5 * c.flash) * assembled * (1 - fade)})`; ctx.lineWidth = px * (1 + c.flash);
      const hw = cols * cell / 2 + cell * .3, hh = rows * cell / 2 + cell * .3;
      if (split > 0) { const off = dividing * cell * 1.2; ctx.strokeRect(-hw - off, -hh, hw - cell * .1, hh * 2); ctx.strokeRect(cell * .1, -hh, hw + off, hh * 2); }
      else ctx.strokeRect(-hw, -hh, hw * 2, hh * 2);
    }
    if (c.held.length) { ctx.rotate(-rotD); drawFeeding(c, size * .55, h, px, 1, t); }
    ctx.restore();
  }
  /* Middle distance: each creature is a coloured point of light. */
  function drawDot(c, alpha) {
    const h = look(c).hue, px = 1 / cam.z, r = Math.max(1.8 * px, c.radius * 0.9);
    ctx.globalAlpha = alpha * (1 - (c.fade || 0)) * (c.state === 'dormant' ? .55 : 1);
    const A = Math.sqrt(engine.body(c).shape.aspect); // even as a point of light, a long body looks long
    ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(orientOf(c)); ctx.scale(A, 1 / A);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 2.6);
    g.addColorStop(0, `hsla(${h},70%,82%,.95)`); g.addColorStop(.35, `hsla(${h},60%,65%,.35)`); g.addColorStop(1, `hsla(${h},60%,60%,0)`);
    ctx.fillStyle = g; ctx.fillRect(-r * 2.6, -r * 2.6, r * 5.2, r * 5.2);
    ctx.restore(); ctx.globalAlpha = 1;
  }
  /* Far away: species become clouds. Size follows how many there are; labels name the larger ones. */
  function drawClouds(alpha) {
    const cell = 420, groups = new Map();
    for (const c of engine.creatures) {
      const k = c.species + ':' + Math.floor(c.x / cell) + ':' + Math.floor(c.y / cell);
      let g = groups.get(k); if (!g) { g = { species: c.species, x: 0, y: 0, n: 0 }; groups.set(k, g); }
      g.x += c.x; g.y += c.y; g.n++;
    }
    ctx.save(); ctx.globalCompositeOperation = 'screen';
    for (const g of groups.values()) {
      const x = g.x / g.n, y = g.y / g.n, r = 140 + Math.sqrt(g.n) * 95, h = speciesHue(g.species);
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `hsla(${h},60%,62%,${alpha * Math.min(.34, .1 + g.n * .03)})`); grad.addColorStop(1, `hsla(${h},60%,55%,0)`);
      ctx.fillStyle = grad; ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    ctx.restore();
    if (mode !== 'observatory' || alpha < .3) return;
    const total = new Map();
    for (const g of groups.values()) { const tt = total.get(g.species) || { n: 0, best: null }; tt.n += g.n; if (!tt.best || g.n > tt.best.n) tt.best = g; total.set(g.species, tt); }
    ctx.textAlign = 'center'; ctx.font = `500 ${13 / cam.z}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    const placed = [], lineH = 17 / cam.z;
    for (const [id, tt] of [...total.entries()].sort((a, b) => b[1].n - a[1].n)) {
      if (tt.n < 4) continue;
      const sp = engine.speciesOf(id); if (!sp) continue;
      const x = tt.best.x / tt.best.n; let y = tt.best.y / tt.best.n;
      // Nudge labels down until they no longer overlap one already placed.
      while (placed.some(p => Math.abs(p.x - x) < 110 / cam.z && Math.abs(p.y - y) < lineH)) y += lineH;
      placed.push({ x, y });
      ctx.fillStyle = `hsla(${sp.hue},50%,85%,${alpha * .9})`;
      ctx.fillText(sp.name + ' · ' + tt.n, x, y);
    }
  }
  function drawMarker(c, label, strong) {
    const px = 1 / cam.z, r = Math.max(c.radius * 1.6, 10 * px) + Math.sin(renderTime * 2) * 2 * px;
    ctx.strokeStyle = `rgba(236,246,240,${strong ? .7 : .45})`; ctx.lineWidth = 1.2 * px;
    ctx.setLineDash([4 * px, 4 * px]); ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, 6.28); ctx.stroke(); ctx.setLineDash([]);
    if (label) {
      ctx.font = `500 ${12 * px}px "Segoe UI", "Microsoft YaHei", sans-serif`; ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(236,246,240,.85)'; ctx.fillText(label, c.x, c.y - r - 6 * px);
    }
  }

  /** The branch the camera is on: a faint dashed ring around where most of it is, with its name. */
  function drawGroupMarker(cl, speciesId) {
    const px = 1 / cam.z, sp = engine.speciesOf(speciesId), r = cl.r + Math.sin(renderTime * 1.5) * 4 * px;
    ctx.strokeStyle = `hsla(${sp ? sp.hue : 168},50%,82%,.38)`; ctx.lineWidth = 1.2 * px;
    ctx.setLineDash([3 * px, 7 * px]); ctx.beginPath(); ctx.arc(cl.x, cl.y, r, 0, 6.28); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = `500 ${12 * px}px "Segoe UI", "Microsoft YaHei", sans-serif`; ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(236,246,240,.8)'; ctx.fillText(`「${sp ? sp.name : '?'}」`, cl.x, cl.y - r - 6 * px);
  }

  let favored = new Set();
  function draw() {
    if (!engine) return;
    favored = new Set(engine.favors.filter(f => f.until > engine.time).map(f => f.species));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    drawWater();
    const t = renderTime, z = cam.z;
    drawAmbient(t);
    worldTransform();
    if (engine.map) { watchDiscoveries(t); updateFog(t); }
    drawCircuitGrid();
    drawMap(t);
    drawWorldScenery(t);
    drawPowers(t);
    // Level of detail by zoom (screen pixels per world unit).
    const detail = smooth(0.28, 0.42, z), cloud = 1 - smooth(0.17, 0.32, z), dots = (1 - detail) * (1 - cloud * .7);
    if (cloud > 0.01) drawClouds(cloud);
    if (cloud < 0.95) drawFood(t, detail);
    if (detail > 0.01) {
      for (const [id, trail] of trails) {
        const c = engine.creatureById(id); if (!c) { trails.delete(id); continue; }
        if (trail.length < 2 || !visible(c.x, c.y, 200)) continue;
        ctx.beginPath(); trail.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
        ctx.lineWidth = 1.5 / z; ctx.strokeStyle = `hsla(${look(c).hue},45%,75%,${.06 * detail})`; ctx.stroke();
      }
    }
    drawFeedback(t);
    for (const e of engine.effects) {
      if (!visible(e.x, e.y, 120)) continue;
      if (e.type === 'split') { // medium: a bright double ring and a burst of motes where one became two
        const f = clamp(e.age / e.life, 0, 1), px = 1 / z;
        ctx.strokeStyle = `hsla(${e.hue},70%,86%,${(1 - f) * .55})`; ctx.lineWidth = 1.6 * px; ctx.beginPath(); ctx.arc(e.x, e.y, 8 + f * 80, 0, 6.28); ctx.stroke();
        ctx.strokeStyle = `hsla(${e.hue},70%,86%,${(1 - f) * .25})`; ctx.beginPath(); ctx.arc(e.x, e.y, 4 + f * 48, 0, 6.28); ctx.stroke();
        for (let i = 0; i < 9; i++) { const a = i * .698 + e.x, d = 6 + Math.sqrt(f) * 60; ctx.fillStyle = `hsla(${e.hue + 20},85%,88%,${(1 - f) * .7})`; ctx.beginPath(); ctx.arc(e.x + Math.cos(a) * d, e.y + Math.sin(a) * d, 1.6 * Math.max(1, px * .7), 0, 6.28); ctx.fill(); }
        continue;
      }
      const f = clamp(e.age / e.life, 0, 1), px = 1 / z;
      if (e.type === 'devour') { // swallowed whole: a ring closing in, and a few motes pulled after it
        const ease = 1 - Math.pow(1 - f, 2);
        ctx.strokeStyle = `hsla(${e.hue},65%,80%,${(1 - f) * .6})`; ctx.lineWidth = 1.8 * px;
        ctx.beginPath(); ctx.arc(e.x, e.y, 6 + (1 - ease) * 54, 0, 6.28); ctx.stroke();
        for (let i = 0; i < 8; i++) { const a = i * .785 + f * 2, d = 6 + (1 - ease) * 70; ctx.fillStyle = `hsla(${e.hue + 15},80%,86%,${(1 - f) * .65})`; ctx.beginPath(); ctx.arc(e.x + Math.cos(a) * d, e.y + Math.sin(a) * d, 1.7 * Math.max(1, px * .7), 0, 6.28); ctx.fill(); }
        continue;
      }
      if (e.type === 'dust') {
        for (let i = 0; i < 14; i++) {
          const a = i * 2.4, d = f * (30 + rand(i) * 50);
          ctx.fillStyle = `hsla(${e.hue},60%,85%,${(1 - f) * .5})`; ctx.beginPath(); ctx.arc(e.x + Math.cos(a) * d, e.y + Math.sin(a) * d - f * 40, 1.6 * Math.max(1, px * .6), 0, 6.28); ctx.fill();
        }
        continue;
      }
      const r = 5 + f * (e.type === 'split' ? 65 : e.type === 'spark' ? 20 : e.type === 'power' ? 300 : 30);
      ctx.strokeStyle = e.type === 'spark' ? `hsla(${e.hue + 60},90%,85%,${(1 - f) * .6})` : `hsla(${e.hue},60%,81%,${(1 - f) * .28})`;
      ctx.lineWidth = 1.2 * px; ctx.beginPath(); ctx.arc(e.x, e.y, r, 0, 6.28); ctx.stroke();
    }
    drawFog(); if (engine.map && board && board.map === engine.map) drawPowerWaves(t, board); drawMapLabels();
    const stage = shownStage += (engine.getStage().value - shownStage) * .03;
    for (const c of engine.creatures) {
      if (!visible(c.x, c.y, 80)) continue;
      if (dots > 0.01) drawDot(c, dots);
      const reveal = droppedByte && c === engine.creatures[0] ? droppedByte.reveal : 1; // the founder appears out of its own dissolved byte
      if (detail > 0.01 && reveal > 0) { ctx.globalAlpha = 1; ctx.save(); ctx.globalAlpha = detail * reveal; (isDigital() ? drawDigitalCreature : drawCreature)(c, t, stage); ctx.restore(); noteFeeding(c, c.radius, look(c).hue); }
    }
    ctx.globalAlpha = 1;
    drawDroppedByte(t);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); drawMurk();
    if (director.fade > 0) { ctx.fillStyle = `rgba(2,9,12,${Math.min(1, director.fade * 1.4)})`; ctx.fillRect(0, 0, width, height); } // (a far cut)
    worldTransform();
    if (mode === 'observatory') {
      const s = focus.mode === 'creature' ? star() : null;
      if (s && visible(s.x, s.y, 50)) drawMarker(s, '焦点', true);
      const sh = director.shot;
      if (!s && sh) {
        if (sh.kind === 'event') { const c = engine.creatureById(sh.who); if (c && visible(c.x, c.y, 50)) drawMarker(c, null, true); }
        else if (sh.cluster && visible(sh.cluster.x, sh.cluster.y, sh.cluster.r)) drawGroupMarker(sh.cluster, sh.species);
      }
      const p = engine.creatureById(pickedId); if (p && p !== s && visible(p.x, p.y, 50)) drawMarker(p, null, false);
    }
  }

  /* ---------------- observatory panel ---------------- */
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const dur = s => { s = Math.max(0, Math.round(s)); if (s < 60) return s + ' 秒'; if (s < 3600) return Math.floor(s / 60) + ' 分'; return Math.floor(s / 3600) + ' 小时 ' + Math.floor(s % 3600 / 60) + ' 分'; };
  /** The body plan in words, and what it does (the words are ours; the shape is the genes'). */
  function shapeText(c) {
    const sh = engine.body(c).shape, fm = engine.form(c);
    if (sh.sites < 2) return '体形：还是一团（基因太短，装不下体形）';
    const kind = sh.aspect > 1.35 ? '长梭形' : sh.aspect < 0.75 ? '扁圆盘' : sh.aspect > 1.12 ? '椭圆' : sh.aspect < 0.9 ? '宽椭圆' : '近圆形';
    const b = engine.body(c), size = b.size || 1, life = b.life || 1, parts = [size > 1.15 ? '大个子' : size < 0.8 ? '小个子' : null, life > 1.25 ? '长寿' : life < 0.7 ? '短命' : null, kind].filter(Boolean);
    if (sh.frill > 0.3) parts.push(sh.lobes + ' 道褶边');
    if (sh.taper > 0.4) parts.push('前端尖'); else if (sh.taper < -0.4) parts.push('前端钝');
    const fx = [];
    if (fm.speed > 1.12) fx.push('游得快'); else if (fm.speed < 0.88) fx.push('游得慢');
    if (fm.turn < 2.3) fx.push('转身慢');
    if (fm.across > 1.15) fx.push('扫过的面宽');
    if (fm.absorb > 1.15) fx.push('消化快');
    if (fm.upkeep > 0.006 || size > 1.15) fx.push('维持费力');
    if (size < 0.8) fx.push('省力');
    if (life > 1.25) fx.push('成熟得晚'); else if (life < 0.7) fx.push('成熟得早');
    return '体形：' + parts.join('，') + (fx.length ? '（' + fx.join(' · ') + '）' : '');
  }
  function creatureCard(card, c, title, isStar) {
    card.replaceChildren();
    if (!c) { card.append(el('h3', '', title), el('p', 'meta', '它已经化成光尘了。')); return; }
    const b = engine.body(c), dot = el('span', 'dot'), h = look(c).hue;
    dot.style.background = `hsl(${h},55%,70%)`; dot.style.boxShadow = `0 0 8px hsl(${h},60%,60%)`;
    const who = el('div', 'who'); who.append(dot, el('span', '', nameOf(c)));
    const organs = [['SENSE', '感知'], ['FIN', '鳍']].filter(([k]) => b.count[k]).map(([k, n]) => n + '×' + b.count[k]).join(' ');
    const meta = el('p', 'meta', `第 ${c.generation} 代 · 活了 ${dur(c.age)} · ${c.genome.length} 个${E.UNIVERSES[engine.universe].unit} · ${c.children} 个孩子${organs ? ' · ' + organs : ''}`);
    const dna = el('div', 'dna'); for (let i = 0; i < c.genome.length; i++) dna.append(el('b', c.genome[i], c.genome[i]));
    const prog = engine.describeProgram(c.genome);
    const diet = dietOf(c.income);
    const sources = diet.shares ? Object.entries(diet.shares).filter(([, v]) => v >= 0.05).sort((a, b) => b[1] - a[1]).map(([k, v]) => sourceName(k) + ' ' + Math.round(v * 100) + '%').join(' · ') : '吃得还不多';
    card.append(el('h3', '', title), who, meta, dna, el('p', 'prog', prog.length ? '本能：' + prog.join(' → ') : '本能：（还读不出任何指令，只能随水漂）'), el('p', 'prog', shapeText(c)),
      el('p', 'diet', `食性：${diet.label}${diet.shares ? '（主动获取 ' + Math.round(diet.active * 100) + '%）' : ''} · ${sources}${c.held.length ? ' · 体内正在消化 ' + c.held.length + ' 粒' : ''}`));
    const row = el('div', 'focus-row');
    const button = (text, fn) => { const b = el('button', 'adopt', text); b.addEventListener('click', fn); row.append(b); };
    if (!isStar) button('镜头跟它', () => watchCreature(c));
    if (focusSpecies() !== c.species || focus.mode !== 'species') button('镜头跟这一支', () => watchSpecies(c.species));
    if (isStar) button('交给自动导播', () => watchAuto(false));
    card.append(row);
  }
  /** The top card in the observatory: what the camera is on. A branch (auto or chosen) or one creature. */
  function focusCard(card) {
    if (focus.mode === 'creature') { creatureCard(card, star(), '镜头焦点 · 这一只', true); return; }
    card.replaceChildren();
    const sh = director.shot, spId = focusSpecies(), sp = spId !== null && engine.speciesOf(spId);
    card.append(el('h3', '', focus.mode === 'auto' ? '镜头焦点 · 自动导播' : '镜头焦点 · 这一支'));
    if (!sp) { card.append(el('p', 'meta', '导播正在找镜头……')); return; }
    const row = engine.getSummary().speciesAlive.find(a => a.id === spId);
    const dot = el('span', 'dot'); dot.style.background = `hsl(${sp.hue},55%,70%)`; dot.style.boxShadow = `0 0 8px hsl(${sp.hue},60%,60%)`;
    const who = el('div', 'who'); who.append(dot, el('span', '', `「${sp.name}」一支`));
    const parent = sp.parent ? (engine.speciesOf(sp.parent) || { name: '更早的物种' }).name : null;
    card.append(who, el('p', 'meta', `现存 ${row ? row.count : 0} 位 · 出现于${worldClock(sp.born)}${parent ? ' · 来自「' + parent + '」' : ' · 始祖一支'}`));
    if (row) card.append(el('p', 'diet', '食性：' + (isDigital() ? row.diet.label.replace('浮游猎手', '算力猎手').replace('随波吸收', '随流吸收').replace(/浮游生物/g, '算力包') : row.diet.label)));
    const rep = sh && sh.cluster ? sh.cluster.rep : engine.creatures.find(c => c.species === spId);
    if (rep) {
      const prog = engine.describeProgram(rep.genome);
      card.append(el('p', 'prog', '典型的一只：' + (prog.length ? prog.join(' → ') : '还读不出指令')), el('p', 'prog', shapeText(rep)));
    }
    const hunts = engine.foodWeb.filter(w => w[0] === spId).reduce((a, w) => a + w[2], 0), hunted = engine.foodWeb.filter(w => w[1] === spId).reduce((a, w) => a + w[2], 0);
    if (hunts || hunted) card.append(el('p', 'diet', `捕食：吞下过 ${hunts} 只 · 被吞过 ${hunted} 只`));
    if (focus.mode === 'auto' && sh) card.append(el('p', 'meta why', '导播：' + sh.why + (sh.kind === 'event' && sh.label ? ' · ' + sh.label : '')));
    const btns = el('div', 'focus-row');
    const button = (text, fn) => { const b = el('button', 'adopt', text); b.addEventListener('click', fn); btns.append(b); };
    if (focus.mode === 'auto') button('就看这一支', () => watchSpecies(spId)); else button('交给自动导播', () => watchAuto(false));
    card.append(btns);
  }
  let lastPanel = 0;
  function renderPanel(force) {
    if (mode !== 'observatory') return;
    const now = performance.now(); if (!force && now - lastPanel < 1000) return; lastPanel = now;
    focusCard($('starCard'));
    renderRunaway();
    renderStasis();
    renderChronicle();
    const pick = engine.creatureById(pickedId), same = pick && focus.mode === 'creature' && pick.id === followId;
    $('pickCard').hidden = !pick || same;
    if (pick && !same) creatureCard($('pickCard'), pick, '你点选的这一只', false);
    const s = engine.getSummary();
    $('speciesCount').textContent = `${s.speciesAlive.length} 个现存 · 共 ${s.population} 位`;
    const list = $('speciesList'); list.replaceChildren();
    const top = s.speciesAlive.sort((a, b) => b.count - a.count).slice(0, 10), max = top.length ? top[0].count : 1;
    for (const sp of top) {
      const li = el('li'), dot = el('span', 'dot'); dot.style.background = `hsl(${sp.hue},55%,68%)`; dot.style.width = dot.style.height = '9px'; dot.style.borderRadius = '50%';
      const name = el('span', '', sp.name), bar = el('div', 'bar-bg'), fill = el('i');
      name.append(el('small', 'diet-tag', isDigital() ? sp.diet.label.replace('浮游猎手', '算力猎手').replace('随波吸收', '随流吸收').replace(/浮游生物/g, '算力包') : sp.diet.label));
      fill.style.width = Math.round(sp.count / max * 100) + '%'; fill.style.background = `hsl(${sp.hue},50%,62%)`; bar.append(fill);
      const mid = el('div'); mid.append(name, bar);
      li.append(dot, mid, el('span', 'n', String(sp.count)));
      if (sp.id === focusSpecies()) li.classList.add('watched');
      li.title = '镜头跟这一支';
      li.addEventListener('click', () => watchSpecies(sp.id)); // the camera goes to where most of it is, and stays with it
      list.append(li);
    }
    drawChart();
    renderDashboard();
    renderLaws();
    const log = $('godLog'); log.replaceChildren();
    const entries = engine.godLog.slice(-6).reverse();
    if (!entries.length) log.append(el('li', '', '还没有用过神力。'));
    for (const g of entries) {
      const li = el('li'); li.append(el('span', '', dur(Math.max(0, engine.time - g.time)) + '前'), document.createTextNode((g.source === 'user' ? '你' : g.source.slice(6)) + ' · ' + E.POWERS[g.power].name));
      log.append(li);
    }
  }
  /* Names that depend on the universe: in a digital world plankton is "compute packets". */
  const sourceName = k => isDigital() && k === 'plankton' ? '算力包' : E.SOURCE_NAMES[k];
  function dietOf(income) {
    const d = E.dietOf(income);
    if (isDigital()) d.label = d.label.replace('浮游猎手', '算力猎手').replace('随波吸收', '随流吸收').replace(/浮游生物/g, '算力包');
    return d;
  }
  /* ---------------- laws of chemistry (editable by the person now, by agents later) ---------------- */
  let lawsBuilt = false;
  function renderLaws() {
    const box = $('laws');
    if (!lawsBuilt) {
      box.replaceChildren();
      for (const [k, def] of Object.entries(E.LAWS)) {
        const label = el('label', '', def.name); label.title = `${def.note ? def.note + '。' : ''}范围 ${def.min}–${def.max}，默认 ${def.value}`;
        const input = document.createElement('input'); input.type = 'number'; input.min = def.min; input.max = def.max; input.dataset.law = k;
        input.step = k === 'vacuole' || def.max >= 20 ? 1 : 0.05;
        input.addEventListener('change', () => {
          const res = engine.amendLaw(k, Number(input.value), 'user');
          if (!res.ok) { notice('没能改写「' + def.name + '」：' + res.reason + '。', 4000); input.value = engine.laws[k]; }
          else save();
          renderLaws();
        });
        box.append(label, input);
      }
      lawsBuilt = true;
    }
    box.querySelectorAll('input').forEach(input => {
      const k = input.dataset.law;
      if (document.activeElement !== input) input.value = +engine.laws[k].toFixed(3);
      input.classList.toggle('changed', engine.laws[k] !== E.LAWS[k].value);
    });
    // Ready-made sets: the one the laws match now is lit; "custom" when changed by hand.
    const pbox = $('presets'), now = engine.presetNow();
    if (pbox.dataset.now !== String(now) || !pbox.childElementCount) {
      pbox.dataset.now = String(now); pbox.replaceChildren();
      for (const [key, p] of Object.entries(E.LAW_PRESETS)) {
        const b = el('button', key === now ? 'on' : '', p.name); b.title = p.note;
        b.addEventListener('click', () => {
          if (key === engine.presetNow()) return;
          const res = engine.applyPreset(key, 'user');
          if (res.ok) save(); // (the engine's own notice says what changed; the button's tooltip says what the set is for)
          renderLaws();
        });
        pbox.append(b);
      }
      if (now === null) pbox.append(el('span', 'custom', '自定义'));
    }
    const log = $('lawLog'); log.replaceChildren();
    for (const l of engine.lawLog.slice(-3).reverse()) {
      const li = el('li'); li.append(el('span', '', dur(Math.max(0, engine.time - l.time)) + '前'), document.createTextNode((l.source === 'user' ? '你' : l.source.slice(6)) + ' · ' + E.LAWS[l.law].name + ' ' + l.from + ' → ' + l.to));
      log.append(li);
    }
  }
  /* ---------------- host dashboard ---------------- */
  const METERS = [
    { k: 'mem', name: '内存', fx: ['水很清，看得远', '水色正常', '水很浑浊、缺氧，活着更费力'] },
    { k: 'cpu', name: 'CPU', fx: ['水偏凉，代谢慢', '水温适中', '水很热，代谢和突变都在加快'], digital: ['CPU 很闲，算力包很多', '算力正常', 'CPU 很忙，算力包稀少，它们在挨饿'] },
    { k: 'gpu', name: 'GPU', fx: ['光线暗，浮游生物长得慢', '光照正常', '强光，浮游生物疯长，表层会灼伤'] },
    { k: 'disk', name: '磁盘', fx: ['水很平静', '有一些湍流', '湍流剧烈，鳍少的会被冲散'] },
    { k: 'net', name: '网络', fx: ['外来 DNA 很少', '偶尔有外来 DNA', '水里漂满外来 DNA，基因转移频繁'] }
  ];
  const fmtRaw = (k, v) => v === null ? '—' : k === 'net' ? (v > 1048576 ? (v / 1048576).toFixed(1) + ' MB/s' : v > 1024 ? (v / 1024).toFixed(0) + ' KB/s' : Math.round(v) + ' B/s') : Math.round(v * 100) + '%';
  // About 0.35 means "this machine's normal" (disk is already shifted so that normal = 0).
  const level = (k, p) => k === 'disk' ? (p < 0.1 ? 0 : p < 0.5 ? 1 : 2) : (p < 0.25 ? 0 : p < 0.65 ? 1 : 2);
  const stressColor = p => `hsl(${150 - 125 * p},55%,${58 + 6 * p}%)`;
  let dashBuilt = false;
  function renderDashboard() {
    const box = $('envBox');
    if (!dashBuilt) {
      box.replaceChildren();
      for (const m of METERS) {
        const row = el('div', 'dash-row'); row.dataset.k = m.k;
        const cv = document.createElement('canvas'); cv.width = 180; cv.height = 36; cv.className = 'spark';
        row.append(el('span', 'dash-name', m.name), el('span', 'dash-val'), cv, el('span', 'dash-fx'));
        box.append(row);
      }
      box.append(el('div', 'dash-present'), el('div', 'dash-parts'));
      dashBuilt = true;
    }
    renderParts(box.querySelector('.dash-parts'));
    for (const m of METERS) {
      const row = box.querySelector(`[data-k="${m.k}"]`), av = climate.available[m.k], p = climate.stress[m.k];
      row.querySelector('.dash-val').textContent = av ? fmtRaw(m.k, climate.raw[m.k]) : '—';
      row.querySelector('.dash-fx').textContent = !climate.enabled ? '（已关闭：不影响鱼缸）' : !av ? '这台电脑读不到这一项' : ((isDigital() && m.digital) || m.fx)[level(m.k, p)];
      row.querySelector('.dash-fx').style.color = av && climate.enabled ? stressColor(p) : '#6f9284';
      const cv = row.querySelector('canvas'), g = cv.getContext('2d'), hist = meterHistory[m.k].filter(v => v !== null);
      g.clearRect(0, 0, cv.width, cv.height);
      if (hist.length > 1) {
        const top = m.k === 'net' ? Math.max(1024, ...hist) : 1;
        g.beginPath(); hist.forEach((v, i) => { const x = i / (hist.length - 1) * cv.width, y = cv.height - 3 - v / top * (cv.height - 6); i ? g.lineTo(x, y) : g.moveTo(x, y); });
        g.strokeStyle = stressColor(p); g.lineWidth = 2; g.stroke();
      }
    }
    if (WEB) { box.querySelector('.dash-present').textContent = '陪伴：页面开着时，每两分钟落下一点陪伴之光（还没长成细胞时更勤）'; return; }
    box.querySelector('.dash-present').textContent = climate.present ? '陪伴：你在电脑前 · 每两分钟落下一点陪伴之光' : '陪伴：你不在 · 它们安静地过自己的日子';
  }
  /** Each part of the map with its own reading (0.35 is this machine's normal; brighter = busier). */
  function renderParts(box) {
    if (!engine.map) { box.replaceChildren(); return; }
    const m = engine.map, L = engine.loads, rows = [];
    const bar = v => { const b = el('span', 'part-bar'), f = el('i'); f.style.width = Math.round(clamp(v ?? .35, 0, 1) * 100) + '%'; f.style.background = stressColor(v ?? .35); b.append(f); return b; };
    rows.push(el('div', 'part-head', '各部位（地图上的区域）'));
    {
      const reachable = m.zones.filter(z => !(z.kind === 'net' && !z.up)), found = reachable.filter(z => engine.isFound(z.kind, z.index)).length;
      const pct = Math.round(engine.explored.reduce((a, b) => a + b, 0) / engine.explored.length * 100);
      rows.push(el('div', 'part-row', `已点亮 ${found} / ${reachable.length} 个区域 · 探索了 ${pct}% 的水域`));
    }
    if (m.springs.length) {
      const cores = el('div', 'part-cores');
      for (const sp of m.springs) { const c = el('i'); c.title = `核心 ${sp.core + 1}${sp.kind === 'big' ? '（大核）' : sp.kind === 'small' ? '（小核）' : ''}`; const v = L.cores[sp.core] ?? .35; c.style.height = Math.round(4 + 22 * clamp(v, 0, 1)) + 'px'; c.style.background = stressColor(v); cores.append(c); }
      rows.push(el('div', 'part-row', '核心温泉'), cores);
    }
    for (const z of m.zones) {
      if (z.kind === 'gpu' || z.kind === 'disk' || z.kind === 'net') {
        const v = z.kind === 'gpu' ? L.gpus[z.index] : z.kind === 'disk' ? L.disks[z.index] : L.nets[z.index];
        const r = el('div', 'part-row'); r.append(el('span', 'part-name', zoneLabel(z)), z.kind === 'net' && !z.up ? el('span', 'part-off', '关闭') : bar(v)); rows.push(r);
      }
    }
    box.replaceChildren(...rows);
  }
  function drawChart() {
    const cv = $('chart'), g = cv.getContext('2d'), w = cv.width, h = cv.height;
    g.clearRect(0, 0, w, h);
    const data = popHistory.slice(-240);
    if (data.length < 2) { g.fillStyle = '#7d9e92'; g.font = '22px sans-serif'; g.fillText('记录中……', 16, h / 2); return; }
    const maxN = Math.max(10, ...data.map(d => d.n));
    const ids = new Set(); for (const d of data.slice(-30)) for (const [id] of d.s) ids.add(id);
    const order = [...ids];
    const base = new Array(data.length).fill(0);
    const layer = (getter, color) => {
      g.beginPath();
      data.forEach((d, i) => { const x = i / (data.length - 1) * w, y = h - (base[i] + getter(d)) / maxN * (h - 10); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      for (let i = data.length - 1; i >= 0; i--) { const x = i / (data.length - 1) * w, y = h - base[i] / maxN * (h - 10); g.lineTo(x, y); }
      g.closePath(); g.fillStyle = color; g.fill();
      data.forEach((d, i) => { base[i] += getter(d); });
    };
    for (const id of order) layer(d => (d.s.find(x => x[0] === id) || [0, 0])[1], `hsla(${speciesHue(id)},50%,60%,.75)`);
    layer(d => Math.max(0, d.n - d.s.reduce((a, x) => a + (ids.has(x[0]) ? x[1] : 0), 0)), 'rgba(150,170,165,.35)');
    g.fillStyle = '#9dbbb0'; g.font = '20px sans-serif'; g.fillText(String(maxN), 6, 22);
  }
  function recordPopulation(force) {
    const minute = Math.floor(engine.time / 60);
    if (!force && minute === lastPopRecord) return;
    lastPopRecord = minute;
    const counts = new Map(); for (const c of engine.creatures) counts.set(c.species, (counts.get(c.species) || 0) + 1);
    const s = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    popHistory.push({ t: Math.round(engine.time), n: engine.creatures.length, s });
    if (popHistory.length > 720) popHistory.shift();
  }

  /* ---------------- clocks ---------------- */
  function simulate() {
    const now = performance.now();
    if (!lastSim) { lastSim = now; return; }
    const elapsed = Math.min((now - lastSim) / 1000, 0.25); // after sleep, no catch-up: they simply paused
    lastSim = now;
    activity = Math.max(0, activity - elapsed * .5);
    const d = new Date(), hour = d.getHours() + d.getMinutes() / 60;
    let left = elapsed * speed;
    const t0 = performance.now(), env = { activity, hour, ...envForEngine() };
    while (left > 1e-6) { // (a frame spends at most ~14 ms simulating: at high speed on a slow machine time just runs a little slower)
      const dt = Math.min(.05, left); engine.step(dt, env); left -= dt;
      if (performance.now() - t0 > 14) break;
    }
    renderTime += elapsed;
    // Companionship: while the computer is awake and unlocked — even if you are only watching a video — a little light drifts down.
    if (climate.present || (WEB && document.visibilityState === 'visible')) {
      companionAcc += elapsed;
      // Before it is a cell, the light comes every 20 s (so even a tank no one types into becomes a cell in about ten minutes); then every 2 min.
      if (companionAcc >= (engine.getStage().index < 2 ? 20 : 120)) { companionAcc = 0; const s0 = star() || director.target; if (s0) engine.feed(s0.x + (Math.random() - .5) * 120, s0.y - 110, 1, 'light'); }
    }
    ensureFollow(false);
    // Camera: onto whatever the focus is (see the director), smoothly, unless the user is exploring freely.
    const s = directCamera(false);
    if (s && (mode === 'porthole' || !freeCam)) {
      const k = 1 - Math.exp(-elapsed * (mode === 'porthole' ? 1.2 : 2));
      cam.x += (s.x - cam.x) * k; cam.y += (s.y - cam.y) * k;
    }
    if (director.fade > 0) director.fade = Math.max(0, director.fade - elapsed * 1.8);
    for (const c of engine.creatures) {
      if (!visible(c.x, c.y, 100)) { trails.delete(c.id); continue; }
      if (!trails.has(c.id)) trails.set(c.id, []);
      const tr = trails.get(c.id), last = tr[tr.length - 1];
      if (!last || Math.hypot(c.x - last.x, c.y - last.y) > 3) { tr.push({ x: c.x, y: c.y }); if (tr.length > 16) tr.shift(); }
    }
    collectEvents();
    recordPopulation(false);
  }
  function caption() {
    const s = engine.getSummary(), c = star();
    const world = `全世界 ${s.population} 位 · ${s.speciesAlive.length} 个物种`, sh = director.shot;
    let text;
    if (s.stage.index < 2) text = `${s.stage.name} · 再吃 ${Math.ceil(s.stage.toNext)} 粒长成「${s.stage.next}」`;
    else if (focus.mode === 'creature') text = `${c ? nameOf(c) + ' · 第 ' + c.generation + ' 代' + (engine.map ? ' · ' + placeName(c.x, c.y) : '') : ''} ｜ ${world}`;
    else if (sh && sh.kind === 'event' && focus.mode === 'auto') text = `导播 · ${sh.label || sh.why}`;
    else {
      const spId = focusSpecies(), sp = spId !== null && engine.speciesOf(spId), row = sp && s.speciesAlive.find(a => a.id === spId);
      const at = sh && sh.cluster && engine.map ? ' · ' + placeName(sh.cluster.x, sh.cluster.y) : '';
      text = sp ? `${focus.mode === 'auto' ? '导播 · ' : ''}「${sp.name}」一支 ${row ? row.count : 0} 位${at} ｜ ${world}` : world;
    }
    $('caption').textContent = text;
    if (document.activeElement !== $('title')) $('title').textContent = (mode === 'observatory' ? '观察台 · ' + tank.name : tank.name) + (speed > 1 ? ' · ' + speed + '×' : '');
    $('meters').replaceChildren(...METERS.filter(m => climate.available[m.k]).map(m => {
      const sp = el('span', '', m.name + ' ' + fmtRaw(m.k, climate.raw[m.k])); sp.style.color = climate.enabled ? stressColor(climate.stress[m.k]) : '#9dbbb0'; return sp;
    }));
  }
  function snapshot() {
    const s = engine.getSummary();
    const prog = g => engine.describeProgram(g);
    const st = star();
    // The journal shows the protagonist, its family, then the longest genomes — not all few hundred.
    const pick = [];
    const add = c => { if (c && !pick.includes(c) && pick.length < 24) pick.push(c); };
    add(st);
    if (st) { add(engine.creatureById(st.parentId)); engine.childrenOf(st.id).forEach(add); }
    engine.creatures.slice().sort((a, b) => b.genome.length - a.genome.length).forEach(add);
    const living = pick.map(c => {
      const b = engine.body(c), sp = engine.speciesOf(c.species);
      return { id: c.id, parentId: c.parentId, generation: c.generation, age: c.age, lifespan: c.lifespan, energy: c.energy, state: c.state,
        eaten: c.eaten, children: c.children, elder: c.elder, genome: c.genome, byte: engine.byteOf(c.genome), program: prog(c.genome), shape: shapeText(c),
        organs: b.count, species: sp ? sp.name : '?', hue: look(c).hue, star: c === st, diet: dietOf(c.income).label, held: c.held.length,
        mutations: c.mutations.map(m => E.describeMutation(m)) };
    });
    const ancestry = engine.ancestry.slice(-80).map(a => ({ ...a, program: prog(a.genome), speciesName: (engine.speciesOf(a.species) || {}).name || '已消失的物种', hue: speciesHue(a.species) }));
    const dietBy = new Map(s.speciesAlive.map(a => [a.id, isDigital() ? a.diet.label.replace('浮游猎手', '算力猎手').replace('随波吸收', '随流吸收').replace(/浮游生物/g, '算力包') : a.diet.label]));
    const species = engine.species.slice(-60).map(sp => ({ ...sp, program: prog(sp.founder), diet: dietBy.get(sp.id) || null, parentName: sp.parent ? (engine.speciesOf(sp.parent) || {}).name || '更早的物种' : null }));
    return { summary: s, living, ancestry, species, history: history.slice(-80), time: engine.time, stasis: engine.stasisReport(),
      runaway: engine.runawayReport(), chronicle: engine.chronicle.slice(-120), highlights: highlights.map(h => ({ ...h, speciesName: h.species ? (engine.speciesOf(h.species) || {}).name || null : null })) };
  }

  /* ---------------- start ---------------- */
  (async () => {
    await loadInitial();
    if (host) {
      const s = await host.getSettings(); speed = s.speed; globalFeed = s.globalFeed; mouseFeed = s.mouseFeed !== false;
      host.onSettings(s => { speed = s.speed; globalFeed = s.globalFeed; mouseFeed = s.mouseFeed !== false; caption(); });
      host.onKey(kind => { if (globalFeed && ['letter', 'digit', 'space', 'symbol'].includes(kind)) onKey(kind); });
      host.onFeed(manualFeed);
      host.onMouse(kind => { if (mouseFeed && (kind === 'click' || kind === 'travel')) onMouse(kind); });
      host.onWheel(w => { if (mouseFeed && w && typeof w.dir === 'number') onWheel({ dir: Math.sign(w.dir) || 1, horizontal: !!w.horizontal }); });
      host.onEnv(receiveClimate);
      host.onFlush(() => host.flushed(packSave()));
      host.onSaveFailed(() => notice('这次没能写进存档，稍后会再试。', 6000));
      host.onImport(text => {
        try { adoptLoaded(parseSave(text)); syncTankUniverse(); if (lastHardware !== undefined) applyHardware(lastHardware); ensureFollow(true); shownStage = engine.getStage().value; save(); notice('它们回来了。'); }
        catch { notice('没能读懂这份存档，当前世界没有变化。'); }
      });
      host.onMode(m => { if (m !== mode) setMode(m); });
      if (host.onIntro) host.onIntro(() => showIntro());
      if (host.onCamera) host.onCamera(m => { if (m === 'auto') watchAuto(true); });
      if (host.onView) host.onView(v => { view = v; });
      window.addEventListener('error', e => host.diag && host.diag('error', String(e.message).slice(0, 300) + ' @' + (e.lineno || '?')));
    }
    cam.z = WEB ? (engine.getStage().index < 2 ? 1.3 : 0.5) : portholeZoom; // (the web trial opens close on a newborn)
    resize(); new ResizeObserver(resize).observe(canvas);
    refreshAmbient(); setInterval(refreshAmbient, 3000);
    setInterval(simulate, 50);
    setInterval(save, 15000);
    // The journal wants fresh news every 1.5 s while it is open; otherwise a snapshot every 15 s is plenty.
    let snapAt = -Infinity;
    setInterval(() => {
      caption(); checkStasisFlag(); if (mode === 'observatory') renderPanel(false); else if (engine) $('runawayBadge').hidden = !engine.runaway.active.length;
      const now = performance.now();
      if (host && (view.journal || now - snapAt > 15000)) { snapAt = now; host.snapshot(snapshot()); }
    }, 1500);
    setInterval(updatePowerButtons, 500);
    window.addEventListener('beforeunload', save);
    caption(); syncButtons();
    /* Frame budget. Drawing (not living) is what costs CPU, so:
     * corner: 20 fps, 30 while the mouse is over it; observatory: 30 fps, 60 while you drag, zoom or aim, 10 behind other windows;
     * nothing at all while the window is hidden, the screen is locked or you have been away for 10 minutes.
     * They keep living the whole time: only the picture pauses. */
    let lastFrame = 0, lastDrawn = performance.now(), slowFrames = 0;
    const frame = now => {
      requestAnimationFrame(frame);
      if (!view.visible || view.locked || view.away) { lastDrawn = now; return; }
      const interacting = now < interactUntil;
      // An observatory left open behind other windows only needs to tick along at 10 fps.
      const gap = mode === 'observatory' ? (interacting ? 15 : view.focused === false && !pointerInside ? 99 : 32) : (pointerInside || interacting ? 32 : 49);
      if (now - lastFrame < gap) return;
      // A frame that comes more than a second late means the page was stuck: note it for the diagnostic log.
      if (now - lastDrawn > 1000 && host && host.diag && slowFrames++ < 20) host.diag('stall', { ms: Math.round(now - lastDrawn), mode });
      lastFrame = now; draw(); lastDrawn = performance.now();
      if (pendingShot && renderTime >= pendingShot.at) takeHighlight();
    };
    requestAnimationFrame(frame);
    if (!host) { Object.assign(window.bitlingDebug, { snapshot, renderPanel, recordPopulation, draw, simulate, setFreeCam: v => { freeCam = !!v; }, watchSpecies, watchAuto, director, cam, stasisAction }); Object.defineProperty(window.bitlingDebug, 'followId', { get: () => followId }); Object.defineProperty(window.bitlingDebug, 'focus', { get: () => focus }); }
  })();
})();

/* Journal window: read-only view of the tank, fed by snapshots from the pet window. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const dur = s => { s = Math.max(0, Math.round(s)); if (s < 60) return s + ' 秒'; if (s < 3600) return Math.floor(s / 60) + ' 分'; return Math.floor(s / 3600) + ' 小时 ' + Math.floor(s % 3600 / 60) + ' 分'; };
  const STATE = { drift: '随水漂', swim: '游动', rest: '停着', dormant: '没力气了，在休眠', divide: '正在分裂', fade: '化作光尘' };
  let snap = null;

  document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === b.dataset.tab));
  }));

  function dnaNode(dna, small) {
    const d = el('div', 'dna' + (small ? ' small' : ''));
    for (let i = 0; i < dna.length; i++) { d.append(el('b', dna[i], dna[i])); if (i % 3 === 2) d.append(' '); }
    return d;
  }
  function programNode(program) {
    return el('p', 'program', program.length ? '本能：' + program.join(' → ') : '本能：（没有能读出的指令，只能随水漂）');
  }
  function dot(hue, size) { const d = el('span', 'dot'); d.style.background = `hsl(${hue},55%,70%)`; d.style.boxShadow = `0 0 10px hsl(${hue},60%,60%)`; if (size) d.style.width = d.style.height = size + 'px'; return d; }

  function render() {
    if (!snap) return;
    const s = snap.summary;
    $('stage').textContent = '成长阶段：' + s.stage.name + (s.stage.next ? `（再 ${Math.ceil(s.stage.toNext)} 粒食物到「${s.stage.next}」）` : '') + ' · 始祖字节 ' + s.firstGenome;
    const stats = $('stats'); stats.replaceChildren();
    for (const [v, l] of [[s.population, '位居民'], [s.speciesAlive.length, '个物种'], [s.generation, '代'], [s.longest, '最长' + (s.unit || '碱基')], [s.mutations, '次突变']]) {
      const d = el('div'); d.append(el('strong', '', String(v)), el('span', '', l)); stats.append(d);
    }

    const living = $('living'); living.replaceChildren();
    living.append(el('p', 'note', '镜头正看着的那一只和它的家人在最前面，后面是基因组最长的几位。全世界的居民在观察台里看。'));
    for (const c of snap.living) {
      const card = el('div', 'card'), head = el('div', 'card-head');
      head.append(dot(c.hue), el('span', 'name', `${c.species} #${c.id} · 第 ${c.generation} 代`),
        el('span', 'meta', `${STATE[c.state] || ''} · 活了 ${dur(c.age)} / 约 ${dur(c.lifespan)}`));
      const chips = el('div', 'chips');
      if (c.star) chips.append(el('span', 'chip warn', '镜头里'));
      if (c.elder) chips.append(el('span', 'chip warn', '年老'));
      chips.append(el('span', 'chip', `${c.genome.length} 个${snap.summary.unit || '碱基'}`));
      chips.append(el('span', 'chip warn', '食性：' + c.diet));
      for (const [k, n] of [['SENSE', '感知器官'], ['FIN', '鳍']]) if (c.organs[k]) chips.append(el('span', 'chip', `${n} ×${c.organs[k]}`));
      chips.append(el('span', 'chip', `吃了 ${c.eaten} 粒 · ${c.children} 个孩子`));
      card.append(head, dnaNode(c.genome), programNode(c.program), ...(c.shape ? [el('p', 'program', c.shape)] : []), chips);
      if (c.mutations.length) {
        const m = el('ul', 'muts');
        for (const t of c.mutations.slice(-4)) m.append(el('li', '', t));
        card.append(el('p', 'sub', '出生时带来的变化：'), m);
      }
      living.append(card);
    }

    const sp = $('species'); sp.replaceChildren();
    sp.append(el('p', 'note', `平均基因组 ${s.meanLength.toFixed(1)} 个${s.unit || '碱基'} · 出现过 ${s.speciesTotal} 个物种 · ${s.transfers} 次基因转移。和祖先差得够远的一支，会被认作新物种。`));
    const aliveIds = new Map(s.speciesAlive.map(a => [a.id, a.count]));
    for (const x of snap.species.slice().reverse()) {
      const card = el('div', 'card' + (aliveIds.has(x.id) ? '' : ' gone')), head = el('div', 'card-head');
      head.append(dot(x.hue), el('span', 'name', x.name), el('span', 'meta', aliveIds.has(x.id) ? `现存 ${aliveIds.get(x.id)} 位 · ${x.diet || ''}` : '已消失'));
      card.append(head, el('p', 'sub', x.parentName ? `从「${x.parentName}」分化出来 · 奠基者的 DNA：` : '最初的物种 · 始祖的 DNA：'), dnaNode(x.founder, true), programNode(x.program));
      sp.append(card);
    }

    const tree = $('tree'); tree.replaceChildren();
    if (!snap.ancestry.length) tree.append(el('p', 'empty', '还没有谁化作光尘。'));
    else tree.append(el('p', 'note', '已经离开的长辈，最近的在上面。'));
    for (const a of snap.ancestry.slice().reverse()) {
      const row = el('div', 'tree-item');
      row.append(dot(a.hue, 9), el('span', '', `${a.speciesName} #${a.id} · 第 ${a.generation} 代${a.parentId ? '（#' + a.parentId + ' 的孩子）' : ''} · 活了 ${dur(a.died - a.born)} · ${a.children} 个孩子`));
      tree.append(row, dnaNode(a.genome, true));
    }

    renderStory();
    const events = $('events'); events.replaceChildren();
    const list = el('ol', 'events');
    for (const e of snap.history.slice().reverse()) {
      const li = el('li'); li.append(el('p', '', e.text), el('time', '', new Date(e.date).toLocaleString('zh-CN', { hour12: false })));
      list.append(li);
    }
    events.append(list);
  }

  /** Chronicle and stills (0.18): the turns in the branches' story, and what the camera saw at the big moments.
   *  Rebuilt only when something new arrives (the stills are images; no need to redraw them every 1.5 s). */
  let storyKey = '';
  const clock = sec => { const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60); return h ? `第 ${h} 小时 ${m} 分` : `第 ${m} 分钟`; };
  function renderStory() {
    const ch = snap.chronicle || [], hs = snap.highlights || [];
    const key = ch.length + ':' + (ch.length ? ch[ch.length - 1].time : 0) + ':' + hs.length + ':' + (hs.length ? hs[hs.length - 1].t : 0);
    if (key === storyKey) return; storyKey = key;
    const box = $('story'); box.replaceChildren();
    if (!ch.length && !hs.length) { box.append(el('p', 'empty', '还没有可写的事。等它们开枝散叶：谁取代了谁成了最大的一支，谁游去了新的地方，谁绝了后，谁又从几只活成了一大群，都会记在这里；镜头在那些时刻拍下的画面也会留在这里。')); return; }
    if (hs.length) {
      box.append(el('h2', 'sec', '镜头拍下的瞬间'));
      const grid = el('div', 'shots');
      for (const h of hs.slice().reverse()) {
        const fig = el('figure'), im = document.createElement('img'); im.src = h.img; im.alt = h.text; im.loading = 'lazy';
        const cap = el('figcaption'); cap.append(el('b', '', h.kind + ' · ' + clock(h.t)), el('span', '', h.text));
        fig.append(im, cap); grid.append(fig);
      }
      box.append(grid);
    }
    if (ch.length) {
      box.append(el('h2', 'sec', '鱼缸纪事'));
      const list = el('ol', 'events');
      for (const c of ch.slice().reverse()) { const li = el('li'); li.append(el('p', '', c.text), el('time', '', clock(c.time))); list.append(li); }
      box.append(list);
    }
  }
  if (window.bitlingHost) window.bitlingHost.onSnapshot(s => { snap = s; render(); });
  else if (window.opener && window.opener.bitlingDebug) {
    const pull = () => { try { snap = window.opener.bitlingDebug.snapshot(); render(); } catch {} };
    pull(); setInterval(pull, 1500);
  }
  window.bitlingJournalRender = s => { snap = s; render(); };
})();

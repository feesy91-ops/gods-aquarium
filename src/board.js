/*
 * Bitling — the circuit board under the water.
 *
 * Pure layout: from the hardware map (engine.buildMap) to the pieces the renderer draws on the floor of the tank —
 * copper traces, vias, chips, gold fingers, small parts and silkscreen. Everything is derived from the map and its
 * fingerprint, so the same computer always shows the same board. Nothing here touches the simulation: the board is
 * scenery; the walls, springs, rivers and straits in the map are what the creatures feel.
 *
 * Each piece carries the region it belongs to (`z`: 'cpu0', 'mem0', 'gpu0', 'disk1', 'net0', or 'wall'), so the
 * renderer can draw a region dark until it has been discovered and then power it on.
 */
(function (root) {
  'use strict';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const R = Math.round;
  const rng = seed => { let s = (seed >>> 0) || 0x9e3779b9; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };

  /** The openings between collinear pieces of wall: where buses cross from one part to another. */
  function gapsOf(walls) {
    const lines = new Map();
    for (const w of walls) {
      const h = w[1] === w[3], v = w[0] === w[2]; if (!h && !v) continue;
      const key = (h ? 'h' : 'v') + (h ? w[1] : w[0]), a = h ? Math.min(w[0], w[2]) : Math.min(w[1], w[3]), b = h ? Math.max(w[0], w[2]) : Math.max(w[1], w[3]);
      if (!lines.has(key)) lines.set(key, []); lines.get(key).push([a, b]);
    }
    const out = [];
    for (const [key, segs] of lines) {
      segs.sort((p, q) => p[0] - q[0]);
      const h = key[0] === 'h', at = +key.slice(1);
      let end = segs[0][1];
      for (let i = 1; i < segs.length; i++) { if (segs[i][0] - end > 80) out.push({ h, at, a: end, b: segs[i][0], mid: (end + segs[i][0]) / 2, len: segs[i][0] - end }); end = Math.max(end, segs[i][1]); }
    }
    return out;
  }
  /** Cut every corner of a polyline at 45° (the way boards are routed). */
  function chamfer(pts, c) {
    const n = pts.length / 2; if (n < 3) return pts.slice();
    const out = [pts[0], pts[1]];
    for (let i = 1; i < n - 1; i++) {
      const x = pts[2 * i], y = pts[2 * i + 1], ax = pts[2 * i - 2] - x, ay = pts[2 * i - 1] - y, bx = pts[2 * i + 2] - x, by = pts[2 * i + 3] - y;
      const la = Math.hypot(ax, ay) || 1, lb = Math.hypot(bx, by) || 1, k = Math.min(c, la / 2, lb / 2);
      if (Math.abs(ax * bx + ay * by) / (la * lb) > 0.99) { out.push(x, y); continue; } // straight on: no corner
      out.push(x + ax / la * k, y + ay / la * k, x + bx / lb * k, y + by / lb * k);
    }
    out.push(pts[2 * n - 2], pts[2 * n - 1]);
    return out;
  }
  /** A polyline moved sideways by d (mitred at the corners), so a bundle of traces stays parallel. */
  function offsetLine(pts, d) {
    const n = pts.length / 2, out = [];
    const normal = j => { const x0 = pts[2 * j], y0 = pts[2 * j + 1], x1 = pts[2 * j + 2], y1 = pts[2 * j + 3], l = Math.hypot(x1 - x0, y1 - y0) || 1; return [-(y1 - y0) / l, (x1 - x0) / l]; };
    for (let i = 0; i < n; i++) {
      let a = i > 0 ? normal(i - 1) : null, b = i < n - 1 ? normal(i) : null; if (!a) a = b; if (!b) b = a;
      const k = d / (1 + a[0] * b[0] + a[1] * b[1]);
      out.push(R(pts[2 * i] + (a[0] + b[0]) * k), R(pts[2 * i + 1] + (a[1] + b[1]) * k));
    }
    return out;
  }

  function build(map) {
    const items = [], occ = [], P = map.profile;
    const rnd = rng(parseInt(map.fingerprint, 36) ^ 0x5eed);
    const zones = map.zones, zoneKey = z => z.kind + z.index;
    const find = kind => zones.find(z => z.kind === kind);
    const zoneAtPt = (x, y) => { for (const z of zones) if (x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h) return z; return null; };
    const keyAt = (x, y) => { const z = zoneAtPt(x, y); return z ? zoneKey(z) : 'mem0'; };
    const add = it => { items.push(it); return it; };
    const block = (x, y, w, h, m = 24) => occ.push([x - m, y - m, x + w + m, y + h + m]);
    const free = (x, y, w, h) => {
      for (const o of occ) if (x < o[2] && x + w > o[0] && y < o[3] && y + h > o[1]) return false;
      const cx = x + w / 2, cy = y + h / 2;
      for (const wl of map.walls) {
        const ex = wl[2] - wl[0], ey = wl[3] - wl[1], l2 = ex * ex + ey * ey || 1, t = clamp(((cx - wl[0]) * ex + (cy - wl[1]) * ey) / l2, 0, 1);
        if (Math.hypot(cx - wl[0] - ex * t, cy - wl[1] - ey * t) < 70 + Math.max(w, h) / 2) return false;
      }
      for (const s of map.springs) if (Math.hypot(cx - s.x, cy - s.y) < 110) return false;
      for (const r of map.reefs) if (Math.hypot(cx - r.x, cy - r.y) < r.r + 60) return false;
      return true;
    };
    const trace = (z, pts, w = 4) => add({ t: 'trace', z, pts: pts.map(R), w });
    const via = (z, x, y, r = 7) => add({ t: 'via', z, x: R(x), y: R(y), r });
    const chip = (z, x, y, w, h, o = {}) => { block(x, y, w, h, o.margin ?? 30); return add({ t: 'chip', z, x: R(x), y: R(y), w: R(w), h: R(h), pins: o.pins || '', n: o.n || 0, grid: o.grid || null, dot: o.dot !== false }); };
    const fingers = (z, x, y, w, h, n, dir) => { block(x, y, w, h, 16); return add({ t: 'fingers', z, x: R(x), y: R(y), w: R(w), h: R(h), n, dir }); };
    const outline = (z, x, y, w, h, r = 18) => add({ t: 'outline', z, x: R(x), y: R(y), w: R(w), h: R(h), r });
    const silk = (z, x, y, text, size = 14) => add({ t: 'silk', z, x: R(x), y: R(y), text, size });
    const circle = (z, x, y, r) => add({ t: 'circle', z, x: R(x), y: R(y), r: R(r) });
    let ref = 1; const nextRef = p => p + (ref++);
    /** n parallel traces along a center line, with vias at both ends. */
    const bundle = (z, center, n, spacing, w = 4, vias = true) => {
      const line = chamfer(center, spacing * n * 0.6 + 30);
      for (let k = 0; k < n; k++) {
        const pts = offsetLine(line, (k - (n - 1) / 2) * spacing); trace(z, pts, w);
        if (vias) { via(z, pts[0], pts[1], 6); via(z, pts[pts.length - 2], pts[pts.length - 1], 6); }
      }
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (let i = 0; i < center.length; i += 2) { x0 = Math.min(x0, center[i]); x1 = Math.max(x1, center[i]); y0 = Math.min(y0, center[i + 1]); y1 = Math.max(y1, center[i + 1]); }
      const half = n * spacing / 2 + 10; occ.push([x0 - half, y0 - half, x1 + half, y1 + half]);
    };
    const gpuZ = zones.filter(z => z.kind === 'gpu'), cpu = find('cpu'), mem = find('mem');
    const right = mem.x + mem.w;

    /* ---- memory: one stick per band, lying on the floor of its basin ---- */
    const sticks = [];
    for (let k = 0; k < mem.basins; k++) {
      const by = mem.y + mem.h * k / mem.basins, bh = mem.h / mem.basins, sh = clamp(bh * 0.42, 170, 560);
      const sx0 = mem.x + 520, sx1 = right - 220, sy = by + (bh - sh) / 2, len = sx1 - sx0;
      sticks.push({ sx0, sx1, sy, sh });
      outline('mem0', sx0, sy, len, sh, 26);
      // Gold fingers along the lower edge, with the key notch two fifths of the way along.
      const fy = sy + sh - 54, notch = sx0 + len * 0.4;
      fingers('mem0', sx0 + 70, fy, notch - 40 - (sx0 + 70), 40, Math.max(8, R((notch - sx0 - 110) / 26)), 'h');
      fingers('mem0', notch + 40, fy, sx1 - 70 - (notch + 40), 40, Math.max(8, R((sx1 - 70 - notch - 40) / 26)), 'h');
      const nChips = 8, slot = (len - 260) / nChips, cw = slot * 0.62, chh = sh * 0.46;
      for (let c = 0; c < nChips; c++) {
        const cx = sx0 + 130 + slot * c + (slot - cw) / 2;
        chip('mem0', cx, sy + sh * 0.12, cw, chh, { margin: 18 });
        if (c < nChips - 1) add({ t: 'smd', z: 'mem0', x: R(cx + cw + (slot - cw) / 2 - 12), y: R(sy + sh * 0.12 + chh * 0.4), w: 24, h: 40 });
      }
      chip('mem0', sx1 - 120, sy + sh * 0.62 - 30, 60, 44, { margin: 10 }); // the SPD chip
      silk('mem0', sx0 + 24, sy - 22, `DIMM${k + 1}` + (P.dimms[k] ? ` · ${P.dimms[k]} GB` : ''), 30);
      block(sx0, sy, len, sh, 10);
    }

    /* ---- CPU: socket, package, core tiles on a ring bus, and the memory controller at the bus openings ---- */
    if (cpu) {
      const z = 'cpu0', sx = cpu.x + 50, sy = cpu.y + 50, sw = cpu.w - 100, shh = cpu.h - 100;
      outline(z, sx, sy, sw, shh, 30);
      add({ t: 'mark', z, x: sx + 24, y: sy + 24, s: 46 }); // the pin-1 triangle
      silk(z, sx + 30, sy + shh - 64, `CPU1 · ${P.cores.length} 线程`, 34);
      // The land grid: a ring of pads just inside the socket.
      const inset = 92, x0 = cpu.x + inset, y0 = cpu.y + inset, x1 = cpu.x + cpu.w - inset, y1 = cpu.y + cpu.h - inset;
      const pads = [];
      for (let x = x0 + 30; x < x1 - 20; x += 44) pads.push(x, y0, x, y1);
      for (let y = y0 + 44; y < y1 - 20; y += 44) pads.push(x0, y, x1, y);
      add({ t: 'pads', z, pts: pads.map(R), s: 12 });
      // Core tiles: performance cores (two threads each) and efficiency clusters (four cores each).
      let tx0 = 1e9, ty0 = 1e9, tx1 = -1e9, ty1 = -1e9;
      for (const tl of map.tiles) {
        const grid = tl.kind === 'small' ? [2, 2] : [2, 3];
        chip(z, tl.x, tl.y, tl.w, tl.h, { grid, dot: false, margin: 40 });
        tx0 = Math.min(tx0, tl.x); ty0 = Math.min(ty0, tl.y); tx1 = Math.max(tx1, tl.x + tl.w); ty1 = Math.max(ty1, tl.y + tl.h);
        silk(z, tl.x + 12, tl.y + tl.h + 10, tl.kind === 'small' ? 'E-CLUSTER' : tl.kind === 'big' ? 'P-CORE' : 'CORE', 16);
      }
      if (map.tiles.length) {
        // The ring bus: one loop around all tiles, a stub to each.
        const m = 56, rx0 = tx0 - m, ry0 = ty0 - m, rx1 = tx1 + m, ry1 = ty1 + m;
        trace(z, chamfer([rx0, ry0, rx1, ry0, rx1, ry1, rx0, ry1, rx0, ry0, rx1, ry0], 60).slice(0, -2), 12);
        for (const tl of map.tiles) {
          const cx = tl.x + tl.w / 2, top = tl.y - ry0 < ry1 - (tl.y + tl.h);
          trace(z, [cx, top ? tl.y : tl.y + tl.h, cx, top ? ry0 : ry1], 6);
        }
      }
      // The memory controller sits at the bus openings; from each, a bundle runs out to a memory stick.
      const openings = gapsOf(map.walls).filter(g => !g.h && g.at === cpu.x + cpu.w).sort((a, b) => a.mid - b.mid);
      const targets = openings.map((g, i) => clamp(R((g.mid - cpu.y) / cpu.h * mem.basins - 0.5), 0, mem.basins - 1));
      openings.forEach((g, i) => {
        const phyX = cpu.x + cpu.w - 190;
        chip(z, phyX, g.mid - 110, 80, 220, { pins: 'lr', n: 9, margin: 12 });
        silk(z, phyX - 6, g.mid - 140, 'DDR', 16);
        const st = sticks[targets[i]], same = targets.filter(t => t === targets[i]), j = targets.slice(0, i).filter(t => t === targets[i]).length;
        const ty = st.sy + st.sh * (same.length === 1 ? 0.5 : 0.3 + 0.4 * j / (same.length - 1)), n = same.length > 1 ? 6 : 8;
        const vx = cpu.x + cpu.w + 150 + i * 30, dir = Math.sign(ty - g.mid) || 1, dx = st.sx0 - vx;
        const center = Math.abs(ty - g.mid) > dx ? [phyX + 80, g.mid, vx, g.mid, vx, ty - dir * dx, st.sx0, ty] : [phyX + 80, g.mid, st.sx0 - Math.abs(ty - g.mid), g.mid, st.sx0, ty];
        bundle(z, center, n, 18, 4, false);
      });
    }

    /* ---- GPU: the die and its memory, power stages along the top, PCIe fingers above the passages ---- */
    gpuZ.forEach(gz => {
      const z = zoneKey(gz), g = P.gpus[gz.index], integrated = g.integrated, cx = gz.x + gz.w / 2, cy = gz.y + gz.h * 0.47;
      outline(z, gz.x + 60, gz.y + 50, gz.w - 120, gz.h - 130, 30);
      const d = integrated ? 200 : 330, dx = cx - d / 2, dy = cy - d / 2;
      outline(z, dx - 60, dy - 60, d + 120, d + 120, 12); // the package substrate
      chip(z, dx, dy, d, d, { grid: integrated ? [3, 2] : [6, 4], margin: 70 });
      silk(z, dx + d + 90, dy + d + 10, `GPU${gz.index + 1}` + (g.vramGB ? ` · ${g.vramGB} GB` : '') + (integrated ? ' · 核显' : ''), 30);
      const n = integrated ? 0 : clamp(R((g.vramGB || 4) / 2), 2, 12), perSide = Math.ceil(n / 2), cw = 170, ch = 140;
      for (let k = 0; k < n; k++) {
        const side = k % 2 ? 1 : -1, col = Math.floor(k / 2), x = side < 0 ? dx - 300 - col * 260 - cw : dx + d + 300 + col * 260, y = cy - ch / 2;
        if (x < gz.x + 120 || x + cw > gz.x + gz.w - 120) continue;
        chip(z, x, y, cw, ch, { pins: 'tb', n: 6, margin: 26 });
        silk(z, x, y + ch + 12, nextRef('M'), 14);
        if (col === 0) bundle(z, side < 0 ? [dx, cy, x + cw, cy] : [dx + d, cy, x, cy], 5, 18, 4, false);
        else { // the far chips are reached under the near ones
          const yy = cy + ch / 2 + 70 + col * 46, sx = side < 0 ? dx + d * 0.2 : dx + d * 0.8, ex = x + cw / 2;
          bundle(z, [sx, dy + d, sx, yy, ex, yy, ex, y + ch], 4, 16, 4, false);
        }
      }
      if (integrated) silk(z, dx + d + 80, cy - 10, '共享内存', 18);
      // Power stages: a row of chokes above the die.
      const nv = integrated ? 3 : 8;
      for (let k = 0; k < nv; k++) { const x = cx - (nv - 1) * 55 + k * 110 - 34; if (free(x, gz.y + 62, 68, 68)) { chip(z, x, gz.y + 62, 68, 68, { dot: false, margin: 10 }); add({ t: 'smd', z, x: R(x + 20), y: gz.y + 142, w: 28, h: 16 }); } }
      silk(z, cx + (nv - 1) * 55 + 60, gz.y + 80, 'VRM', 16);
      // Gold fingers just above each passage down into the water: the PCIe slot.
      for (const gp of gapsOf(map.walls).filter(p => p.h && p.at === gz.y + gz.h && p.mid > gz.x && p.mid < gz.x + gz.w)) {
        const fw = Math.min(gp.len * 0.9, 460); fingers(z, gp.mid - fw / 2, gp.at - 96, fw, 52, R(fw / 18), 'h');
        silk(z, gp.mid - fw / 2, gp.at - 128, 'PCIE', 16);
      }
    });

    /* ---- disks: each river runs over its drive's board ---- */
    zones.filter(z => z.kind === 'disk').forEach(dz => {
      const z = zoneKey(dz), d = P.disks[dz.index], cy = dz.y + dz.h / 2, bx = dz.x + 150, bw = dz.w - 300, bh = dz.h - 110;
      outline(z, bx, dz.y + 55, bw, bh, 22);
      const name = { nvme: 'M.2', ssd: 'SATA', hdd: 'HDD', usb: 'USB', unknown: 'DISK' }[d.media] + (dz.index + 1);
      silk(z, bx + 30, dz.y + 72, name + (d.sizeGB ? ` · ${d.sizeGB >= 1000 ? (d.sizeGB / 1000).toFixed(1) + ' TB' : R(d.sizeGB) + ' GB'}` : ''), 24);
      if (d.media === 'hdd') {
        // A platter: the spindle and its rings, long gently curved tracks, the head on its arm.
        const sx = bx + bh * 0.6 + 40, r = bh * 0.38;
        for (const k of [1, 0.7, 0.38]) circle(z, sx, cy, r * k);
        block(sx - r, cy - r, r * 2, r * 2, 10);
        for (let k = 0; k < 5; k++) { const y = cy - bh * 0.3 + k * bh * 0.15; add({ t: 'arc', z, x0: R(sx + r + 60), x1: R(bx + bw - 380), y: R(y), sag: R(26 + k * 6) }); }
        const px = bx + bw - 240; circle(z, px, cy + bh * 0.18, 34); add({ t: 'arm', z, x0: R(px), y0: R(cy + bh * 0.18), x1: R(bx + bw * 0.58), y1: R(cy - bh * 0.05) });
      } else {
        if (d.media === 'usb') { const ux = bx + bw - 250; chip(z, ux, cy - 70, 180, 140, { dot: false, margin: 14 }); chip(z, ux + 40, cy - 30, 120, 60, { dot: false, margin: 0 }); silk(z, ux, cy + 86, 'USB', 16); }
        else fingers(z, bx + 24, cy - bh * 0.36, 40, bh * 0.72, Math.max(6, R(bh * 0.72 / 22)), 'v');
        const cs = bh * 0.5, ctlX = bx + 170;
        chip(z, ctlX, cy - cs / 2, cs, cs, { pins: 'all', n: 7, margin: 30 }); silk(z, ctlX, cy + cs / 2 + 12, 'CTRL', 14);
        let x = ctlX + cs + 120;
        if (d.media === 'nvme') { chip(z, x, cy - cs * 0.35, cs * 0.6, cs * 0.7, { margin: 24 }); silk(z, x, cy + cs * 0.35 + 12, 'DRAM', 14); x += cs * 0.6 + 140; }
        const end = bx + bw - (d.media === 'usb' ? 420 : 160), nn = clamp(R((d.sizeGB || 500) / 256), 2, 8), slot = (end - x) / nn, nw = Math.min(slot * 0.66, 340), nh = bh * 0.56;
        for (let k = 0; k < nn; k++) { const nx = x + slot * k + (slot - nw) / 2; chip(z, nx, cy - nh / 2 - 12, nw, nh, { margin: 20 }); silk(z, nx, cy + nh / 2, 'NAND', 14); }
        // The flash channels: one bus under the packages, a stub up to each.
        const busY = cy + nh / 2 + 34;
        if (busY < dz.y + dz.h - 70) {
          for (let k = 0; k < 3; k++) trace(z, [ctlX + cs, cy + cs / 2 - 10 - k * 14, ctlX + cs + 40, busY + k * 12 - 30, end, busY + k * 12 - 30].map(R), 3);
          for (let k = 0; k < nn; k++) { const nx = x + slot * k + slot / 2; trace(z, [nx, busY - 30, nx, cy + nh / 2 - 12], 3); }
        }
      }
    });

    /* ---- network straits: the port at the edge of the world, its PHY beside the opening ---- */
    zones.filter(z => z.kind === 'net').forEach(nz => {
      const z = zoneKey(nz), n = P.nets[nz.index], cy = nz.y + nz.h / 2, x = nz.x;
      chip(z, x + 70, cy + 160, 150, 170, { pins: 'all', n: 6, margin: 20 }); silk(z, x + 70, cy + 342, 'PHY', 14);
      if (n.wifi) {
        // The radio under its shield can, and the antenna's meander up the edge.
        chip(z, x + 260, cy - 120, 170, 240, { dot: false, margin: 20 }); add({ t: 'fence', z, x: x + 260, y: R(cy - 120), w: 170, h: 240 });
        const ax = x + nz.w - 70, pts = []; for (let k = 0; k <= 10; k++) pts.push(ax + (k % 2 ? -46 : 0), cy - 200 - k * 44);
        trace(z, [x + 430, cy - 100, ax, cy - 160, ...pts], 6);
        silk(z, x + 260, cy - 158, 'WLAN', 22);
      } else {
        chip(z, x + 260, cy - 80, 90, 160, { pins: 'lr', n: 6, margin: 16 }); // magnetics
        const jx = x + nz.w - 190; chip(z, jx, cy - 140, 160, 280, { dot: false, margin: 16 });
        add({ t: 'pads', z, pts: Array.from({ length: 8 }, (_, k) => [jx + 14, cy - 98 + k * 28, jx + 14, cy - 98 + k * 28]).flat().map(R), s: 14 });
        bundle(z, [x + 350, cy, jx, cy], 4, 18, 4, false);
        silk(z, jx, cy - 176, 'LAN', 22);
      }
      if (!n.up) silk(z, x + 70, cy - 300, '断开', 22);
    });

    /* ---- the buses through every other opening, and a fence of vias along every wall ---- */
    const memBus = cpu ? cpu.x + cpu.w : -1;
    for (const g of gapsOf(map.walls)) {
      if (!g.h && g.at === memBus) continue; // the memory bus is routed on its own above
      const n = clamp(Math.floor(g.len / 60), 4, 10), ext = 210;
      const a = g.h ? keyAt(g.mid, g.at - 120) : keyAt(g.at - 120, g.mid), b = g.h ? keyAt(g.mid, g.at + 120) : keyAt(g.at + 120, g.mid);
      const z = a === 'mem0' ? b : a;
      bundle(z, g.h ? [g.mid, g.at - ext, g.mid, g.at + ext] : [g.at - ext, g.mid, g.at + ext, g.mid], n, 24, 4, true);
    }
    for (const w of map.walls) {
      const len = Math.hypot(w[2] - w[0], w[3] - w[1]), k = Math.max(1, Math.floor(len / 90));
      const pts = []; for (let i = 0; i <= k; i++) pts.push(R(w[0] + (w[2] - w[0]) * i / k), R(w[1] + (w[3] - w[1]) * i / k));
      add({ t: 'vias', z: 'wall', pts, r: 5 });
    }

    /* ---- small parts scattered over every board, some with a short trace to a via ---- */
    const scatter = (z, x0, y0, x1, y1, count) => {
      for (let i = 0, tries = 0; i < count && tries < count * 12; tries++) {
        const vert = rnd() < 0.35, w = vert ? 16 : 26 + R(rnd() * 14), h = vert ? 26 + R(rnd() * 14) : 16;
        const x = R(x0 + rnd() * (x1 - x0 - w)), y = R(y0 + rnd() * (y1 - y0 - h));
        if (!free(x, y, w, h)) continue;
        add({ t: 'smd', z, x, y, w, h }); block(x, y, w, h, 14); i++;
        if (rnd() < 0.3) silk(z, x, y - 18, nextRef(rnd() < 0.5 ? 'R' : 'C'), 12);
        if (rnd() < 0.35) {
          const sx = vert ? x + w / 2 : x + w, sy = vert ? y + h : y + h / 2, l = 50 + rnd() * 110, ex = vert ? sx + (rnd() < 0.5 ? -1 : 1) * l * 0.5 : sx + l * 0.5, ey = vert ? sy + l : sy + (rnd() < 0.5 ? -1 : 1) * l * 0.5;
          if (free(Math.min(sx, ex), Math.min(sy, ey), Math.abs(ex - sx) + 1, Math.abs(ey - sy) + 1)) { trace(z, vert ? [sx, sy, sx, ey - (ex - sx), ex, ey] : [sx, sy, ex - (ey - sy), sy, ex, ey], 3); via(z, ex, ey, 6); }
        }
      }
    };
    for (const z of zones) {
      const key = zoneKey(z), area = z.w * z.h / 1e6;
      const count = R(area * ({ cpu: 9, gpu: 14, disk: 10, net: 10, mem: 2 }[z.kind]));
      if (z.kind === 'net' && !P.nets[z.index].up) continue;
      scatter(key, z.x + 60, z.y + 60, z.x + z.w - 60, z.y + z.h - 60, count);
    }
    return { items, gaps: gapsOf(map.walls) };
  }

  const api = { build, gapsOf, chamfer, offsetLine };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BitlingBoard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

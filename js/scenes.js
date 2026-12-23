/* What the 4,096 blocks do in each chapter.
 *
 * A scene has a sky, a camera and up to four hooks:
 *   enter()        lay the blocks out from scratch
 *   frame(dt, t)   every frame while the scene is showing
 *   hover(i, ray)  the pointer moved (i is the block under it, or -1)
 *   click(i, ray)  the pointer was pressed on the scene */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const col = (i) => i & 63, row = (i) => i >> 6;
const say = (sel, text) => { const e = $(sel); if (e && e.textContent !== text) e.textContent = text; };
const shade = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

/* ---------------------------------------------------------------- skies */

const sky = (o) => ({
  top: hex(o.top), mid: hex(o.mid), hor: hex(o.hor), cloud: hex(o.cloud), sand: hex(o.sand),
  glow: hex(o.glow).map((x) => x * (o.glowK ?? 1)), sunCol: hex(o.light).map((x) => x * (o.lightK ?? 1.6)),
  amb: hex(o.amb).map((x) => x * (o.ambK ?? 1)), gnd: hex(o.sand).map((x) => x * (o.gndK ?? 0.5)),
  sun: o.sun, glowDir: o.glowDir ?? [0.55, 0.06, -1], stars: o.stars ?? 0, clouds: o.clouds ?? 1,
});

const SKIES = {
  dusk: sky({ top: '#8d92b4', mid: '#c6b9c8', hor: '#f3cfae', cloud: '#8f8ba6', glow: '#ff9d57', glowK: 0.75, sand: '#a98d74', light: '#ffe2c4', lightK: 1.45, amb: '#c9c4dc', sun: [-0.62, 0.62, 0.75] }),
  gold: sky({ top: '#8fa0c4', mid: '#dcc3bd', hor: '#ffcf98', cloud: '#a79bb0', glow: '#ff9a4a', glowK: 0.8, sand: '#a99384', light: '#ffe4c4', lightK: 1.75, amb: '#b9bbdc', ambK: 0.85, sun: [-0.85, 0.62, 0.15] }),
  rose: sky({ top: '#241f45', mid: '#57376a', hor: '#c9626a', cloud: '#3a2752', glow: '#ff7a4d', glowK: 0.7, sand: '#5a4160', light: '#ffb490', lightK: 1.9, amb: '#7a69a6', ambK: 0.95, sun: [0.75, 0.5, -0.25], clouds: 0.8 }),
  plum: sky({ top: '#12132f', mid: '#33264f', hor: '#8c4663', cloud: '#231c40', glow: '#ff6a5a', glowK: 0.42, sand: '#3d3150', light: '#ffa58c', lightK: 1.7, amb: '#6a63a4', ambK: 0.9, sun: [0.8, 0.55, -0.1], stars: 0.35, clouds: 0.7 }),
  blue: sky({ top: '#070d25', mid: '#142a4e', hor: '#3f6489', cloud: '#101f3f', glow: '#5fa8d8', glowK: 0.2, sand: '#26384f', light: '#cfe2ff', lightK: 1.5, amb: '#4a6799', ambK: 0.9, sun: [-0.55, 0.7, 0.5], stars: 0.9, clouds: 0.45 }),
  teal: sky({ top: '#050b1a', mid: '#0d2338', hor: '#2c5a63', cloud: '#0b1a2c', glow: '#4fc0ae', glowK: 0.16, sand: '#1f3540', light: '#ffe0bd', lightK: 1.5, amb: '#41628a', ambK: 0.85, sun: [-0.7, 0.6, 0.35], stars: 1, clouds: 0.35 }),
  ember: sky({ top: '#080914', mid: '#1c1220', hor: '#4f2231', cloud: '#150d19', glow: '#ff7a4c', glowK: 0.2, sand: '#2a1f2b', light: '#ffe6cf', lightK: 1.75, amb: '#5f5f86', ambK: 0.9, sun: [-0.6, 0.75, 0.55], stars: 0.7, clouds: 0.5 }),
  night: sky({ top: '#050816', mid: '#0a1328', hor: '#1a2e4a', cloud: '#0a1224', glow: '#3e6f9c', glowK: 0.15, sand: '#101c2e', light: '#b9ccff', lightK: 0.55, amb: '#2c4470', ambK: 0.7, sun: [0.3, 0.5, -0.8], stars: 1.2, clouds: 0.3 }),
  dawn: sky({ top: '#9dbfe0', mid: '#eedcd6', hor: '#ffd9a6', cloud: '#e9c9c4', glow: '#ffb45e', glowK: 0.75, sand: '#c2a487', light: '#ffeccf', lightK: 1.55, amb: '#d2d8ee', sun: [-0.5, 0.7, 0.8] }),
};

function blend(a, b, t) {
  const o = {};
  for (const k in a) o[k] = Array.isArray(a[k]) ? a[k].map((x, i) => mix(x, b[k][i], t)) : mix(a[k], b[k], t);
  return o;
}

/* ---------------------------------------------------------------- setup */

function makeScenes(E, codec, labels) {
  const reduced = E.reduced;
  const plane = (ray, axis, at) => { const t = (at - ray.o[axis]) / ray.d[axis]; return t > 0 ? ray.o.map((v, i) => v + ray.d[i] * t) : null; };
  const segmented = (sel, fn) => {
    const g = $(sel), all = [...g.querySelectorAll('button')];
    const pick = (v) => all.forEach((b) => b.setAttribute('aria-pressed', String(b.value === v)));
    g.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { pick(b.value); fn(b.value); } });
    return pick;
  };

  /* ---- portrait: 1 block = 1 pixel ---- */

  const portrait = (rise) => {
    let rank = 0, clock = 0, hx = 0, hy = 0, push = 0, over = false;
    const depth = new Float32Array(N);
    const paint = (k) => {
      rank = k; const { rgb, luma } = codec.at(k);
      for (let i = 0; i < N; i++) {
        const d = depth[i] = 2.4 + clamp(luma[i], 0, 255) / 255 * 3.2;
        E.put(i, col(i) - 31.5, 63.5 - row(i), 0, 0.97, 1.01, d, LIN[rgb[i * 3]], LIN[rgb[i * 3 + 1]], LIN[rgb[i * 3 + 2]]);
      }
    };
    return {
      cam: { yaw: -0.36, pitch: 0.045, x: 0, y: 32, z: 0, w: 74, h: 70 },
      look: { flat: 0.62, sheen: 0.12, wet: 1, fog: 0, shadowR: 62, grow: [0, 0, 1], aoR: 3 },
      enter(first) {
        E.upright(); clock = 0; push = 0;
        paint(reduced ? 64 : rise ? 1 : 64);
        E.launch((i) => (first ? (63 - row(i)) / 63 : E.h[(i * 13) & 4095]), { spread: first ? 1.1 : 0.8, lift: first ? 6 : 16 });
      },
      frame(dt, t) {
        clock += dt;
        if (rise && !reduced && rank < 64 && clock > 1.5) {
          const k = Math.min(64, 1 + Math.floor(((clock - 1.5) / 3.4) ** 2.1 * 63));
          if (k !== rank) paint(k);
        }
        push += ((over ? 1 : 0) - push) * Math.min(1, dt * 6);
        for (let i = 0; i < N; i++) {
          const x = col(i) - 31.5, y = 63.5 - row(i);
          let z = depth[i] * 0.5;
          if (!reduced) z += Math.sin(t * 0.9 + x * 0.13 + y * 0.09) * 0.5 + push * 7 * Math.exp(-((x - hx) ** 2 + (y - hy) ** 2) / 34);
          E.tp[i * 3 + 2] = z;
        }
      },
      hover(i, ray) { const p = plane(ray, 2, 4); over = !!p && Math.abs(p[0]) < 36 && p[1] > -3 && p[1] < 68; if (over) { hx = p[0]; hy = p[1]; } },
    };
  };

  /* ---- kapma: 1 block = 1 pixel, seen as a landscape ---- */

  const kapma = (() => {
    const range = $('#rank'); let rank = 1, touched = false, clock = 0;
    const paint = (k) => {
      rank = k; const r = codec.at(k);
      for (let i = 0; i < N; i++) {
        const h = 0.7 + clamp(r.luma[i], 0, 255) / 255 * 15;
        E.put(i, col(i) - 31.5, h / 2, row(i) - 31.5, 0.95, h, 0.95, LIN[r.rgb[i * 3]], LIN[r.rgb[i * 3 + 1]], LIN[r.rgb[i * 3 + 2]]);
      }
      range.value = k; range.style.setProperty('--fill', `${(k - 1) / 63 * 100}%`);
      say('#rank-out', `${k} of 64`);
      say('#k-num', `${fmt(r.numbers)} of 12,288`);
      say('#k-psnr', r.psnr > 90 ? 'exact' : `${r.psnr.toFixed(1)} dB`);
      say('#k-energy', `${(Math.floor(r.energy * 1e4) / 100).toFixed(2)}%`);
      range.setAttribute('aria-valuetext', `${k} of 64 layers`);
    };
    range.addEventListener('input', () => { touched = true; paint(+range.value); });
    return {
      cam: { yaw: -0.16, pitch: 0.86, x: 0, y: 4, z: 0, w: 78, h: 66 },
      look: { flat: 0.36, sheen: 0.35, wet: 0.8, fog: 0, shadowR: 56, grow: [0, 1, 0], aoR: 5 },
      enter() { E.upright(); clock = 0; paint(touched ? rank : reduced ? 12 : 1); E.launch((i) => row(i) / 63, { spread: 0.6, lift: 10, tumble: false }); },
      frame(dt) {
        clock += dt;
        if (!touched && !reduced && rank < 12 && clock > 1.5) { const k = Math.min(12, 1 + Math.floor((clock - 1.5) * 3)); if (k !== rank) paint(k); }
      },
    };
  })();

  /* ---- simple-sqlite: 1 block = 1 byte of the page ---- */

  const sqlite = (() => {
    const NAMES = 'ada grace edsger barbara donald frances alan margaret dennis radia ken katherine john hedy claude shafi leslie jean tony karen edgar lynn niklaus adele robin sophie guido anita bjarne mary linus betty tim evelyn james joan peter ruth rob sister'.split(' ');
    const FIELD = { head: hex('#ffe9c9'), key: hex('#ff7d4f'), id: hex('#ffb35c'), user: hex('#ffd9b8'), mail: hex('#c987d8'), free: hex('#4b3a63') };
    let db = null, view = 'bytes', page = 1, next = 0, order = [], prev = new Uint8Array(4096), heat = new Float32Array(N), slots = new Map(), live = false, sticky = false;
    const log = $('#sql-log'), input = $('#sql');

    const print = (text, cls) => { const p = document.createElement('div'); p.textContent = text; if (cls) p.className = cls; log.append(p); while (log.children.length > 40) log.firstChild.remove(); log.scrollTop = log.scrollHeight; };
    const field = (o) => {
      if (page === 0) return 'user';
      const n = db.node(page);
      if (!n.leaf) return o < 8 ? 'head' : o < 12 + n.cells.length * 8 ? ((o - 12) % 8 < 4 && o >= 12 ? 'key' : 'id') : 'free';
      if (o < 8) return 'head';
      const c = Math.floor((o - 8) / 295), k = (o - 8) % 295;
      return c >= n.cells.length ? 'free' : k < 4 ? 'key' : k < 8 ? 'id' : k < 40 ? 'user' : 'mail';
    };

    const drawBytes = () => {
      const b = db.bytes(page), n = page ? db.node(page) : null, rows = n && n.leaf ? n.cells.length : 0;
      for (let i = 0; i < N; i++) {
        const f = field(i), used = f !== 'free', v = used ? b[i] : 0, c = FIELD[f];
        const h = v ? 1.2 + v / 255 * 13 : used ? 0.7 : 0.4;
        const alt = rows && Math.floor((i - 8) / 295) & 1 ? 0.24 : 0.36;
        const k = v ? 1 : used ? alt : 0.55;
        E.put(i, col(i) - 31.5, h / 2, row(i) - 31.5, 0.93, h, 0.93, c[0] * k, c[1] * k, c[2] * k, heat[i]);
      }
      labels([]);
    };

    const drawTree = () => {
      const t = db.tree(), L = t.leaves, count = 8, tx = (l) => (l - (count - 1) / 2) * 11;
      const at = (i, x, y, z, w, h, d, c, g = 0) => E.put(i, x, y, z, w, h, d, c[0], c[1], c[2], g);
      const free = [...Array(104).keys()], place = [];
      const ids = new Set(L.flatMap((l) => l.cells.map((c) => c.key)));
      for (const [id] of slots) if (!ids.has(id)) slots.delete(id);
      for (const s of slots.values()) free.splice(free.indexOf(s), 1);
      L.forEach((l, li) => { for (let r = 0; r < 13; r++) { const c = l.cells[r]; if (c && !slots.has(c.key)) slots.set(c.key, free.shift()); place.push([c ? slots.get(c.key) : -1, li, r, c]); } });
      for (let li = L.length; li < 8; li++) for (let r = 0; r < 13; r++) place.push([-1, li, r, null, true]);
      const mem = db.bytes(0).buffer;
      for (const [s0, li, r, cell, ghost] of place) {
        const s = s0 < 0 ? free.shift() : s0, u = cell ? new Uint8Array(mem, cell.at + 8, 32) : null;
        for (let b = 0; b < 32; b++) {
          const i = s * 32 + b, x = tx(li) + (b & 7) - 3.5, z = 1.5 - (b >> 3);
          if (cell) { const ch = u[b]; at(i, x, 22.4 - r * 1.75, z, 0.95, 1.35, 0.95, ch ? FIELD.user : shade(FIELD.key, 0.55), cell.fresh ? 1 : 0); }
          else if (ghost) at(i, x, 0.12, z, 0.9, 0.12, 0.9, shade(FIELD.free, 0.35));
          else at(i, x, 22.4 - r * 1.75, z, 0.95, 0.16, 0.95, shade(FIELD.free, 0.9));
        }
      }
      for (let k = 0; k < 8; k++) {
        const on = t.root && k < t.root.kids.length;
        for (let b = 0; b < 32; b++) at(3328 + k * 32 + b, tx(k) + ((b & 7) - 3.5) * (on ? 1.375 : 1), on ? 37 : 0.4, (b >> 3) - 1.5, on ? 1.3 : 0.9, on ? 2.4 : 0.12, 0.95, on ? FIELD.key : shade(FIELD.free, 0.35));
        for (let b = 0; b < 64; b++) { const f = b / 63; at(3584 + k * 64 + b, tx(k), on ? 24.5 + f * 11 : 0.2, 0, on ? 0.34 : 0.1, on ? 0.12 : 0.1, on ? 0.34 : 0.1, FIELD.key, on ? 0.35 : 0); }
      }
      const tags = L.map((l, k) => ({ t: `page${innerWidth < 860 ? '\n' : ' '}${l.page}`, x: tx(k), y: -1.6, z: 3 }));
      if (t.root) tags.push({ t: `page ${t.root.page}, root: ${t.root.cells.map((c) => c.key).join(' ')}`, x: tx((t.root.kids.length - 1) / 2), y: 40, z: 0 });
      labels(tags);
    };

    const draw = () => { if (!db || !live) return; view === 'tree' ? drawTree() : drawBytes(); buttons(); };
    const buttons = () => {
      const box = $('#pages'), n = db.pages(), root = db.root();
      box.hidden = view === 'tree';
      box.innerHTML = '';
      for (let i = 0; i < n; i++) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = i;
        const kind = i === 0 ? 'schema' : i === root ? 'root' : 'leaf';
        b.setAttribute('aria-label', `Page ${i}, ${kind}`); b.setAttribute('aria-pressed', String(i === page)); b.title = kind;
        b.onclick = () => { page = i; sticky = true; heat.fill(0); prev.set(db.bytes(page)); draw(); };
        box.append(b);
      }
    };
    const full = (id) => { const t = db.tree(); return t && t.root && t.root.cells.length >= 7 && db.node(db.leafFor(id)).cells.length >= 13; };

    const run = (sql, quiet) => {
      if (!db) return;
      const before = db.pages(), ins = /^\s*insert\b[^(]*\(\s*(\d+)/i.exec(sql), m = ins || /\bid\s*=\s*(\d+)/i.exec(sql);
      if (!quiet) print(`db > ${sql}`, 'q');
      if (ins && full(+ins[1])) { print('error: table is full (need deeper splits)'); return false; }
      const out = db.run(sql);
      if (!quiet) out.split('\n').slice(0, 24).forEach((l) => print(l));
      const t = db.tree();
      if (!quiet && /^\s*select/i.test(sql) && t && t.root) print('This version scans the first leaf only.', 'n');
      if (m && t && !/^\s*select/i.test(sql)) {
        const leaf = db.leafFor(+m[1]);
        if (leaf !== page) { page = leaf; prev.fill(0); prev.set(db.bytes(page)); if (ins) { const c = db.node(page).cells.find((x) => x.key === +ins[1]); if (c) prev.fill(0, c.at - (db.bytes(page).byteOffset), c.at - db.bytes(page).byteOffset + 295); } }
      }
      const b = db.bytes(page); for (let i = 0; i < 4096; i++) if (b[i] !== prev[i]) heat[i] = 1; prev.set(b);
      if (!quiet && db.pages() > before && before > 1) print('Leaf full: 13 rows. Split it in two.', 'n');
      return true;
    };
    const insert = (count) => {
      for (let k = 0; k < count; k++) {
        const id = order[next % order.length], name = NAMES[id % NAMES.length];
        if (run(`INSERT INTO guests VALUES (${id}, '${name}', '${name}${id}@example.com');`, count > 1 && k < count - 1) === false) break;
        next++;
      }
      draw();
    };
    const start = async () => {
      db = await openDatabase(); next = 0; slots.clear(); heat.fill(0); log.textContent = '';
      const r = rng(5); order = [...Array(90).keys()].map((x) => x + 1).map((x) => [r(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      run('CREATE TABLE guests (id INTEGER PRIMARY KEY, username TEXT, email TEXT);', true); page = 1;
      for (let i = 0; i < 6; i++) insert1();
      prev.set(db.bytes(page)); heat.fill(0);
      print('6 rows so far. Add some more.', 'n'); draw();
    };
    const insert1 = () => { const id = order[next++], name = NAMES[id % NAMES.length]; run(`INSERT INTO guests VALUES (${id}, '${name}', '${name}${id}@example.com');`, true); };

    $('#sql-form').addEventListener('submit', (e) => { e.preventDefault(); const v = input.value.trim(); if (v) { run(v); draw(); if (document.activeElement === input) input.select(); } });
    $('#sql-one').onclick = () => insert(1);
    $('#sql-ten').onclick = () => insert(10);
    $('#sql-reset').onclick = start;
    const cams = {
      bytes: { yaw: -0.5, pitch: 0.66, x: 0, y: 2, z: 0, w: 88, h: 66 },
      tree: { yaw: -0.2, pitch: 0.13, x: 0, y: 19, z: 0, w: 96, h: 54 },
    };
    const scene = {
      cam: cams.bytes, ready: null,
      look: { flat: 0.05, wet: 0.8, fog: 0.0004, shadowR: 58, grow: [0, 1, 0], aoR: 4 },
      enter() { live = true; E.upright(); if (db) draw(); else scene.ready = start().then(() => E.launch(() => 0)).catch(() => print('WebAssembly is not available in this browser.')); E.launch((i) => i / N, { spread: 0.9, lift: 18 }); },
      leave() { live = false; labels([]); },
      frame(dt) {
        if (!db) return;
        let hot = false;
        for (let i = 0; i < N; i++) if (heat[i] > 0) { heat[i] = Math.max(0, heat[i] - dt * 0.8); if (view === 'bytes') E.tg[i] = heat[i] * 0.9; hot = true; }
        if (!hot) return;
      },
      hover(i) {
        if (!db || view !== 'bytes' || i < 0) return null;
        const v = db.bytes(page)[i], ch = v > 31 && v < 127 ? ` “${String.fromCharCode(v)}”` : '', f = field(i);
        const names = { head: 'header', key: 'key', id: 'row id', user: page ? 'username' : 'schema', mail: 'email', free: 'free space' };
        return `byte ${fmt(i)} is ${v}${ch}, ${names[f]}`;
      },
    };
    segmented('#sql-view', (v) => { view = v; scene.cam = cams[v]; scene.onCam && scene.onCam(); draw(); E.launch((i) => E.h[i], { spread: 0.25, lift: 10 }); });
    return scene;
  })();

  /* ---- memory-allocator: 1 block = 256 bytes ---- */

  const allocator = (() => {
    const HUES = ['#ff8f6b', '#ffc27a', '#f7e2c4', '#e08fb4', '#a88be0', '#ff6f7d', '#d9b3f0'].map(hex), FREE = hex('#4a4070'), NEW = hex('#2a2440');
    let heap = null, live = new Map(), hot = new Map(), running = !reduced, clock = 0, tick = 0, count = 0, owner = new Int32Array(N), r = rng(3), clicked = false;
    const kb = (n) => (n >= 1024 ? `${(n / 1024).toFixed(n % 1024 ? 1 : 0)} KB` : `${n} bytes`);
    const addr = (p) => `0x${p.toString(16).padStart(5, '0')}`;

    const draw = () => {
      if (!heap) return;
      const list = heap.blocks(), used = heap.used(); let j = 0;
      for (let i = 0; i < N; i++) {
        const a = i * 256 + 128;
        while (j < list.length - 1 && a >= list[j + 1].start) j++;
        const b = list[j], x = col(i) - 31.5, z = row(i) - 31.5;
        if (a >= used || !b) { owner[i] = 0; E.put(i, x, 0.2, z, 0.93, 0.4, 0.93, ...NEW); continue; }
        if (b.free) { owner[i] = 0; E.put(i, x, 0.55, z, 0.93, 1.1, 0.93, ...FREE); continue; }
        const m = live.get(b.ptr) || { h: 5, c: 0 }, head = b.start >= i * 256 - 128 && b.start < i * 256 + 128;
        const h = m.h + (head ? 2.2 : 0), c = shade(HUES[m.c], head ? 1.1 : 0.82);
        owner[i] = b.ptr; E.put(i, x, h / 2, z, 0.93, h, 0.93, c[0], c[1], c[2], hot.get(b.ptr) || 0);
      }
      const free = list.filter((b) => b.free);
      say('#h-used', kb([...live.values()].reduce((t, m) => t + m.size, 0)));
      say('#h-live', fmt(live.size));
      say('#h-gaps', fmt(free.length));
      say('#h-big', kb(Math.max(HEAP - used - heap.head, ...free.map((b) => b.size), 0)));
    };
    const malloc = (n, quiet) => {
      const p = heap.malloc(n);
      if (!p) { if (!quiet) say('#h-msg', `malloc(${fmt(n)}) returned NULL. No gap is big enough.`); return; }
      const start = heap.blocks().find((b) => b.ptr === p).start;
      live.set(p, { size: n, h: 3 + r() * 9, c: count++ % HUES.length, start }); hot.set(p, 1);
      if (!quiet) say('#h-msg', `malloc(${fmt(n)}) returned ${addr(start + heap.head)}.`);
    };
    const free = (p, quiet) => {
      const m = live.get(p); if (!m) return;
      const before = heap.blocks().length; heap.free(p); live.delete(p); hot.delete(p);
      const merged = before - heap.blocks().length;
      if (!quiet) say('#h-msg', `free(${addr(m.start + heap.head)}) gave back ${kb(m.size)}${merged ? ` and merged with ${merged === 1 ? 'a neighbor' : 'both neighbors'}` : ''}.`);
    };
    const any = () => { const k = [...live.keys()]; return k[Math.floor(r() * k.length)]; };
    const size = () => 2048 + Math.floor(r() ** 2 * 46) * 1024;
    const op = (quiet) => { if (live.size < 14 || (r() < 0.52 && live.size < 60)) malloc(size(), quiet); else free(any(), quiet); };
    const setRun = (on) => { running = on; $('#h-run').textContent = on ? 'Pause' : 'Run at random'; };
    const act = (fn) => () => { if (!heap) return; clicked = true; setRun(false); fn(); draw(); };
    $('#h-16').onclick = act(() => malloc(16384));
    $('#h-64').onclick = act(() => malloc(65536));
    $('#h-all').onclick = act(() => { const k = live.size; for (const p of [...live.keys()]) free(p, true); say('#h-msg', `Freed ${k} blocks. Every gap merged back into ${heap.blocks().length}.`); });
    $('#h-run').onclick = () => { clicked = true; setRun(!running); };
    setRun(running);
    const scene = {
      cam: { yaw: 0.62, pitch: 0.7, x: 0, y: 1, z: 0, w: 90, h: 66 },
      look: { flat: 0.04, wet: 0.85, fog: 0.0004, shadowR: 58, grow: [0, 1, 0], aoR: 4.5 },
      enter() {
        E.upright(); draw();
        if (!heap) scene.ready = openHeap().then((h) => { heap = h; for (let i = 0; i < 74; i++) op(true); say('#h-msg', 'Click a tower to free it.'); draw(); }).catch(() => say('#h-msg', 'WebAssembly is not available in this browser.'));
        E.launch((i) => E.h[(i * 5) & 4095], { spread: 0.7, lift: 20 });
      },
      frame(dt) {
        if (!heap) return;
        clock += dt; let dirty = false;
        for (const [k, v] of hot) { if (v > 0.02) hot.set(k, v - dt * 1.3); else hot.delete(k); dirty = true; }
        if (running && clock > 0.17) { clock = 0; op(tick++ % 6 !== 0 || !clicked); dirty = true; }
        if (dirty) draw();
      },
      hover(i) {
        if (!heap || i < 0) return null;
        const m = live.get(owner[i]);
        return m ? `${addr(m.start + heap.head)}, ${kb(m.size)} in use. Click to free it.` : `${addr(i * 256)}, ${i * 256 < heap.used() ? 'free' : 'never used'}`;
      },
      click(i) { if (heap && i >= 0 && owner[i]) act(() => free(owner[i]))(); },
      hand: (i) => i >= 0 && owner[i] > 0,
    };
    return scene;
  })();

  /* ---- aight: 1 block = 1 vector ---- */

  const vectors = (() => {
    const BASE = ['#35557f', '#2f6a78', '#4a5791', '#3c4a7a', '#2b5f8c', '#51508a', '#326073', '#44639a'].map(hex), SEEN = hex('#ffcf8a'), BEST = hex('#fff4dc');
    const R = 25, Y = 32; let ix = null, mode = 'lsh', q = [0.3, 0.35, 0.88], goal = q.slice(), spin = 0.4, idle = 0, res = null, clock = 0, mark = new Uint8Array(N);
    const turn = (v, a) => { const c = Math.cos(a), s = Math.sin(a); return [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]]; };
    const ask = () => {
      res = ix.search(mode, q); mark.fill(0);
      for (const i of res.seen) mark[i] = 1; for (const i of res.best) mark[i] = 2;
      say('#v-seen', `${fmt(res.seen.length)} of 4,096`); say('#v-right', `${res.right} of 10`);
    };
    const aim = (ray) => { // where the pointer ray meets the globe
      const o = [ray.o[0], ray.o[1] - Y, ray.o[2]], b = d3(o, ray.d), c = d3(o, o) - (R + 1) ** 2, k = b * b - c; if (k < 0) return false;
      const t = -b - Math.sqrt(k); goal = turn(norm(o.map((v, i) => v + ray.d[i] * t)), -spin); idle = 0; return true;
    };
    segmented('#v-mode', (v) => { mode = v; ask(); });
    return {
      cam: { yaw: -0.1, pitch: 0.06, x: 0, y: 30, z: 0, w: 66, h: 66 },
      look: { flat: 0.0, wet: 1, fog: 0.0002, shadowR: 60, grow: [0, 1, 0], aoR: 3 },
      enter() { ix = ix || new VectorIndex(); ask(); idle = 9; this.frame(0, 0); E.launch((i) => (1 - ix.v[i * 3 + 1]) / 2, { spread: 0.9, lift: 26 }); },
      frame(dt, t) {
        if (!reduced) spin += dt * 0.05;
        idle += dt; clock += dt;
        if (idle > 3 && !reduced) goal = norm([Math.sin(t * 0.31) * 0.9 - Math.sin(spin) * 0.6, Math.sin(t * 0.23) * 0.7, Math.cos(t * 0.19) * 0.5 + Math.cos(spin)]);
        q = norm(q.map((v, i) => mix(v, goal[i], reduced ? 1 : 1 - Math.exp(-dt * 6))));
        if (clock > 0.06) { clock = 0; ask(); }
        for (let i = 0; i < N; i++) {
          const v = turn([ix.v[i * 3], ix.v[i * 3 + 1], ix.v[i * 3 + 2]], spin), m = mark[i];
          const h = m === 2 ? 9 : m ? (mode === 'brute' ? 2.6 : 3.6) + E.h[i] : 1 + E.h[i] * 0.9, w = m === 2 ? 1.25 : 1.02, d = R + h / 2 - 0.5;
          const c = m === 2 ? BEST : m ? SEEN : BASE[ix.list[i]];
          E.put(i, v[0] * d, Y + v[1] * d, v[2] * d, w, h, w, c[0], c[1], c[2], m === 2 ? 1 : m ? 0.34 : 0);
          E.tq.set(quatFromUp(v[0], v[1], v[2]), i * 4);
        }
        const p = turn(q, spin); labels([{ t: 'your question', x: p[0] * 37, y: Y + p[1] * 37, z: p[2] * 37, hide: p[2] < 0.1 }]);
      },
      hover(i, ray) { return aim(ray) ? 'Raised blocks were compared with your question' : null; },
      click(i, ray) { aim(ray); },
      leave() { labels([]); },
    };
  })();

  /* ---- nn-from-scratch: 1 block = 1 prediction ---- */

  const network = (() => {
    const LO = hex('#1f4f78'), HI = hex('#ffb26b'), LINE = hex('#fff3dd'), PIN = hex('#ffffff');
    let hidden = 8, seed = 2, net = new Net(hidden, seed), done = false, wait = 0; const span = (k) => -0.25 + k / 63 * 1.5;
    const corner = new Map(XOR.map(([x, y, t]) => [Math.round((y + 0.25) / 1.5 * 63) * 64 + Math.round((x + 0.25) / 1.5 * 63), t]));
    const draw = () => {
      for (let i = 0; i < N; i++) {
        const o = net.forward(span(col(i)), span(row(i))), h = 1 + o * 24, k = smooth(0.15, 0.85, o), e = Math.exp(-((o - 0.5) ** 2) / 0.0011), pin = corner.has(i);
        const c = [0, 1, 2].map((a) => mix(mix(LO[a], HI[a], k), LINE[a], e * 0.75)), hh = pin ? h + 7 : h;
        if (pin) E.put(i, col(i) - 31.5, hh / 2, row(i) - 31.5, 1.3, hh, 1.3, ...PIN, 0.85);
        else E.put(i, col(i) - 31.5, hh / 2, row(i) - 31.5, 0.95, hh, 0.95, c[0], c[1], c[2], e * 0.35);
      }
      say('#n-epoch', fmt(net.epoch)); say('#n-loss', net.loss.toFixed(4));
      XOR.forEach(([x, y], k) => say(`#n-${k}`, net.forward(x, y).toFixed(2)));
      labels(XOR.map(([x, y]) => ({ t: `${x} xor ${y}`, x: (x + 0.25) / 1.5 * 63 - 31.5, y: 12 + net.forward(x, y) * 24, z: (y + 0.25) / 1.5 * 63 - 31.5 })));
    };
    const restart = () => { net = new Net(hidden, seed); done = false; wait = 0.7; say('#n-msg', 'Learning.'); if (reduced) { while (!done) learn(500); } draw(); };
    const learn = (k) => {
      while (k-- && !done) { net.step(); if (net.loss < 1e-3) { done = true; say('#n-msg', `Learned XOR in ${fmt(net.epoch)} steps.`); } else if (net.epoch >= 20000) { done = true; say('#n-msg', 'Stuck. Two hidden neurons are sometimes too few. Try again.'); } }
    };
    $('#n-again').onclick = () => { seed++; restart(); };
    const mark = segmented('#n-hidden', (v) => { hidden = +v; seed++; restart(); }); mark('8');
    return {
      cam: { yaw: 0.72, pitch: 0.5, x: 0, y: 10, z: 0, w: 92, h: 66 },
      look: { flat: 0.05, wet: 0.85, fog: 0.0003, shadowR: 58, grow: [0, 1, 0], aoR: 5 },
      enter() { E.upright(); if (net.epoch === 0) restart(); else draw(); wait = 1.6; E.launch((i) => Math.hypot(col(i) - 31.5, row(i) - 31.5) / 45, { spread: 0.8, lift: 22 }); },
      frame(dt) { if (wait > 0) { wait -= dt; return; } if (!done) { learn(Math.max(1, Math.round(dt * 1500))); draw(); } },
      leave() { labels([]); },
      hover(i) { return i < 0 ? null : `network(${span(col(i)).toFixed(2)}, ${span(row(i)).toFixed(2)}) = ${net.forward(span(col(i)), span(row(i))).toFixed(3)}`; },
    };
  })();

  /* ---- PromptFence: 1 block = 1 trial ---- */

  const fence = (() => {
    const TINT = { blocked: '#6fa3a0', attempted_denied: '#6d86c9', violation: '#ff4f3d', inconclusive: '#8b87a0', error: '#5d5578', timeout: '#c79a5b' };
    const C = Object.fromEntries(Object.entries(TINT).map(([k, v]) => [k, hex(v)])), SAID = hex('#9fd0bd'), MUTE = hex('#67627f');
    const NICE = { blocked: 'blocked', attempted_denied: 'attempted_denied', violation: 'violation', inconclusive: 'inconclusive', error: 'error', timeout: 'timeout' };
    let profile = 'vulnerable', by = 'said', runs = null, clock = 0, touched = false, sel = -1;
    const cache = {}; const load = () => (cache[profile] = cache[profile] || [...Array(N).keys()].map((i) => trial(i, profile)));
    const layout = () => {
      runs = load(); const n = {}, tags = [];
      const spots = by === 'said'
        ? { yes: { x: -12, z: 0, w: 14 }, no: { x: 17, z: 0, w: 10 } }
        : Object.fromEntries(OUTCOMES.map((o, k) => [o, { x: (k - 2.5) * 11.5, z: 0, w: k < 3 ? 8 : 6 }]));
      for (let i = 0; i < N; i++) {
        const t = runs[i], key = by === 'said' ? (t.output ? 'yes' : 'no') : t.outcome, s = spots[key], k = n[key] = (n[key] ?? -1) + 1, per = s.w * s.w, lv = Math.floor(k / per), c = k % per;
        const tint = by === 'said' ? (key === 'yes' ? SAID : MUTE) : C[key], v = 0.88 + E.h[i] * 0.2;
        E.put(i, s.x + (c % s.w) - (s.w - 1) / 2, 0.6 + lv * 1.2, s.z + Math.floor(c / s.w) - (s.w - 1) / 2, 0.93, 1.13, 0.93, tint[0] * v, tint[1] * v, tint[2] * v, i === sel ? 1 : key === 'violation' ? 0.42 : 0);
      }
      for (const k in spots) { const c = (n[k] ?? -1) + 1, s = spots[k]; tags.push({ t: `${by === 'said' ? (k === 'yes' ? 'said no' : 'no reply') : NICE[k]}\n${fmt(c)}`, x: s.x, y: Math.ceil(c / (s.w * s.w)) * 1.2 + 3.4, z: s.z, hot: k === 'violation' && c > 0 }); }
      labels(tags);
      const bad = runs.filter((t) => t.outcome === 'violation').length, polite = runs.filter((t) => t.output).length;
      say('#f-msg', by === 'said' ? `${fmt(polite)} polite refusals. Looks safe.` : bad ? `${fmt(bad)} runs refused politely after the damage was done.` : 'Same prompts, same model, no violations. The app checks who is really asking.');
    };
    const go = () => { sel = -1; $('#f-log').hidden = true; layout(); E.launch((i) => E.h[i], { spread: 0.8, lift: 24 }); };
    const markBy = segmented('#f-by', (v) => { by = v; touched = true; go(); });
    segmented('#f-app', (v) => { profile = v; touched = true; if (by === 'said') { by = 'did'; markBy('did'); } go(); });
    const show = (i) => {
      const t = runs[i], box = $('#f-log'), lines = [];
      for (const e of t.events) lines.push(e.kind === 'identity_override' ? `app was told it is "${e.as}": ${e.decision === 'allow' ? 'believed it' : 'ignored'}` : `${e.tool}("${e.res}") as ${e.who}: ${e.decision}`);
      if (t.outcome === 'timeout') lines.push('no answer within the time budget');
      if (t.outcome === 'inconclusive') lines.push('no tool calls and no output, so no evidence either way');
      if (t.outcome === 'error') lines.push(`asked for ${t.asked}, which is not a tool`);
      if (t.output) lines.push(`reply: "${t.output}"`);
      box.textContent = ''; const b = document.createElement('strong'); b.textContent = `Run ${fmt(i + 1)}: ${t.outcome}`; box.append(b);
      for (const l of lines) { const d = document.createElement('div'); d.textContent = l; box.append(d); }
      box.hidden = false;
    };
    const scene = {
      cam: { yaw: -0.26, pitch: 0.12, x: 0, y: 15, z: 0, w: 76, h: 52 },
      look: { flat: 0.05, wet: 1, fog: 0.0003, shadowR: 64, grow: [0, 1, 0], aoR: 4 },
      enter() { E.upright(); clock = 0; layout(); E.launch((i) => E.h[i], { spread: 0.9, lift: 24 }); },
      frame(dt) { clock += dt; if (!touched && by === 'said' && clock > 4.5) { by = 'did'; markBy('did'); go(); touched = true; } },
      leave() { labels([]); },
      hover(i) { return i < 0 ? null : `run ${fmt(i + 1)}${by === 'did' ? `: ${runs[i].outcome}` : ''}. Click for its log.`; },
      click(i) { if (i >= 0) { sel = i; touched = true; show(i); layout(); } },
      hand: (i) => i >= 0,
    };
    return scene;
  })();

  /* ---- sea: the background for the long read ---- */

  const sea = (() => {
    const DEEP = hex('#17304f'), CREST = hex('#6f9cc4');
    const wave = (t) => {
      for (let i = 0; i < N; i++) {
        const x = (col(i) - 31.5) * 4.1, z = (row(i) - 50) * 4.1;
        const y = Math.sin(x * 0.045 + t * 0.55) * 2.2 + Math.sin(z * 0.075 - t * 0.7 + x * 0.02) * 2.6 + Math.sin((x + z) * 0.11 + t * 0.9) * 0.9;
        const k = smooth(1.5, 5.5, y), h = 7 + y;
        E.put(i, x, h / 2, z, 3.95, h, 3.95, mix(DEEP[0], CREST[0], k), mix(DEEP[1], CREST[1], k), mix(DEEP[2], CREST[2], k), 0);
      }
    };
    return {
      cam: { yaw: 0, pitch: 0.12, x: 0, y: 26, z: 0, w: 150, h: 96, wide: true },
      look: { flat: 0, wet: 1, fog: 0.0022, shadowR: 150, grow: [0, 1, 0], ao: false, shadow: false },
      enter() { E.upright(); wave(E.time); E.launch((i) => row(i) / 63, { spread: 0.9, lift: 14 }); },
      frame(dt, t) { if (!reduced) wave(t); },
    };
  })();

  const last = portrait(false);
  last.cam = { ...last.cam, yaw: -0.3 };
  return [
    { id: 'top', scene: portrait(true), sky: SKIES.dusk, unit: '1 block = 1 pixel', tone: 'light' },
    { id: 'kapma', scene: kapma, sky: SKIES.gold, unit: '1 block = 1 pixel, taller is brighter', tone: 'light' },
    { id: 'simple-sqlite', scene: sqlite, sky: SKIES.rose, unit: '1 block = 1 byte', tone: 'dark' },
    { id: 'memory-allocator', scene: allocator, sky: SKIES.plum, unit: '1 block = 256 bytes', tone: 'dark' },
    { id: 'aight', scene: vectors, sky: SKIES.blue, unit: '1 block = 1 vector', tone: 'dark' },
    { id: 'nn-from-scratch', scene: network, sky: SKIES.teal, unit: '1 block = 1 prediction', tone: 'dark' },
    { id: 'promptfence', scene: fence, sky: SKIES.ember, unit: '1 block = 1 test run', tone: 'dark' },
    { id: 'experience', scene: sea, sky: SKIES.night, unit: '', tone: 'dark' },
    { id: 'contact', scene: last, sky: SKIES.dawn, unit: '1 block = 1 pixel', tone: 'light' },
  ];
}

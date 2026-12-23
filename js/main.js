/* Ties scrolling, pointer and page controls to the scenes. */
'use strict';

(() => {
  const root = document.documentElement, canvas = $('#stage'), unit = $('#unit'), tags = $('#tags');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let E;
  try { E = new Engine(canvas, { reduced }); } catch (e) { console.error(e); }
  if (!E || !E.ok) { root.className = 'no-gl'; return; }

  /* ---- labels that follow points in the scene ---- */
  let marks = [], sizes = [];
  const labels = (list) => {
    marks = list;
    while (tags.children.length < list.length) tags.append(document.createElement('span'));
    [...tags.children].forEach((e, i) => { const m = list[i]; e.hidden = !m; if (m) { if (e.textContent !== m.t) { e.textContent = m.t; sizes[i] = null; } e.classList.toggle('hot', !!m.hot); } });
  };
  // a label sits just above its point, stays on screen, and climbs over any label it would cover
  const placeLabels = () => {
    const placed = [];
    marks.forEach((m, i) => {
      const p = E.project(m.x, m.y, m.z), e = tags.children[i], on = p && !m.hide;
      e.style.opacity = on && (lift < 4 || p[1] > 90) ? 1 : 0;
      if (!p) return;
      const [w, h] = sizes[i] ??= [e.offsetWidth, e.offsetHeight];
      const x = clamp(p[0], w / 2 + 6, vw - w / 2 - 6); let y = p[1];
      if (on) {
        for (const b of placed) if (Math.abs(x - b.x) < (w + b.w) / 2 + 2 && y > b.y - b.h - 2 && y - h < b.y + 2) y = b.y - b.h - 3;
        placed.push({ x, y, w, h });
      }
      e.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    });
  };

  const codec = new Codec(bytesOf(BLOBS.portrait));
  const chapters = makeScenes(E, codec, labels);
  chapters.forEach((c) => { c.el = document.getElementById(c.id); c.body = c.el.querySelector('.in'); });
  const links = [...document.querySelectorAll('#index a')];

  /* ---- layout: where on screen the blocks live ---- */
  const sticks = [...document.querySelectorAll('.stick')];
  let vh = innerHeight, vw = innerWidth, tops = [], overs = [], heads = [];
  const measure = () => {
    vh = innerHeight; vw = innerWidth; sizes = [];
    // a chapter taller than the screen scrolls to its end before it sticks
    sticks.forEach((s) => s.style.setProperty('--over', `${Math.max(0, s.offsetHeight - vh)}px`));
    overs = chapters.map((c) => { const s = c.el.querySelector('.stick'); return s ? Math.max(0, s.offsetHeight - vh) : 0; });
    tops = chapters.map((c) => c.el.getBoundingClientRect().top + scrollY);
    // on a phone the blocks fill the space between the bar and the heading
    heads = chapters.map((c) => { const s = c.el.querySelector('.stick'); return s ? s.querySelector('h1, h2').getBoundingClientRect().top - s.getBoundingClientRect().top : vh / 2; });
    aim();
  };
  const aim = () => {
    const c = chapters[now].scene.cam, narrow = vw < 860;
    const box = c.wide ? { fx: 1, fy: 1, ox: 0, oy: -0.25 } : narrow ? { fx: 0.96, fy: 1.04 * (heads[now] - 92) / vh, ox: 0, oy: 1 - (heads[now] + 68) / vh } : { fx: 0.53, fy: 0.8, ox: 0.42, oy: 0.02 };
    E.camT = { ...c, ...box };
  };

  /* ---- scroll position -> chapter and sky ---- */
  let now = 0, first = true, lift = 0, settle = 0;
  const read = () => {
    const y = scrollY; let k = 0;
    while (k < chapters.length - 1 && y >= tops[k + 1]) k++;
    const u = k < chapters.length - 1 ? clamp((y - (tops[k + 1] - vh)) / vh, 0, 1) : 0;
    E.pal = blend(chapters[k].sky, chapters[Math.min(k + 1, chapters.length - 1)].sky, smooth(0.3, 0.7, u));
    chapters.forEach((c, i) => {
      if (!c.body || c.id === 'experience') return;
      const o = i === k ? 1 - smooth(0.12, 0.42, u) : i === k + 1 ? smooth(0.58, 0.88, u) : 0;
      c.body.style.opacity = o.toFixed(3);
    });
    const next = u > 0.5 ? k + 1 : k;
    if (next !== now || first) show(next);
  };
  const show = (k) => {
    const old = chapters[now]; if (!first && old.scene.leave) old.scene.leave();
    now = k; settle = 1.2; const c = chapters[k];
    E.look = c.scene.look; E.orbitT = [0, 0]; aim();
    c.scene.enter(first); first = false;
    root.dataset.tone = c.tone; root.dataset.at = c.id; unit.textContent = c.unit; canvas.style.cursor = '';
    links.forEach((a) => (a.hash === `#${c.id}` ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
  };
  chapters[2].scene.onCam = () => aim();

  /* ---- pointer ---- */
  let drag = null, moved = false, ptr = null, dirty = false;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, o: [...E.orbitT] }; moved = false; });
  addEventListener('pointermove', (e) => {
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.hypot(dx, dy) > 6) moved = true;
      if (moved) E.orbitT = [clamp(drag.o[0] - dx * 0.006, -2.6, 2.6), clamp(drag.o[1] + (e.pointerType === 'mouse' ? dy * 0.004 : 0), -0.6, 0.7)];
    }
    if (e.pointerType === 'mouse') { ptr = e.target === canvas ? [e.clientX, e.clientY] : null; dirty = true; }
  });
  addEventListener('pointerup', (e) => {
    if (drag && !moved && e.target === canvas) { const s = chapters[now].scene; if (s.click) s.click(E.pick(e.clientX, e.clientY), E.ray(e.clientX, e.clientY)); }
    drag = null;
  });
  addEventListener('pointercancel', () => { drag = null; });
  const hover = () => {
    dirty = false; const c = chapters[now], s = c.scene;
    if (!ptr || drag) { unit.textContent = c.unit; if (s.hover && !ptr) s.hover(-1, { o: [0, 0, 0], d: [0, 1, 0] }); return; }
    const i = E.pick(...ptr), t = s.hover ? s.hover(i, E.ray(...ptr)) : null;
    unit.textContent = t || c.unit;
    canvas.style.cursor = s.hand && s.hand(i) ? 'pointer' : '';
  };

  /* ---- loop ---- */
  let last = performance.now(), lost = false, beat = 0;
  canvas.addEventListener('webglcontextlost', () => { lost = true; root.className = 'no-gl'; });
  const frame = (t) => {
    if (lost) return;
    const ms = t - last; last = t;
    const dt = Math.min(ms / 1000, 0.05);
    read();
    // where a chapter's text has to scroll, its blocks go up with it
    settle -= dt;
    lift = mix(lift, clamp(scrollY - tops[now], 0, overs[now]), reduced ? 1 : 1 - Math.exp(-dt * (settle > 0 ? 3.5 : 40)));
    E.lift = 2 * lift / vh; unit.style.opacity = clamp(1 - lift / 24, 0, 1);
    const s = chapters[now].scene;
    if (s.frame) s.frame(dt, E.time);
    E.render(dt); E.tune(ms);
    if (dirty || (ptr && ++beat % 15 === 0)) hover();
    placeLabels();
    requestAnimationFrame(frame);
  };

  /* ---- index on small screens ---- */
  const index = $('#index'), toggle = $('#index-toggle');
  const open = (on) => { index.classList.toggle('open', on); toggle.setAttribute('aria-expanded', String(on)); };
  toggle.addEventListener('click', () => open(!index.classList.contains('open')));
  index.addEventListener('click', (e) => { if (e.target.closest('a')) open(false); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && index.classList.contains('open')) { open(false); toggle.focus(); } });
  addEventListener('pointerdown', (e) => { if (!e.target.closest('#index, #index-toggle')) open(false); });

  addEventListener('resize', measure);
  addEventListener('load', measure);
  if (window.ResizeObserver) { const ro = new ResizeObserver(measure); sticks.forEach((s) => ro.observe(s)); }
  if (document.fonts) document.fonts.ready.then(measure);
  measure();

  // the blocks start as one flat page on the floor
  const sand = hex('#c9b19a');
  for (let i = 0; i < N; i++) E.put(i, col(i) - 31.5, 0.3, row(i) - 31.5, 0.93, 0.6, 0.93, ...sand);
  E.snap();
  read(); E.cam = { ...E.camT };
  requestAnimationFrame(frame);
  window.stage = { E, chapters }; // handy in the console
})();

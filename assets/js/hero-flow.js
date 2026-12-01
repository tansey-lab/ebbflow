/* Hero illustration: transcripts flow into their cells, then ebb back.
   Purely procedural; no data files needed. Colors are Paul Tol muted,
   matching the paper figures. */
(() => {
  const canvas = document.getElementById("flow-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");

  const TYPES_LIGHT = ["#CC6677", "#332288", "#DDCC77", "#117733", "#88CCEE", "#882255", "#44AA99"];
  const TYPES_DARK  = ["#E0889A", "#8E86E0", "#DDCC77", "#4FB27A", "#88CCEE", "#C9649A", "#44AA99"];

  // Timeline (seconds): rest scattered, flow in, rest clustered, ebb out
  const HOLD0 = 1.4, FLOW = 3.6, HOLD1 = 2.6, EBB = 2.8;
  const PERIOD = HOLD0 + FLOW + HOLD1 + EBB;
  const STAGGER = 0.3;

  let W = 0, H = 0, dpr = 1;
  let scene = null;
  let colors = null;
  let rafId = null, startTime = null, visible = true;

  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(r) {
    let u = 0, v = 0;
    while (u === 0) u = r();
    while (v === 0) v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    colors = {
      ink: cs.getPropertyValue("--ink").trim() || "#1D1B3A",
      noise: darkScheme.matches ? "#8C8AA6" : "#9A98AE",
      types: darkScheme.matches ? TYPES_DARK : TYPES_LIGHT,
    };
  }

  function build() {
    const r = mulberry32(20261121);
    const spacing = Math.max(62, Math.min(96, Math.min(W, H) / 5.2));
    const s = spacing / 84; // scale factor for sizes
    const cells = [];

    const rowH = spacing * 0.88;
    let row = 0;
    for (let y = spacing * 0.55; y < H - spacing * 0.3; y += rowH, row++) {
      const offset = row % 2 ? spacing / 2 : 0;
      for (let x = spacing * 0.5 + offset; x < W - spacing * 0.3; x += spacing) {
        if (r() < 0.1) continue; // a few gaps
        const cx = x + (r() - 0.5) * spacing * 0.45;
        const cy = y + (r() - 0.5) * spacing * 0.45;
        cells.push({
          x: cx, y: cy,
          rx: (7 + r() * 5) * s, ry: (5 + r() * 3) * s, angle: r() * Math.PI,
          type: Math.floor(r() * TYPES_LIGHT.length),
          denovo: r() < 0.13,
          swirl: r() < 0.5 ? -1 : 1,
        });
      }
    }

    const pts = [];
    for (const c of cells) {
      const n = Math.round((c.denovo ? 16 : 22) + r() * 18);
      for (let i = 0; i < n; i++) {
        const bleed = r() < 0.22;
        const spread = (bleed ? 30 : c.denovo ? 15 : 12.5) * s;
        pts.push({
          x0: c.x + gauss(r) * spread,
          y0: c.y + gauss(r) * spread,
          x1: c.x + gauss(r) * 3.8 * s,
          y1: c.y + gauss(r) * 3.8 * s,
          type: c.type,
          noise: false,
          curl: (0.12 + r() * 0.35) * c.swirl,
          delay: r() * STAGGER,
        });
      }
    }

    const nNoise = Math.round(pts.length * 0.09);
    for (let i = 0; i < nNoise; i++) {
      const x0 = r() * W, y0 = r() * H;
      pts.push({
        x0, y0, x1: x0 + gauss(r) * 6 * s, y1: y0 + gauss(r) * 6 * s,
        type: -1, noise: true, curl: 0, delay: r() * STAGGER,
      });
    }

    // Batch by color to keep fillStyle changes down
    pts.sort((a, b) => a.type - b.type);
    scene = { cells, pts, radius: Math.max(1.35, 1.7 * s), ring: 10 * s };
  }

  function draw(T) {
    if (!scene) return;
    ctx.clearRect(0, 0, W, H);

    // Nuclei
    ctx.lineWidth = 1;
    ctx.strokeStyle = colors.ink;
    ctx.fillStyle = colors.ink;
    for (const c of scene.cells) {
      if (c.denovo) continue;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, c.rx, c.ry, c.angle, 0, Math.PI * 2);
      ctx.globalAlpha = 0.05; ctx.fill();
      ctx.globalAlpha = 0.32; ctx.stroke();
    }

    // De novo cells appear as dashed rings once their cluster has formed
    const ringAlpha = clamp01((T - 0.82) / 0.18) * 0.5;
    if (ringAlpha > 0) {
      ctx.globalAlpha = ringAlpha;
      ctx.setLineDash([2.5, 3]);
      for (const c of scene.cells) {
        if (!c.denovo) continue;
        ctx.beginPath();
        ctx.arc(c.x, c.y, scene.ring, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    // Transcripts
    const rad = scene.radius;
    let current = null;
    for (const p of scene.pts) {
      const local = clamp01((T - p.delay) / (1 - STAGGER));
      const e = easeInOut(local);
      const dx = p.x1 - p.x0, dy = p.y1 - p.y0;
      const bend = Math.sin(Math.PI * e) * p.curl;
      const x = p.x0 + dx * e - dy * bend;
      const y = p.y0 + dy * e + dx * bend;

      if (p.noise) {
        if (current !== "noise") { ctx.fillStyle = colors.noise; current = "noise"; }
        ctx.globalAlpha = 0.6 * (1 - e);
        if (ctx.globalAlpha < 0.02) continue;
      } else {
        if (current !== p.type) { ctx.fillStyle = colors.types[p.type]; current = p.type; }
        ctx.globalAlpha = 0.88;
      }
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function phaseT(seconds) {
    let t = seconds % PERIOD;
    if (t < HOLD0) return 0;
    t -= HOLD0;
    if (t < FLOW) return t / FLOW;
    t -= FLOW;
    if (t < HOLD1) return 1;
    t -= HOLD1;
    return 1 - t / EBB;
  }

  function frame(now) {
    if (startTime === null) startTime = now;
    draw(phaseT((now - startTime) / 1000));
    rafId = requestAnimationFrame(frame);
  }

  function start() {
    if (rafId !== null || reduceMotion.matches || !visible || document.hidden) return;
    rafId = requestAnimationFrame(frame);
  }
  function stop() {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
  }

  function resize() {
    const box = canvas.parentElement.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    W = box.width; H = box.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    build();
    if (reduceMotion.matches) draw(1);
  }

  readColors();
  resize();

  let resizeTimer = null;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 120);
  }).observe(canvas.parentElement);

  new IntersectionObserver((entries) => {
    visible = entries[0].isIntersecting;
    visible ? start() : stop();
  }).observe(canvas);

  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));

  darkScheme.addEventListener("change", () => { readColors(); if (reduceMotion.matches) draw(1); });
  reduceMotion.addEventListener("change", () => {
    if (reduceMotion.matches) { stop(); draw(1); } else { start(); }
  });

  if (reduceMotion.matches) draw(1); else start();
})();

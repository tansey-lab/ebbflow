/* EBB&Flow clip player: draws the clips exported by web_clips.ipynb onto a canvas.
   EbbClip.load(urlOrBytes) -> clip; new EbbClip.Player(canvas, clip).draw(seconds)
   Clip kinds: flow (contamination_movies), territories and relabel (field_movies), method (method_movie). */
(() => {
  "use strict";

  /* ---------- container and codecs ---------- */

  async function inflate(src) {
    let stream;
    if (typeof src === "string") {
      const r = await fetch(src);
      if (!r.ok) throw new Error(`${src}: HTTP ${r.status}`);
      stream = r.body;
    } else {
      stream = new Blob([src]).stream();
    }
    return new Uint8Array(await new Response(stream.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  }

  function varints(b, n) {
    const out = new Float64Array(n);
    let i = 0;
    for (let k = 0; k < n; k++) {
      let x = 0, s = 1, c;
      do { c = b[i++]; x += (c & 127) * s; s *= 128; } while (c >= 128);
      out[k] = x;
    }
    return out;
  }
  const unzig = (u) => (u % 2 ? -(u + 1) / 2 : u / 2);
  const signed = (b, n) => varints(b, n).map(unzig);

  // Knot-coded paths -> dense positions (n, F, 2) in um from the clip center, plus the knots (for trails)
  function decodePaths(sec, n, F, q) {
    const nk = varints(sec("nk"), n);
    let M = 0;
    for (let i = 0; i < n; i++) M += nk[i];
    const gaps = varints(sec("gap"), M - n), rx = varints(sec("rx"), M), ry = varints(sec("ry"), M);
    const pos = new Float32Array(n * F * 2);
    const kStart = new Int32Array(n + 1), kF = new Int16Array(M), kX = new Float32Array(M), kY = new Float32Array(M);
    let gi = 0, ki = 0;
    for (let t = 0; t < n; t++) {
      kStart[t] = ki;
      for (let j = 0; j < nk[t]; j++, ki++) {
        let f, x, y;
        if (j === 0) { f = 0; x = unzig(rx[ki]); y = unzig(ry[ki]); }
        else if (j === 1) { f = kF[ki - 1] + gaps[gi++]; x = kX[ki - 1] + unzig(rx[ki]); y = kY[ki - 1] + unzig(ry[ki]); }
        else {
          const g1 = kF[ki - 1] - kF[ki - 2], g2 = gaps[gi++];
          f = kF[ki - 1] + g2;
          x = kX[ki - 1] + Math.floor((2 * (kX[ki - 1] - kX[ki - 2]) * g2 + g1) / (2 * g1)) + unzig(rx[ki]);
          y = kY[ki - 1] + Math.floor((2 * (kY[ki - 1] - kY[ki - 2]) * g2 + g1) / (2 * g1)) + unzig(ry[ki]);
        }
        kF[ki] = f; kX[ki] = x; kY[ki] = y;
      }
      for (let j = kStart[t]; j < ki - 1; j++) {           // linear between knots, as the encoder assumed
        const f0 = kF[j], f1 = kF[j + 1];
        for (let f = f0; f <= f1; f++) {
          const w = f1 > f0 ? (f - f0) / (f1 - f0) : 0, o = (t * F + f) * 2;
          pos[o] = q * ((1 - w) * kX[j] + w * kX[j + 1]);
          pos[o + 1] = q * ((1 - w) * kY[j] + w * kY[j + 1]);
        }
      }
    }
    kStart[n] = ki;
    for (let j = 0; j < M; j++) { kX[j] *= q; kY[j] *= q; }
    return { n, F, pos, kStart, kF, kX, kY };
  }

  function decodeGroup(clip, name) {
    const { n, q, F, off } = clip.meta.groups[name];
    const g = decodePaths((k) => clip.sec(`${name}.${k}`), n, F, q);
    g.off = new Float32Array(2 * n);
    if (off) {
      const ox = varints(clip.sec(`${name}.ox`), n), oy = varints(clip.sec(`${name}.oy`), n);
      for (let i = 0; i < n; i++) { g.off[2 * i] = q * unzig(ox[i]); g.off[2 * i + 1] = q * unzig(oy[i]); }
    }
    return g;
  }

  // Position of path i at flow time tau (0..1), plus kc of its clustering offset
  function pathAt(g, i, tau, kc) {
    const F = g.F, f = tau * (F - 1), k0 = Math.min(Math.floor(f), F - 1), k1 = Math.min(k0 + 1, F - 1), w = f - k0;
    const a = (i * F + k0) * 2, b = (i * F + k1) * 2;
    return [(1 - w) * g.pos[a] + w * g.pos[b] + kc * g.off[2 * i], (1 - w) * g.pos[a + 1] + w * g.pos[b + 1] + kc * g.off[2 * i + 1]];
  }

  // Points sorted by x (x as gaps, y as values)
  function decodeSorted(clip, name, info) {
    const { n, q, lo } = info, xs = varints(clip.sec(`${name}.x`), n), ys = varints(clip.sec(`${name}.y`), n);
    const xy = new Float32Array(2 * n);
    let x = 0;
    for (let i = 0; i < n; i++) { x += xs[i]; xy[2 * i] = lo[0] + q * x; xy[2 * i + 1] = lo[1] + q * ys[i]; }
    return xy;
  }

  // Points grouped by center: returns positions and each point's center index
  function decodeGrouped(sec, name, n, q, centers) {
    const cnt = varints(sec(`${name}.cnt`), centers.length), dx = signed(sec(`${name}.dx`), n), dy = signed(sec(`${name}.dy`), n);
    const xy = new Float32Array(2 * n), ci = new Int32Array(n);
    let i = 0;
    for (let k = 0; k < centers.length; k++) {
      for (let j = 0; j < cnt[k]; j++, i++) {
        ci[i] = k; xy[2 * i] = centers[k][0] + q * dx[i]; xy[2 * i + 1] = centers[k][1] + q * dy[i];
      }
    }
    return { xy, ci };
  }

  const hex2rgb = (hex) => { const h = hex.replace("#", ""); return [0, 2, 4].map((o) => parseInt(h.slice(o, o + 2), 16)); };
  const rgbaStr = (rgb, a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
  const clamp01 = (u) => Math.min(Math.max(u, 0), 1);
  const ease = (u) => { u = clamp01(u); return u * u * (3 - 2 * u); };
  const pick = (obj, k, dflt) => (k in obj ? obj[k] : dflt);
  const ringPts = (r, q) => { const a = []; for (let i = 0; i < r.length; i += 2) a.push([r[i] * q, r[i + 1] * q]); return a; };

  function mulberry32(seed) {
    return () => {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const normal = (rand) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

  async function load(src) {
    const buf = await inflate(src);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (String.fromCharCode(...buf.subarray(0, 4)) !== "EBBC") throw new Error("not an EBB&Flow clip");
    const jl = dv.getUint32(8, true);
    const meta = JSON.parse(new TextDecoder().decode(buf.subarray(12, 12 + jl)));
    const base = 12 + jl;
    const sec = (name) => { const [o, l] = meta.sections[name]; return buf.subarray(base + o, base + o + l); };
    const images = {};
    for (const im of meta.images || []) {
      const bmp = await createImageBitmap(new Blob([sec(`img.${im.name}`)], { type: im.mime || "image/png" }));
      images[im.name] = { extent: im.extent, bmp, smooth: im.smooth !== false };
    }
    const tl = [];
    let f0 = 0;
    for (const [name, secs] of [...meta.phases, ...(meta.zphases || [])]) {
      const n = Math.max(1, Math.round(secs * meta.fps));
      tl.push({ name, f0, n });
      f0 += n;
    }
    const clip = { meta, sec, images, timeline: tl, nFrames: f0, duration: f0 / meta.fps, bytes: buf.byteLength };
    KINDS[meta.kind].prep(clip);
    return clip;
  }

  /* ---------- drawing helpers ---------- */

  const SANS = '"DejaVu Sans", Verdana, "Helvetica Neue", Arial, sans-serif';
  const MONO = '"DejaVu Sans Mono", Menlo, Consolas, monospace';

  // A matplotlib-style text with a rounded box (boxstyle round, pad in units of the font size)
  function textBox(c, text, x, y, ha, va, size, o = {}) {
    const a = o.a ?? 1;
    if (!text || a <= 0.003) return;
    const lines = String(text).split("\n");
    c.font = `${o.bold ? "bold " : ""}${size}px ${o.family || SANS}`;
    const w = Math.max(...lines.map((l) => c.measureText(l).width));
    const lh = size * (o.spacing ?? 1.2), h = size + lh * (lines.length - 1);
    const bx = ha === "left" ? x : ha === "right" ? x - w : x - w / 2;
    const by = va === "top" ? y : va === "bottom" ? y - h : y - h / 2;
    const pad = (o.pad ?? 0.35) * size;
    if ((o.boxAlpha ?? 0.7) > 0) {
      c.globalAlpha = (o.boxAlpha ?? 0.7) * a;
      c.fillStyle = o.boxColor || "black";
      c.beginPath();
      c.roundRect(bx - pad, by - pad, w + 2 * pad, h + 2 * pad, pad);
      c.fill();
    }
    c.globalAlpha = a;
    c.fillStyle = o.color || "white";
    c.textBaseline = "middle";
    c.textAlign = ha === "left" ? "left" : ha === "right" ? "right" : "center";
    const tx = ha === "left" ? bx : ha === "right" ? bx + w : bx + w / 2;
    lines.forEach((l, i) => c.fillText(l, tx, by + size / 2 + i * lh));
    c.globalAlpha = 1;
  }

  // Canvas mapping for a view [x0, y0, x1, y1] (y down, as the clips' inverted axes)
  function viewport(S, view) {
    const sx = S / (view[2] - view[0]);
    return { sx, X: (x) => (x - view[0]) * sx, Y: (y) => (y - view[1]) * sx };
  }

  function polyPath(c, pts, V) {
    c.beginPath();
    pts.forEach(([x, y], i) => (i ? c.lineTo(V.X(x), V.Y(y)) : c.moveTo(V.X(x), V.Y(y))));
    c.closePath();
  }

  function drawImage(c, im, V, a = 1) {
    if (!im || a <= 0) return;
    const [ex0, ey0, ex1, ey1] = im.extent;
    c.imageSmoothingEnabled = im.smooth;              // matplotlib: bilinear where the notebook asked for it, else nearest
    c.imageSmoothingQuality = "high";
    c.globalAlpha = a;
    c.drawImage(im.bmp, V.X(ex0), V.Y(ey0), (ex1 - ex0) * V.sx, (ey1 - ey0) * V.sx);
    c.globalAlpha = 1;
  }

  // Many dots of one color as one path
  function dots(c, xs, ys, r, fill) {
    c.fillStyle = fill;
    c.beginPath();
    if (r < 1.25) {                                     // a couple of pixels across: an equal-area square looks the same
      const h = r * Math.sqrt(Math.PI) / 2;
      for (let i = 0; i < xs.length; i++) c.rect(xs[i] - h, ys[i] - h, 2 * h, 2 * h);
    } else {
      for (let i = 0; i < xs.length; i++) { c.moveTo(xs[i] + r, ys[i]); c.arc(xs[i], ys[i], r, 0, 2 * Math.PI); }
    }
    c.fill();
  }

  // matplotlib dash patterns scale with the line width
  const DASHED = [3.7, 1.6];

  /* ---------- flow vignettes (contamination_movies) ---------- */

  const flow = {
    prep(clip) {
      const m = clip.meta;
      clip.ctx = decodeGroup(clip, "ctx");
      clip.hl = decodeGroup(clip, "hl");
      clip.ctx.cp = clip.sec("ctx.cp").slice(); clip.ctx.ce = clip.sec("ctx.ce").slice();
      clip.hl.c = clip.sec("hl.c").slice();
      clip.pal = m.palette.map(hex2rgb);
      clip.ctxGroups = new Map();                       // one path per (platform color, EBB&Flow color) pair
      for (let i = 0; i < clip.ctx.n; i++) {
        const key = clip.ctx.cp[i] * 256 + clip.ctx.ce[i];
        if (!clip.ctxGroups.has(key)) clip.ctxGroups.set(key, []);
        clip.ctxGroups.get(key).push(i);
      }
      for (const cell of [...m.plat_cells, ...m.ef_cells]) cell.pts = ringPts(cell.ring, m.ring_q);
      m.nucPts = m.nuc.map((r) => ringPts(r, m.ring_q));
    },

    draw(p, c, S, T) {
      const clip = p.clip, m = clip.meta, st = m.style, th = m.theme, W = m.width_um;
      const V = viewport(S, [-W / 2, -W / 2, W / 2, W / 2]), pt = S / (st.fig_in * 72);
      const { phase, u } = p.phaseAt(T);
      const e = ease(u);
      const tau = pick({ flow: e, cluster: 1, hold1: 1, ebb: 1 - e }, phase, 0);
      const kc = pick({ cluster: e, hold1: 1, ebb: 1 - e }, phase, 0);
      const pa = pick({ hold0: 1, flow: 1 - e }, phase, 0);
      const ea = pick({ hold0: 0, flow: 0, cluster: 0, hold1: 0, ebb: e }, phase, 1);
      const mix = pick({ hold0: 0, flow: 0, cluster: 0, hold1: e }, phase, 1);
      const zk = phase[0] === "z" ? parseInt(phase.slice(1), 10) : null;
      let dim = 1, focusA = 1;
      const zA = (m.zphases || []).map(() => 0);
      if (zk !== null) {
        const fin = ease(Math.min(u / 0.4, 1));
        zA.forEach((_, k) => { zA[k] = k === zk ? fin : k === zk - 1 ? 1 - fin : 0; });
        focusA = zk === 0 ? 1 - fin : 0;
        dim = 1 - 0.7 * (zk === 0 ? fin : 1);
      }

      c.fillStyle = th.bg;
      c.fillRect(0, 0, S, S);
      drawImage(c, clip.images.focus, V, focusA);
      m.images.filter((im) => im.name !== "focus").forEach((im, k) => drawImage(c, clip.images[im.name], V, zA[k]));

      if (m.nucPts.length) {
        c.lineWidth = 0.6 * pt;
        c.strokeStyle = m.dapi_dark ? "rgba(255,255,255,0.6)" : "#ced4da";
        for (const r of m.nucPts) {
          polyPath(c, r, V);
          if (m.nuc_fill) { c.fillStyle = "#e9ecef"; c.fill(); }
          c.stroke();
        }
      }
      const other = hex2rgb(th.other[0]);
      const cells = (list, a, involved) => {
        if (a <= 0) return;
        for (const cell of list) {
          if (cell.involved !== involved) continue;
          polyPath(c, cell.pts, V);
          if (involved) {
            c.fillStyle = rgbaStr(hex2rgb(cell.color), 0.18 * a);
            c.fill();
            c.lineWidth = 1.2 * pt;
            c.setLineDash(cell.denovo ? DASHED.map((d) => d * 1.2 * pt) : []);
            c.strokeStyle = th.inv;
            c.globalAlpha = a;
            c.stroke();
            c.globalAlpha = 1;
            c.setLineDash([]);
          } else {
            c.lineWidth = 0.4 * pt;
            c.strokeStyle = rgbaStr(other, th.other[1] * a);
            c.stroke();
          }
        }
      };
      cells(m.plat_cells, pa, false); cells(m.ef_cells, ea, false);
      cells(m.plat_cells, pa, true); cells(m.ef_cells, ea, true);

      const ctxG = clip.ctx, rC = (Math.sqrt(st.ctx_s) / 2) * pt;
      for (const [key, idx] of clip.ctxGroups) {
        const p0 = clip.pal[key >> 8], p1 = clip.pal[key & 255];
        const col = p0.map((v, j) => Math.round((1 - mix) * v + mix * p1[j]));
        const xs = [], ys = [];
        for (const i of idx) { const [x, y] = pathAt(ctxG, i, tau, kc); xs.push(V.X(x)); ys.push(V.Y(y)); }
        dots(c, xs, ys, rC, rgbaStr(col, st.ctx_alpha * dim));
      }

      const hl = clip.hl, F = hl.F, fpos = tau * (F - 1);
      const hlPos = [];
      for (let i = 0; i < hl.n; i++) hlPos.push(pathAt(hl, i, tau, kc));
      let trailA = 0;
      if (phase === "flow" || phase === "cluster" || phase === "hold1") trailA = st.trail_alpha;
      else if (phase === "ebb") trailA = st.trail_alpha * (1 - e);
      if (trailA > 0) {
        c.lineWidth = st.trail_lw * pt;
        c.lineJoin = "round";
        const kmax = phase === "ebb" ? F : Math.floor(fpos);
        for (let i = 0; i < hl.n; i++) {
          c.strokeStyle = rgbaStr(clip.pal[hl.c[i]], trailA);
          c.beginPath();
          let first = true;
          for (let j = hl.kStart[i]; j < hl.kStart[i + 1] && hl.kF[j] <= kmax; j++) {
            first ? c.moveTo(V.X(hl.kX[j]), V.Y(hl.kY[j])) : c.lineTo(V.X(hl.kX[j]), V.Y(hl.kY[j]));
            first = false;
          }
          if (phase === "ebb") {
            const j = hl.kStart[i + 1] - 1;
            c.lineTo(V.X(hl.kX[j] + hl.off[2 * i]), V.Y(hl.kY[j] + hl.off[2 * i + 1]));
          } else {
            c.lineTo(V.X(hlPos[i][0]), V.Y(hlPos[i][1]));
          }
          c.stroke();
        }
      }
      const rH = (Math.sqrt(st.hl_s) / 2) * pt, removed = clip.pal[m.removed];
      c.lineWidth = st.hl_lw * pt;
      c.strokeStyle = th.hl_edge;
      for (let i = 0; i < hl.n; i++) {
        const c0 = clip.pal[hl.c[i]], c1 = m.noise ? removed : c0, a1 = m.noise ? 0.6 : 1;
        c.fillStyle = rgbaStr(c0.map((v, j) => (1 - mix) * v + mix * c1[j]), (1 - mix) + mix * a1);
        c.beginPath();
        c.arc(V.X(hlPos[i][0]), V.Y(hlPos[i][1]), rH, 0, 2 * Math.PI);
        c.fill();
        c.stroke();
      }

      const fs = (k) => m.txt[k] * S, box = { boxColor: th.box, boxAlpha: st.box_alpha, color: th.fg };
      for (const l of m.labels) textBox(c, l.text, V.X(l.xy[0]), V.Y(l.xy[1]), "center", "center", fs("label"), { ...box, a: l.kind === "src" ? pa : ea });
      textBox(c, m.title, 0.02 * S, 0.02 * S, "left", "top", fs("title"), { ...box, bold: true });
      textBox(c, zk !== null ? m.zcaps[zk] : m.captions[phase], 0.02 * S, 0.98 * S, "left", "bottom", fs("cap"), { ...box, spacing: 1.25 });
      textBox(c, `t = ${tau.toFixed(2)}`, 0.98 * S, 0.02 * S, "right", "top", fs("time"), { ...box, family: MONO });
      const sb = st.scale_bar_um, yb = 0.10 * S, xr = 0.98 * S;
      c.strokeStyle = th.fg; c.lineWidth = 2 * pt; c.lineCap = "butt";
      c.beginPath(); c.moveTo(xr - sb * V.sx, yb); c.lineTo(xr, yb); c.stroke();
      c.font = `${fs("label")}px ${SANS}`;
      c.fillStyle = th.fg; c.textAlign = "center"; c.textBaseline = "top";
      c.fillText(`${sb} µm`, xr - (sb * V.sx) / 2, yb + 0.012 * S);
    },
  };

  /* ---------- field clips (field_movies): shared base ---------- */

  function prepFieldBase(clip) {
    const m = clip.meta, q = m.ring_q;
    m.nucPts = m.nuc.map((r) => ringPts(r, q));
    m.srcPts = m.src_cell.map((r) => ringPts(r, q));
    m.platPts = m.platform.map((r) => ringPts(r, q));
    if (m.ef) m.ef.rings.forEach((r) => { r.pts = ringPts(r.ring, q); });
  }

  function fieldView(S, m) { const W = m.width_um; return viewport(S, [-W / 2, -W / 2, W / 2, W / 2]); }

  function fieldOutlines(c, m, V, pt, z) {                // z = 3: nuclei and platform cells; z = 4: EBB&Flow outlines
    if (z === 3) {
      c.lineWidth = 0.8 * pt; c.strokeStyle = "rgba(255,255,255,0.45)";
      m.nucPts.forEach((r) => { polyPath(c, r, V); c.stroke(); });
      c.lineWidth = 1.4 * pt; c.strokeStyle = "rgba(255,255,255,0.85)"; c.setLineDash(DASHED.map((d) => d * 1.4 * pt));
      m.srcPts.forEach((r) => { polyPath(c, r, V); c.stroke(); });
      c.setLineDash([]);
      c.lineWidth = 1.0 * pt; c.strokeStyle = "rgba(255,255,255,0.4)";
      m.platPts.forEach((r) => { polyPath(c, r, V); c.stroke(); });
    } else if (m.ef) {
      c.lineWidth = m.ef.lw * pt;
      c.setLineDash(m.ef.dashed ? [5 * m.ef.lw * pt, 3 * m.ef.lw * pt] : []);
      for (const r of m.ef.rings) { c.strokeStyle = rgbaStr(hex2rgb(r.color), m.ef.alpha); polyPath(c, r.pts, V); c.stroke(); }
      c.setLineDash([]);
    }
  }

  function fieldText(c, m, S, caption, time) {
    const fs = (k) => m.txt[k] * S, box = { boxAlpha: m.style.box_alpha };
    textBox(c, m.title, 0.02 * S, 0.02 * S, "left", "top", fs("title"), { ...box, bold: true });
    textBox(c, m.key, 0.02 * S, 0.075 * S, "left", "top", fs("key"), { ...box, color: m.style.key_color, spacing: 1.4 });
    textBox(c, caption, 0.02 * S, 0.98 * S, "left", "bottom", fs("cap"), { ...box, spacing: 1.25 });
    if (time !== null) textBox(c, `t = ${time.toFixed(2)}`, 0.98 * S, 0.02 * S, "right", "top", fs("time"), { ...box, family: MONO });
  }

  // matplotlib legend (loc upper right at a figure point) with square markers
  function legend(c, entries, S, m, ax, ay) {
    const fs = m.txt.key * S, ms = 0.012 * S;
    c.font = `${fs}px ${SANS}`;
    const tw = Math.max(...entries.map(([l]) => c.measureText(l).width));
    const w = (0.4 * 2 + 2.0 + 0.8) * fs + tw, h = 2 * 0.4 * fs + entries.length * fs + (entries.length - 1) * 0.5 * fs;
    const x1 = ax * S - 0.5 * fs, y0 = (1 - ay) * S + 0.5 * fs, x0 = x1 - w;
    c.fillStyle = "rgba(0,0,0,0.65)";
    c.beginPath(); c.roundRect(x0, y0, w, h, 0.2 * fs); c.fill();
    c.textAlign = "left"; c.textBaseline = "middle";
    entries.forEach(([label, color], i) => {
      const yc = y0 + 0.4 * fs + fs / 2 + i * 1.5 * fs, hx = x0 + 0.4 * fs + fs;
      c.fillStyle = color; c.fillRect(hx - ms / 2, yc - ms / 2, ms, ms);
      c.fillStyle = "white"; c.fillText(label, x0 + (0.4 + 2.0 + 0.8) * fs, yc);
    });
  }

  /* ---------- territories (field_movies render_territories / territory_frame) ---------- */

  function gaussKernel(sigma, truncate) {
    const r = Math.floor(truncate * sigma + 0.5), k = new Float64Array(2 * r + 1);
    let s = 0;
    for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-0.5 * (i / sigma) ** 2); s += k[i + r]; }
    return { r, k: k.map((v) => v / s) };
  }

  // scipy.ndimage.gaussian_filter, mode "reflect" (d c b a | a b c d)
  function blur(src, w, h, G, tmp, out) {
    const { r, k } = G;
    const refl = (i, n) => (i < 0 ? -i - 1 : i >= n ? 2 * n - i - 1 : i);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {          // axis 0 (rows)
      let s = 0;
      for (let j = -r; j <= r; j++) s += k[j + r] * src[refl(y + j, h) * w + x];
      tmp[y * w + x] = s;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {          // axis 1 (columns)
      let s = 0;
      for (let j = -r; j <= r; j++) s += k[j + r] * tmp[y * w + refl(x + j, w)];
      out[y * w + x] = s;
    }
  }

  const territories = {
    prep(clip) {
      prepFieldBase(clip);
      const t = clip.meta.terr;
      clip.L = clip.sec("terr.L").slice();
      clip.agree = clip.sec("terr.agree").slice();
      clip.tissue = clip.sec("terr.tissue").slice();
      clip.G = gaussKernel(t.sigma, t.truncate);
      clip.soft = new Map();                            // label sample -> per-cell smoothed indicators (a few kept)
      clip.frameCache = { lam: null, canvas: null };
      clip.pts = { A: clip.meta.points.A, B: clip.meta.points.B };
    },

    soft(clip, li) {
      if (clip.soft.has(li)) return clip.soft.get(li);
      const t = clip.meta.terr, n = t.nx * t.ny, L = clip.L.subarray(li * n, (li + 1) * n);
      const out = new Array(t.K).fill(null), one = new Float32Array(n), tmp = new Float32Array(n);
      for (let kk = 0; kk < t.K; kk++) {
        let any = false;
        for (let p = 0; p < n; p++) { one[p] = L[p] === kk ? 1 : 0; any ||= one[p] > 0; }
        if (!any) continue;
        out[kk] = new Float32Array(n);
        blur(one, t.nx, t.ny, clip.G, tmp, out[kk]);
      }
      if (clip.soft.size >= 3) clip.soft.delete(clip.soft.keys().next().value);
      clip.soft.set(li, out);
      return out;
    },

    // territory_frame: interpolate the smoothed indicators between label samples, upsample (scipy zoom, order 1),
    // argmax, then color, fade by subset agreement and draw cell and type edges
    frame(clip, lam) {
      if (clip.frameCache.lam === lam) return clip.frameCache.canvas;
      const t = clip.meta.terr, nl = t.n_lam, nx = t.nx, ny = t.ny, n = nx * ny;
      const f = lam * (nl - 1), k = Math.min(Math.floor(f), nl - 1), k2 = Math.min(k + 1, nl - 1), a = f - k;
      const S1 = this.soft(clip, k), S2 = this.soft(clip, k2);
      const nxo = Math.round(nx * t.up), nyo = Math.round(ny * t.up);
      const ckey = `${k},${k2}`;
      if (clip.candKey !== ckey) {                      // labels that can win in each coarse cell, for this sample pair
        const cand = new Array((nx - 1) * (ny - 1));
        for (let i = 0; i < cand.length; i++) cand[i] = [];
        for (let kk = 0; kk < t.K; kk++) {
          const A1 = S1[kk], A2 = S2[kk];
          if (!A1 && !A2) continue;
          const mark = new Uint8Array(cand.length);
          for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
            const p = y * nx + x;
            if (!((A1 && A1[p] > 0) || (A2 && A2[p] > 0))) continue;
            for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
              const cy = y + dy, cx = x + dx;
              if (cy < 0 || cx < 0 || cy >= ny - 1 || cx >= nx - 1) continue;
              const ci = cy * (nx - 1) + cx;
              if (!mark[ci]) { mark[ci] = 1; cand[ci].push(kk); }
            }
          }
        }
        clip.cand = cand; clip.candKey = ckey;
      }
      const cand = clip.cand;
      const comb = new Array(t.K).fill(null);           // the label blend's smoothed indicators, for labels that occur
      for (let kk = 0; kk < t.K; kk++) {
        const A1 = a < 1 ? S1[kk] : null, A2 = a > 0 ? S2[kk] : null;
        if (!A1 && !A2) continue;
        const cb = (comb[kk] = new Float32Array(n));
        for (let p = 0; p < n; p++) cb[p] = (A1 ? (1 - a) * A1[p] : 0) + (A2 ? a * A2[p] : 0);
      }
      const pos = new Int16Array(nxo * nyo), agr = new Float32Array(nxo * nyo), tis = new Uint8Array(nxo * nyo);
      const ag1 = clip.agree.subarray(k * n, (k + 1) * n), ag2 = clip.agree.subarray(k2 * n, (k2 + 1) * n);
      for (let oy = 0; oy < nyo; oy++) {
        const yi = (oy * (ny - 1)) / (nyo - 1), i0 = Math.min(Math.floor(yi), ny - 2), fy = yi - i0;
        for (let ox = 0; ox < nxo; ox++) {
          const xi = (ox * (nx - 1)) / (nxo - 1), j0 = Math.min(Math.floor(xi), nx - 2), fx = xi - j0;
          const p00 = i0 * nx + j0, p01 = p00 + 1, p10 = p00 + nx, p11 = p10 + 1;
          const w00 = (1 - fy) * (1 - fx), w01 = (1 - fy) * fx, w10 = fy * (1 - fx), w11 = fy * fx;
          let best = -1, bv = -Infinity;
          for (const kk of cand[i0 * (nx - 1) + j0]) {
            const cb = comb[kk];
            if (!cb) continue;                          // occurs only in the other sample, which has zero weight here
            const v = w00 * cb[p00] + w01 * cb[p01] + w10 * cb[p10] + w11 * cb[p11];
            if (v > bv) { bv = v; best = kk; }
          }
          const o = oy * nxo + ox;
          pos[o] = best < 0 ? 0 : best;
          agr[o] = ((1 - a) * (w00 * ag1[p00] + w01 * ag1[p01] + w10 * ag1[p10] + w11 * ag1[p11]) +
                    a * (w00 * ag2[p00] + w01 * ag2[p01] + w10 * ag2[p10] + w11 * ag2[p11])) / 255;
          if (!clip.tis) tis[o] = (w00 * clip.tissue[p00] + w01 * clip.tissue[p01] + w10 * clip.tissue[p10] + w11 * clip.tissue[p11]) / 255 > 0.5 ? 1 : 0;
        }
      }
      clip.tis ||= tis;                                 // the tissue mask doesn't depend on the label
      const tisM = clip.tis;
      const type = t.type, eCell = new Uint8Array(nxo * nyo), eType0 = new Uint8Array(nxo * nyo);
      for (let y = 0; y < nyo; y++) for (let x = 0; x < nxo; x++) {
        const o = y * nxo + x, pk = pos[o];
        if (y > 0) { const q = pos[o - nxo]; if (q !== pk) eCell[o] = 1; if (type[q] !== type[pk]) eType0[o] = 1; }
        if (x > 0) { const q = pos[o - 1]; if (q !== pk) eCell[o] = 1; if (type[q] !== type[pk]) eType0[o] = 1; }
      }
      const img = new ImageData(nxo, nyo), d = img.data;
      for (let y = 0; y < nyo; y++) for (let x = 0; x < nxo; x++) {
        const o = y * nxo + x;
        const eType = eType0[o] || (y > 0 && eType0[o - nxo]) || (y < nyo - 1 && eType0[o + nxo]) ||
                      (x > 0 && eType0[o - 1]) || (x < nxo - 1 && eType0[o + 1]);
        let r, g, b, al;
        if (!tisM[o]) { r = g = b = al = 0; }
        else if (eType) { r = g = b = 1; al = 0.9; }
        else if (eCell[o]) { r = g = b = 1; al = 0.35; }
        else {
          [r, g, b, al] = t.lut[pos[o]];
          if (t.agree) al *= 0.3 + 0.7 * clamp01(agr[o]);
        }
        d[4 * o] = r * 255; d[4 * o + 1] = g * 255; d[4 * o + 2] = b * 255; d[4 * o + 3] = al * 255;
      }
      const cv = clip.frameCache.canvas || document.createElement("canvas");
      cv.width = nxo; cv.height = nyo;
      cv.getContext("2d").putImageData(img, 0, 0);
      clip.frameCache = { lam, canvas: cv };
      return cv;
    },

    draw(p, c, S, T) {
      const clip = p.clip, m = clip.meta, V = fieldView(S, m), pt = S / (m.style.fig_in * 72);
      const { phase, u } = p.phaseAt(T);
      const lam = { B: 0, toA: ease(u), A: 1, toB: 1 - ease(u), B2: 0 }[phase];
      const lamD = m.morph ? lam : Math.round(lam);
      c.fillStyle = "black"; c.fillRect(0, 0, S, S);
      drawImage(c, clip.images.dapi, V);
      const cv = this.frame(clip, lamD), [ex0, ey0, ex1, ey1] = m.terr.extent;
      c.imageSmoothingEnabled = true;
      c.drawImage(cv, V.X(ex0), V.Y(ey0), (ex1 - ex0) * V.sx, (ey1 - ey0) * V.sx);
      fieldOutlines(c, m, V, pt, 3);
      fieldOutlines(c, m, V, pt, 4);
      const r = (Math.sqrt(m.dot_s) / 2) * pt;
      c.lineWidth = 1.2 * pt;
      for (const [k_, a] of [["B", 1 - lam], ["A", lam]]) {
        if (a <= 0) continue;
        c.fillStyle = rgbaStr(hex2rgb(m.colors[k_]), a); c.strokeStyle = `rgba(255,255,255,${a})`;
        for (const [x, y] of clip.pts[k_]) { c.beginPath(); c.arc(V.X(x), V.Y(y), r, 0, 2 * Math.PI); c.fill(); c.stroke(); }
      }
      const pct = (v) => `${Math.round(100 * v)}%`;
      const cap = m.morph && lam > 0 && lam < 1 ? `Label: ${pct(lam)} ${m.dst_d} + ${pct(1 - lam)} ${m.src_d}`
        : `Label: ${lam >= 0.5 ? m.dst_d : m.src_d} program`;
      fieldText(c, m, S, cap, null);
      legend(c, m.legend, S, m, 0.98, 0.92);
    },
  };

  /* ---------- relabel (field_movies render_relabel) ---------- */

  const relabel = {
    prep(clip) {
      prepFieldBase(clip);
      for (const g of ["small", "real", "cf"]) { clip[g] = decodeGroup(clip, g); clip[g].isA = clip.sec(`${g}.side`).slice(); }
    },

    draw(p, c, S, T) {
      const clip = p.clip, m = clip.meta, V = fieldView(S, m), pt = S / (m.style.fig_in * 72);
      const { phase, u } = p.phaseAt(T);
      const t = { hold0: 0, run: clamp01(u) ** 2, cluster: 1, hold1: 1 }[phase];
      const kc = pick({ cluster: ease(u), hold1: 1 }, phase, 0);
      const col = { A: hex2rgb(m.colors.A), B: hex2rgb(m.colors.B) }, other = { A: "B", B: "A" };
      c.fillStyle = "black"; c.fillRect(0, 0, S, S);
      drawImage(c, clip.images.dapi, V);
      fieldOutlines(c, m, V, pt, 3);
      const sm = clip.small, rS = (Math.sqrt(m.small_s) / 2) * pt;
      for (const k_ of "AB") {
        const xs = [], ys = [];
        for (let i = 0; i < sm.n; i++) {
          if ((sm.isA[i] === 1) !== (k_ === "A")) continue;
          const [x, y] = pathAt(sm, i, t, kc); xs.push(V.X(x)); ys.push(V.Y(y));
        }
        dots(c, xs, ys, rS, rgbaStr(col[k_], 0.55));
      }
      fieldOutlines(c, m, V, pt, 4);
      const R = clip.real, C = clip.cf, F = R.F, kmax = Math.floor(t * (F - 1));
      const side = (i) => (R.isA[i] ? "A" : "B");
      const Pr = [], Pc = [];
      for (let i = 0; i < R.n; i++) { Pr.push(pathAt(R, i, t, kc)); Pc.push(pathAt(C, i, t, kc)); }
      const trail = (g, i, end) => {
        c.beginPath();
        let first = true;
        for (let j = g.kStart[i]; j < g.kStart[i + 1] && g.kF[j] <= kmax; j++) {
          first ? c.moveTo(V.X(g.kX[j]), V.Y(g.kY[j])) : c.lineTo(V.X(g.kX[j]), V.Y(g.kY[j]));
          first = false;
        }
        c.lineTo(V.X(end[0]), V.Y(end[1]));
        c.stroke();
      };
      if (t > 0) {
        c.lineWidth = 2.6 * pt; c.lineJoin = "round";
        for (const k_ of "AB") {
          c.strokeStyle = rgbaStr(col[k_], 0.85); c.setLineDash([]);
          for (let i = 0; i < R.n; i++) if (side(i) === k_) trail(R, i, Pr[i]);
          c.strokeStyle = rgbaStr(col[other[k_]], 0.85); c.setLineDash([4 * 2.6 * pt, 3 * 2.6 * pt]);
          for (let i = 0; i < R.n; i++) if (side(i) === k_) trail(C, i, Pc[i]);
        }
        c.setLineDash([]);
        c.lineWidth = 3.0 * pt;
        const rR = (Math.sqrt(m.ring_s) / 2) * pt;
        for (const k_ of "AB") {
          c.strokeStyle = m.colors[other[k_]];
          for (let i = 0; i < R.n; i++) if (side(i) === k_) { c.beginPath(); c.arc(V.X(Pc[i][0]), V.Y(Pc[i][1]), rR, 0, 2 * Math.PI); c.stroke(); }
        }
      }
      const rB = (Math.sqrt(m.dot_s) / 2) * pt;
      c.lineWidth = 1.4 * pt; c.strokeStyle = "white";
      for (const k_ of "AB") {
        c.fillStyle = m.colors[k_];
        for (let i = 0; i < R.n; i++) if (side(i) === k_) { c.beginPath(); c.arc(V.X(Pr[i][0]), V.Y(Pr[i][1]), rB, 0, 2 * Math.PI); c.fill(); c.stroke(); }
      }
      fieldText(c, m, S, m.captions[phase], t);
    },
  };

  /* ---------- method walkthrough (method_movie) ---------- */

  const method = {
    prep(clip) {
      const m = clip.meta, st = m.style, sec = clip.sec, q = m.ring_q;
      m.nucRing = m.nuc_rings.map((r) => ringPts(r, q));
      m.dropRing = m.drop_rings.map((r) => ringPts(r, q));
      m.cellRing = m.cell_rings.map((r) => ringPts(r, q));
      clip.pcol = m.prog_colors.map(hex2rgb);
      const NXY = m.nuc_xy, Zset = new Set(m.Z), focus = new Set(m.focus);

      // real transcripts
      const R = { n: m.real.n, xy: decodeSorted(clip, "real", m.real), prog: sec("real.prog").slice(), flag: sec("real.flag").slice() };
      R.tgt = new Float32Array(2 * R.n);
      let nz = 0;
      for (let i = 0; i < R.n; i++) if (R.flag[i] & 2) nz++;
      const tg = varints(sec("real.tgt"), nz);
      for (let i = 0, j = 0; i < R.n; i++) if (R.flag[i] & 2) { R.tgt[2 * i] = NXY[tg[j]][0]; R.tgt[2 * i + 1] = NXY[tg[j]][1]; j++; }
      R.buckets = [new Map(), new Map()];               // [other genes, program genes]: (program, category) -> indices
      for (let i = 0; i < R.n; i++) {
        const cat = R.flag[i] & 2 ? 2 : R.flag[i] & 1 ? 1 : 0, b = R.buckets[R.prog[i] === m.other ? 0 : 1], key = R.prog[i] * 3 + cat;
        if (!b.has(key)) b.set(key, []);
        b.get(key).push(i);
      }
      clip.R = R;

      // synthetic sample
      const n = m.syn.n, g = decodeGrouped(sec, "syn", n, m.syn.q, NXY);
      const Sy = { n, x0: g.xy, nuc: g.ci, prog: sec("syn.prog").slice(), flag: sec("syn.flag").slice() };
      Sy.inZ = new Uint8Array(n); Sy.focus = new Uint8Array(n);
      for (let i = 0; i < n; i++) { Sy.inZ[i] = Zset.has(Sy.nuc[i]) ? 1 : 0; Sy.focus[i] = focus.has(Sy.nuc[i]) ? 1 : 0; }
      Sy.buckets = [new Map(), new Map()];
      for (let i = 0; i < n; i++) {
        const b = Sy.buckets[Sy.prog[i] === m.other ? 0 : 1], key = Sy.prog[i] * 4 + Sy.inZ[i] * 2 + Sy.focus[i];
        if (!b.has(key)) b.set(key, []);
        b.get(key).push(i);
      }
      // display randomness, redrawn here: bootstrap cloud, emission order, placement wander and release
      const rand = mulberry32(3);
      Sy.cloud = new Float32Array(2 * n);
      for (let i = 0; i < n; i++) {
        const ang = 2 * Math.PI * rand(), rad = 1.4 * Math.sqrt(rand());
        Sy.cloud[2 * i] = NXY[Sy.nuc[i]][0] + Math.cos(ang) * rad; Sy.cloud[2 * i + 1] = NXY[Sy.nuc[i]][1] + Math.sin(ang) * rad;
      }
      Sy.emit = new Float32Array(n).fill(2);
      Sy.nZ = {};
      for (const k of m.Z) {
        const idx = [];
        for (let i = 0; i < n; i++) if (Sy.nuc[i] === k) idx.push(i);
        for (let j = idx.length - 1; j > 0; j--) { const r = Math.floor(rand() * (j + 1)); [idx[j], idx[r]] = [idx[r], idx[j]]; }
        idx.forEach((i, rank) => { Sy.emit[i] = (rank + 1) / idx.length; });
        Sy.nZ[k] = idx.length;
      }
      const K = st.bridge_k, zi = [];
      for (let i = 0; i < n; i++) if (Sy.inZ[i]) zi.push(i);
      Sy.zRow = new Int32Array(n).fill(-1);
      Sy.bridge = new Float32Array(zi.length * (K + 1) * 2);
      Sy.release = new Float32Array(zi.length);
      zi.forEach((i, r) => {
        Sy.zRow[i] = r;
        let wx = 0, wy = 0;
        const W = [[0, 0]];
        for (let s = 0; s < K; s++) { wx += normal(rand) * st.diffuse_um / Math.sqrt(K); wy += normal(rand) * st.diffuse_um / Math.sqrt(K); W.push([wx, wy]); }
        for (let s = 0; s <= K; s++) {
          const o = (r * (K + 1) + s) * 2;
          Sy.bridge[o] = W[s][0] - (s / K) * wx; Sy.bridge[o + 1] = W[s][1] - (s / K) * wy;
        }
        Sy.release[r] = 0.45 * rand();
      });
      Sy.every = Math.max(1, Math.floor(n / 3000));
      // arrows: zoomed (untrained at t_show, trained over the time grid) and whole patch (trained at t_end)
      const qv = m.q_v, nT = m.t_grid.length;
      Sy.arrow = []; Sy.full = [];
      for (let i = 0; i < n; i++) { if (Sy.flag[i] & 2) Sy.arrow.push(i); if (Sy.flag[i] & 4) Sy.full.push(i); }
      Sy.vu = signed(sec("arr.vu"), 2 * m.n_arrow).map((v) => v * qv);
      const dvt = signed(sec("arr.vt"), nT * 2 * m.n_arrow);
      Sy.vt = new Float32Array(dvt.length);
      for (let j = 0; j < 2 * m.n_arrow; j++) {
        let acc = 0;
        for (let k = 0; k < nT; k++) { acc += dvt[k * 2 * m.n_arrow + j]; Sy.vt[k * 2 * m.n_arrow + j] = acc * qv; }
      }
      Sy.vfull = signed(sec("full.vt"), 2 * m.n_full).map((v) => v * qv);
      clip.Sy = Sy;

      // mosaic tiles
      clip.mos = m.mosaic.map((tile, k) => {
        const d = decodeGrouped(sec, `mos${k}`, tile.n, m.q_mos, tile.nuc), pa = sec(`mos${k}.pa`).slice();
        let na = 0;
        for (const b of pa) if (b & 128) na++;
        return { xy: d.xy, pa, v: signed(sec(`mos${k}.v`), 2 * na).map((v) => v * m.q_mos), nuc: tile.nuc };
      });
      clip.mosCanvas = null;
    },

    camera(m, e) {
      const P = m.patch, Zm = m.zoom, wf = P[2] - P[0], wz = Zm[2] - Zm[0];
      const w = Math.exp((1 - e) * Math.log(wf) + e * Math.log(wz)), k = (wf - w) / (wf - wz);
      const cx = k * (Zm[0] + Zm[2]) / 2 + (1 - k) * (P[0] + P[2]) / 2, cy = k * (Zm[1] + Zm[3]) / 2 + (1 - k) * (P[1] + P[3]) / 2;
      return [cx - w / 2, cy - w / 2, cx + w / 2, cy + w / 2];
    },

    vTrained(clip, j, t) {
      const m = clip.meta, tg = m.t_grid, nA = 2 * m.n_arrow;
      let k = 0;
      while (k < tg.length - 2 && tg[k + 1] <= t) k++;
      const w = clamp01((t - tg[k]) / (tg[k + 1] - tg[k]));
      const v = clip.Sy.vt;
      return [(1 - w) * v[k * nA + 2 * j] + w * v[(k + 1) * nA + 2 * j], (1 - w) * v[k * nA + 2 * j + 1] + w * v[(k + 1) * nA + 2 * j + 1]];
    },

    loss(m, which, t) {
      const ts = m.loss_t, ls = m.loss[which];
      let k = 0;
      while (k < ts.length - 2 && ts[k + 1] <= t) k++;
      const w = clamp01((t - ts[k]) / (ts[k + 1] - ts[k]));
      return (1 - w) * ls[k] + w * ls[k + 1];
    },

    arrow(c, x0, y0, x1, y1, w) {                      // quiver arrow (a subpath): shaft width w, head 3.5w wide, 4w long
      const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy);
      if (L < 1e-6) return;
      const s = Math.min(1, L / (4 * w)), ww = w * s, hl = 4 * ww, hal = 3.5 * ww, hw = 3.5 * ww;
      const ux = dx / L, uy = dy / L, P = (a, b) => [x0 + ux * a - uy * b, y0 + uy * a + ux * b];
      const pts = [P(0, -ww / 2), P(L - hal, -ww / 2), P(L - hl, -hw / 2), P(L, 0), P(L - hl, hw / 2), P(L - hal, ww / 2), P(0, ww / 2)];
      pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.closePath();
    },

    mosaic(clip, S) {
      if (clip.mosCanvas && clip.mosCanvas.width === S) return clip.mosCanvas;
      const m = clip.meta, st = m.style, cv = document.createElement("canvas");
      cv.width = cv.height = S;
      const c = cv.getContext("2d"), pt = S / (st.fig_in * 72);
      c.fillStyle = "black"; c.fillRect(0, 0, S, S);
      const w = 0.98 / 3.06, h = 0.92 / 3.06, side = Math.min(w, h) * S, sc = side / m.ps;
      const rD = (Math.sqrt(st.mos_dot_s) / 2) * pt, arm = (Math.sqrt(st.mos_nuc_s) / 2) * pt;
      clip.mos.forEach((tile, j) => {
        const col = j % 3, row = Math.floor(j / 3);
        const cx = (0.01 + col * 1.03 * w + w / 2) * S, cy = (1 - (0.93 - row * 1.03 * h - h / 2)) * S;
        const X = (x) => cx + x * sc, Y = (y) => cy + y * sc;
        c.save(); c.beginPath(); c.rect(cx - side / 2, cy - side / 2, side, side); c.clip();
        const byProg = new Map();
        for (let i = 0; i < tile.pa.length; i++) {
          const pg = tile.pa[i] & 127;
          if (!byProg.has(pg)) byProg.set(pg, [[], []]);
          byProg.get(pg)[0].push(X(tile.xy[2 * i])); byProg.get(pg)[1].push(Y(tile.xy[2 * i + 1]));
        }
        for (const [pg, [xs, ys]] of byProg) dots(c, xs, ys, rD, rgbaStr(clip.pcol[pg], 0.8));
        c.strokeStyle = "rgba(255,255,255,0.5)"; c.lineWidth = 0.5 * pt;
        c.beginPath();
        for (let i = 0, a = 0; i < tile.pa.length; i++) {
          if (!(tile.pa[i] & 128)) continue;
          const x = tile.xy[2 * i], y = tile.xy[2 * i + 1];
          c.moveTo(X(x), Y(y)); c.lineTo(X(x + tile.v[2 * a]), Y(y + tile.v[2 * a + 1])); a++;
        }
        c.stroke();
        c.strokeStyle = "white"; c.lineWidth = 0.6 * pt;
        c.beginPath();
        for (const [x, y] of tile.nuc) { c.moveTo(X(x) - arm, Y(y)); c.lineTo(X(x) + arm, Y(y)); c.moveTo(X(x), Y(y) - arm); c.lineTo(X(x), Y(y) + arm); }
        c.stroke();
        c.restore();
      });
      clip.mosCanvas = cv;
      return cv;
    },

    draw(p, c, S, T) {
      const clip = p.clip, m = clip.meta, st = m.style, R = clip.R, Sy = clip.Sy, NXY = m.nuc_xy;
      const { phase: ph, u } = p.phaseAt(T);
      const e = ease(u), order = m.phases.map(([nm]) => nm), i = order.indexOf(ph), at = (nm) => order.indexOf(nm);
      const after = (nm) => i > at(nm);
      const view = ph === "zoom_in" ? this.camera(m, e) : ph === "zoom_out" ? this.camera(m, 1 - e)
        : ["real", "fade", "mosaic"].includes(ph) ? m.patch : m.zoom;
      const V = viewport(S, view), pt = S / (st.fig_in * 72), vw = view[2] - view[0];
      const dotR = (scale) => (Math.max(st.dot_min_px, (st.dot_um * scale * st.sq) / vw) * S) / st.sq / 2;

      c.fillStyle = "black"; c.fillRect(0, 0, S, S);
      drawImage(c, clip.images.dapi, V);
      // z1: the dropped nucleus erased from the image, then cell boundaries
      const ghostA = ph === "dropout" ? e : after("dropout") && ph !== "mosaic" ? 1 : 0;
      if (ghostA > 0) { c.fillStyle = `rgba(0,0,0,${0.85 * ghostA})`; m.dropRing.forEach((r) => { polyPath(c, r, V); c.fill(); }); }
      let cellA = pick({ real: 0.5, fade: 0.5 * (1 - e) }, ph, 0);
      if (ph === "place") cellA = 0.5 * e; else if (after("place")) cellA = 0.5;
      if (cellA > 0) { c.lineWidth = 0.8 * pt; c.strokeStyle = `rgba(206,212,218,${cellA})`; m.cellRing.forEach((r) => { polyPath(c, r, V); c.stroke(); }); }
      // z2: nuclei
      c.lineWidth = 1.0 * pt; c.strokeStyle = "rgba(255,255,255,0.55)";
      m.nucRing.forEach((r) => { polyPath(c, r, V); c.stroke(); });
      c.strokeStyle = `rgba(255,255,255,${0.55 * (1 - ghostA)})`;
      m.dropRing.forEach((r) => { polyPath(c, r, V); c.stroke(); });
      // z3: real transcripts
      if (["real", "fade", "zoom_in", "aggregate"].includes(ph)) {
        const mv = ease(clamp01(u / 0.6)), zA = 1 - ease(clamp01((u - 0.45) / 0.35));
        const catA = [0.85, 0.85, 0.85];
        if (ph === "fade") catA[0] *= 1 - e;
        if (ph === "zoom_in" || ph === "aggregate") catA[0] = 0;
        if (ph === "aggregate") { catA[1] *= 1 - e; catA[2] *= zA; }
        R.buckets.forEach((b, cls) => {
          const r = dotR(cls === 0 ? st.other_scale : 1);
          for (const [key, idx] of b) {
            const pg = Math.floor(key / 3), cat = key % 3, a = catA[cat] * (cls === 0 ? st.other_alpha : 1);
            if (a <= 0.01) continue;
            const xs = [], ys = [];
            for (const j of idx) {
              let x = R.xy[2 * j], y = R.xy[2 * j + 1];
              if (ph === "aggregate" && cat === 2) { x = (1 - mv) * x + mv * R.tgt[2 * j]; y = (1 - mv) * y + mv * R.tgt[2 * j + 1]; }
              xs.push(V.X(x)); ys.push(V.Y(y));
            }
            dots(c, xs, ys, r, rgbaStr(clip.pcol[pg], a));
          }
        });
      }
      // synthetic transcripts (z4 other genes, z5 program genes), positions for this phase
      let tNow = null, mix = null;
      const xyS = new Float32Array(2 * Sy.n);
      const synth = i >= at("bootstrap") && ph !== "mosaic";
      if (synth) {
        tNow = 0;
        const lerp = (t) => { for (let j = 0; j < Sy.n; j++) { const nx = NXY[Sy.nuc[j]]; xyS[2 * j] = (1 - t) * Sy.x0[2 * j] + t * nx[0]; xyS[2 * j + 1] = (1 - t) * Sy.x0[2 * j + 1] + t * nx[1]; } };
        if (ph === "bootstrap") xyS.set(Sy.cloud);
        else if (ph === "place") {
          const K = st.bridge_k;
          xyS.set(Sy.cloud);
          for (let j = 0; j < Sy.n; j++) {
            const r = Sy.zRow[j];
            if (r < 0) continue;
            const rl = Sy.release[r], lu = clamp01((u - rl) / (1 - rl)), w = lu * lu * (3 - 2 * lu);
            const s = Math.min(Math.max(Math.floor(lu * K), 0), K), o = (r * (K + 1) + s) * 2;
            xyS[2 * j] = (1 - w) * Sy.cloud[2 * j] + w * Sy.x0[2 * j] + Sy.bridge[o];
            xyS[2 * j + 1] = (1 - w) * Sy.cloud[2 * j + 1] + w * Sy.x0[2 * j + 1] + Sy.bridge[o + 1];
          }
        } else if (ph === "dropout" || ph === "targets") xyS.set(Sy.x0);
        else {
          tNow = pick({ slide: m.t_show * e, untrained: m.t_show,
                        trained: m.t_show + (m.t_end - m.t_show) * ease(clamp01((u - 0.45) / 0.55)) }, ph, m.t_end);
          lerp(tNow);
        }
        const fd = pick({ dropout: e, zoom_out: 1 - e }, ph, at("dropout") < i && i < at("zoom_out") ? 1 : 0);
        Sy.buckets.forEach((b, cls) => {
          const r = dotR(cls === 0 ? st.other_scale : 1);
          for (const [key, idx] of b) {
            const pg = Math.floor(key / 4), inZ = (key >> 1) & 1, foc = key & 1;
            if (!inZ && ph !== "zoom_out") continue;
            let a = !inZ ? e : 1;
            if (!foc) a *= 1 - (1 - st.dim_alpha) * fd;
            if (cls === 0) a *= st.other_alpha;
            if (a <= 0.01) continue;
            const xs = [], ys = [];
            for (const j of idx) {
              if (ph === "bootstrap" && Sy.emit[j] > u) continue;
              xs.push(V.X(xyS[2 * j])); ys.push(V.Y(xyS[2 * j + 1]));
            }
            dots(c, xs, ys, r, rgbaStr(clip.pcol[pg], a));
          }
        });
      }
      // z7: pies
      const pieA = pick({ aggregate: ease(clamp01((u - 0.45) / 0.4)), bootstrap: 1, place: 1 - e }, ph, 0);
      if (pieA > 0) {
        c.lineWidth = 0.6 * pt; c.strokeStyle = `rgba(0,0,0,${0.6 * pieA})`;
        for (const k of m.Z) {
          const pie = m.pies[k] || [], tot = pie.reduce((s, [, n]) => s + n, 0);
          if (!tot) continue;
          let a0 = Math.PI / 2;
          for (const [color, cnt] of pie) {
            const sw = (2 * Math.PI * cnt) / tot;
            c.fillStyle = rgbaStr(hex2rgb(color), pieA);
            c.beginPath(); c.moveTo(V.X(NXY[k][0]), V.Y(NXY[k][1]));
            c.arc(V.X(NXY[k][0]), V.Y(NXY[k][1]), st.pie_r_um * V.sx, a0, a0 + sw);
            c.closePath(); c.fill(); c.stroke();
            a0 += sw;
          }
        }
      }
      if (synth) {
        // z8: target lines
        if (i >= at("targets")) {
          const la = ph === "targets" ? e : 1;
          c.lineWidth = (ph === "zoom_out" ? 0.8 : 1.6) * pt;
          const byProg = new Map();
          for (let j = 0; j < Sy.n; j++) {
            if (ph === "zoom_out" ? j % Sy.every : !(Sy.flag[j] & 1)) continue;
            if (!byProg.has(Sy.prog[j])) byProg.set(Sy.prog[j], []);
            byProg.get(Sy.prog[j]).push(j);
          }
          for (const [pg, idx] of byProg) {
            c.strokeStyle = rgbaStr(clip.pcol[pg].map((v) => Math.min(255, v * 0.6 + 102)), 0.75 * la);
            c.beginPath();
            for (const j of idx) { const nx = NXY[Sy.nuc[j]]; c.moveTo(V.X(xyS[2 * j]), V.Y(xyS[2 * j + 1])); c.lineTo(V.X(nx[0]), V.Y(nx[1])); }
            c.stroke();
          }
        }
        // z9: model arrows, red from the tip to the true nucleus, white quiver
        if (ph === "untrained" || ph === "trained" || ph === "zoom_out") {
          let arrA;
          if (ph === "untrained") { mix = 0; arrA = e; } else if (ph === "trained") { mix = ease(clamp01(u / 0.35)); arrA = 1; } else { mix = 1; arrA = 1; }
          const list = ph === "zoom_out" ? Sy.full : Sy.arrow, tips = [];
          list.forEach((j, a) => {
            let vx, vy;
            if (ph === "zoom_out") { vx = Sy.vfull[2 * a]; vy = Sy.vfull[2 * a + 1]; }
            else {
              const vt = this.vTrained(clip, a, tNow);
              vx = (1 - mix) * Sy.vu[2 * a] + mix * vt[0]; vy = (1 - mix) * Sy.vu[2 * a + 1] + mix * vt[1];
            }
            tips.push([xyS[2 * j] + (1 - tNow) * vx, xyS[2 * j + 1] + (1 - tNow) * vy]);
          });
          c.lineWidth = 2.2 * pt; c.strokeStyle = `rgba(255,77,77,${0.9 * arrA})`;
          c.beginPath();
          list.forEach((j, a) => { const nx = NXY[Sy.nuc[j]]; c.moveTo(V.X(tips[a][0]), V.Y(tips[a][1])); c.lineTo(V.X(nx[0]), V.Y(nx[1])); });
          c.stroke();
          c.fillStyle = `rgba(255,255,255,${0.9 * arrA})`;
          c.beginPath();
          list.forEach((j, a) => this.arrow(c, V.X(xyS[2 * j]), V.Y(xyS[2 * j + 1]), V.X(tips[a][0]), V.Y(tips[a][1]), 0.0022 * S));
          c.fill("nonzero");
        }
      }
      if (ph === "bootstrap") {                         // counters above the pies
        for (const k of m.Z) {
          const nAll = Sy.nZ[k];
          if (!nAll) continue;
          textBox(c, `${Math.floor(u * nAll + 1e-9)}`, V.X(NXY[k][0]), V.Y(NXY[k][1] - st.pie_r_um - 0.6), "center", "bottom",
                  (17 * 100 / 72) * S / st.sq, { bold: true, pad: 0.2, boxAlpha: 0.6 });
        }
      }
      // z10: the dropped nucleus as a dashed ghost
      if (ghostA > 0) {
        c.lineWidth = 3.2 * pt; c.setLineDash([5 * 3.2 * pt, 3 * 3.2 * pt]); c.strokeStyle = `rgba(255,107,107,${ghostA})`;
        m.dropRing.forEach((r) => { polyPath(c, r, V); c.stroke(); });
        c.setLineDash([]);
      }

      const fs = (k) => m.txt[k] * S, box = { boxAlpha: st.box_alpha };
      if (ph === "mosaic") {
        c.globalAlpha = ease(clamp01(u / 0.4));
        c.drawImage(this.mosaic(clip, S), 0, 0);
        c.globalAlpha = 1;
      } else {
        textBox(c, m.keys[ph] || "", 0.02 * S, 0.075 * S, "left", "top", fs("key"), { ...box, color: st.key_color, spacing: 1.4 });
      }
      textBox(c, m.titles[ph][0], 0.02 * S, 0.02 * S, "left", "top", fs("title"), { ...box, bold: true });
      textBox(c, m.titles[ph][1], 0.02 * S, 0.98 * S, "left", "bottom", fs("cap"), { ...box, spacing: 1.25 });
      if (tNow !== null && ["slide", "untrained", "trained", "zoom_out"].includes(ph)) {
        const lines = [`t = ${tNow.toFixed(2)}`];
        if (mix !== null) {
          const which = mix >= 0.5 ? "trained" : "untrained";
          lines.push(`${which} loss ${this.loss(m, which, tNow).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} µm²`);
        }
        lines.forEach((l, k) => textBox(c, l, 0.98 * S, (0.02 + 0.045 * k) * S, "right", "top", fs("time"), { ...box, family: MONO }));
      }
    },
  };

  const KINDS = { flow, territories, relabel, method };

  class Player {
    constructor(canvas, clip) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.clip = clip;
      this.resize();
    }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.min(2160, Math.max(64, Math.round((this.canvas.clientWidth || 540) * dpr)));
      if (this.canvas.width !== w) { this.canvas.width = w; this.canvas.height = w; }
    }

    phaseAt(T) {
      const { timeline, meta } = this.clip;
      const fr = Math.max(0, T * meta.fps);
      let ph = timeline[timeline.length - 1];
      for (const p of timeline) { if (fr < p.f0 + p.n) { ph = p; break; } }
      return { phase: ph.name, u: Math.min(Math.max(fr - ph.f0, 0), ph.n - 1) / Math.max(ph.n - 1, 1) };
    }

    draw(T) {
      const c = this.ctx;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalAlpha = 1;
      KINDS[this.clip.meta.kind].draw(this, c, this.canvas.width, T);
    }
  }

  window.EbbClip = { load, Player, kinds: KINDS };
})();

(() => {
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const live = document.getElementById("live-region");

  /* ---------- Missing-media placeholders ----------
     While you build, any image or clip whose file isn't in media/ yet
     is replaced by a box naming the expected path and spec. */
  function showPlaceholder(el, path) {
    const frame = el.closest(".media-frame");
    if (!frame || frame.dataset.missing) return;
    frame.dataset.missing = "true";
    const ph = document.createElement("div");
    ph.className = "media-placeholder";
    const p1 = document.createElement("p");
    p1.className = "ph-path";
    p1.textContent = path;
    ph.appendChild(p1);
    if (frame.dataset.spec) {
      const p2 = document.createElement("p");
      p2.className = "ph-spec";
      p2.textContent = frame.dataset.spec;
      ph.appendChild(p2);
    }
    el.hidden = true;
    frame.querySelectorAll(".video-start").forEach((b) => b.remove());
    const controls = frame.nextElementSibling;
    if (controls && controls.classList.contains("video-controls")) controls.remove();
    frame.appendChild(ph);
  }

  document.querySelectorAll(".media-frame img").forEach((img) => {
    const path = img.getAttribute("src");
    if (img.complete && img.naturalWidth === 0) showPlaceholder(img, path);
    else img.addEventListener("error", () => showPlaceholder(img, path));
  });

  /* ---------- Clips: drawn from data by clip-player.js, loaded lazily, played while on screen ---------- */
  const PAUSE_ICON = '<svg viewBox="0 0 14 14" aria-hidden="true"><rect x="2" y="1" width="3.5" height="12" rx="1"/><rect x="8.5" y="1" width="3.5" height="12" rx="1"/></svg>';
  const EXPAND_ICON = '<svg class="icon-stroke" viewBox="0 0 14 14" aria-hidden="true"><path d="M1.5 5V1.5H5M9 1.5h3.5V5M12.5 9v3.5H9M5 12.5H1.5V9"/></svg>';
  const PLAY_ICON  = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5v11a.7.7 0 0 0 1.05.6l9-5.5a.7.7 0 0 0 0-1.2l-9-5.5A.7.7 0 0 0 3 1.5z"/></svg>';

  function setToggle(btn, playing) {
    btn.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    btn.setAttribute("aria-label", playing ? "Pause animation" : "Play animation");
  }

  // The single-file build inlines each clip as a base64 data URI
  function clipBytes(src) {
    const bin = atob(src.slice(src.indexOf(",") + 1)), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  const clips = Array.from(document.querySelectorAll(".media-frame canvas[data-clip]")).map((canvas) => ({
    canvas, frame: canvas.closest(".media-frame"), src: canvas.dataset.clip, click: canvas.dataset.play === "click",
    player: null, loading: null, t: 0, playing: false, started: false, userPaused: false, visible: false, dirty: false,
  }));

  function ensureLoaded(c) {
    if (!c.loading) {
      const inline = c.src.startsWith("data:");
      c.loading = window.EbbClip.load(inline ? clipBytes(c.src) : c.src)
        .then((clip) => {
          c.player = new window.EbbClip.Player(c.canvas, clip);
          if (c.seek) c.seek.max = clip.duration;
          c.dirty = true;
          kick();
        })
        .catch((err) => {
          console.error(err);
          showPlaceholder(c.canvas, inline ? "embedded clip (could not be decoded)" : c.src);
        });
    }
    return c.loading;
  }

  // One animation loop for every clip: advance the playing ones, redraw whatever changed
  let raf = null, last = null;
  function tick(now) {
    raf = null;
    const dt = last === null ? 0 : Math.min((now - last) / 1000, 0.1);
    last = now;
    for (const c of clips) {
      if (!c.player) continue;
      if (c.playing) {
        const d = c.player.clip.duration;
        c.t += dt;
        if (c.t >= d) {
          if (c.click) { c.t = d - 1e-3; setPlaying(c, false); }   // the walkthrough stops at its end
          else c.t %= d;                                            // the short clips loop
        }
        c.dirty = true;
      }
      if (c.dirty) {
        c.player.resize();
        c.player.draw(c.t);
        c.dirty = false;
        if (c.seek) c.seek.value = c.t;
      }
    }
    if (clips.some((c) => c.playing && c.player)) raf = requestAnimationFrame(tick);
    else last = null;
  }
  function kick() { if (raf === null) raf = requestAnimationFrame(tick); }

  function setPlaying(c, on) {
    c.playing = on;
    if (c.toggle) setToggle(c.toggle, on);
    if (on) { ensureLoaded(c); kick(); }
  }

  function start(c) {
    if (c.startBtn) { c.startBtn.remove(); c.startBtn = null; }
    c.started = true;
    if (c.player && c.t >= c.player.clip.duration - 0.01) c.t = 0;
    c.userPaused = false;
    setPlaying(c, true);
  }

  function toggle(c) {
    if (c.playing) { c.userPaused = true; setPlaying(c, false); }
    else start(c);
  }

  clips.forEach((c) => {
    // Long walkthroughs (data-play="click") wait for a press, then get a scrubber
    if (c.click) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "video-start";
      btn.setAttribute("aria-label", "Play animation");
      btn.innerHTML = PLAY_ICON;
      btn.addEventListener("click", () => start(c));
      c.frame.appendChild(btn);
      c.startBtn = btn;
    }
    // Controls sit under the clip, since the clips draw labels in every corner
    const controls = document.createElement("div");
    controls.className = "video-controls";
    c.frame.after(controls);
    if (c.click) {
      const seek = document.createElement("input");
      seek.type = "range";
      seek.className = "clip-seek";
      seek.min = "0"; seek.max = "1"; seek.step = "any"; seek.value = "0";
      seek.setAttribute("aria-label", "Animation position");
      seek.addEventListener("input", () => {
        if (c.startBtn) { c.startBtn.remove(); c.startBtn = null; c.started = true; }
        c.t = +seek.value; c.dirty = true; ensureLoaded(c); kick();
      });
      controls.appendChild(seek);
      c.seek = seek;
    }
    // Full screen, so the labels drawn into a clip can be read
    if (c.frame.requestFullscreen || c.frame.webkitRequestFullscreen) {
      const ex = document.createElement("button");
      ex.type = "button";
      ex.className = "video-toggle";
      ex.setAttribute("aria-label", "View animation full screen");
      ex.innerHTML = EXPAND_ICON;
      ex.addEventListener("click", () => {
        ensureLoaded(c);
        (c.frame.requestFullscreen || c.frame.webkitRequestFullscreen).call(c.frame);
        if (!c.playing && !c.userPaused) start(c);
      });
      controls.appendChild(ex);
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "video-toggle";
    btn.addEventListener("click", () => toggle(c));
    controls.appendChild(btn);
    c.toggle = btn;
    setToggle(btn, false);
    c.canvas.addEventListener("click", () => toggle(c));
  });

  // Start fetching and decoding a little before a clip scrolls into view; its first frame is the poster
  const loader = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (e.isIntersecting) { ensureLoaded(byCanvas.get(e.target)); loader.unobserve(e.target); }
    });
  }, { rootMargin: "300px 0px" });

  // Play when mostly visible, pause when scrolled away or its tab is hidden (saves CPU and battery)
  const watcher = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      const c = byCanvas.get(e.target);
      c.visible = e.isIntersecting;
      const wants = c.click ? c.started : !reduceMotion;
      if (c.visible && wants && !c.userPaused && !c.playing) setPlaying(c, true);
      else if (!c.visible && c.playing && !document.fullscreenElement) setPlaying(c, false);
    });
  }, { threshold: 0.35 });

  // Redraw at the new size when the layout or full screen changes
  const sizer = new ResizeObserver((entries) => {
    entries.forEach((e) => { const c = byCanvas.get(e.target); if (c.player) { c.dirty = true; kick(); } });
  });

  const byCanvas = new Map(clips.map((c) => [c.canvas, c]));
  clips.forEach((c) => { loader.observe(c.canvas); watcher.observe(c.canvas); sizer.observe(c.canvas); });

  /* ---------- Platform tabs ---------- */
  document.querySelectorAll('[role="tablist"]').forEach((list) => {
    const tabs = Array.from(list.querySelectorAll('[role="tab"]'));

    function select(tab, focus) {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
      });
      if (focus) tab.focus();
    }

    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => select(tab, false));
      tab.addEventListener("keydown", (e) => {
        let next = null;
        if (e.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
        if (e.key === "ArrowLeft") next = tabs[(i - 1 + tabs.length) % tabs.length];
        if (e.key === "Home") next = tabs[0];
        if (e.key === "End") next = tabs[tabs.length - 1];
        if (next) { e.preventDefault(); select(next, true); }
      });
    });
  });

  /* ---------- Copy buttons ----------
     Every .code-block gets one, except directory trees (.tree); a button may name
     its target with data-copy, otherwise it copies the block's own <pre>. */
  document.querySelectorAll(".code-block:not(.tree)").forEach((block) => {
    if (block.querySelector(".copy-btn")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "copy-btn";
    btn.textContent = "Copy";
    block.prepend(btn);
  });

  document.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = btn.dataset.copy ? document.querySelector(btn.dataset.copy) : btn.parentElement.querySelector("pre");
      if (!target) return;
      const text = target.innerText.trim();
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      btn.textContent = "Copied";
      if (live) live.textContent = "Copied to clipboard";
      setTimeout(() => { btn.textContent = "Copy"; }, 1600);
    });
  });

  /* ---------- Lightbox for figures ---------- */
  const dialog = document.querySelector(".lightbox");
  if (dialog && typeof dialog.showModal === "function") {
    const big = dialog.querySelector("img");
    const close = dialog.querySelector(".lightbox-close");

    function open(img) {
      if (img.closest(".media-frame")?.dataset.missing) return;
      big.src = img.dataset.full || img.currentSrc || img.src;
      big.alt = img.alt;
      dialog.showModal();
    }

    document.querySelectorAll("img.zoomable").forEach((img) => {
      img.tabIndex = 0;
      img.setAttribute("role", "button");
      img.setAttribute("aria-label", `Enlarge: ${img.alt}`);
      img.addEventListener("click", () => open(img));
      img.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(img); }
      });
    });

    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  }
})();

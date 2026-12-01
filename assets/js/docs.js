/* Documentation page: heading links, the contents list that follows your place,
   and a contents panel that folds away on narrow screens. */
(() => {
  const toc = document.querySelector(".docs-toc");
  const content = document.querySelector(".docs-content");
  if (!toc || !content) return;

  /* ---------- A "#" link on every heading, as on Read the Docs ---------- */
  content.querySelectorAll("h2[id], h3[id], section[id] > h2").forEach((h) => {
    const id = h.id || h.parentElement.id;
    if (!id || h.querySelector(".anchor")) return;
    const a = document.createElement("a");
    a.className = "anchor";
    a.href = `#${id}`;
    a.textContent = "#";
    a.setAttribute("aria-label", `Link to this section: ${h.textContent.trim()}`);
    h.appendChild(a);
  });

  /* ---------- Contents panel: open beside the page, folded above it on phones ---------- */
  const wide = window.matchMedia("(min-width: 901px)");
  const fit = () => { toc.open = wide.matches; };
  fit();
  wide.addEventListener("change", fit);
  toc.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => { if (!wide.matches) toc.open = false; }));

  /* ---------- Mark the section being read ---------- */
  const links = Array.from(toc.querySelectorAll('a[href^="#"]'));
  const targets = links
    .map((a) => ({ a, el: document.getElementById(a.getAttribute("href").slice(1)) }))
    .filter((t) => t.el);

  let current = null, queued = false;
  function update() {
    queued = false;
    const line = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + 24 || 96;
    let active = targets[0];
    for (const t of targets) {
      if (t.el.getBoundingClientRect().top <= line) active = t;
      else break;
    }
    // At the very bottom, the last section is the one being read
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) active = targets[targets.length - 1];
    if (active === current) return;
    if (current) current.a.removeAttribute("aria-current");
    active.a.setAttribute("aria-current", "true");
    current = active;
    // Keep the marked entry in view when the list scrolls on its own
    if (wide.matches && toc.scrollHeight > toc.clientHeight) {
      const r = active.a.getBoundingClientRect(), box = toc.getBoundingClientRect();
      if (r.top < box.top + 40 || r.bottom > box.bottom - 40) toc.scrollTop += r.top - box.top - box.height / 2;
    }
  }
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  window.addEventListener("scroll", queue, { passive: true });
  window.addEventListener("resize", queue);
  update();
})();

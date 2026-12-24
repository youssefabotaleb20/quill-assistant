"use strict";

/* The start screen: the logo, the portfolio notice and the two worked examples. */
(() => {
  const $ = (id) => document.getElementById(id);
  const wait = (ms, signal) => new Promise((done) => {
    const timer = setTimeout(done, Ink.reduced() ? 0 : ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); done(); });
  });

  // ---- logo: a Q written in two strokes

  async function drawLogo() {
    const bowl = Array.from({ length: 60 }, (_, i) => {
      const a = -2.2 - (i / 59) * 6.5;
      return [19 + Math.cos(a) * 12.5, 18.5 + Math.sin(a) * 13];
    });
    await Ink.stroke($("logo"), bowl, { width: 6, duration: 700, step: 1.5 });
    await Ink.stroke($("logo"), Ink.curve([19, 24], [25, 26], [28, 35], [38, 34]), { width: 6, duration: 250, step: 1.5 });
  }

  // ---- portfolio notice, once per browser session

  const SEEN = "quill.noticeSeen";

  function showNotice() {
    try { if (sessionStorage.getItem(SEEN)) return Promise.resolve(); } catch { /* storage is blocked: show it */ }
    const dialog = $("notice");
    return new Promise((resolve) => {
      dialog.addEventListener("close", resolve, { once: true });
      $("notice-close").addEventListener("click", () => dialog.close());
      dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
      setTimeout(() => {
        dialog.showModal();
        // Saved now, not on close: that event fires late enough for a quick reload to miss it.
        try { sessionStorage.setItem(SEEN, "1"); } catch { /* storage is blocked */ }
        const title = $("notice-title");
        const range = document.createRange();
        range.selectNodeContents(title);
        const lines = [...range.getClientRects()];
        const last = lines[lines.length - 1];
        const box = dialog.getBoundingClientRect();
        const r = { x: last.left - box.left, y: last.top - box.top, w: last.width, h: last.height * 0.8 };
        Ink.stroke($("notice-ink"), Ink.underline(r), { width: 6, duration: 700 });
      }, 500);
    });
  }

  // ---- question pickers

  function picker(node, items, onPick) {
    const buttons = items.map((item, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = item.question;
      b.addEventListener("click", () => choose(i));
      return b;
    });
    node.replaceChildren(...buttons);
    function choose(i) {
      buttons.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
      onPick(items[i]);
    }
    return choose;
  }

  // ---- the report: the pen marks the source, then runs a line to the answer

  let deskRun = new AbortController();
  let deskItem = null;

  // Lines of a marked passage, relative to the desk.
  function linesOf(mark) {
    const desk = $("desk").getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(`[data-mark="${mark}"]`));
    return [...range.getClientRects()].map((r) => ({ x: r.left - desk.left, y: r.top - desk.top, w: r.width, h: r.height }));
  }

  async function markSource(item, signal, speed = 1) {
    const svg = $("desk-ink");
    svg.replaceChildren();
    const lines = linesOf(item.mark);
    if (!lines.length) return; // the visitor has opened a file, so the example is hidden
    const pen = { signal, width: 5 };
    let from;
    if (lines.length === 1) {
      const r = lines[0];
      await Ink.stroke(svg, Ink.loop(r), { ...pen, duration: 650 * speed });
      from = [r.x - 4, r.y + r.h + 7];
    } else {
      for (const r of lines) {
        if (signal.aborted) return;
        await Ink.stroke(svg, Ink.underline(r), { ...pen, width: 4, duration: r.w * 1.6 * speed });
      }
      const last = lines[lines.length - 1];
      from = [last.x - 2, last.y + last.h + 2];
    }
    if (signal.aborted) return;
    const desk = $("desk").getBoundingClientRect();
    const slip = $("slip").getBoundingClientRect();
    const top = slip.top - desk.top + 3;
    const drop = Math.max(24, (top - from[1]) * 0.6);
    // From a circle the line sweeps down to the slip; from an underline it runs down the page margin, clear of the text.
    const margin = from[0] - 15;
    const line = lines.length === 1
      ? Ink.curve(from, [from[0] - 24, from[1] + drop], [Math.max(60, from[0] - 150), top - drop], [Math.max(60, from[0] - 150), top])
      : Ink.curve(from, [margin - 4, from[1] + 2], [margin, from[1] + 20], [margin, top]);
    await Ink.stroke(svg, line, { ...pen, width: 3.5, duration: 420 * speed });
  }

  async function playReport(item) {
    deskRun.abort();
    deskRun = new AbortController();
    const { signal } = deskRun;
    deskItem = null;
    $("desk-ink").replaceChildren();
    const words = item.answer.split(" ").map((w) => {
      const s = document.createElement("span");
      s.textContent = `${w} `;
      return s;
    });
    $("slip-q").textContent = item.question;
    $("slip-a").replaceChildren(...words);
    $("slip-page").textContent = `Page ${item.page}`;
    $("slip").classList.add("writing");
    const turning = $("pages").dataset.page !== String(item.page);
    $("pages").dataset.page = item.page;
    document.querySelectorAll(".page").forEach((p) => p.setAttribute("aria-hidden", String(p.dataset.page !== String(item.page))));
    await wait(turning ? 650 : 200, signal);
    if (signal.aborted) return;
    await markSource(item, signal);
    for (const s of words) {
      if (signal.aborted) return;
      s.className = "on";
      await wait(38, signal);
    }
    if (signal.aborted) return;
    $("slip").classList.remove("writing");
    deskItem = item;
  }

  // ---- the sales data: each bar is shaded by the pen

  let barsRun = new AbortController();
  let barsItem = null;
  const money = (v) => `$${Math.round(v).toLocaleString("en-US")}`;

  function playSales(item, animate = true) {
    barsRun.abort();
    barsRun = new AbortController();
    const { signal } = barsRun;
    barsItem = item;
    $("query").textContent = queryText(item.query);
    $("finding").textContent = item.finding;

    const box = $("bars");
    const width = box.clientWidth;
    const height = box.clientHeight;
    const n = item.values.length;
    const slot = width / n;
    const bar = Math.min(58, slot * 0.64);
    const top = 28;
    const base = height - 28;
    const max = Math.max(...item.values);
    const crowded = n > 6;

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", item.labels.map((l, i) => `${l} ${money(item.values[i])}`).join(", "));
    const text = (x, y, value, cls) => {
      const t = document.createElementNS("http://www.w3.org/2000/svg", "text");
      Object.entries({ x, y, class: cls, "text-anchor": "middle" }).forEach(([k, v]) => t.setAttribute(k, v));
      t.textContent = value;
      return t;
    };
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("d", `M0 ${base + 4}H${width}`);
    line.setAttribute("class", "baseline");
    svg.append(line);
    box.replaceChildren(svg);

    item.values.forEach((v, i) => {
      const cx = slot * (i + 0.5);
      const h = ((base - top) * v) / max;
      const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
      group.setAttribute("class", "bar");
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      Object.entries({ x: slot * i, y: 0, width: slot, height, fill: "transparent" }).forEach(([k, a]) => hit.setAttribute(k, a));
      const value = text(Math.min(width - 24, Math.max(24, cx)), base - h - 10, money(v), "value");
      // With a bar per month there's only room to label the peak; the rest show on hover.
      if (crowded && v !== max) value.classList.add("quiet");
      group.append(hit, text(cx, height - 6, crowded && slot < 34 ? item.labels[i][0] : item.labels[i], "label"), value);
      svg.append(group);
      const shade = Ink.shade({ x: cx - bar / 2, y: base - h, w: bar, h }, 9);
      const start = animate ? wait(i * (crowded ? 45 : 110), signal) : Promise.resolve();
      start.then(() => { if (!signal.aborted) Ink.stroke(group, shade, { width: 4.5, angle: -1.25, step: 6, duration: animate ? 350 + h * 2.4 : 0, signal }); });
    });
  }

  // JSON, but one item per line so it reads at a glance.
  function queryText(query) {
    return Object.entries(query)
      .map(([key, list]) => `${key}:\n${list.map((o) => `  ${Object.values(o).join(", ")}`).join("\n")}`)
      .join("\n");
  }

  // ---- start

  async function init() {
    drawLogo();
    const noticeDone = showNotice();
    const res = await fetch("examples.json");
    if (!res.ok) return;
    const examples = await res.json();
    const report = picker($("report-picker"), examples.report, playReport);
    const sales = picker($("sales-picker"), examples.sales, (item) => playSales(item));
    await Promise.all([noticeDone, document.fonts.ready]);
    // Play the first example of each, unless the visitor has already picked one.
    const untouched = (id) => !$(id).querySelector('[aria-pressed="true"]');
    if (!$("start").hidden && untouched("report-picker")) report(0);

    new IntersectionObserver((entries, observer) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      if (untouched("sales-picker")) sales(0);
    }, { threshold: 0.35 }).observe($("bars"));

    // Ink is placed by measuring the page, so a new size needs a redraw, not a replay.
    let size = innerWidth;
    addEventListener("resize", () => {
      if (innerWidth === size || $("start").hidden) return;
      size = innerWidth;
      if (deskItem) markSource(deskItem, deskRun.signal, 0);
      if (barsItem) playSales(barsItem, false);
    });
  }

  init();
})();

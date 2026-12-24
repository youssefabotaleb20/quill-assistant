"use strict";

/* The page viewer: opens a page of the visitor's PDF and marks the cited passage in ink.
 * PDF.js is large, so it's only loaded the first time a source is opened. */
const Viewer = (() => {
  const $ = (id) => document.getElementById(id);
  const READABLE = 1.15; // on a phone, scroll sideways rather than shrink the text away
  let library;
  let current = null; // { file, pdf }
  let run = new AbortController();
  let shown = null; // { page, quote, cited }

  function loadLibrary() {
    library ??= import("./vendor/pdfjs/pdf.min.mjs").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = "vendor/pdfjs/pdf.worker.min.mjs";
      return pdfjs;
    }).catch((err) => { library = null; throw err; });
    return library;
  }

  async function documentFor(file) {
    if (current?.file === file) return current.pdf;
    close();
    const pdfjs = await loadLibrary();
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    current = { file, pdf };
    return pdf;
  }

  // Forget the open file, e.g. when the visitor moves to another one.
  function close() {
    run.abort();
    if ($("viewer").open) $("viewer").close();
    current?.pdf.loadingTask.destroy();
    current = null;
    shown = null;
  }

  /* Find `quote` in the page's text and return one box per line, in page pixels.
   * Extractors disagree about spaces and line breaks, so those are ignored. */
  function locate(quote, items, viewport) {
    const squash = (s) => s.normalize("NFKC").replace(/[\s\u00ad]+/g, "").toLowerCase();
    const wanted = squash(quote);
    if (!wanted) return [];
    let all = "";
    const spans = [];
    for (const item of items) {
      if (!item.str?.trim()) continue;
      const clean = squash(item.str);
      spans.push({ item, start: all.length, end: all.length + clean.length });
      all += clean;
    }
    const from = all.indexOf(wanted);
    if (from < 0) return [];
    const to = from + wanted.length;
    const ruler = document.createElement("canvas").getContext("2d");
    ruler.font = "16px sans-serif";
    const boxes = spans.filter((s) => s.end > from && s.start < to).map(({ item, start }) => {
      // Where in the printed string the passage starts and ends, by measured width.
      const share = (count) => {
        let seen = 0;
        let i = 0;
        while (i < item.str.length && seen < count) seen += squash(item.str[i++]).length;
        return ruler.measureText(item.str.slice(0, i)).width / (ruler.measureText(item.str).width || 1);
      };
      const a = share(Math.max(0, from - start));
      const b = share(to - start);
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      const size = Math.hypot(item.transform[2], item.transform[3]) * viewport.scale;
      const width = item.width * viewport.scale;
      return { x: x + width * a, y: y - size, w: width * (b - a), h: size * 1.12 };
    });
    // Join the pieces of one printed line.
    const lines = [];
    for (const box of boxes) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - box.y) < box.h / 2 && box.x >= last.x) last.w = Math.max(last.w, box.x + box.w - last.x);
      else lines.push(box);
    }
    return lines;
  }

  async function show(number, animate = true) {
    run.abort();
    run = new AbortController();
    const { signal } = run;
    const { pdf } = current;
    const page = await pdf.getPage(number);
    if (signal.aborted) return;
    shown.page = number;

    const paper = $("viewer-paper");
    const natural = page.getViewport({ scale: 1 });
    const width = $("viewer-scroll").clientWidth - 2;
    const viewport = page.getViewport({ scale: Math.min(Math.max(width / natural.width, READABLE), 1.7) });
    const density = Math.min(devicePixelRatio || 1, 2);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width * density);
    canvas.height = Math.round(viewport.height * density);
    canvas.setAttribute("role", "img");
    const { items } = await page.getTextContent();
    canvas.setAttribute("aria-label", `Page ${number}. ${items.map((i) => i.str).join(" ").slice(0, 3000)}`);
    await page.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] }).promise;
    if (signal.aborted) return;

    paper.style.width = `${viewport.width}px`;
    paper.style.height = `${viewport.height}px`;
    $("viewer-ink").replaceChildren();
    paper.querySelector("canvas")?.remove();
    paper.prepend(canvas);
    $("viewer-title").textContent = `Page ${number} of ${pdf.numPages}`;
    $("viewer-prev").disabled = number <= 1;
    $("viewer-next").disabled = number >= pdf.numPages;

    const cited = number >= shown.cited[0] && number <= shown.cited[1];
    const lines = cited && shown.quote ? locate(shown.quote, items, viewport) : [];
    $("viewer-note").textContent = !cited || !shown.quote || lines.length ? ""
      : shown.cited[0] === shown.cited[1] ? "This is the cited page, but the exact words couldn't be marked on it." : "The cited passage runs over more than one page, so it isn't marked.";
    const left = items.filter((i) => i.str?.trim()).map((i) => viewport.convertToViewportPoint(i.transform[4], 0)[0]);
    const scroll = $("viewer-scroll");
    scroll.scrollTo(Math.max(0, Math.min(...left) - 14), lines.length ? Math.max(0, lines[0].y - scroll.clientHeight / 3) : 0);
    if (!lines.length) return;
    for (const r of lines) {
      if (signal.aborted) return;
      const stroke = lines.length === 1 && r.w < 160 ? Ink.loop(r, 6) : Ink.underline(r);
      await Ink.stroke($("viewer-ink"), stroke, { width: 4, duration: animate ? Math.max(220, r.w * 1.3) : 0, signal });
    }
  }

  /** Open `file` at the cited pages. `quote` is marked if there is one. */
  async function open(file, pages, quote = "") {
    const dialog = $("viewer");
    $("viewer-title").textContent = `Page ${pages[0]}`;
    $("viewer-note").textContent = "Opening the page…";
    $("viewer-ink").replaceChildren();
    $("viewer-paper").querySelector("canvas")?.remove();
    try {
      const pdf = documentFor(file);
      if (!dialog.open) dialog.showModal();
      const { numPages } = await pdf;
      if (!dialog.open) dialog.showModal();
      if (pages[0] > numPages) {
        $("viewer-note").textContent = `The answer points to page ${pages[0]}, but this file only has ${numPages}.`;
        $("viewer-prev").disabled = $("viewer-next").disabled = true;
        return;
      }
      shown = { page: pages[0], cited: pages, quote };
      await show(pages[0]);
    } catch (err) {
      console.warn("Couldn't show the page:", err);
      $("viewer-note").textContent = "This page couldn't be shown. The answer itself isn't affected.";
    }
  }

  function init() {
    const dialog = $("viewer");
    const turn = (by) => { if (shown && !$(by < 0 ? "viewer-prev" : "viewer-next").disabled) show(shown.page + by); };
    $("viewer-close").addEventListener("click", () => dialog.close());
    $("viewer-prev").addEventListener("click", () => turn(-1));
    $("viewer-next").addEventListener("click", () => turn(1));
    dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
    dialog.addEventListener("close", () => run.abort());
    dialog.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") turn(-1);
      if (e.key === "ArrowRight") turn(1);
    });
    let width = innerWidth;
    addEventListener("resize", () => {
      if (innerWidth === width) return;
      width = innerWidth;
      if (dialog.open && shown) show(shown.page, false);
    });
  }

  return { open, close, init };
})();

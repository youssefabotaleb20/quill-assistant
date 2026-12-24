"use strict";

const API = (window.APP_CONFIG && window.APP_CONFIG.apiBase || "").replace(/\/$/, "");

// The sample files come with questions they're known to answer. For anyone's own file, build them from what's in it.
function suggestedQuestions(doc) {
  if (state.sample) return Object.keys(state.sample);
  if (doc.kind === "pdf") {
    return ["Summarize this document in five bullet points", "What are the key dates and numbers?", "What should a reader do after this?"];
  }
  const first = (dtype) => doc.columns.find((c) => c.dtype === dtype && !/(^|[_ ])id$/i.test(c.name))?.name;
  const [number, text, date] = [first("number"), first("text"), first("date")].map((n) => n && label(n));
  return [
    "What stands out in this data?",
    number && text && `Which ${text} has the highest ${number}?`,
    number && date && `Chart ${number} by month`,
    "Which columns have missing values?",
  ].filter(Boolean);
}

const $ = (id) => document.getElementById(id);
// The server keeps nothing between requests: the browser holds the file and
// the conversation, and sends both with each question.
const state = { doc: null, file: null, history: [], busy: false, uploading: false, keyRequired: false, request: null, sample: null };
const KEY_STORE = "quill.apiKey";

function getKey() {
  try { return sessionStorage.getItem(KEY_STORE) || ""; } catch { return state.memoryKey || ""; }
}

function setKey(value) {
  state.memoryKey = value;
  try { value ? sessionStorage.setItem(KEY_STORE, value) : sessionStorage.removeItem(KEY_STORE); } catch { /* private mode */ }
}

// The key's prefix says whose it is: Anthropic keys start with sk-ant-, OpenAI keys with sk-.
function providerOf(key) {
  return key.startsWith("sk-ant-") ? "anthropic" : "openai";
}
const PROVIDER_NAMES = { anthropic: "Claude", openai: "OpenAI" };
const KEY_HEADERS = { anthropic: "X-Anthropic-Key", openai: "X-OpenAI-Key" };

// Ask for a key when one is needed; once saved, shrink to one line that says which model answers.
function refreshKeyPanel(editing = false) {
  const key = getKey();
  const provider = key ? providerOf(key) : null;
  // On a sample file there are answers to read without a key, so the form waits until it's asked for.
  $("key-panel").hidden = !state.keyRequired || ((!!key || !!state.sample) && !editing);
  $("key-status").textContent = "";
  $("api-key").value = "";
  const model = state.keyRequired ? key && state.models?.[provider] : state.serverModel;
  const prepared = state.keyRequired && !key && !!state.sample;
  $("using").hidden = !$("key-panel").hidden;
  $("using-text").textContent = prepared ? "The suggested questions have prepared answers. To ask your own, add an API key." : !model ? "" : key
    ? `Answering with ${model}, using your ${PROVIDER_NAMES[provider]} key ending ${key.slice(-4)}.`
    : `Answering with ${model}.`;
  $("key-change").hidden = !state.keyRequired;
  $("key-change").textContent = key ? "Change key" : "Add a key";
}

// ---------------------------------------------------------------- helpers

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

// Answers can repeat text from a hostile file. Images would load on their own and
// could carry data out in their address, so they're dropped, along with anything interactive.
const SAFE_HTML = { USE_PROFILES: { html: true }, FORBID_TAGS: ["img", "picture", "video", "audio", "style", "form", "input", "button", "textarea", "select"], FORBID_ATTR: ["style"] };

function renderMarkdown(node, text) {
  node.innerHTML = DOMPurify.sanitize(marked.parse(text, { breaks: false, gfm: true }), SAFE_HTML);
  node.querySelectorAll("a[href]").forEach((a) => { a.target = "_blank"; a.rel = "noopener noreferrer"; });
  node.querySelectorAll("table").forEach((t) => {
    const wrap = el("div", { class: "table-wrap", tabindex: "0", role: "region", "aria-label": "Table" });
    t.replaceWith(wrap);
    wrap.append(t);
  });
}

function formatBytes(n) {
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// `column` is the header, when there is one: years and ids aren't quantities, so they get no commas.
function formatCell(v, column = "") {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") {
    if (Number.isInteger(v) && /(^|[_ ])(year|id|code|zip)$/i.test(column)) return String(v);
    return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return String(v).replace(/T00:00:00$/, "");
}

const label = (name) => String(name).replaceAll("_", " ");
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

async function api(path, options = {}) {
  const res = await fetch(API + path, options);
  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body.detail) detail = typeof body.detail === "string" ? body.detail : body.detail[0]?.msg || detail;
    } catch { /* not JSON */ }
    throw new Error(detail);
  }
  return res.status === 204 ? null : res.json();
}

// ---------------------------------------------------------------- start screen

function setUploadStatus(text, isError = false) {
  const s = $("upload-status");
  s.textContent = text;
  s.classList.toggle("error", isError);
}

async function uploadFile(file, sample = null) {
  if (!file || state.uploading) return;
  if (state.maxBytes && file.size > state.maxBytes) {
    setUploadStatus(`That file is larger than ${state.maxBytes / 1024 / 1024} MB.`, true);
    return;
  }
  state.uploading = true;
  $("dropzone").classList.add("reading");
  setUploadStatus(`Reading ${file.name}…`);
  const form = new FormData();
  form.append("file", file);
  try {
    openDocument(await api("/api/documents", { method: "POST", body: form }), file, sample);
    setUploadStatus("");
  } catch (err) {
    setUploadStatus(err instanceof TypeError ? "Couldn't reach the server. Check your connection and try again." : err.message, true);
  } finally {
    state.uploading = false;
    $("dropzone").classList.remove("reading");
    $("file-input").value = ""; // so choosing the same file again counts as a change
  }
}

async function loadSample(name) {
  document.querySelectorAll("[data-sample]").forEach((b) => (b.disabled = true));
  setUploadStatus("Loading the sample…");
  try {
    // Without the prepared answers a sample still opens; it just needs a key.
    const prepared = fetch("sample-chats.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const res = await fetch(`${API}/api/samples/${name}`);
    if (!res.ok) throw new Error("Couldn't load the sample.");
    const fileName = decodeURIComponent((res.headers.get("content-disposition") || "").split("filename=")[1] || name).replace(/"/g, "");
    const file = new File([await res.blob()], fileName, { type: res.headers.get("content-type") || "" });
    await uploadFile(file, (await prepared)[name]);
  } catch (err) {
    setUploadStatus(err.message, true);
  } finally {
    document.querySelectorAll("[data-sample]").forEach((b) => (b.disabled = false));
  }
}

// Switch screens; browsers that support it slide the dropped file into place as the document card.
function switchScreen(update) {
  if (document.startViewTransition && !Ink.reduced()) return document.startViewTransition(update).updateCallbackDone;
  update();
  return Promise.resolve();
}

// Leaving the conversation: whatever is being answered no longer has a place to go.
function dropRequest() {
  state.request?.abort();
  state.request = null;
  setBusy(false);
}

function showStart() {
  dropRequest();
  Viewer.close();
  state.doc = null;
  state.file = null;
  state.sample = null;
  state.history = [];
  switchScreen(() => {
    clearMessages();
    $("workspace").hidden = true;
    $("start").hidden = false;
    document.body.classList.remove("working");
    scrollTo(0, 0);
  }).then(() => $("file-input").focus({ preventScroll: true }));
}

// ---------------------------------------------------------------- workspace

function openDocument(doc, file, sample) {
  state.doc = doc;
  state.sample = sample || null;
  state.file = file;
  state.history = [];

  const details = $("doc-details");
  details.replaceChildren();
  $("doc-name").textContent = doc.filename;
  $("doc-more").hidden = false;
  if (doc.kind === "csv") {
    $("doc-meta").textContent = `CSV, ${plural(doc.rows, "row")}, ${formatBytes(doc.size_bytes)}`;
    $("doc-more-label").textContent = plural(doc.columns.length, "column");
    details.append(el("ul", { class: "columns" }, ...doc.columns.map((c, i) => {
      const example = doc.sample.rows.map((r) => r[i]).find((v) => v !== null);
      return el("li", {}, el("span", { text: c.name }), el("small", { text: formatCell(example, c.name) || c.dtype }));
    })));
  } else {
    $("doc-meta").textContent = `PDF, ${plural(doc.pages, "page")}, ${formatBytes(doc.size_bytes)}`;
    $("doc-more-label").textContent = "How it starts";
    if (doc.preview) details.append(el("p", { class: "preview", text: tidyPreview(doc.preview) }));
    else $("doc-more").hidden = true;
  }
  $("doc-more").open = matchMedia("(min-width: 821px)").matches;

  switchScreen(() => {
    $("start").hidden = true;
    $("workspace").hidden = false;
    document.body.classList.add("working");
    scrollTo(0, 0);
    resetMessages();
    refreshKeyPanel();
  }).then(() => {
    // Don't pop up a phone keyboard over the page that just opened.
    if (matchMedia("(pointer: coarse)").matches) $("messages").focus({ preventScroll: true });
    else ($("key-panel").hidden ? $("question") : $("api-key")).focus();
  });
}

// PDF text breaks at the end of every printed line; join those, and end on a whole word.
function tidyPreview(text) {
  const joined = text.replace(/(.{50,})\n/g, "$1 ");
  return text.length < 600 ? joined : `${joined.replace(/\s+\S*$/, "")}…`;
}

function clearMessages() {
  charts.forEach((c) => c.destroy());
  charts.clear();
  $("messages").replaceChildren();
}

function resetMessages() {
  clearMessages();
  $("save-chat").hidden = true;
  $("messages").append(el("div", { class: "empty-chat" },
    el("h2", { text: "What do you want to know?" }), questionButtons(suggestedQuestions(state.doc))));
}

function questionButtons(questions) {
  return el("div", { class: "suggestions" }, ...questions.map((q) => {
    const b = el("button", { type: "button", text: q });
    b.addEventListener("click", () => ask(q));
    return b;
  }));
}

// Follow the answer as it streams, unless the reader has scrolled up.
let following = true;

function scrollToEnd() {
  const m = $("messages");
  if (following) m.scrollTop = m.scrollHeight;
}

function setBusy(busy) {
  state.busy = busy;
  $("send").textContent = busy ? "Stop" : "Ask";
  $("send").classList.toggle("stop", busy);
  $("messages").setAttribute("aria-busy", String(busy));
}

// ---------------------------------------------------------------- asking

async function ask(question) {
  question = question.trim();
  if (!question || state.busy || !state.doc) return;
  if (state.maxQuestion && question.length > state.maxQuestion) {
    $("announcer").textContent = "";
    showNote(`Keep questions under ${state.maxQuestion.toLocaleString()} characters. This one has ${question.length.toLocaleString()}.`);
    return;
  }
  const prepared = state.keyRequired && !getKey() ? state.sample?.[question] : null;
  if (state.keyRequired && !getKey() && !prepared) {
    refreshKeyPanel(true);
    $("question").value = question;
    autosize();
    $("key-status").textContent = "Add your API key first. Your question is waiting in the box.";
    $("api-key").focus();
    return;
  }
  $("question").value = "";
  autosize();
  $("messages").querySelectorAll(".empty-chat, .passing, .more-questions").forEach((n) => n.remove());

  const view = new AnswerView(question, !!prepared);
  $("messages").append(view.root);
  following = true;
  scrollToEnd();
  setBusy(true);
  $("announcer").textContent = "Working on it.";
  const request = new AbortController();
  state.request = request;

  try {
    if (prepared) {
      await playPrepared(prepared, view, request.signal);
      return;
    }
    const form = new FormData();
    form.append("file", state.file);
    form.append("question", question);
    form.append("history", JSON.stringify(state.history));
    const res = await fetch(`${API}/api/ask`, {
      method: "POST",
      headers: getKey() ? { [KEY_HEADERS[providerOf(getKey())]]: getKey() } : {},
      body: form,
      signal: request.signal,
    });
    if (!res.ok) {
      let detail = `Request failed (${res.status})`;
      try {
        const body = await res.json();
        if (typeof body.detail === "string") detail = body.detail;
      } catch { /* not JSON */ }
      if (res.status === 401) { setKey(""); refreshKeyPanel(); }
      view.error(detail);
      return;
    }
    await readEvents(res.body, (event) => { if (!request.signal.aborted) view.handle(event); });
    if (!view.closed && !request.signal.aborted) view.error("The answer stopped early. Please ask again.");
  } catch {
    if (!request.signal.aborted) view.error("Lost the connection to the server. Please try again.");
  } finally {
    // Leaving for a new chat or another file aborts the request; there's nothing left to finish.
    const stopped = request.signal.reason === STOPPED;
    if (!request.signal.aborted || stopped) {
      setBusy(false);
      state.request = null;
      if (stopped) view.stopped();
      view.finish();
      $("save-chat").hidden = false;
      if (prepared) offerMore();
      $("announcer").textContent = view.errored ? "" : stopped ? "Stopped." : `Answer: ${view.answer.textContent}`;
      if (view.errored && !$("question").value) { $("question").value = question; autosize(); }
      if (!$("key-panel").hidden) $("api-key").focus();
      else if (!matchMedia("(pointer: coarse)").matches) $("question").focus();
    }
  }
}

const STOPPED = "stopped by the reader";

// Stop button: keep what's been written so far. The server drops the unfinished turn, so the history stays as it was.
function stopAnswer() {
  state.request?.abort(STOPPED);
}

// A prepared answer arrives as the same events as a live one, at a readable pace.
async function playPrepared(events, view, signal) {
  const pause = (ms) => new Promise((done) => {
    const timer = setTimeout(done, Ink.reduced() ? 0 : ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
  });
  await pause(900);
  for (const event of events) {
    if (event.type === "text") {
      for (const word of event.text.split(/(?<= )/)) {
        if (signal.aborted) return;
        view.handle({ type: "text", text: word });
        await pause(28);
      }
    } else {
      if (signal.aborted) return;
      view.handle(event);
      if (event.type !== "citation") await pause(700);
    }
  }
  if (!signal.aborted) view.handle({ type: "done" });
}

// After a prepared answer, offer the ones that haven't been read yet.
function offerMore() {
  const asked = [...$("messages").querySelectorAll(".asked")].map((n) => n.textContent);
  const left = Object.keys(state.sample || {}).filter((q) => !asked.includes(q));
  if (!left.length) return;
  $("messages").append(el("div", { class: "more-questions" }, el("h3", { text: "Ask something else" }), questionButtons(left)));
  scrollToEnd();
}

function showNote(message) {
  $("messages").querySelectorAll(".passing").forEach((n) => n.remove());
  $("messages").append(el("p", { class: "error-note passing", role: "alert", text: message }));
  following = true;
  scrollToEnd();
}

async function readEvents(body, onEvent) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      for (const line of chunk.split("\n")) {
        if (line.startsWith("data: ")) {
          try { onEvent(JSON.parse(line.slice(6))); } catch { /* skip malformed */ }
        }
      }
    }
  }
}

class AnswerView {
  constructor(question, prepared = false) {
    this.text = "";
    this.sources = [];
    this.queries = 0;
    this.answer = el("div", { class: "answer" });
    this.extras = el("div", { class: "extras" });
    this.status = el("p", { class: "working-line" }, scribble(), el("span", { text: state.doc.kind === "pdf" ? "Reading the document" : "Looking at the columns" }));
    this.root = el("article", { class: "entry" }, el("h2", { class: "asked", text: question }),
      prepared ? el("p", { class: "prepared", text: "Prepared answer, written in advance from this file." }) : null, this.answer, this.extras, this.status);
  }

  say(text) {
    this.status.lastChild.textContent = text;
  }

  handle(e) {
    switch (e.type) {
      case "text":
        this.text += e.text;
        if (e.text.trim()) this.say("Writing");
        this.render();
        break;
      case "table":
        this.queries += 1;
        this.say(`Ran ${plural(this.queries, "query").replace("querys", "queries")} on ${plural(state.doc.rows, "row")}`);
        this.extras.append(dataTable(e));
        break;
      case "chart":
        this.say("Drawing a chart");
        this.extras.prepend(chartCard(e.spec));
        break;
      case "citation":
        this.addSource(e);
        break;
      case "error":
        this.closed = true;
        this.error(e.message);
        break;
      case "history":
        state.history = e.messages;
        break;
      case "done":
        this.closed = true;
        if (e.usage) this.usage = usageLine(e.usage);
        break;
    }
    scrollToEnd();
  }

  render() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      if (this.finished) return;
      renderMarkdown(this.answer, this.text);
      scrollToEnd();
    });
  }

  addSource(c) {
    const quote = c.quote.replace(/\s+/g, " ").trim();
    const key = `${c.pages}|${quote}`;
    if (!quote || this.sources.some((s) => s.key === key)) return;
    this.sources.push({ key, quote, pages: c.pages });
  }

  stopped() {
    this.extras.append(el("p", { class: "stopped-note", text: "You stopped this answer. The next question won't build on it." }));
  }

  error(message) {
    this.errored = true;
    this.extras.append(el("p", { class: "error-note", role: "alert", text: message }));
  }

  finish() {
    this.finished = true;
    this.status.remove();
    if (this.text.trim()) {
      renderMarkdown(this.answer, this.text);
      if (state.doc.kind === "pdf") linkPages(this.answer);
    } else this.answer.remove();
    if (this.sources.length) this.root.append(sourceList(this.sources));
    if (this.usage) this.root.append(this.usage);
    if (!this.extras.childElementCount) this.extras.remove();
    scrollToEnd();
  }
}

// A line of joined-up loops that keeps writing itself while the model works.
function scribble() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 74 20");
  svg.setAttribute("class", "scribble");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", `M2 15${"c6 0 11-12 6-12s-3 12 4 12".repeat(7)}`);
  path.setAttribute("pathLength", "100");
  svg.append(path);
  return svg;
}

// OpenAI points at pages in the text, like (p. 3) or (pp. 3-4). Make those open the page too.
function linkPages(node) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const found = [];
  while (walker.nextNode()) {
    if (/\bpp?\. ?\d/.test(walker.currentNode.data) && !walker.currentNode.parentElement.closest("a, code")) found.push(walker.currentNode);
  }
  for (const textNode of found) {
    const parts = textNode.data.split(/(\bpp?\. ?\d+(?: ?[-–] ?\d+)?)/);
    textNode.replaceWith(...parts.map((part, i) => {
      if (i % 2 === 0) return part;
      const [first, last = first] = part.match(/\d+/g).map(Number);
      return first >= 1 ? pageButton([first, Math.max(first, last)], "", part) : part;
    }));
  }
}

function pageButton(pages, quote, text) {
  const { file } = state;
  const button = el("button", { class: "source-page link", type: "button", title: "Open this page", text });
  button.addEventListener("click", () => Viewer.open(file, pages, quote));
  return button;
}

function pageLabel(pages) {
  if (!pages) return "";
  return pages[0] === pages[1] ? `Page ${pages[0]}` : `Pages ${pages[0]} to ${pages[1]}`;
}

function sourceList(sources) {
  const list = el("ul", {}, ...sources.map((s) =>
    el("li", {}, s.pages && pageButton(s.pages, s.quote, pageLabel(s.pages)), el("q", { text: s.quote }))));
  const section = el("section", { class: "sources", "aria-label": "Sources" }, el("h3", { text: "Where this comes from" }), list);
  // Once it's on the page, the pen underlines each page number.
  requestAnimationFrame(() => {
    [...list.querySelectorAll(".source-page")].slice(0, 12).forEach((node, i) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "ink");
      svg.setAttribute("aria-hidden", "true");
      const r = { x: 0, y: 0, w: node.offsetWidth, h: node.offsetHeight - 3 };
      node.append(svg);
      setTimeout(() => Ink.stroke(svg, Ink.underline(r), { width: 4, duration: 260, step: 2 }), Ink.reduced() ? 0 : i * 140);
    });
  });
  return section;
}

function usageLine(u) {
  const read = u.input_tokens + u.cache_read_input_tokens + (u.cache_creation_input_tokens || 0);
  const cached = u.cache_read_input_tokens ? `, ${u.cache_read_input_tokens.toLocaleString()} of them from cache` : "";
  return el("p", { class: "usage", text: `Read ${read.toLocaleString()} tokens${cached}. Wrote ${u.output_tokens.toLocaleString()}.` });
}

// ---------------------------------------------------------------- tables and charts

function dataTable(t) {
  return el("details", { class: "data" },
    el("summary", { text: `${t.title || "Data"} (${plural(t.rows.length, "row")})` }),
    tableNode(t.columns, t.rows));
}

function tableNode(columns, rows) {
  const numeric = columns.map((_, i) => rows.length > 0 && rows.every((r) => r[i] === null || typeof r[i] === "number"));
  const head = el("tr", {}, ...columns.map((c, i) => el("th", { scope: "col", class: numeric[i] ? "num" : "", text: label(c) })));
  const body = rows.map((r) => el("tr", {}, ...r.map((v, i) => el("td", { class: numeric[i] ? "num" : "", text: formatCell(v, columns[i]) }))));
  return el("div", { class: "table-wrap", tabindex: "0", role: "region", "aria-label": "Table" },
    el("table", {}, el("thead", {}, head), el("tbody", {}, ...body)));
}

function cssVar(name, node = document.documentElement) {
  return getComputedStyle(node).getPropertyValue(name).trim();
}

const charts = new Map(); // canvas -> Chart, so they can be freed and recoloured

function chartCard(spec) {
  const canvas = el("canvas", { role: "img", "aria-label": `Chart: ${spec.title}` });
  const card = el("figure", { class: "chart-card" },
    el("figcaption", { text: spec.title }),
    el("div", { class: "chart-box" }, canvas),
    el("details", { class: "data" }, el("summary", { text: "Show the figures" }), chartFigures(spec)));
  requestAnimationFrame(() => drawChart(canvas, spec, !Ink.reduced()));
  return card;
}

function chartFigures(spec) {
  if (spec.type === "scatter") {
    return tableNode([spec.x_label, spec.y_label], spec.datasets[0].data.map((p) => [p.x, p.y]));
  }
  return tableNode([spec.x_label || "", ...spec.datasets.map((d) => d.label)],
    spec.labels.map((l, i) => [l, ...spec.datasets.map((d) => d.data[i])]));
}

// The chart as a picture in the light colours, for a saved chat.
function chartImage(original) {
  const box = el("div", { class: "always-light offscreen" });
  const canvas = el("canvas");
  box.append(canvas);
  document.body.append(box);
  drawChart(canvas, original.chartSpec, false, 2);
  const url = canvas.toDataURL("image/png");
  charts.get(canvas)?.destroy();
  charts.delete(canvas);
  box.remove();
  return url;
}

function drawChart(canvas, spec, animate, density) {
  if (!canvas.isConnected) return;
  canvas.chartSpec = spec;
  charts.get(canvas)?.destroy();
  const palette = [1, 2, 3, 4, 5, 6].map((i) => cssVar(`--chart-${i}`, canvas));
  const text = cssVar("--muted", canvas);
  const surface = cssVar("--sheet", canvas);
  const pie = spec.type === "pie";
  const line = spec.type === "line";
  Chart.defaults.font.family = '"Alegreya Sans", sans-serif';
  Chart.defaults.font.size = 14;

  const datasets = spec.datasets.map((d, i) => {
    const colour = palette[i % palette.length];
    return {
      label: label(d.label),
      data: d.data,
      backgroundColor: pie ? spec.labels.map((_, j) => palette[j % palette.length]) : spec.type === "scatter" ? `${colour}88` : colour,
      borderColor: pie ? surface : colour,
      borderWidth: pie || line ? 2 : 0,
      borderRadius: spec.type === "bar" ? { topLeft: 4, topRight: 4 } : 0,
      maxBarThickness: 44,
      pointRadius: line && spec.labels.length > 40 ? 0 : 4,
      pointHoverRadius: 6,
      tension: 0,
    };
  });

  const axis = (title, grid) => ({
    grid: { display: grid, color: cssVar("--rule", canvas) },
    border: { display: !grid, color: cssVar("--line", canvas) },
    ticks: { color: text, maxRotation: 45, autoSkip: !(spec.type === "bar" && spec.labels.length <= 8), autoSkipPadding: 12 },
    title: { display: !!title, text: title ? label(title) : "", color: text },
  });

  charts.set(canvas, new Chart(canvas, {
    type: spec.type,
    data: { labels: spec.labels, datasets },
    options: {
      responsive: true,
      ...(density && { devicePixelRatio: density }),
      maintainAspectRatio: false,
      interaction: line ? { mode: "index", intersect: false } : { mode: "nearest", intersect: true },
      // Bars and points arrive left to right, as if someone were drawing them.
      animation: animate ? { duration: 600, easing: "easeOutCubic", delay: (c) => (c.type === "data" ? Math.min(c.dataIndex * 45, 700) : 0) } : false,
      plugins: {
        legend: { display: pie || datasets.length > 1, position: "bottom", labels: { color: text, boxWidth: 12, boxHeight: 12 } },
        tooltip: { callbacks: { label: (ctx) => {
          if (spec.type === "scatter") return `${label(spec.x_label)} ${formatCell(ctx.raw.x)}, ${label(spec.y_label)} ${formatCell(ctx.raw.y)}`;
          return `${ctx.dataset.label}: ${formatCell(ctx.raw)}`;
        } } },
      },
      scales: pie ? {} : { x: axis(spec.x_label, spec.type === "scatter"), y: { ...axis(spec.y_label, true), beginAtZero: spec.type === "bar" } },
    },
  }));
}

// ---------------------------------------------------------------- wiring

function autosize() {
  const q = $("question");
  q.style.height = "auto";
  q.style.height = Math.min(q.scrollHeight, 180) + "px";
}

function init() {
  const input = $("file-input");
  const zone = $("dropzone");
  input.addEventListener("change", () => uploadFile(input.files[0]));

  // A file can be dropped anywhere on the start screen. Elsewhere, stop the browser from opening it over the app.
  const dragging = (on) => {
    if (zone.classList.contains("drag") === on) return;
    zone.classList.toggle("drag", on);
    $("drop-ink").replaceChildren();
    if (on) Ink.stroke($("drop-ink"), Ink.loop({ x: 34, y: 26, w: zone.offsetWidth - 68, h: zone.offsetHeight - 52 }, 14), { width: 6, duration: 500 });
  };
  addEventListener("dragover", (e) => { e.preventDefault(); if (!$("start").hidden && !$("notice").open) dragging(true); });
  addEventListener("dragleave", (e) => { if (!e.relatedTarget) dragging(false); });
  addEventListener("drop", (e) => {
    e.preventDefault();
    dragging(false);
    if (!$("start").hidden && !$("notice").open) uploadFile(e.dataTransfer.files[0]);
  });
  document.querySelectorAll("[data-sample]").forEach((b) => b.addEventListener("click", () => loadSample(b.dataset.sample)));

  $("messages").addEventListener("scroll", () => {
    const m = $("messages");
    following = m.scrollHeight - m.scrollTop - m.clientHeight < 60;
  });
  $("ask-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (state.busy) stopAnswer();
    else ask($("question").value);
  });
  $("save-chat").addEventListener("click", () => ChatExport.save(state.doc, $("messages").querySelectorAll(".entry"), chartImage));
  Viewer.init();
  $("question").addEventListener("input", autosize);
  $("key-change").addEventListener("click", () => { refreshKeyPanel(true); $("api-key").focus(); });
  $("key-panel").addEventListener("submit", (e) => {
    e.preventDefault();
    const value = $("api-key").value.trim();
    if (!value) { if (getKey()) refreshKeyPanel(); else $("key-status").textContent = "Paste a key first."; return; }
    if (!value.startsWith("sk-")) { $("key-status").textContent = "Anthropic keys start with sk-ant- and OpenAI keys with sk-."; return; }
    // Each provider keeps a conversation in its own format, so switching provider starts a new chat.
    const switched = state.provider && state.provider !== providerOf(value) && (state.history.length || state.busy);
    // Prepared answers aren't part of a conversation the model can continue, so a first key starts one afresh.
    if (switched || (!getKey() && $("messages").querySelector(".prepared"))) newChat();
    setKey(value);
    state.provider = providerOf(value);
    refreshKeyPanel();
    $("question").focus();
  });
  $("question").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask($("question").value); }
  });
  $("new-file").addEventListener("click", showStart);
  $("new-chat").addEventListener("click", newChat);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    [...charts.keys()].forEach((canvas) => drawChart(canvas, canvas.chartSpec, false));
  });

  if (getKey()) state.provider = providerOf(getKey());
  api("/api/health").then((h) => {
    state.serverModel = h.model;
    state.models = h.models;
    state.keyRequired = !!h.key_required;
    $("byok-note").hidden = !state.keyRequired;
    if (state.doc) refreshKeyPanel();
  }).catch(() => setUploadStatus("Quill's server isn't answering right now. Try again in a minute.", true));
  api("/api/limits").then((l) => {
    state.maxBytes = l.max_upload_mb * 1024 * 1024;
    state.maxQuestion = l.max_question_chars;
    $("limits-hint").textContent = `PDF up to ${l.max_pdf_pages} pages, or CSV. ${l.max_upload_mb} MB at most.`;
  }).catch(() => {});
}

function newChat() {
  if (!state.doc) return;
  dropRequest();
  state.history = [];
  resetMessages();
  $("announcer").textContent = "New chat started.";
}

init();

"use strict";

/* Save a chat as one HTML file that opens anywhere and prints well. Built from what's on the page,
 * with charts turned into pictures and every table opened. */
const ChatExport = (() => {
  const MOST_ROWS = 50; // per table
  const STYLE = `
body{margin:0 auto;max-width:760px;padding:40px 24px;background:#fbfdf9;color:#161c3a;font:18px/1.5 "Gill Sans","Trebuchet MS",sans-serif}
h1{font:600 34px/1.1 Georgia,serif;margin:0 0 4px}h2{font:600 25px/1.2 Georgia,serif;color:#2b3bc7;margin:0 0 12px}
h3{font-size:17px;margin:20px 0 6px}.about{color:#4a5568;margin:0 0 32px}article{border-top:3px double #9db5a0;padding:24px 0}
figure{margin:18px 0}figcaption{font-weight:700;margin-bottom:8px}img{max-width:100%}
table{border-collapse:collapse;font-size:15px;margin:8px 0 16px}th,td{padding:5px 16px 5px 0;border-bottom:1px solid #d8e5d6;text-align:left}.num{text-align:right}
.sources ul{list-style:none;padding:0}.sources li{margin-bottom:8px}.source-page{font-weight:700;margin-right:10px}q{font-style:italic}
.prepared,.usage{color:#4a5568;font-size:15px}.error-note{color:#a3182c}pre{overflow-x:auto}
@media print{body{padding:0}figure,tr,.sources li{break-inside:avoid}}`;

  function build(doc, entries, chartImage) {
    const page = document.implementation.createHTMLDocument(`Quill: ${doc.filename}`);
    const add = (parent, tag, attrs = {}, text) => {
      const node = page.createElement(tag);
      Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
      if (text) node.textContent = text;
      parent.append(node);
      return node;
    };
    page.documentElement.lang = "en";
    add(page.head, "meta", { charset: "utf-8" });
    // The saved file gets the same rule as the site: nothing in it may load from elsewhere.
    add(page.head, "meta", { "http-equiv": "Content-Security-Policy", content: "default-src 'none'; img-src data:; style-src 'unsafe-inline'" });
    add(page.head, "meta", { name: "viewport", content: "width=device-width, initial-scale=1" });
    add(page.head, "style", {}, STYLE);
    add(page.body, "h1", {}, doc.filename);
    const date = new Date().toLocaleDateString(undefined, { dateStyle: "long" });
    add(page.body, "p", { class: "about" }, `A chat with Quill, saved on ${date}.${
      [...entries].some((e) => !e.querySelector(".prepared")) ? " Answers are written by AI, so check anything important against the file." : ""}`);

    for (const entry of entries) {
      const copy = page.importNode(entry, true);
      const originals = entry.querySelectorAll("canvas");
      copy.querySelectorAll("canvas").forEach((canvas, i) => {
        const img = page.createElement("img");
        img.src = chartImage(originals[i]);
        img.alt = originals[i].getAttribute("aria-label");
        canvas.replaceWith(img);
      });
      copy.querySelectorAll("table").forEach((table) => {
        const rows = [...table.querySelectorAll("tbody tr")];
        if (rows.length <= MOST_ROWS) return;
        rows.slice(MOST_ROWS).forEach((r) => r.remove());
        const note = page.createElement("p");
        note.className = "usage";
        note.textContent = `The first ${MOST_ROWS} of ${rows.length.toLocaleString()} rows.`;
        table.after(note);
      });
      copy.querySelectorAll("svg, .working-line").forEach((n) => n.remove());
      copy.querySelectorAll("button").forEach((b) => {
        const span = page.createElement("span");
        span.className = b.className;
        span.textContent = b.textContent;
        b.replaceWith(span);
      });
      copy.querySelectorAll("details").forEach((d) => {
        const title = page.createElement("h3");
        const name = d.querySelector("summary").textContent;
        title.textContent = name === "Show the figures" ? "Figures" : name;
        d.replaceWith(title, ...[...d.children].slice(1));
      });
      copy.querySelectorAll("[tabindex]").forEach((n) => n.removeAttribute("tabindex"));
      page.body.append(copy);
    }
    return `<!doctype html>\n${page.documentElement.outerHTML}\n`;
  }

  function save(doc, entries, chartImage) {
    const url = URL.createObjectURL(new Blob([build(doc, entries, chartImage)], { type: "text/html" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `quill-${doc.filename.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}]+/gu, "-").toLowerCase()}.html`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  return { save };
})();

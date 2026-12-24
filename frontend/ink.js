"use strict";

/* Ink: draws strokes the way a broad-nib pen does.
 *
 * A quill's tip is a flat edge held at a fixed angle. Move it along that edge
 * and the line is thin; move it across and the line is thick. So a stroke is
 * the area swept by a short straight segment (the nib) sliding along a path.
 * Each step sweeps one parallelogram, and an SVG path collects them.
 */
const Ink = (() => {
  const SVG = "http://www.w3.org/2000/svg";
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const f = (n) => n.toFixed(1);

  // Even steps along a polyline, so the pen moves at a steady speed.
  function resample(points, step = 3) {
    const out = [points[0]];
    let carry = 0;
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1];
      const [bx, by] = points[i];
      const len = Math.hypot(bx - ax, by - ay);
      let at = step - carry;
      for (; at <= len; at += step) out.push([ax + ((bx - ax) * at) / len, ay + ((by - ay) * at) / len]);
      carry = len - (at - step);
    }
    out.push(points[points.length - 1]);
    return out;
  }

  // One parallelogram per step, all wound the same way so overlaps stay filled.
  function sweep(points, width, angle) {
    const nx = (Math.cos(angle) * width) / 2;
    const ny = (Math.sin(angle) * width) / 2;
    const pieces = [];
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1];
      const [bx, by] = points[i];
      const side = (bx - ax) * ny - (by - ay) * nx >= 0 ? 1 : -1;
      const x = nx * side;
      const y = ny * side;
      pieces.push(`M${f(ax - x)} ${f(ay - y)}L${f(bx - x)} ${f(by - y)}L${f(bx + x)} ${f(by + y)}L${f(ax + x)} ${f(ay + y)}Z`);
    }
    return pieces;
  }

  /** Draw a stroke into `svg`. Resolves when the pen lifts, or at once if `signal` stops it. */
  function stroke(svg, points, { width = 5, angle = -0.7, duration = 600, step = 3, onMove, signal } = {}) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("class", "ink-stroke");
    svg.append(path);
    const line = resample(points, step);
    const pieces = sweep(line, width, angle);
    if (duration <= 0 || reduced()) {
      path.setAttribute("d", pieces.join(""));
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let start;
      const tick = (now) => {
        if (signal?.aborted) return resolve();
        start ??= now;
        const t = Math.min(1, (now - start) / duration);
        const eased = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
        const count = Math.round(eased * pieces.length);
        path.setAttribute("d", pieces.slice(0, count).join(""));
        onMove?.(line[Math.min(count, line.length - 1)]);
        if (t < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
  }

  // ---- shapes, as lists of points. `r` is {x, y, w, h}.

  /** A loop round something, overshooting where it closes like a hand does. */
  function loop(r, pad = 8) {
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const rx = r.w / 2 + pad * 1.5;
    const ry = r.h / 2 + pad;
    return Array.from({ length: 80 }, (_, i) => {
      const t = i / 79;
      const a = -2.5 - t * 6.9;
      const grow = 0.96 + t * 0.1;
      return [cx + Math.cos(a) * rx * grow, cy + Math.sin(a) * ry * grow];
    });
  }

  function underline(r) {
    return Array.from({ length: 24 }, (_, i) => {
      const t = i / 23;
      return [r.x + t * r.w, r.y + r.h + 1 + Math.sin(t * 5) * 1.4 - t * 1.5];
    });
  }

  function curve([ax, ay], [bx, by], [cx, cy], [dx, dy]) {
    return Array.from({ length: 40 }, (_, i) => {
      const t = i / 39;
      const u = 1 - t;
      const mix = (a, b, c, d) => u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
      return [mix(ax, bx, cx, dx), mix(ay, by, cy, dy)];
    });
  }

  /** Shading from the bottom of `r` to the top without lifting the pen. */
  function shade(r, gap = 7) {
    const points = [];
    const rows = Math.max(1, Math.round(r.h / gap));
    for (let i = 0; i <= rows; i++) {
      const y = r.y + r.h - (r.h * i) / rows;
      points.push([r.x, y], [r.x + r.w, Math.max(r.y, y - gap * 0.6)]);
    }
    return points;
  }

  return { stroke, loop, underline, curve, shade, reduced };
})();

// Physical-page spacing. The page and row memberships are immutable. Only
// glyph origins and isotropic scales change. Model units and result are mm.
const InkSpacing = (() => {
  'use strict';
  const M = typeof PenModel !== 'undefined' ? PenModel : require('./model');
  const { clip, bounds } = M,
    mm = (n) => Math.round(n * 1000) / 1000;
  const box = () => ({ x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity });
  function include(b, x, y, u = x, v = y) {
    b.x1 = Math.min(b.x1, x, u);
    b.x2 = Math.max(b.x2, x, u);
    b.y1 = Math.min(b.y1, y, v);
    b.y2 = Math.max(b.y2, y, v);
  }
  const latin = /^[A-Za-z0-9./:%+\-]$/u,
    mark = /^[，、。；：！？,.!?;:）】》〉”’]$/u,
    open = /^[（【《〈“‘]$/u;
  const han = /^\p{Script=Han}$/u;
  // Keep the same margins for pages with similar text blocks. A sparse last
  // page retains its starting position instead of stretching down to the foot.
  function frame(page, cfg, lines) {
    let b = box();
    for (const l of lines)
      if (l.items.length) {
        const r = l.row;
        include(b, Math.min(r.x, l.b.x1), l.b.y1, Math.max(r.x + r.used, l.b.x2), l.b.y2);
      }
    for (const v of page.rules || []) include(b, ...v);
    for (const [x, y, w, h] of page.images || []) include(b, x, y, x + w, y + h);
    if (!Number.isFinite(b.x1)) return null;
    const pad = cfg.pen * 0.5 + 0.18,
      left = cfg.margin + pad,
      right = 210 - left,
      top = cfg.top + pad,
      bottom = Math.min(297, cfg.top + cfg.reach) - pad;
    const w = Math.max(0.001, b.x2 - b.x1),
      h = Math.max(0.001, b.y2 - b.y1),
      W = right - left,
      H = bottom - top;
    const sx = Math.min(1.135, W / w),
      sy = Math.min(1.165, H / h);
    const dx = clip(105 - sx * (w > W * 0.72 ? (b.x1 + b.x2) / 2 : 105), left - b.x1 * sx, right - b.x2 * sx);
    const usualTop = Math.min(b.y1, cfg.top + 0.048 * cfg.reach);
    let y0 = top + Math.min((H - h * sy) * 0.5, 1.7) + Math.max(0, b.y1 - usualTop) * sy;
    if (h > H * 0.8) y0 = top + (H - h * sy) * 0.44;
    const dy = clip(y0 - b.y1 * sy, top - b.y1 * sy, bottom - b.y2 * sy);
    return { sx, sy, dx, dy, X: (x) => x * sx + dx, Y: (y) => y * sy + dy };
  }
  // Each side of an explicit blank, a hand-fill slot or a large tab is an
  // anchor. In particular, never justify a short last line to the right margin.
  function runs(items, size) {
    const all = [];
    let run = null,
      prev;
    for (const g of items) {
      const space = prev && (g.src !== prev.src + prev.ch.length || g.b.x1 - prev.b.x2 > size * 1.13);
      if (!prev || space || g.miss || prev.miss) {
        run = [];
        all.push(run);
      }
      run.push(g);
      prev = g;
    }
    return all;
  }
  function gap(a, b, sx, pen, table) {
    const old = (b.b.x1 - a.b.x2) * sx,
      net = Math.max(0, old - pen);
    const latinPair = latin.test(a.ch) && latin.test(b.ch);
    const tight = mark.test(b.ch) || open.test(a.ch),
      after = mark.test(a.ch) || open.test(b.ch);
    const mixed = !latinPair && (latin.test(a.ch) || latin.test(b.ch));
    const both = han.test(a.ch) && han.test(b.ch);
    const nominal = latinPair ? 0.135 : tight ? 0.225 : after ? 0.84 : mixed ? 0.33 : table ? 0.38 : 0.4;
    // Retain the sample's rhythm, including its punctuation pauses. The reserve
    // comes from visually large holes in the same run, never from another row.
    const keep = latinPair ? 0.74 : tight ? 0.56 : after ? 0.69 : both ? 0.47 : 0.6;
    const min = pen + (latinPair ? 0.075 : tight ? 0.12 : after ? 0.28 : table ? 0.22 : 0.25);
    const ideal = Math.max(min, pen + net * keep + nominal * (1 - keep));
    return { min, ideal, old, weight: latinPair ? 0.17 : tight ? 0.42 : after ? 0.65 : 1 };
  }
  function spacing(a, available) {
    const sum = (key) => a.reduce((s, o) => s + o[key], 0);
    const base = sum('min'),
      target = sum('ideal'),
      weight = sum('weight');
    if (available <= base) {
      // In an unusually full row, stay inside the original run: no new overlap.
      const reserve = a.reduce((s, o) => s + Math.min(o.min, o.old), 0);
      const t = clip((available - reserve) / Math.max(0.00001, base - reserve), 0, 1);
      return a.map((o) => o.min + (Math.min(o.min, o.old) - o.min) * (1 - t));
    }
    if (available < target) {
      const t = (available - base) / Math.max(0.00001, target - base);
      return a.map((o) => o.min + t * (o.ideal - o.min));
    }
    return a.map((o) => o.ideal + ((available - target) * o.weight) / weight);
  }
  function move(g, k, ax, ay, x, y) {
    const X = (v) => mm(x + (v - ax) * k),
      Y = (v) => mm(y + (v - ay) * k);
    for (const path of g.paths)
      for (const p of path) {
        p[0] = X(p[0]);
        p[1] = Y(p[1]);
      }
    if (!g.miss) g.b = bounds(g.paths);
    else {
      const x1 = X(g.b.x1),
        x2 = X(g.b.x2),
        y1 = Y(g.b.y1),
        y2 = Y(g.b.y2);
      g.b = { x1, x2, y1, y2, w: x2 - x1, h: y2 - y1 };
    }
    g.cy = Y(g.cy);
  }
  function inCell(l, rules) {
    const cy = (l.b.y1 + l.b.y2) / 2;
    let left = -Infinity,
      right = Infinity;
    for (const [x, y, u, v] of rules) {
      if (Math.abs(x - u) > 0.02 || Math.min(y, v) > cy || Math.max(y, v) < cy) continue;
      if (x <= l.b.x1 + 0.02) left = Math.max(left, x);
      if (x >= l.b.x2 - 0.02) right = Math.min(right, x);
    }
    return Number.isFinite(left) && Number.isFinite(right) ? { left, right } : null;
  }
  function arrange(l, f, cfg, rules, lines) {
    const { row: r, items, b } = l,
      { sx, sy, X, Y } = f;
    const cy = (b.y1 + b.y2) / 2,
      cell = inCell(l, rules),
      title = !!r.fromLine;
    // The heading from a photo is a single drawing, including its joins.
    const k = Math.min(sx, sy, title ? sx : 1 + Math.max(0, sx - 1) * 0.89);
    if (title) {
      const cx = (b.x1 + b.x2) / 2;
      for (const g of items) move(g, k, cx, cy, X(cx), Y(cy));
    } else {
      // Bounded extra tracking for left-aligned text in a wide table cell.
      // Never expand a centred label, interfere with a neighbouring text run,
      // or borrow the space designated for a missing character.
      let stretch = 0;
      if (
        cell &&
        items.length >= 6 &&
        !items.some((t) => t.miss) &&
        r.x - cell.left < r.size * 0.85 &&
        !lines.some(
          (o) =>
            o !== l &&
            o.items.length &&
            o.b.x1 > b.x2 &&
            o.b.x1 < cell.right &&
            o.b.y1 < b.y2 &&
            o.b.y2 > b.y1
        )
      ) {
        const room = X(cell.right) - 1.08 - cfg.pen * 0.5 - X(b.x2);
        stretch = clip(room / Math.max(0.001, X(b.x2) - X(b.x1)), 0, 0.034);
      }
      const mapX = (v) => X(v) + (v - b.x1) * sx * stretch;
      for (const block of runs(items, r.size)) {
        const first = block[0].b,
          last = block.at(-1).b;
        if (block.length === 1) {
          const cx = (first.x1 + first.x2) / 2;
          move(block[0], k, cx, cy, mapX(cx), Y(cy));
          continue;
        }
        const gaps = block.slice(1).map((g, i) => gap(block[i], g, sx * (1 + stretch), cfg.pen, !!cell));
        const span = mapX(last.x2) - mapX(first.x1);
        const width = block.reduce((n, g) => n + g.b.w, 0);
        const hasRoom = span - gaps.reduce((n, g) => n + g.min, 0);
        // On extra-broad pens, reserve the ink radius even in narrow number runs.
        const floor = k * clip(0.978 - 1.18 * Math.max(0, cfg.pen - 0.5), 0.59, 0.978);
        const scale = width > 0 ? clip(hasRoom / width, floor, k) : k;
        const spaces = spacing(gaps, span - width * scale);
        let x = mapX(first.x1);
        for (let [i, g] of block.entries()) {
          const w = g.b.w;
          move(g, scale, g.b.x1, cy, x, Y(cy));
          x += scale * w + (spaces[i] ?? 0);
        }
      }
    }
    r.size *= k;
    r.x = X(r.x);
    r.used *= sx;
    r.y = Y(r.y);
    r.minY = Infinity;
    r.maxY = -Infinity;
    for (const g of items) {
      r.minY = Math.min(r.minY, g.b.y1);
      r.maxY = Math.max(r.maxY, g.b.y2);
    }
    return k;
  }
  function apply(page, cfg) {
    const lines = page.rows.map((row) => ({ row, b: box(), items: [] }));
    for (const g of page.items)
      if (!g.rule) {
        const line = lines[g.row],
          b = g.b;
        line.items.push(g);
        include(line.b, b.x1, b.y1, b.x2, b.y2);
      }
    const f = frame(page, cfg, lines);
    if (!f) return page;
    const { X, Y, sx, sy, dx, dy } = f,
      ks = [];
    for (const l of lines) {
      if (!l.items.length) {
        const r = l.row;
        r.x = X(r.x);
        r.used *= sx;
        r.minY = r.maxY = r.y = Y(r.y);
        r.size *= Math.min(sx, sy);
        continue;
      }
      const k = arrange(l, f, cfg, page.rules || [], lines);
      if (!l.row.fromLine) ks.push(k);
    }
    for (const g of page.items)
      if (g.rule) {
        for (const path of g.paths)
          for (const pt of path) {
            pt[0] = mm(X(pt[0]));
            pt[1] = mm(Y(pt[1]));
          }
        g.b = bounds(g.paths);
      }
    page.rules = (page.rules || []).map(([x, y, u, v]) => [mm(X(x)), mm(Y(y)), mm(X(u)), mm(Y(v))]);
    page.images = (page.images || []).map(([x, y, w, h]) => [X(x), Y(y), w * sx, h * sy]);
    page.dx = (page.dx || 0) * sx + dx;
    page.dy = (page.dy || 0) * sy + dy;
    page.spacing = { sx, sy, k: ks[0] || Math.min(sx, sy), sourceScale: page.scale || 1 };
    page.scale = (page.scale || 1) * page.spacing.k;
    return page;
  }
  return { apply };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = InkSpacing;

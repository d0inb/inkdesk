// A4 ink margins in mm. Geometry is always rebuilt from the unedited sheet.
// Do not stretch the pen strokes, change the writing order or rasterise letters.
const InkFrame = (() => {
  'use strict';
  const P = typeof Paper !== 'undefined' ? Paper : require('../layout/paper');
  const mm = (n) => Math.round(n * 1000) / 1000;
  const sides = ['left', 'right', 'top', 'bottom'];
  const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
  const horizontal = (id) => id === 'left' || id === 'right';
  const size = (id) => (horizontal(id) ? 210 : 297);
  const minimum = (id) => (horizontal(id) ? 120 : 175);
  const outer = (b) => Object.fromEntries(sides.map((s) => [s, b[s]]));
  const visible = (g) => !g.rule && !g.miss && g.paths?.length;
  const span = (b, id) => mm(size(id) - b[id] - b[opposite[id]]);
  function limits(b, id, origin = b) {
    // Sparse documents can already be smaller than the normal minimum.
    // Do not jump to a full page on first drag or force a short last page to grow.
    const dim = span(origin, id),
      floor = dim >= minimum(id) ? minimum(id) : Math.max(0.001, mm(dim * 0.68));
    return { min: 5, max: Math.max(5, mm(size(id) - b[opposite[id]] - floor)), floor };
  }
  function data(pg, ignore) {
    const rows = pg.rows.map((r) => ({
      x1: Infinity,
      x2: -Infinity,
      y1: Infinity,
      y2: -Infinity,
      photo: !!r.fromLine,
      hidden: ignore.has(r.index),
      size: r.size,
      marks: [],
    }));
    const X = [],
      Y = [];
    let x1 = Infinity,
      x2 = -Infinity,
      y1 = Infinity,
      y2 = -Infinity;
    for (const g of pg.items) {
      if (!g.rule) rows[g.row].marks.push(g);
      if (!visible(g)) continue;
      const r = rows[g.row],
        b = g.b;
      r.x1 = Math.min(r.x1, b.x1);
      r.x2 = Math.max(r.x2, b.x2);
      r.y1 = Math.min(r.y1, b.y1);
      r.y2 = Math.max(r.y2, b.y2);
      if (r.hidden) continue;
      if (!r.photo) X.push({ c: (b.x1 + b.x2) / 2, r: b.w / 2 });
      x1 = Math.min(x1, b.x1);
      x2 = Math.max(x2, b.x2);
      y1 = Math.min(y1, b.y1);
      y2 = Math.max(y2, b.y2);
    }
    for (const [i, r] of rows.entries()) {
      if (!isFinite(r.x1)) {
        r.cx = pg.rows[i].x + pg.rows[i].used / 2;
        r.cy = pg.rows[i].y;
        continue;
      }
      r.cx = (r.x1 + r.x2) / 2;
      r.cy = (r.y1 + r.y2) / 2;
      if (r.hidden) continue;
      if (r.photo) X.push({ c: r.cx, r: (r.x2 - r.x1) / 2 });
      r.axis = { c: r.cy, r: (r.y2 - r.y1) / 2 };
      Y.push(r.axis);
    }
    return { rows, X, Y, x1, x2, y1, y2 };
  }
  // Treat a line as ink and adjustable whitespace. The mapped endpoints
  // determine its span. Only the shortfall left after using the available
  // whitespace can change the dimensions of the handwriting.
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  function roomForRows(rows, page, pen, X, Y, frame, rx, ry) {
    const list = rows.filter((r) => Number.isFinite(r.x1)),
      guard = pen * 0.5 + 0.008;
    const gap = (d, s) => (d >= pen - 0.001 && s < 1 ? guard : Math.min(Math.max(0, d * s * 0.5), guard));
    for (const a of list) {
      let t = frame.top,
        b = frame.bottom,
        l = frame.left,
        u = frame.right;
      const constrain = (x1, y1, x2, y2, fence = false) => {
        const horizontal = Math.max(a.x1 - x2, x1 - a.x2);
        const vertical = Math.max(a.y1 - y2, y1 - a.y2);
        // Separate columns horizontally and stacked lines vertically. The
        // nearest fence on each side also bounds any intact, wide heading.
        if (horizontal < pen + 0.06 && vertical >= -0.0005) {
          if (y2 <= a.y1 + 0.0005)
            t = Math.max(t, fence ? Y(y2) + guard : Y((y2 + a.y1) / 2) + gap(a.y1 - y2, ry));
          if (y1 >= a.y2 - 0.0005)
            b = Math.min(b, fence ? Y(y1) - guard : Y((y1 + a.y2) / 2) - gap(y1 - a.y2, ry));
        }
        if (vertical < pen + 0.06 && horizontal >= -0.0005) {
          if (x2 <= a.x1 + 0.0005)
            l = Math.max(l, fence ? X(x2) + guard : X((x2 + a.x1) / 2) + gap(a.x1 - x2, rx));
          if (x1 >= a.x2 - 0.0005)
            u = Math.min(u, fence ? X(x1) - guard : X((x1 + a.x2) / 2) - gap(x1 - a.x2, rx));
        }
      };
      for (const b of list) if (b !== a) constrain(b.x1, b.y1, b.x2, b.y2);
      for (const [x, y, w, h] of page.images || []) constrain(x, y, x + w, y + h, true);
      for (const [x, y, z, v] of page.rules || []) {
        if (Math.abs(y - v) < 0.02 || Math.abs(x - z) < 0.02)
          constrain(Math.min(x, z), Math.min(y, v), Math.max(x, z), Math.max(y, v), true);
      }
      if (a.hidden) {
        t = Math.min(Y(a.y1), t);
        b = Math.max(Y(a.y2), b);
        l = Math.min(X(a.x1), l);
        u = Math.max(X(a.x2), u);
      }
      a.slot = { l, u, t, b };
    }
  }
  function distributeRun(run, x1, x2, limit, local, pen) {
    const span = x2 - x1;
    let width = 0,
      required = 0,
      spare = 0;
    const gaps = [];
    for (const [i, g] of run.entries()) {
      width += g.b.w;
      if (!i) continue;
      const before = run[i - 1],
        space = g.b.x1 - before.b.x2;
      // Retain the rhythm of the existing hand even at the tight end. Wider
      // pauses yield more of their space than an already close pair.
      const low = Math.min(space, pen + 0.012 + clamp((space - pen) * 0.055, 0, 0.046));
      const extra = space - low;
      required += low;
      spare += extra;
      gaps.push({ low, extra });
    }
    const k = Math.min(limit, (span - required) / Math.max(width, 1e-8));
    if (!(k > 0.05)) throw Error('这行已没有可压缩的字距。');
    const room = Math.max(0, span - width * k - required);
    let x = x1;
    for (const [i, g] of run.entries()) {
      local.set(g, { k, ox: x - k * g.b.x1 });
      x += k * g.b.w;
      if (i < gaps.length) {
        const q = gaps[i];
        x += q.low + (spare > 1e-8 ? (room * q.extra) / spare : room / gaps.length);
      }
    }
    return k;
  }
  function fitInk(rows, page, cfg, frame, rx, ry, X, Y, origin) {
    const pen = cfg.pen,
      local = new Map(),
      grow = Math.max(1, Math.min(rx, ry));
    roomForRows(rows, page, pen, X, Y, frame, rx, ry);
    for (const r of rows) {
      r.k = Math.min(rx, ry);
      r.lineY = Y(r.cy);
      if (!r.slot) {
        for (const g of r.marks) local.set(g, { k: r.k, ox: X(g.b.x1) - r.k * g.b.x1 });
        continue;
      }
      const { l, u, t, b } = r.slot;
      const width = r.x2 - r.x1,
        height = r.y2 - r.y1;
      const lockTop = !r.hidden && r.y1 === origin.y1,
        lockBottom = !r.hidden && r.y2 === origin.y2;
      const lockLeft = !r.hidden && r.x1 === origin.x1,
        lockRight = !r.hidden && r.x2 === origin.x2;
      let limit = Math.min(grow, (b - t) / Math.max(0.001, height));
      if (lockTop && lockBottom) limit = ry;
      const place = (seq, a, z, lo, hi) => {
        // A single sample has no internal spacing. Translate it into the
        // available space without changing it, unless both edges bind.
        let k = Math.min(limit, (hi - lo) / Math.max(0.001, z - a), r.photo ? Math.max(rx, ry) : Infinity);
        let x = clamp(X((a + z) * 0.5) - k * (z - a) * 0.5, lo, hi - k * (z - a));
        const left = lockLeft && a === r.x1,
          right = lockRight && z === r.x2;
        if (left && right) k = rx;
        if (left) x = frame.left;
        else if (right) x = frame.right - k * (z - a);
        if (!(k > 0.05)) throw Error('笔迹已接近分栏边界。');
        for (const g of seq) local.set(g, { k, ox: x - k * a });
        return k;
      };
      if (r.photo) r.k = place(r.marks, r.x1, r.x2, l, u);
      else {
        // A blank or a tab is a position in the document, not loose tracking.
        // It remains a fixed divider even when letters on either side move.
        const groups = [];
        let prev, group;
        for (const g of r.marks) {
          if (
            !prev ||
            !visible(g) ||
            !visible(prev) ||
            g.src !== prev.src + prev.ch.length ||
            g.b.x1 - prev.b.x2 > Math.max(7, (r.size || 6) * 1.13)
          ) {
            group = [];
            groups.push(group);
          }
          group.push(g);
          prev = g;
        }
        let total = 0,
          n = 0;
        for (const [j, seq] of groups.entries()) {
          const first = seq[0],
            last = seq.at(-1),
            a = first.b.x1,
            z = last.b.x2;
          if (!visible(first)) {
            const k = Math.min(rx, limit);
            local.set(first, { k, ox: X((a + z) / 2) - (k * (a + z)) / 2 });
            continue;
          }
          let lo = Math.max(l, X(a)),
            hi = Math.min(u, X(z)),
            k;
          const left = groups[j - 1]?.at(-1),
            right = groups[j + 1]?.[0];
          if (left) lo = Math.max(lo, X(left.b.x2) + (visible(left) ? pen : pen / 2) + 0.006);
          if (right) hi = Math.min(hi, X(right.b.x1) - (visible(right) ? pen : pen / 2) - 0.006);
          if (lockLeft && a === r.x1) lo = frame.left;
          if (lockRight && z === r.x2) hi = frame.right;
          if (seq.length === 1) {
            const boundA = left ? Math.max(l, X((left.b.x2 + a) * 0.5) + pen * 0.5 + 0.006) : l;
            const boundZ = right ? Math.min(u, X((right.b.x1 + z) * 0.5) - pen * 0.5 - 0.006) : u;
            k = place(seq, a, z, boundA, boundZ);
          } else k = distributeRun(seq, lo, hi, limit, local, pen);
          total += k * seq.length;
          n += seq.length;
        }
        r.k = n ? total / n : limit;
      }
      let low = Infinity,
        high = -Infinity;
      for (const g of r.marks)
        if (visible(g)) {
          const { k } = local.get(g);
          low = Math.min(low, k * (g.b.y1 - r.cy));
          high = Math.max(high, k * (g.b.y2 - r.cy));
        }
      r.lineY = clamp(Y(r.cy), t - low, b - high);
      if (lockTop) r.lineY = frame.top - low;
      if (lockBottom) r.lineY = frame.bottom - high;
      if (lockTop && lockBottom && Math.abs(high - low - (frame.bottom - frame.top)) > 0.0005)
        throw Error('单行笔迹没有足够的行间空白来固定上下边距。');
    }
    return local;
  }

  function resize(page, cfg, target, omissions) {
    const pen = cfg.pen,
      pad = pen / 2;
    const hidden = new Set(omissions || page.rows.filter((r) => r.omitted).map((r) => r.index));
    const basis = new Set(target.omitted || []);
    let { rows, X, Y, x1, x2, y1, y2 } = data(page, basis);
    if (!X.length || !Y.length) return page;
    const w = 210 - target.left - target.right - pen,
      h = 297 - target.top - target.bottom - pen;
    if (!sides.every((d) => Number.isFinite(target[d])) || w <= 0 || h <= 0)
      throw Error('请检查纸面上四边之间的距离。');
    const rx = w / Math.max(0.000001, x2 - x1),
      ry = h / Math.max(0.000001, y2 - y1);
    const frame = {
      left: target.left + pad,
      right: 210 - target.right - pad,
      top: target.top + pad,
      bottom: 297 - target.bottom - pad,
    };
    const tx = (v) => frame.left + (v - x1) * rx,
      ty = (v) => frame.top + (v - y1) * ry;
    const local = fitInk(rows, page, cfg, frame, rx, ry, tx, ty, { x1, x2, y1, y2 });
    const k = Math.min(rx, ry);
    const inkOrigin = {
      left: mm(x1 - pad),
      right: mm(210 - x2 - pad),
      top: mm(y1 - pad),
      bottom: mm(297 - y2 - pad),
    };
    const out = {
      ...page,
      inkFrame: outer(target),
      inkOrigin,
      items: [],
      paths: [],
      rows: [],
      dx: tx(page.dx || 0),
      dy: ty(page.dy || 0),
      scale: (page.scale || 1) * k,
      rules: (page.rules || []).map(([a, b, c, d]) => [mm(tx(a)), mm(ty(b)), mm(tx(c)), mm(ty(d))]),
      images: (page.images || []).map(([a, b, u, v]) => [tx(a), ty(b), u * rx, v * ry]),
    };
    for (const r of page.rows) {
      const line = {
        ...r,
        x: tx(r.x),
        used: r.used * rx,
        y: rows[r.index].lineY + (r.y - rows[r.index].cy) * rows[r.index].k,
        size: r.size * (rows[r.index].k ?? k),
        count: 0,
        minY: Infinity,
        maxY: -Infinity,
      };
      if (hidden.has(r.index)) line.omitted = true;
      else delete line.omitted;
      out.rows.push(line);
    }
    for (const g of page.items) {
      if (g.rule || hidden.has(g.row)) continue;
      const r = rows[g.row],
        b = g.b,
        { ox, k } = local.get(g),
        oy = r.lineY - k * r.cy;
      const paths = g.paths.map((path) => path.map((pt) => [mm(ox + pt[0] * k), mm(oy + pt[1] * k)]));
      const a = mm(ox + b.x1 * k),
        c = mm(ox + b.x2 * k),
        t = mm(oy + b.y1 * k),
        d = mm(oy + b.y2 * k);
      const item = {
        ...g,
        b: { x1: a, x2: c, y1: t, y2: d, w: c - a, h: d - t },
        cy: mm(oy + g.cy * k),
        paths,
      };
      out.items.push(item);
      out.paths.push(...paths);
      const line = out.rows[g.row];
      line.count++;
      line.minY = Math.min(line.minY, t);
      line.maxY = Math.max(line.maxY, d);
    }
    for (const r of out.rows) if (!r.count) r.minY = r.maxY = r.y;
    // A placeholder is a reserved writing position. It never determines the
    // physical edge and is never passed to the pen or counted as an ink stroke.
    const ink = out.items.filter(visible),
      measure = P.stats({ items: ink }, { ...cfg, margin: 5, shiftX: 0, top: 5, reach: 287 });
    const b = measure.b;
    Object.assign(out, measure, { items: out.items });
    out.fit =
      !!out.penRuns &&
      b.x1 - pad >= 5 - 0.001 &&
      b.x2 + pad <= 205 + 0.001 &&
      b.y1 - pad >= 5 - 0.001 &&
      b.y2 + pad <= 292 + 0.001;
    return out;
  }
  return { resize, outer, sides, span, limits, opposite, horizontal, minimum, size, mm };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = InkFrame;

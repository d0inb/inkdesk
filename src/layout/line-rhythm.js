// Move a row's finished strokes together, in thousandths of a millimetre.
// Always run before omissions and pins so they cannot change another row.
const InkLineRhythm = (() => {
  'use strict';
  const M = typeof PenModel !== 'undefined' ? PenModel : require('./model');
  const { random, clip } = M;
  const units = (mm) => Math.floor(Math.max(0, mm) * 1000 + 1e-8);
  const nearX = (a, b, pad) => a.x1 < b.x2 + pad && b.x1 < a.x2 + pad;
  function lock(l) {
    l.lo = l.hi = 0;
  }
  // Keep narrow gaps at least as open as they were. In wider ones retain
  // roughly half the air, with a small absolute reserve for pen thickness.
  function room(gap) {
    return units(Math.min(gap * 0.52, gap - 0.44));
  }
  function block(l, b, pad) {
    if (!nearX(l, b, pad)) return;
    if (b.y2 <= l.y1) l.lo = Math.max(l.lo, -room(l.y1 - b.y2 - pad));
    else if (b.y1 >= l.y2) l.hi = Math.min(l.hi, room(b.y1 - l.y2 - pad));
    else lock(l);
  }
  function inTable(l, rules) {
    const y = l.r.y,
      x = (l.x1 + l.x2) * 0.5;
    let left = false,
      right = false;
    for (const [a, b, c, d] of rules) {
      if (Math.abs(a - c) > 0.02 || y < Math.min(b, d) || y > Math.max(b, d)) continue;
      if (a < x) left = true;
      else right = true;
      if (left && right) return true;
    }
    return false;
  }
  function prepare(page, limit, pen) {
    const lines = page.rows.map((r) => ({
      r,
      ink: [],
      blanks: [],
      next: [],
      x1: Infinity,
      x2: -Infinity,
      y1: Infinity,
      y2: -Infinity,
      lo: -limit,
      hi: limit,
    }));
    const fixed = [],
      rules = page.rules || [];
    let top = Infinity,
      bottom = -Infinity;
    for (const g of page.items) {
      const b = g.b;
      if (g.rule) {
        if (!rules.length) fixed.push({ b, pad: pen });
        continue;
      }
      const l = lines[g.row];
      if (g.miss || !g.paths.length) {
        l.blanks.push(b);
        fixed.push({ b, pad: pen * 0.5, own: l });
        continue;
      }
      if (g.fromLine) lock(l);
      l.ink.push(g);
      l.x1 = Math.min(l.x1, b.x1);
      l.x2 = Math.max(l.x2, b.x2);
      l.y1 = Math.min(l.y1, b.y1);
      l.y2 = Math.max(l.y2, b.y2);
      top = Math.min(top, b.y1);
      bottom = Math.max(bottom, b.y2);
    }
    for (const [x, y, u, v] of rules)
      fixed.push({
        b: { x1: Math.min(x, u), x2: Math.max(x, u), y1: Math.min(y, v), y2: Math.max(y, v) },
        pad: pen,
      });
    for (const [x, y, w, h] of page.images || [])
      fixed.push({ b: { x1: x, x2: x + w, y1: y, y2: y + h }, pad: pen * 0.5 });
    const rows = lines.filter((l) => l.ink.length).sort((a, b) => a.y1 - b.y1);
    for (const l of rows) {
      const r = l.r;
      if (
        l.y1 === top ||
        l.y2 === bottom ||
        r.fromLine ||
        r.kind === 'title' ||
        r.kind === 'sub' ||
        inTable(l, rules)
      ) {
        lock(l);
        continue;
      }
      l.lo = Math.max(l.lo, -units(l.y1 - top));
      l.hi = Math.min(l.hi, units(bottom - l.y2));
      for (const { b, pad, own } of fixed) {
        if (own === l && !l.ink.some((g) => nearX(g.b, b, pad))) continue;
        block(l, b, pad);
      }
    }
    // Each edge caps only contraction, so a closely spaced group can still
    // move as a unit. Consider all overlapping columns, including split rows.
    for (let i = 0; i < rows.length; i++) {
      const a = rows[i];
      for (let j = i + 1; j < rows.length; j++) {
        const b = rows[j],
          gap = b.y1 - a.y2 - pen;
        if (room(gap) >= 2 * limit) break;
        if (!nearX(a, b, pen)) continue;
        if (b.y1 < a.y2) {
          lock(a);
          lock(b);
          continue;
        }
        a.next.push({ b, slack: room(gap) });
      }
    }
    return rows;
  }
  function plan(rows, limit, R) {
    // Short, loosely linked changes. Start a new run at a fixed heading.
    let previous = 0;
    for (const l of rows) {
      for (const { b, slack } of l.next) b.lo = Math.max(b.lo, l.lo - slack);
      const z = 0.78 * R.n() + 0.22 * previous;
      previous = l.r.fromLine ? 0 : z;
      l.wish = Math.round(limit * z * (1.42 - 0.42 * Math.abs(z)));
    }
    for (let i = rows.length - 1; i >= 0; i--) {
      const l = rows[i];
      for (const { b, slack } of l.next) l.hi = Math.min(l.hi, b.hi + slack);
      l.up = l.down = clip(l.wish, l.lo, l.hi);
    }
    // Both directional solutions respect all fixed intervals and pairwise
    // clearances. Their midpoint shares the correction without favouring a side.
    for (const l of rows) for (const { b, slack } of l.next) b.down = Math.max(b.down, l.down - slack);
    for (let i = rows.length - 1; i >= 0; i--) {
      const l = rows[i];
      for (const { b, slack } of l.next) l.up = Math.min(l.up, b.up + slack);
    }
  }
  function move(l) {
    const d = Math.round((l.up + l.down) * 0.5);
    if (!d) return;
    const Y = (y) => (Math.round(y * 1000) + d) / 1000;
    const r = l.r;
    r.y += d / 1000;
    r.minY = Infinity;
    r.maxY = -Infinity;
    for (const g of l.ink) {
      for (const path of g.paths) for (const pt of path) pt[1] = Y(pt[1]);
      g.b.y1 = Y(g.b.y1);
      g.b.y2 = Y(g.b.y2);
      g.b.h = g.b.y2 - g.b.y1;
      g.cy += d / 1000;
      r.minY = Math.min(r.minY, g.b.y1);
      r.maxY = Math.max(r.maxY, g.b.y2);
    }
    for (const b of l.blanks) {
      r.minY = Math.min(r.minY, b.y1);
      r.maxY = Math.max(r.maxY, b.y2);
    }
  }
  function apply(page, cfg) {
    const v = cfg?.variation;
    if (v?.enabled !== true || !Number.isFinite(v.lineMax) || v.lineMax <= 0) return page;
    const limit = units(Math.min(v.lineMax, 1.8));
    if (!limit || page.rows.length < 2) return page;
    const seed =
      cfg.seed ^ Math.imul(page.number ?? (page.id ?? 0) + 1, 0x45d9f3b) ^ Math.imul(v.roll || 0, 0x17a17925);
    const rows = prepare(page, limit, cfg.pen ?? 0.32);
    plan(rows, limit, random(seed ^ 0x51a734c9));
    for (const l of rows) move(l);
    return page;
  }
  return { apply };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = InkLineRhythm;

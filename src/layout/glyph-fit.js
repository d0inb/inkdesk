// Post-layout edits in physical millimetres. Glyphs share a pen, not an
// advance width. Keep line membership, source offsets and stroke order intact.
const GlyphFit = (() => {
  'use strict';
  const P = typeof Paper !== 'undefined' ? Paper : require('./paper');
  const M = typeof PenModel !== 'undefined' ? PenModel : require('./model');
  const mm = (x) => Math.round(x * 1000) / 1000;
  const ceil = (x) => Math.ceil(x * 1000 - 1e-7) / 1000,
    floor = (x) => -ceil(-x);
  const clip = (x, a, b) => Math.max(a, Math.min(b, x));
  const cx = (b) => (b.x1 + b.x2) * 0.5,
    cy = (b) => (b.y1 + b.y2) * 0.5;
  const gap = (a, b) => Math.max(a.x1 - b.x2, b.x1 - a.x2, a.y1 - b.y2, b.y1 - a.y2);
  const ink = (g) => !g.rule && !g.miss && g.paths?.length;
  const eps = 1e-8;

  // Exact distance for two polylines with round caps. Only boxes that could
  // actually touch need a segment test. The closest points anchor photo joins.
  function segments(s) {
    if (s.segments) return s.segments;
    const out = [];
    for (const path of paths(s))
      for (let i = 1; i < path.length; i++) {
        const [x, y] = path[i - 1],
          [u, v] = path[i];
        out.push({
          x,
          y,
          u,
          v,
          dx: u - x,
          dy: v - y,
          x1: Math.min(x, u),
          x2: Math.max(x, u),
          y1: Math.min(y, v),
          y2: Math.max(y, v),
        });
      }
    return (s.segments = out);
  }
  function closest(a, b, r, first = false) {
    let best = r * r,
      hit = null;
    if (gap(a.b, b.b) > r) return null;
    function point(x, y, s, reverse) {
      const t = clip(((x - s.x) * s.dx + (y - s.y) * s.dy) / (s.dx * s.dx + s.dy * s.dy || 1), 0, 1);
      const u = s.x + t * s.dx,
        v = s.y + t * s.dy,
        d = (u - x) ** 2 + (v - y) ** 2;
      if (d < best) {
        best = d;
        hit = reverse ? { x: u, y: v, u: x, v: y, d } : { x, y, u, v, d };
      }
    }
    const right = segments(b);
    for (const p of segments(a))
      for (const q of right) {
        if (p.x1 - q.x2 > r || q.x1 - p.x2 > r || p.y1 - q.y2 > r || q.y1 - p.y2 > r) continue;
        const det = p.dx * q.dy - p.dy * q.dx;
        if (det) {
          const x = q.x - p.x,
            y = q.y - p.y,
            t = (x * q.dy - y * q.dx) / det,
            w = (x * p.dy - y * p.dx) / det;
          if (t >= 0 && t <= 1 && w >= 0 && w <= 1) {
            const u = p.x + t * p.dx,
              v = p.y + t * p.dy;
            return { x: u, y: v, u, v, d: 0 };
          }
        }
        point(p.x, p.y, q, false);
        point(p.u, p.v, q, false);
        point(q.x, q.y, p, true);
        point(q.u, q.v, p, true);
        if (hit && (first || best === 0)) return hit;
      }
    return hit;
  }

  // Transform from the original vertices on every trial, rounding once to
  // the same 0.001 mm grid as SVG. A size change never changes pen diameter.
  // Break half-micron ties symmetrically. Rounding both ends towards +∞
  // would shift the actual centre up to 0.0005 mm past the slider limit.
  function coordinate(center, delta) {
    const n = (center + delta) * 1000;
    return (delta > 0 ? Math.ceil(n - 0.5 - 1e-8) : Math.floor(n + 0.5 + 1e-8)) / 1000;
  }
  const X = (s, x) => coordinate(s.entry.x + s.dx, (x - s.entry.x) * s.k);
  const Y = (s, y) => coordinate(s.entry.y + s.dy, (y - s.entry.y) * s.k);
  function paths(s) {
    return (s.paths ??= s.entry.g.paths.map((p) => p.map(([x, y]) => [X(s, x), Y(s, y)])));
  }
  function place(e, k, dx, dy, previous = false) {
    const w = e.g.b.w * 0.5,
      h = e.g.b.h * 0.5,
      z = e.room;
    k = Math.min(k, w ? (z.x2 - z.x1) / (2 * w) : Infinity, h ? (z.y2 - z.y1) / (2 * h) : Infinity);
    if (k < 0.6 - eps) return null;
    // Never reverse an explicit direction or move farther than requested.
    // With no request on an axis it may yield some room to a larger shape.
    const x = previous ? 0 : e.want.dx,
      y = previous ? 0 : e.want.dy;
    const l = Math.max(x ? Math.min(x, 0) : -3, z.x1 + w * k - e.x),
      r = Math.min(x ? Math.max(x, 0) : 3, z.x2 - w * k - e.x);
    const t = Math.max(y ? Math.min(y, 0) : -3, z.y1 + h * k - e.y, e.minY - e.y);
    const b = Math.min(y ? Math.max(y, 0) : 3, z.y2 - h * k - e.y, e.maxY - e.y);
    if (l > r + eps || t > b + eps) return null;
    const s = { entry: e, k, dx: clip(dx, l, r), dy: clip(dy, t, b) };
    const a = e.g.b;
    s.b = { x1: X(s, a.x1), x2: X(s, a.x2), y1: Y(s, a.y1), y2: Y(s, a.y2) };
    return s;
  }
  function request(g, edits, offset) {
    if (!ink(g) || !Number.isSafeInteger(g.src) || g.src < offset) return null;
    const edit = edits[g.src - offset];
    if (!edit || edit.ch !== g.ch) return null;
    const val = (n, a, b, d) => (Number.isFinite(n) ? clip(n, a, b) : d);
    const dx = val(edit.dx, -3, 3, 0),
      dy = val(edit.dy, -3, 3, 0),
      k = val(edit.size, 60, 150, 100) / 100;
    const ord = Number.isSafeInteger(edit.ord) && edit.ord >= 0 ? edit.ord : 0;
    return dx || dy || k !== 1 ? { dx, dy, k, ord } : null;
  }
  function area(page, cfg) {
    const a = P.horizontal(cfg),
      f = page.inkFrame,
      r = cfg.pen / 2;
    return {
      x1: ceil((f ? f.left : a.x1) + r),
      x2: floor((f ? 210 - f.right : a.x2) - r),
      y1: ceil((f ? f.top : cfg.top) + r),
      y2: floor((f ? 297 - f.bottom : Math.min(297, cfg.top + cfg.reach)) - r),
    };
  }
  function rowsOf(page) {
    const rows = page.rows.map((r) => ({ x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity, y: r.y }));
    for (const g of page.items)
      if (!g.rule) {
        const r = rows[g.row],
          b = g.b;
        r.x1 = Math.min(r.x1, b.x1);
        r.x2 = Math.max(r.x2, b.x2);
        r.y1 = Math.min(r.y1, b.y1);
        r.y2 = Math.max(r.y2, b.y2);
      }
    return rows;
  }
  // Blank slots, printed or invisible cell borders, image reservations and
  // neighbouring columns are hard limits. Preserve pre-existing overhangs,
  // without allowing any other glyph to inherit them.
  function space(e, frame, rows, page, pen, blanks) {
    const b = e.g.b,
      row = rows[e.g.row],
      z = { ...frame },
      pad = pen / 2;
    const zone = {
      x1: b.x1 - 3 - b.w * 0.25,
      x2: b.x2 + 3 + b.w * 0.25,
      y1: b.y1 - 3 - b.h * 0.25,
      y2: b.y2 + 3 + b.h * 0.25,
    };
    const above = (y) => (z.y2 = Math.min(z.y2, y)),
      below = (y) => (z.y1 = Math.max(z.y1, y));
    const left = (x) => (z.x2 = Math.min(z.x2, x)),
      right = (x) => (z.x1 = Math.max(z.x1, x));
    for (const other of rows) {
      if (other === row || !Number.isFinite(other.x1)) continue;
      const horizontal = Math.max(row.x1 - other.x2, other.x1 - row.x2);
      const vertical = Math.max(row.y1 - other.y2, other.y1 - row.y2);
      if (horizontal >= 0 && vertical < pen) {
        if (row.x1 >= other.x2) right((row.x1 + other.x2 + pen) / 2);
        else left((other.x1 + row.x2 - pen) / 2);
      } else if (horizontal < 0 && Math.abs(row.y - other.y) > 0.25) {
        // The centre must remain in its own line, even for an isolated dot
        // that could pass all the way through a gap between neighbours.
        const mid = (other.y + row.y) / 2;
        if (other.y < row.y) e.minY = Math.max(e.minY, Math.min(e.y, mid));
        else e.maxY = Math.min(e.maxY, Math.max(e.y, mid));
      }
    }
    for (const g of blanks) {
      const q = g.b;
      if (g.row === e.g.row) {
        if (e.x < cx(q)) left(q.x1 - pad);
        else right(q.x2 + pad);
      } else if (gap(zone, q) <= pad) {
        if (b.y2 <= q.y1) above(q.y1 - pad);
        else if (b.y1 >= q.y2) below(q.y2 + pad);
        else if (e.x < cx(q)) left(q.x1 - pad);
        else right(q.x2 + pad);
      }
    }
    for (const [x, y, w, h] of page.images || []) {
      const sides = [x - row.x2, row.x1 - x - w, y - row.y2, row.y1 - y - h];
      switch (sides.indexOf(Math.max(...sides))) {
        case 0:
          left(x - pad);
          break;
        case 1:
          right(x + w + pad);
          break;
        case 2:
          above(y - pad);
          break;
        case 3:
          below(y + h + pad);
          break;
      }
    }
    const guard = page.items.some((g) => g.rule) ? pen : pad;
    for (const [x, y, u, v] of page.rules || []) {
      if (Math.abs(x - u) < 0.002 && Math.min(y, v) - guard <= zone.y2 && Math.max(y, v) + guard >= zone.y1) {
        if (e.x < x) left(Math.min(x, u) - guard);
        else right(Math.max(x, u) + guard);
      } else if (
        Math.abs(y - v) < 0.002 &&
        Math.min(x, u) - guard <= zone.x2 &&
        Math.max(x, u) + guard >= zone.x1
      ) {
        if (e.y < y) above(Math.min(y, v) - guard);
        else below(Math.max(y, v) + guard);
      }
    }
    e.room = {
      x1: Math.min(b.x1, ceil(z.x1)),
      x2: Math.max(b.x2, floor(z.x2)),
      y1: Math.min(b.y1, ceil(z.y1)),
      y2: Math.max(b.y2, floor(z.y2)),
    };
    e.zone = zone;
  }

  function link(a, b, pen) {
    const same = a.g.row === b.g.row && !a.g.rule && !b.g.rule;
    const reach = pen + 0.014,
      old = closest(a.original, b.original, reach);
    const d = old ? Math.sqrt(old.d) : reach;
    // A touching title or source phrase can be enlarged about the join.
    // If both ends move together the common translation remains available.
    const joined =
      same &&
      d < pen - eps &&
      ((a.g.fromLine && b.g.fromLine) ||
        (a.g.fromPhrase != null && a.g.fromPhrase === b.g.fromPhrase) ||
        d < eps);
    const radius = d < pen ? Math.max(0, d - 0.000001) : d;
    function attach(e, n, x, y, u, v) {
      if (!e.want) return;
      const pin = joined ? { x, y, u, v, tol: d < eps ? eps : 0.001001, pen } : null;
      e.pairs.push({ n, pin, radius, same });
      if (pin) e.joins.push({ n, pin });
    }
    attach(a, b, old?.x, old?.y, old?.u, old?.v);
    attach(b, a, old?.u, old?.v, old?.x, old?.y);
  }
  function prepare(page, cfg, edits, offset) {
    const frame = area(page, cfg),
      rows = rowsOf(page),
      all = [],
      chosen = [],
      blanks = [];
    const add = (g, i) => {
      if (g.miss) {
        blanks.push(g);
        return;
      }
      if (!g.paths?.length || g.omitted || page.rows[g.row]?.omitted) return;
      const want = request(g, edits, offset),
        x = cx(g.b),
        y = cy(g.b);
      const e = { i, g, x, y, want, pairs: [], joins: [], zone: g.b, minY: -Infinity, maxY: Infinity };
      e.current = e.original = { entry: e, k: 1, dx: 0, dy: 0, b: g.b, paths: g.paths };
      all.push(e);
      if (want) chosen.push(e);
    };
    page.items.forEach(add);
    if (!chosen.length) return chosen;
    // Diagonal guides need the same segment test as printed rules.
    if (!page.items.some((g) => g.rule))
      for (const [x, y, u, v] of page.rules || []) {
        if (Math.abs(x - u) < 0.002 || Math.abs(y - v) < 0.002) continue;
        const paths = [
          [
            [x, y],
            [u, v],
          ],
        ];
        add({ rule: true, paths, b: M.bounds(paths) }, all.length + page.items.length);
      }
    for (const e of chosen) space(e, frame, rows, page, cfg.pen, blanks);
    for (const a of chosen)
      for (const b of all) {
        if (a === b || (b.want && b.i < a.i) || gap(a.zone, b.zone) > cfg.pen + 0.015) continue;
        if (a.i < b.i) link(a, b, cfg.pen);
        else link(b, a, cfg.pen);
      }
    for (const e of chosen) e.joins.sort((a, b) => a.n.i - b.n.i);
    return chosen.sort((a, b) => a.want.ord - b.want.ord || a.g.src - b.g.src || a.i - b.i);
  }
  function safe(e, s) {
    if (!s) return false;
    for (const { n, pin, same, radius } of e.pairs) {
      const t = n.current;
      if (same) {
        const before = n.x - e.x,
          after = cx(t.b) - cx(s.b);
        if (Math.sign(before) * after < Math.min(0.1, Math.abs(before)) - 0.00001) return false;
      }
      if (pin) {
        if (
          Math.abs(X(s, pin.x) - pin.x - (X(t, pin.u) - pin.u)) > pin.tol ||
          Math.abs(Y(s, pin.y) - pin.y - (Y(t, pin.v) - pin.v)) > pin.tol
        )
          return false;
        if (!closest(s, t, pin.pen - eps, true)) return false;
      }
      if (radius > eps && gap(s.b, t.b) < radius && closest(s, t, radius - eps, true)) return false;
    }
    return true;
  }
  const error = (e, s) => {
    const w = e.want;
    const size = (s.k - w.k) * Math.max(1, e.g.b.w, e.g.b.h);
    return size * size + (s.dx - w.dx) ** 2 + (s.dy - w.dy) ** 2;
  };
  // Jointly accept proposals that fit. If one proposal is rolled back, only
  // its neighbours need rechecking. This lets a contiguous selection move
  // into space that the other selected letters are vacating at the same time.
  function simultaneous(chosen) {
    const start = (e) => e.initial || e.original;
    for (const e of chosen) {
      const { k, dx, dy } = e.want;
      e.current = place(e, k, dx, dy) || start(e);
    }
    const pending = chosen.slice();
    for (let i = 0; i < pending.length; i++) {
      const e = pending[i];
      if (e.current === start(e) || safe(e, e.current)) continue;
      e.current = start(e);
      for (const { n } of e.pairs) if (n.want?.ord === e.want.ord && n.current !== start(n)) pending.push(n);
    }
  }
  function improve(e) {
    const w = e.want,
      k = w.k,
      dx = w.dx,
      dy = w.dy;
    let best = e.current,
      cost = error(e, best);
    if (cost < eps) return;
    const join = e.joins[0];
    function attempt(scale, x, y) {
      if (join) {
        const { n, pin: p } = join;
        x = (1 - scale) * (p.x - e.x) + X(n.current, p.u) - p.u;
        y = (1 - scale) * (p.y - e.y) + Y(n.current, p.v) - p.v;
      }
      const s = place(e, scale, x, y);
      if (!s) return false;
      const score = error(e, s);
      if (score > cost - eps) return false;
      if (!safe(e, s)) return false;
      cost = score;
      best = s;
      return true;
    }
    // Search the centre first. If growth runs into a neighbour, spend a
    // small amount of adjacent whitespace on the selected glyph alone.
    const adjust = (scale, x, y) => {
      if (attempt(scale, x, y) || join) return;
      if (scale <= 1 && x === 0 && y === 0) return;
      const room = Math.min(1.25, Math.abs(scale - 1) * Math.max(e.g.b.w, e.g.b.h) * 0.6 + 0.12);
      if (scale > 1 || y)
        for (const d of [0.065, 0.16, 0.32, 0.56, 0.86, 1.2]) {
          if (d > room || (d * d > cost && x === dx)) break;
          const a = attempt(scale, x - d, y),
            b = attempt(scale, x + d, y);
          if (a || b) break;
        }
      if (scale > 1)
        for (const d of [0.11, 0.29, 0.54, 0.85]) {
          if (d > room || (d * d > cost && y === dy)) break;
          const a = attempt(scale, x, y - d),
            b = attempt(scale, x, y + d);
          if (a || b) break;
        }
    };
    adjust(k, dx, dy);
    if (cost > eps) {
      if (dx && dy) adjust(k, 0, dy);
      if (k !== 1 && (dx || dy)) {
        adjust(1, dx, dy);
        adjust(k, 0, 0);
        if (dx) adjust(k, dx * 0.5, dy);
      }
      // A blocked x movement does not have to cancel a valid y or size edit.
      // Refine each component independently from a known feasible point.
      for (let pass = 0; pass < 2 && cost > eps; pass++) {
        const anchor = best;
        for (const key of ['k', 'dy', 'dx']) {
          const start = best;
          if (Math.abs(start[key] - w[key]) < eps || (join && key !== 'k')) continue;
          let lo = 0,
            hi = 1;
          for (let i = 0; i < 9; i++) {
            const f = i ? (lo + hi) * 0.5 : 1;
            const s = start[key] + (w[key] - start[key]) * f;
            const old = cost;
            if (key === 'k') adjust(s, start.dx, start.dy);
            else attempt(start.k, key === 'dx' ? s : start.dx, key === 'dy' ? s : start.dy);
            if (cost < old - eps) {
              lo = f;
              if (f === 1) break;
            } else hi = f;
          }
        }
        if (anchor === best) break;
      }
    }
    e.current = best;
  }
  function commit(page, cfg, chosen) {
    const items = page.items.slice(),
      rows = page.rows.slice(),
      touched = new Set();
    for (const e of chosen) {
      const { g, current: s, want: w } = e,
        p = paths(s),
        b = M.bounds(p);
      const dx = cx(b) - e.x,
        dy = cy(b) - e.y;
      const tune = {
        dx: Math.round(dx * 2000) / 2000 || 0,
        dy: Math.round(dy * 2000) / 2000 || 0,
        size: mm(100 * s.k),
        limited:
          Math.abs(dx - w.dx) > 0.000501 || Math.abs(dy - w.dy) > 0.000501 || Math.abs(s.k - w.k) > 1e-6,
      };
      const item = { ...g, tune };
      if (s !== e.original) {
        item.b = b;
        item.cy = Y(s, g.cy);
        item.paths = p;
        if (g.phraseScale != null) item.phraseScale = g.phraseScale * s.k;
        touched.add(g.row);
      }
      items[e.i] = item;
    }
    if (Object.isFrozen(page)) page = { ...page };
    page.items = items;
    if (!touched.size) return page;
    for (const i of touched) rows[i] = { ...rows[i], minY: Infinity, maxY: -Infinity };
    for (const g of items)
      if (touched.has(g.row)) {
        const row = rows[g.row];
        row.minY = Math.min(row.minY, g.b.y1);
        row.maxY = Math.max(row.maxY, g.b.y2);
      }
    page.rows = rows;
    page.paths = items.flatMap((g) => g.paths);
    // InkFrame measures real strokes only. Fixed pages also guard half the
    // pen at all four sides. Free writing retains Paper.layout's fit policy.
    if (page.inkFrame) {
      const inkItems = items.filter((g) => !g.miss && g.paths?.length);
      const result = P.stats({ items: inkItems }, { ...cfg, margin: 5, shiftX: 0, top: 5, reach: 287 });
      const b = result.b,
        pad = cfg.pen / 2;
      Object.assign(page, result, { items });
      page.fit =
        !!page.penRuns &&
        b.x1 - pad >= 5 - 0.001 &&
        b.x2 + pad <= 205 + 0.001 &&
        b.y1 - pad >= 5 - 0.001 &&
        b.y2 + pad <= 292 + 0.001;
    } else {
      P.stats(page, cfg);
      if (Number.isFinite(page.number)) {
        const b = page.b,
          r = cfg.pen * 0.5 - 0.001,
          a = P.horizontal(cfg);
        page.fit =
          page.fit &&
          b.x1 >= a.x1 + r &&
          b.x2 <= a.x2 - r &&
          b.y1 >= cfg.top + r &&
          b.y2 <= Math.min(297, cfg.top + cfg.reach) - r;
      }
    }
    return page;
  }
  function restorePoses(chosen, offset, plan) {
    // Keep the feasible poses of the unselected letters, including a
    // neighbour that previously yielded space to an enlarged character.
    // Stored poses never bypass line, join, border or clearance checks.
    for (const e of chosen) {
      const i = e.g.src - offset,
        a = plan.saved[i];
      if (plan.editing?.has(i)) continue;
      if (
        !a ||
        a.length !== 3 ||
        !a.every(Number.isFinite) ||
        a[0] < 0.6 - eps ||
        a[0] > 1.5 + eps ||
        Math.abs(a[1]) > 3 + eps ||
        Math.abs(a[2]) > 3 + eps
      )
        return false;
      const t = place(e, a[0], a[1], a[2], true);
      if (!t || Math.abs(a[0] - t.k) + Math.abs(a[1] - t.dx) + Math.abs(a[2] - t.dy) > eps) return false;
      e.current = t;
    }
    if (chosen.every((e) => safe(e, e.current))) return true;
    if (!plan.editing) return false;
    // A group may have translated together. Its old positions are then
    // the fallback if putting just one member back would cross a stroke.
    for (const e of chosen) {
      const i = e.g.src - offset;
      if (!plan.editing.has(i)) continue;
      const a = plan.saved[i];
      if (!a) continue;
      e.current = place(e, a[0], a[1], a[2], true) || e.original;
      e.initial = e.current;
    }
    return chosen.every((e) => safe(e, e.current));
  }
  function apply(page, cfg, edits, offset = 0, plan = null) {
    if (!page?.items?.length || !edits || !Object.keys(edits).length) return page;
    const chosen = prepare(page, cfg, edits, offset);
    if (!chosen.length) return page;
    let solve = chosen;
    if (plan?.saved) {
      if (restorePoses(chosen, offset, plan))
        solve = plan.editing ? chosen.filter((e) => plan.editing.has(e.g.src - offset)) : [];
      else if (plan.editing) {
        plan.blocked = true;
        return page;
      } else
        for (const e of chosen) {
          e.current = e.original;
          delete e.initial;
        }
    }
    // A subsequent edit may use any remaining space but cannot silently
    // renegotiate a previous selection. A single batch is order-independent.
    for (let start = 0; start < solve.length; ) {
      const ord = solve[start].want.ord;
      let end = start + 1;
      while (end < solve.length && solve[end].want.ord === ord) end++;
      const group = solve.slice(start, end);
      simultaneous(group);
      for (const e of group) improve(e);
      for (let i = group.length - 1; i >= 0; i--)
        if (group[i].pairs.some((p) => p.n.want?.ord === ord)) improve(group[i]);
      start = end;
    }
    if (plan?.solved)
      for (const e of chosen) {
        const { k, dx, dy } = e.current;
        plan.solved[e.g.src - offset] = [k, dx, dy];
      }
    return commit(page, cfg, chosen);
  }
  return { apply };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GlyphFit;

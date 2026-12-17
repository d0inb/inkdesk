/* A fixed page keeps every PDF text run and drawing in the same coordinate system (mm).
   These scripts may be loaded as classic scripts in the app, or as CommonJS in tests. */
const PageInk = (() => {
  'use strict';
  const P = typeof Paper !== 'undefined' ? Paper : require('./paper');
  const M = typeof PenModel !== 'undefined' ? PenModel : require('./model');
  const Ink = typeof InkTrace !== 'undefined' ? InkTrace : require('../lib/trace');
  const Spacing = typeof InkSpacing !== 'undefined' ? InkSpacing : require('./relax');
  const Variation = typeof InkVariation !== 'undefined' ? InkVariation : require('./variation');
  const { clip, bounds, random } = M;
  const round = (n) => Math.round(n * 1000) / 1000;
  const text = (pages) => pages.map((page) => page.lines.map((l) => l.s).join('\n')).join('\n\n');
  const latin = /^[A-Za-z0-9./:%+\-]$/u;
  const small = '，。、；：！？,.!?;:';
  const opening = '（《【〔〈“‘([{',
    closing = '）》】〕〉”’)]}';
  const box = (x1, y1, x2, y2) => ({ x1, x2, y1, y2, w: x2 - x1, h: y2 - y1 });
  const overlap = (a, b, c, d) => Math.min(b, d) > Math.max(a, c) + 0.02;
  function settings(custom) {
    const cfg = { ...P.defaults, pageFit: 'fit', pageRules: true, pageInk: 100, ...custom };
    cfg.pageInk = clip(Number(cfg.pageInk) || 100, 75, 110);
    cfg.shiftX = P.horizontal(cfg).shift;
    cfg.pageMaxScale = clip(Number(cfg.pageMaxScale) || 1, 0.0001, 1);
    return cfg;
  }
  function sourceRows(src, cfg) {
    return src.lines.map((line) => ({
      line,
      frame: cfg.head && cfg.keepTitles && P.getOriginal(line.s.trim()),
    }));
  }

  // A fixed, centered transformation for everything on the page. Use source extents,
  // independent of which samples are active or whether the table borders are printed.
  function mapping(src, cfg, rows) {
    const cx = src.w / 2,
      cy = src.h / 2,
      top = cfg.top,
      bot = Math.min(297, top + cfg.reach);
    let rx = 0,
      ry = 0;
    function include(x, y) {
      rx = Math.max(rx, Math.abs(x - cx));
      ry = Math.max(ry, Math.abs(y - cy));
    }
    for (let { line: l, frame } of rows) {
      if (!l.s.trim()) continue;
      let r = frame ? ((l.w * frame.h) / frame.w) * 0.5 : l.size * 0.62;
      include(l.x, l.y - r);
      include(l.x + l.w, l.y + r);
    }
    for (let [x, y, u, v] of src.rules || []) {
      include(x, y);
      include(u, v);
    }
    for (let [x, y, w, h] of src.images || []) {
      include(x, y);
      include(x + w, y + h);
    }
    const exact = cfg.pageFit === 'original',
      pad = cfg.pen * 0.5 + 0.028;
    const scale = exact
      ? 1
      : Math.max(
          0.0001,
          Math.min(
            cfg.pageMaxScale,
            (105 - cfg.margin - pad) / (rx || 1),
            ((bot - top) * 0.5 - pad) / (ry || 1)
          )
        );
    const dx = exact ? 0 : 105 - scale * cx,
      dy = exact ? 0 : (top + bot) * 0.5 - scale * cy;
    return { scale, dx, dy, X: (x) => dx + x * scale, Y: (y) => dy + y * scale };
  }
  // A virtualized document can request its shared scale without rendering any ink.
  function scaleFor(sourcePages, custom = {}) {
    const cfg = settings(custom);
    if (cfg.pageFit === 'original') return 1;
    let scale = cfg.pageMaxScale;
    for (let src of sourcePages) scale = Math.min(scale, mapping(src, cfg, sourceRows(src, cfg)).scale);
    return scale;
  }

  // Each cell owns its source advance, including spaces. src indexes the original
  // UTF-16 string even when a code point occupies two code units.
  function cells(l, start) {
    const chars = Array.from(l.s);
    const source = l.adv?.length === chars.length && l.adv.every((n) => Number.isFinite(n) && n > 0);
    let widths = source ? l.adv : chars.map((ch) => (ch === '\t' ? 2 : /^[\x00-\x7f]$/.test(ch) ? 0.5 : 1));
    let k = l.w / (widths.reduce((a, b) => a + b, 0) || 1),
      x = l.x,
      at = 0;
    return chars.map((ch, i) => {
      let w = widths[i] * k,
        c = { ch, x, w, src: start + at, at, blank: !ch.trim() };
      x += w;
      at += ch.length;
      return c;
    });
  }

  // The nearest row with a shared horizontal span and the horizontal table rules
  // provide real vertical limits. Text in another column never squeezes this one.
  function limits(l, src, pen) {
    let up = l.size * 0.62,
      down = up;
    for (let v of src.lines) {
      if (v === l || !v.s.trim() || !overlap(l.x, l.x + l.w, v.x, v.x + v.w)) continue;
      let dist = v.y - l.y;
      if (Math.abs(dist) < 0.34 * Math.min(v.size, l.size)) continue;
      let room = ((Math.abs(dist) - pen) * l.size) / (l.size + v.size);
      if (dist < 0) up = Math.min(up, room);
      else down = Math.min(down, room);
    }
    for (let [x, y, u, v] of src.rules || []) {
      if (Math.abs(y - v) > 0.02 || !overlap(l.x, l.x + l.w, Math.min(x, u), Math.max(x, u))) continue;
      let room = Math.abs(l.y - y) - pen;
      if (y < l.y) up = Math.min(up, room);
      else down = Math.min(down, room);
    }
    return [Math.max(0.15 * l.size, up), Math.max(0.15 * l.size, down)];
  }

  // Simplify in local units before adding the translation. A photo title moves as
  // one rigid drawing, with the same vertex choices for any seed or translation.
  function place(ps, k, x, y, eps) {
    let paths = [],
      ox = Math.round(x * 1000),
      oy = Math.round(y * 1000);
    for (let p of ps) {
      let q = Ink.simplify(p, eps / k),
        out = [];
      for (let [a, b] of q) {
        let t = [(ox + Math.round(a * k * 1000)) / 1000, (oy + Math.round(b * k * 1000)) / 1000];
        if (!out.length || M.dist(out.at(-1), t) > 0.001) out.push(t);
      }
      if (out.length > 1) paths.push(out);
    }
    return paths;
  }
  function preferred(s, i, ch, book) {
    let id;
    if (ch === '2' && s.startsWith('215', i)) id = 'ba_2';
    if (ch === '5' && s.slice(Math.max(0, i - 2), i + 1) === '215') id = 'ao_34';
    if (ch === '2' && s[i - 1] === '（' && s[i + 1] === '）') id = 'F_1';
    if (ch === '1' && s[i - 1] === '（' && s[i + 1] === '）') id = 'D_1';
    if (ch === '2' && s[i - 1] === 'C' && s[i + 1] === '0') id = 'J_26';
    return id ? book[ch]?.find((g) => g.id === id) : null;
  }
  function photo(row, line, frame, chars, ctx, emit) {
    const { pick, map, cfg, opts } = ctx;
    const active = chars.filter((c) => !c.blank);
    const left = active[0].x,
      right = active.at(-1).x + active.at(-1).w;
    let k = ((right - left) * Math.min(1, cfg.pageInk / 100)) / frame.w;
    let x = map.X((left + right - k * frame.w) * 0.5),
      y = map.Y(line.y);
    k *= map.scale;
    row.fromLine = frame.key;
    row.kind = frame.key === 'H' ? 'sub' : 'title';
    row.x = x;
    row.used = k * frame.w;
    for (let [i, c] of active.entries()) {
      const f = frame.glyphs[i],
        g = pick(c.ch, !cfg.swap, f.id),
        isOriginal = g?.id === f.id;
      const b = bounds(f.paths),
        slot = box(x + k * b.x1, y + k * b.y1, x + k * b.x2, y + k * b.y2);
      let paths = [];
      if (isOriginal) paths = place(f.paths, k, x, y, opts.precision ?? 0.008);
      else if (g) {
        const ps = M.ink(g, random(1), 0, g.r?.[7] || 0),
          r = bounds(ps);
        const z = Math.min(slot.w / Math.max(r.w, 0.0001), slot.h / Math.max(r.h, 0.0001));
        paths = place(
          ps,
          z,
          slot.x1 + slot.w * 0.5 - z * (r.x1 + r.w * 0.5),
          slot.y1 + slot.h * 0.5 - z * (r.y1 + r.h * 0.5),
          opts.precision ?? 0.008
        );
      }
      emit(c, g, paths, slot, y, { fromLine: frame.key, isOriginal });
    }
  }

  // Half-width runs share a scale. Redistribute only the free space between natural
  // widths, keeping each run inside the source interval and the digits on one baseline.
  function numeric(chars, i, end, pen, size) {
    let start = chars[i].x,
      span = chars[end - 1].x + chars[end - 1].w - start,
      n = end - i;
    let gap = Math.min((0.26 * span) / n, pen),
      need = 0;
    for (let j = i; j < end; j++) need += chars[j].k * chars[j].b.w;
    // A wide handwritten 2 can use the white space inside its brackets. Borrow
    // only empty space, with a full pen width still separating adjacent marks.
    let deficit = need + n * gap - span;
    if (deficit > 0) {
      let prev = chars[i - 1],
        next = chars[end];
      let left = prev
        ? prev.blank
          ? prev.w * 0.45
          : start - prev.cx - prev.b.w * prev.k * 0.5 - gap * 0.5
        : 0;
      let right = next
        ? next.blank
          ? next.w * 0.45
          : next.cx - next.b.w * next.k * 0.5 - start - span - gap * 0.5
        : 0;
      left = clip(left, 0, 0.135 * size);
      right = clip(right, 0, 0.135 * size);
      let shift = Math.min(left, Math.max(deficit * 0.5, deficit - right));
      start -= shift;
      span += shift + Math.min(deficit - shift, right);
    }
    const fit = Math.min(1, (span - n * gap) / Math.max(0.0001, need));
    let available = start + span - gap * 0.5;
    for (let j = end - 1; j >= i; j--) {
      let c = chars[j];
      c.k *= fit;
      let w = c.b.w * c.k;
      c.max = available - w * 0.5;
      available -= w + gap;
    }
    let x = start + gap * 0.5;
    for (let j = i; j < end; j++) {
      let c = chars[j],
        w = c.k * c.b.w;
      c.cx = clip(c.x + c.w * 0.5 + c.jit, x + w * 0.5, c.max);
      x = c.cx + w * 0.5 + gap;
    }
  }
  function body(row, l, chars, ctx, emit) {
    const { book, pick, cfg, opts, map, src, R } = ctx;
    const size = l.size,
      pen = (cfg.pen + 0.032) / map.scale;
    const [up, down] = limits(l, src, pen);
    let phase = R() * Math.PI * 2,
      sway = 0,
      slant = 0,
      queue = [];
    let ratio = (0.966 * cfg.pageInk) / 100;
    for (let c of chars) {
      if (c.blank) {
        queue = [];
        continue;
      }
      let { ch, at } = c;
      if (cfg.phrases && cfg.swap && !queue.length) queue = pick.run(l.s, at);
      const candidate = queue.shift() || (cfg.swap && preferred(l.s, at, ch, book));
      const g = (c.g = pick(ch, !cfg.swap, null, candidate));
      const ref = random(Math.floor(R() * 0x7fffffff)),
        ascii = latin.test(ch);
      slant = slant * 0.65 + R.n() * 0.006;
      const form = clip(cfg.form, 0, 1.5) * (ascii ? 0.45 : 1);
      c.ps = g ? M.ink(g, ref, form, (g.r?.[7] || 0) + slant * form) : [];
      c.b = g ? bounds(c.ps) : ascii ? box(-0.186, -0.32, 0.186, 0.41) : box(-0.39, -0.415, 0.39, 0.415);
      c.k = Math.min(size * ratio, (up + down) / Math.max(0.001, c.b.h));
      let t = (c.x - l.x + c.w * 0.5) / Math.max(0.01, l.w);
      sway = 0.67 * sway + 0.33 * R.n();
      let dy =
        cfg.wave * (0.048 * Math.sin(phase + t * 6.5) + 0.042 * sway) +
        cfg.bob * 0.085 * clip(R.g(), -1.6, 1.6);
      c.dy = size * clip(dy, -0.065, 0.065) * (ascii ? 0.36 : 1);
      c.jit = size * clip(cfg.jitter * R.n() * 0.104, -0.055, 0.055) * (ascii ? 0.27 : 1);
      c.ascii = ascii;
      if (ascii) continue;
      let pad = Math.min(0.26 * c.w, Math.max(pen, 0.068 * size));
      c.k = Math.min(c.k, (c.w - pad) / Math.max(0.001, c.b.w));
      let half = (c.b.w * c.k + pad) * 0.5;
      let align = small.includes(ch) ? 0.2 : opening.includes(ch) ? 0.66 : closing.includes(ch) ? 0.34 : 0.5;
      c.cx = c.x + clip(c.w * align + c.jit, half, c.w - half);
    }
    for (let i = 0; i < chars.length; ) {
      if (!chars[i].ascii) {
        i++;
        continue;
      }
      let j = i + 1;
      while (j < chars.length && chars[j].ascii) j++;
      numeric(chars, i, j, pen, size);
      i = j;
    }
    for (let c of chars) {
      if (c.blank) continue;
      const { b, k, g } = c;
      const h = l.y + clip(c.dy, -up - b.y1 * k, down - b.y2 * k);
      const x = map.X(c.cx - (b.x1 + b.w * 0.5) * k),
        y = map.Y(h),
        z = k * map.scale;
      const paths = g ? place(c.ps, z, x, y, opts.precision ?? 0.009) : [];
      const slot = box(x + b.x1 * z, y + b.y1 * z, x + b.x2 * z, y + b.y2 * z);
      emit(c, g, paths, slot, y);
    }
  }
  function layout(sourcePages, book, custom = {}, opts = {}) {
    const cfg = settings(custom);
    const pages = [],
      missing = new Map(),
      relax = cfg.pageFit === 'relax',
      vary = Variation.active(cfg) || Variation.compactEnabled(cfg);
    let pos = opts.offset ?? 0,
      count = 0;
    for (let [id, src] of sourcePages.entries()) {
      if (id) pos += 2;
      const number = src.number ?? id + 1,
        omitted = new Set(opts.omitted?.[number] || []);
      const seed = cfg.seed ^ Math.imul(number, 0x9e3779b1);
      let rows = sourceRows(src, cfg);
      const map = mapping(src, cfg, rows),
        { X, Y, scale, dx, dy } = map;
      const ctx = { src, map, book, cfg, opts, pick: M.select(book, seed), R: random(seed) };
      const images = (src.images || []).map(([x, y, w, h]) => [X(x), Y(y), w * scale, h * scale]);
      const rules = (src.rules || []).map(([x, y, u, v]) => [X(x), Y(y), X(u), Y(v)].map(round));
      let pg = { id, number, w: 210, h: 297, items: [], rows: [], paths: [], scale, dx, dy, images, rules };
      pages.push(pg);
      for (let [index, { line: l, frame }] of rows.entries()) {
        if (index) pos++;
        let chars = cells(l, pos);
        pos += l.s.length;
        let row = {
          index,
          txt: l.s,
          kind: 'body',
          x: X(l.x),
          y: Y(l.y),
          used: l.w * scale,
          size: l.size * scale,
          minY: Infinity,
          maxY: -Infinity,
          count: 0,
        };
        if (omitted.has(index)) row.omitted = true;
        pg.rows.push(row);
        function emit(c, g, paths, slot, cy, meta) {
          // Consume the same spacing, handwriting choices and random sequence as the source page.
          // Omissions affect the output only, so every remaining vertex retains its coordinates.
          if (row.omitted && !relax && !vary) return;
          let miss = !g || !paths.length;
          if (miss && !row.omitted) missing.set(c.ch, (missing.get(c.ch) || 0) + 1);
          let item = {
            ch: c.ch,
            gid: g?.id,
            src: c.src,
            cy,
            b: miss ? slot : bounds(paths),
            miss,
            paths,
            row: index,
            ...meta,
          };
          let pin = opts.pins?.[item.src];
          if (!relax && !vary && pin && !miss && !meta?.fromLine && pin.ch === c.ch) {
            let alt = book[c.ch]?.find((z) => z.id === pin.id);
            if (alt) {
              item = P.replaceOne(item, alt);
              item.pinned = true;
            }
          }
          row.count++;
          if (!row.omitted) count++;
          row.minY = Math.min(row.minY, item.b.y1);
          row.maxY = Math.max(row.maxY, item.b.y2);
          pg.items.push(item);
          if (!opts.lazy) pg.paths.push(...item.paths);
        }
        if (frame) photo(row, l, frame, chars, ctx, emit);
        else body(row, l, chars, ctx, emit);
        if (!row.count) row.minY = row.maxY = row.y;
      }
      if (cfg.pageRules)
        for (let [x, y, u, v] of rules) {
          if (x === u && y === v) continue;
          const paths = [
            [
              [x, y],
              [u, v],
            ],
          ];
          pg.items.push({
            rule: true,
            ch: '',
            src: -1,
            gid: null,
            miss: false,
            row: -1,
            b: bounds(paths),
            paths,
          });
          if (!opts.lazy) pg.paths.push(paths[0]);
        }
      if (relax || vary) {
        // Lay out even omitted rows before filtering. This preserves every other
        // vertex, including after restoring a row or pinning another sample.
        if (relax) Spacing.apply(pg, cfg);
        if (Variation.compactEnabled(cfg)) Variation.compact(pg, cfg);
        if (vary) Variation.apply(pg, cfg);
        pg.items = pg.items.filter((it) => it.rule || !omitted.has(it.row));
        for (const r of pg.rows) {
          r.count = 0;
          r.minY = Infinity;
          r.maxY = -Infinity;
        }
        pg.paths = [];
        for (const [i, base] of pg.items.entries()) {
          let it = base;
          if (!it.rule) {
            const pin = opts.pins?.[it.src],
              r = pg.rows[it.row];
            if (pin && !it.miss && !it.fromLine && pin.ch === it.ch) {
              const alt = book[it.ch]?.find((z) => z.id === pin.id);
              if (alt) {
                it = P.replaceOne(it, alt);
                it.pinned = true;
                pg.items[i] = it;
              }
            }
            r.count++;
            r.minY = Math.min(r.minY, it.b.y1);
            r.maxY = Math.max(r.maxY, it.b.y2);
          }
          if (!opts.lazy) pg.paths.push(...it.paths);
        }
        for (const r of pg.rows) if (!r.count) r.minY = r.maxY = r.y;
      }
      P.translatePage(pg, cfg.shiftX);
      P.stats(pg, cfg);
      const b = pg.b,
        r = cfg.pen * 0.5 - 0.001,
        area = P.horizontal(cfg);
      pg.fit =
        pg.fit &&
        b.x1 >= area.x1 + r &&
        b.x2 <= area.x2 - r &&
        b.y1 >= cfg.top + r &&
        b.y2 <= Math.min(297, cfg.top + cfg.reach) - r;
    }
    return {
      pages,
      cfg,
      missing: Array.from(missing, ([c, n]) => ({ c, n })),
      count,
      empty: !count && !pages.some((p) => p.penRuns),
    };
  }
  return { layout, text, scaleFor };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = PageInk;

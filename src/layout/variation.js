// Apply reproducible physical offsets to already laid out ink. A line never
// borrows space from another line, an explicit space, a table cell or a blank.
const InkVariation = (() => {
  'use strict';
  const M = typeof PenModel !== 'undefined' ? PenModel : require('./model');
  const Lines = typeof InkLineRhythm !== 'undefined' ? InkLineRhythm : require('./line-rhythm');
  const { clip, bounds, random } = M,
    mm = (x) => Math.round(x * 1000) / 1000;
  const limits = {
    dyMin: [-1.5, 0],
    dyMax: [0, 1.5],
    gapMin: [-1.5, 0],
    gapMax: [0, 2],
    sizeMin: [75, 100],
    sizeMax: [100, 125],
    lineMax: [0, 1.8],
  };
  const presets = {
    tidy: {
      enabled: true,
      dyMin: -0.18,
      dyMax: 0.18,
      gapMin: -0.18,
      gapMax: 0.24,
      sizeMin: 97,
      sizeMax: 103,
      lineMax: 0.25,
    },
    normal: {
      enabled: true,
      dyMin: -0.65,
      dyMax: 0.65,
      gapMin: -0.5,
      gapMax: 0.8,
      sizeMin: 90,
      sizeMax: 110,
      lineMax: 0.65,
    },
    relaxed: {
      enabled: true,
      dyMin: -0.85,
      dyMax: 0.85,
      gapMin: -0.8,
      gapMax: 1.2,
      sizeMin: 85,
      sizeMax: 115,
      lineMax: 1,
    },
  };
  function read(raw, style = 'normal') {
    const def = presets[style] || presets.normal;
    const v = {
      enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : true,
      roll: Number.isSafeInteger(raw?.roll) && raw.roll >= 0 && raw.roll <= 2147483646 ? raw.roll : 0,
    };
    for (const [key, [a, b]] of Object.entries(limits)) {
      let x = raw?.[key];
      if (!Number.isFinite(x)) x = def[key];
      v[key] =
        Math.round(clip(x, a, b) * (key.startsWith('size') ? 1 : 100)) / (key.startsWith('size') ? 1 : 100);
    }
    return v;
  }
  function active(cfg) {
    const v = cfg.variation;
    return !!(
      v?.enabled &&
      (v.lineMax || v.dyMin || v.dyMax || v.gapMin || v.gapMax || v.sizeMin !== 100 || v.sizeMax !== 100)
    );
  }
  const letter = /^[a-zA-Z0-9./:%+\-]+$/u;
  const mark = /^[，。！？、：；（）《》【】「」“”‘’…,.!?;:()[\]]+$/u;
  const empty = () => ({ x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity });
  function add(b, t) {
    b.x1 = Math.min(b.x1, t.x1);
    b.y1 = Math.min(b.y1, t.y1);
    b.x2 = Math.max(b.x2, t.x2);
    b.y2 = Math.max(b.y2, t.y2);
  }
  // The two neighbouring rows get equal shares of the whitespace between
  // their actual strokes. Intersect only rows that share horizontal space.
  function envelopes(page, cfg) {
    const lines = page.rows.map((r, i) => ({ ...empty(), r, i, ink: [] })),
      all = empty();
    for (const g of page.items) {
      if (g.rule) continue;
      const l = lines[g.row];
      l.ink.push(g);
      add(l, g.b);
      if (!g.miss) add(all, g.b);
    }
    const stop = cfg.pen + 0.16,
      list = lines.filter((l) => l.ink.length);
    for (const a of list) {
      a.top = Math.min(a.y1, all.y1);
      a.bottom = Math.max(a.y2, all.y2);
      for (const b of list) {
        if (a === b || Math.max(a.x1, b.x1) - Math.min(a.x2, b.x2) >= stop) continue;
        if (b.y2 <= a.y1) a.top = Math.max(a.top, Math.min(a.y1, (a.y1 + b.y2 + stop) * 0.5));
        else if (b.y1 >= a.y2) a.bottom = Math.min(a.bottom, Math.max(a.y2, (a.y2 + b.y1 - stop) * 0.5));
        else if (b.y1 < a.y1 && b.y2 < a.y2) a.top = a.y1;
        else if (b.y1 > a.y1 && b.y2 > a.y2) a.bottom = a.y2;
      }
      const rule = (y, u) => {
        if (u <= a.y1) a.top = Math.max(a.top, Math.min(a.y1, u + stop * 0.5));
        if (y >= a.y2) a.bottom = Math.min(a.bottom, Math.max(a.y2, y - stop * 0.5));
      };
      for (const [x, y, t, u] of page.rules || []) {
        if (Math.abs(y - u) < 0.02 && Math.min(x, t) < a.x2 && Math.max(x, t) > a.x1)
          rule(Math.min(y, u), Math.max(y, u));
      }
      for (const [x, y, w, h] of page.images || []) if (x < a.x2 && x + w > a.x1) rule(y, y + h);
    }
    return { list, all };
  }
  function blocks(l, cfg) {
    const result = [];
    let run = null,
      prev = null,
      part = null;
    for (const g of l.ink) {
      if (g.miss || g.fromLine || !g.paths.length) {
        prev = null;
        continue;
      }
      const distance = prev ? g.b.x1 - prev.b.x2 : Infinity;
      if (!prev || g.src !== prev.src + prev.ch.length || distance > (l.r.size || cfg.size) * 1.13) {
        run = [];
        result.push(run);
        part = null;
      }
      // An intact photograph or an existing join is one rigid shape.
      const joined =
        part && (distance < cfg.pen + 0.015 || (g.fromPhrase != null && g.fromPhrase === prev.fromPhrase));
      if (!joined) {
        part = { ...empty(), glyphs: [], chars: '' };
        run.push(part);
      }
      part.glyphs.push(g);
      part.chars += g.ch;
      add(part, g.b);
      prev = g;
    }
    return result;
  }
  // Irregular groups of two to four letters can drift together. The independent
  // component keeps the pattern from turning into a repeating up/down wave.
  function stream(seed, link) {
    const R = random(seed);
    let group = 0,
      left = 0;
    return () => {
      if (left-- <= 0) {
        group = R.n();
        left = 1 + Math.floor(R() * 3);
      }
      const n = clip((1 - link) * R.n() + link * group, -1, 1);
      return n * (1.45 - 0.45 * Math.abs(n));
    };
  }
  // Consecutive vertical centres from the handwritten reference sheets, in
  // thousandths of the row's median height. Perspective and curvature removed.
  // Draw multi-letter fragments to retain correlated rises and falls.
  const profile = {
    full: [
      [-250, 14, 78, 89, 50, 44, 108, 155, -5, -37, -158],
      [28, -26, 29, -57, -98, -76, -10, -55, 96, -47],
      [159, 74, 26, 41, 66, 4, -87, -78],
      [-192, -27, 10, 85],
      [-6, 64, 5],
      [169, 100, 109],
      [28, -77, -1, -40, 43, -124, -94, -145, -61, 43, -65, 10, -35, -30, -35],
      [128, -11, 74, 41],
      [20, -2, -8],
      [-15, -10, -65, -4, -13, 19, 76, 26],
      [30, -59, -5, 18, 4, 12, -57],
      [8, 102, -10],
      [-88, -79, -88, -6],
      [66, 38, 42],
    ],
    words: [
      [-55, 104, 18, 46, 35, 67, -17, -75, -76, -21, 46, -26, -104, -93],
      [-12, -16, -2, -119, 42, 99, 53, 19, 93, 154, 63, -91],
      [-62, 67, -30, 35],
      [40, 0, 42, 71, 29, -62, -39, -49],
      [7, -29, -38, -49, -85, -77, 15, -44, -47],
      [50, 145, 142, 39, 17, 11, 36, 38, -48, -33, -91],
      [69, -129, -96],
      [45, -7, 66, 137, 147, -52, -32, -93, -22, 19, -22],
      [44, -79, -105, -15, 41, 18, 66],
      [-1, -103, 36, 33],
      [-3, -127, -9, 64, 0, 30, 96, 96, 117, 200],
      [-206, -38, -34, -170, -64, 2, -37, 62, -85, 44],
      [-12, 24, 134, -39],
      [-65, -1, 13, 90, -61, 106],
      [-83, -49, 47, -36, 10],
      [72, 85, 59, 97],
      [7, -88, -18, -181, -80, -108, -150, -157],
      [48, -88, 43, 60, -15, 141, 276, 65, 92, -47, -43, -5, -30],
      [120, 18, 73, -35],
      [25, -24, 44, -41, 22, 51, 110, -10, -33, -80, -72, 43, -71, -101, -9, -18, -59, -89, -25],
      [145, 72, 147, 49, 82, -9, -106, 52, 40, -19, -25, -14, -76],
      [79, -9, 22, 100, -10, -113],
      [78, 13, -61, -61, -114, -150, 33, -21],
      [87, -41, -35, 108, -56, -43, -27, 37],
      [117, 8, 3, 85, 182, 115, 27, -68, -109, -174],
      [41, 78, 65, -40],
      [-11, -78, -87, -67, 62, -15, -30],
      [94, 49, 91, 84, 85, -112, -143, -110, -41],
      [-14, -53, 28, -8, 57],
      [154, 112, 122],
      [134, 131, 53, 24, -74, -186, -72],
      [-71, -118, -46, -59, 65, 71, -7, 29, 79, 34, -58, -92, -70, 2],
      [44, 4, 100, 55, 43, 26, 78, -83, -70, -97],
      [-5, 50, -6, 124, 139, -46, 33, -74, 1],
      [-31, -37, -35, -50, -59, 24],
      [-81, -68, 43, 122, 109],
      [9, -48, 24, -42],
    ],
  };
  function rises(seed) {
    const R = random(seed);
    let sequence = [],
      at = 0,
      stop = 0,
      tail = 0;
    return () => {
      if (at >= stop) {
        const set = R() < 0.64 ? profile.full : profile.words;
        sequence = set[Math.floor(R() * set.length)];
        const n = Math.min(sequence.length, 3 + Math.floor(6 * R()));
        at = Math.floor(R() * (sequence.length - n + 1));
        stop = at + n;
      }
      const ref = clip(sequence[at++] / 95, -1, 1);
      const v = clip(0.96 * ref + 0.04 * R.n() + 0.1 * tail, -1, 1);
      tail = v;
      return v;
    };
  }

  function sample(t, lo, hi) {
    return t < 0 ? -t * lo : t * hi;
  }
  function variable(lo, hi, wish) {
    return { lo, hi, wish: clip(wish, lo, hi), weight: Math.max(0.00001, hi - lo) };
  }
  // Project advances onto the exact original span, with independent bounds.
  // Zero is always feasible, including for a fully locked single-letter run.
  function distribute(parts) {
    let shift = 0;
    for (let pass = 0; pass < parts.length + 2; pass++) {
      let sum = 0,
        w = 0;
      for (const p of parts) {
        p.value = clip(p.wish + shift * p.weight, p.lo, p.hi);
        sum += p.value;
      }
      if (Math.abs(sum) < 1e-8) return;
      for (const p of parts) if (sum > 0 ? p.value > p.lo + 1e-10 : p.value < p.hi - 1e-10) w += p.weight;
      if (w < 1e-10) break;
      shift -= sum / w;
    }
    // One-sided ranges and a combination of saturated intervals can cross a
    // breakpoint. A bounded monotone solve avoids accumulating roundoff.
    let a = -2,
      b = 2;
    for (let n = 0; n < 36; n++) {
      let s = 0;
      const z = (a + b) / 2;
      for (const p of parts) {
        p.value = clip(p.wish + z * p.weight, p.lo, p.hi);
        s += p.value;
      }
      if (Math.abs(s) < 1e-9) break;
      if (s > 0) b = z;
      else a = z;
    }
  }
  function pageModeFor(l, cfg) {
    return Number.isFinite(l.r.size) && compactEnabled(cfg);
  }
  function plan(run, l, all, noise, cfg, v) {
    const parts = [];
    for (const [i, p] of run.entries()) {
      const prev = run[i - 1],
        ascii = letter.test(p.chars),
        symbol = mark.test(p.chars);
      p.w = p.x2 - p.x1;
      p.h = p.y2 - p.y1;
      p.cy = (p.y1 + p.y2) / 2;
      p.outer = p.y1 === all.y1 || p.y2 === all.y2;
      const strength = p.outer ? 0 : ascii ? 0.56 : symbol ? 0.63 : 1;
      const room = 2 * Math.min(p.cy - l.top, l.bottom - p.cy);
      const maxK = Math.max(1, room / Math.max(p.h, 0.0001));
      const factor = p.w * strength * (p.glyphs.length > 1 ? 0.78 : 1);
      const small = factor * (v.sizeMin / 100 - 1),
        large = Math.min(factor * (v.sizeMax / 100 - 1), p.w * (maxK - 1));
      const scaleDraw = noise.scale(),
        riseDraw = noise.rise(),
        gapDraw = noise.gap();
      p.width = variable(small, large, sample(scaleDraw, small, large));
      parts.push(p.width);
      p.dy = sample(riseDraw, v.dyMin, v.dyMax) * strength;
      if (!prev) continue;
      const gap = p.x1 - prev.x2;
      const mix =
        ascii && letter.test(prev.chars) ? 0.24 : ascii || symbol || mark.test(prev.chars) ? 0.65 : 1;
      const close = pageModeFor(l, cfg);
      const reserve = cfg.pen + (close ? 0.027 : Math.max(0.055, Math.min(0.13, cfg.pen * 0.4)));
      const min = Math.max(v.gapMin * mix, Math.min(0, reserve - gap)),
        max = v.gapMax * mix * (close ? clip(cfg.inkGap / 0.16, 0, 1) : 1);
      p.space = variable(min, max, sample(gapDraw, min, max));
      parts.push(p.space);
    }
    distribute(parts);
    let delta = 0;
    for (const p of run) {
      delta += p.space?.value || 0;
      const k = p.w > 0.00001 ? 1 + p.width.value / p.w : 1;
      const top = l.top - p.cy + p.h * k * 0.5,
        bottom = l.bottom - p.cy - p.h * k * 0.5;
      const dy = clip(p.dy, Math.min(0, top), Math.max(0, bottom));
      const x = p.x1 + delta,
        y = p.cy + dy;
      const X = (t) => mm(x + (t - p.x1) * k),
        Y = (t) => mm(y + (t - p.cy) * k);
      if (Math.abs(k - 1) > 1e-10 || Math.abs(delta) > 0.00001 || Math.abs(dy) > 0.00001) {
        for (const g of p.glyphs) {
          for (const path of g.paths)
            for (const t of path) {
              t[0] = X(t[0]);
              t[1] = Y(t[1]);
            }
          g.b = bounds(g.paths);
          g.cy = Y(g.cy);
          if (g.phraseScale != null) g.phraseScale *= k;
        }
      }
      delta += p.width.value;
    }
  }
  // The full-page sample has about 4% of character height between ink boxes.
  // Redistribute a run's surplus space to real glyphs, before applying random
  // offsets. Reuse isotropic scales. Cache neither a rendered page nor a font.
  const han = /\p{Script=Han}/u;
  function tighten(run, l, all, cfg, target) {
    if (run.length < 2 || !run.some((p) => han.test(p.chars))) return;
    let reclaim = 0,
      possible = 0,
      shrink = 0;
    for (const [i, p] of run.entries()) {
      const w = (p.w = p.x2 - p.x1),
        h = (p.h = p.y2 - p.y1);
      p.cy = (p.y1 + p.y2) * 0.5;
      p.han = han.test(p.chars);
      const outer = p.y1 === all.y1 || p.y2 === all.y2;
      const room = Math.max(0, l.bottom - l.top - h);
      // Reserve some vertical movement even on lines with unusually tall samples.
      const capacity = (room * 0.87) / Math.max(h, 0.01),
        growth = p.han ? 0.38 : letter.test(p.chars) ? 0.065 : 0.105;
      p.cap = outer ? 0 : Math.min(capacity, growth);
      p.weight = p.han ? 1 : letter.test(p.chars) ? 0.23 : 0.28;
      p.floor = outer ? 0 : p.han ? 0.27 : 0.065;
      possible += w * p.cap;
      shrink += w * p.floor;
      if (!i) continue;
      const prev = run[i - 1],
        both = prev.han && p.han;
      const old = p.x1 - prev.x2;
      const gap = cfg.pen + Math.max(0.03, target);
      const mix = both ? 1 : p.han || prev.han ? 0.5 : 0;
      p.take = (old - gap) * mix;
      reclaim += p.take;
    }
    if (!possible && !shrink) return;
    const total = clip(reclaim, -shrink, possible);
    const share = Math.abs(reclaim) < 0.000001 ? 1 : total / reclaim;
    let lo = -1,
      hi = 1;
    for (let n = 0; n < 23; n++) {
      const rate = (lo + hi) * 0.5;
      let width = 0;
      for (const p of run) width += p.w * clip(p.weight * rate, -p.floor, p.cap);
      if (width < total) lo = rate;
      else hi = rate;
    }
    let shift = 0;
    for (const [i, p] of run.entries()) {
      const k = 1 + clip(p.weight * (lo + hi) * 0.5, -p.floor, p.cap);
      if (i) shift -= p.take * share;
      const x = p.x1 + shift,
        y = clip(p.cy, l.top + p.h * k * 0.5, l.bottom - p.h * k * 0.5);
      const X = (t) => mm(x + (t - p.x1) * k),
        Y = (t) => mm(y + (t - p.cy) * k);
      if (Math.abs(k - 1) > 1e-10 || Math.abs(shift) > 0.00001 || Math.abs(y - p.cy) > 0.00001) {
        for (const g of p.glyphs) {
          for (const path of g.paths)
            for (const t of path) {
              t[0] = X(t[0]);
              t[1] = Y(t[1]);
            }
          g.b = bounds(g.paths);
          g.cy = Y(g.cy);
        }
      }
      shift += p.w * (k - 1);
    }
  }
  function compactEnabled(cfg) {
    return Number.isFinite(cfg.inkGap) && !cfg.keepSourceGap;
  }
  function compact(page, cfg) {
    if (!compactEnabled(cfg)) return page;
    const target = clip(cfg.inkGap, 0, 1.8);
    const { list, all } = envelopes(page, cfg);
    for (const l of list) {
      if (l.r.fromLine) continue;
      for (const run of blocks(l, cfg)) tighten(run, l, all, cfg, target);
      l.r.minY = Infinity;
      l.r.maxY = -Infinity;
      for (const g of l.ink) {
        l.r.minY = Math.min(l.r.minY, g.b.y1);
        l.r.maxY = Math.max(l.r.maxY, g.b.y2);
      }
    }
    return page;
  }

  function apply(page, cfg) {
    if (!active(cfg)) return page;
    const v = read(cfg.variation),
      { list, all } = envelopes(page, cfg);
    const seed = cfg.seed ^ Math.imul(page.number ?? page.id + 1, 0x45d9f3b) ^ Math.imul(v.roll, 0x17a17925);
    for (const l of list) {
      if (l.r.fromLine) continue;
      const s = seed ^ Math.imul(l.i + 1, 0x9e3779b1);
      const noise = {
        scale: stream(s ^ 0x1426dbf1, 0.17),
        rise: rises(s ^ 0x4fb42de3),
        gap: stream(s ^ 0x2897e514, 0.28),
      };
      for (const run of blocks(l, cfg)) plan(run, l, all, noise, cfg, v);
      l.r.minY = Infinity;
      l.r.maxY = -Infinity;
      for (const g of l.ink) {
        l.r.minY = Math.min(l.r.minY, g.b.y1);
        l.r.maxY = Math.max(l.r.maxY, g.b.y2);
      }
    }
    return Lines.apply(page, cfg);
  }
  return { apply, compact, compactEnabled, read, active, limits, presets };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = InkVariation;

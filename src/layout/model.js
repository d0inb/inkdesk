const PenModel = (() => {
  const clip = (x, l, h) => Math.min(h, Math.max(l, x));
  function random(seed) {
    let s = seed | 0 || 90298;
    function R() {
      s |= 0;
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    R.g = () => (R() + R() + R() + R() - 2) * 1.59;
    R.n = () => R() * 2 - 1;
    return R;
  }
  function bounds(ps) {
    let x1 = Infinity,
      y1 = Infinity,
      x2 = -Infinity,
      y2 = -Infinity;
    for (let p of ps)
      for (let [x, y] of p) {
        if (x < x1) x1 = x;
        if (x > x2) x2 = x;
        if (y < y1) y1 = y;
        if (y > y2) y2 = y;
      }
    return { x1, x2, y1, y2, w: x2 - x1, h: y2 - y1 };
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function select(book, seed) {
    const rng = random(seed ^ 0x74f97e03),
      words = random(seed ^ 0x79a50933),
      bags = new Map(),
      source = new Map();
    for (let list of Object.values(book)) for (let g of list) if (g.r) source.set(g.r[0] + '_' + g.r[1], g);
    function state(c) {
      const list = book[c] || [];
      let bag = bags.get(c);
      if (!bag) {
        bag = { pool: [], last: null };
        bags.set(c, bag);
      }
      if (!bag.pool.length && list.length) {
        bag.pool = list.slice();
        for (let j = bag.pool.length - 1; j > 0; j--) {
          let u = Math.floor(rng() * (j + 1));
          [bag.pool[u], bag.pool[j]] = [bag.pool[j], bag.pool[u]];
        }
        if (bag.pool.length > 1 && bag.pool.at(-1) === bag.last)
          [bag.pool[0], bag.pool[bag.pool.length - 1]] = [bag.pool.at(-1), bag.pool[0]];
      }
      return bag;
    }
    function pick(c, lock = false, referenceId = null, planned = null) {
      const list = book[c] ?? [],
        original = referenceId
          ? list.find((g) => g.id === referenceId) ||
            list.findLast((g) => g.replaces === referenceId) ||
            list[0]
          : null;
      if (list.length < 2 || lock) return original || list[0];
      let bag = state(c),
        opt = original || (planned && list.includes(planned) && bag.last !== planned ? planned : null);
      if (!opt) {
        // If an exact photo sequence used a sample early, the bag may end with that same sample.
        if (bag.pool.length === 1 && bag.pool[0] === bag.last) {
          bag.pool.length = 0;
          bag = state(c);
        }
        if (bag.pool.at(-1) === bag.last)
          [bag.pool[0], bag.pool[bag.pool.length - 1]] = [bag.pool.at(-1), bag.pool[0]];
        opt = bag.pool.at(-1);
      }
      let at = bag.pool.indexOf(opt);
      if (at >= 0) bag.pool.splice(at, 1);
      bag.last = opt;
      return opt;
    }
    // Only real neighbors in a photograph can form a connected run. The input text always wins.
    pick.run = (s, i) => {
      const first = s[i],
        list = book[first] || [];
      if (!list.length || !/[\u3400-\u9fff]/u.test(first)) return [];
      let best = [],
        score = 0;
      for (let start of list) {
        if (!start.r) continue;
        let [row, index] = start.r,
          v = 0,
          candidate = [],
          last = {};
        for (let j = 0; j < 7 && i + j < s.length; j++) {
          let g = source.get(row + '_' + (index + j)),
            ch = s[i + j];
          if (!g || !book[ch]?.includes(g) || !/[\u3400-\u9fff]/u.test(ch)) break;
          let bag = state(ch);
          if (book[ch].length > 1 && (last[ch] || bag.last) === g) break;
          if (j) {
            const u = candidate[j - 1].r,
              t = g.r,
              ref = (u[6] + t[6]) * 0.5,
              dx = t[2] - u[2];
            if (dx < ref * 0.19 || dx > ref * 1.55 || Math.abs(t[3] - u[3]) > ref * 0.4) break;
          }
          if (book[ch].length > 1 && !bag.pool.includes(g)) break;
          v += bag.pool.includes(g) ? 1 : 0.55;
          candidate.push(g);
          last[ch] = g;
        }
        if (candidate.length < 2) continue;
        const val = v + words() * 0.18;
        if (val > score) {
          score = val;
          best = candidate;
        }
      }
      return best;
    };
    return pick;
  }
  // The whole glyph is a rigid shape. Scale and rotation are the same for every point.
  function ink(g, R, amount = 1, skew = 0) {
    const angle = clip(R.g(), -1.9, 1.9) * 0.012 * amount + skew;
    const scale = (1 + clip(R.g(), -1.9, 1.9) * 0.019 * amount) * 0.001,
      co = Math.cos(angle) * scale,
      si = Math.sin(angle) * scale;
    return g.p.map((p) => p.map(([x, y]) => [x * co - y * si, x * si + y * co]));
  }
  // Recover the original photo coordinates of a checked group and rotate its baseline as one piece.
  function phrase(gs, R, amount) {
    let ref = gs.reduce((s, g) => s + g.r[6], 0) / gs.length,
      letters = false;
    let x0 = gs[0].r[2],
      y0 = gs[0].r[3],
      angle = gs.reduce((s, g) => s + g.r[7], 0) / gs.length + R.n() * 0.0075 * amount;
    const co = Math.cos(angle),
      si = Math.sin(angle);
    const raw = gs.map((g) => {
      const [key, i, cx, cy, k, dy] = g.r;
      return g.p.map((p) =>
        p.map(([u, v]) => {
          const x = cx - x0 + (u * 0.001) / k,
            y = cy - y0 + (v * 0.001 - dy) / k;
          return [co * x - si * y, si * x + co * y];
        })
      );
    });
    let boxes = raw.map(bounds),
      b = bounds(raw.flat()),
      mean = boxes.reduce((s, t) => s + t.y1 + t.h / 2, 0) / gs.length;
    let baseline = mean * 0.62 + (b.y1 + b.h * 0.5) * 0.38;
    const k =
      Math.min(
        letters ? 0.77 / b.h : 0.93 / ref,
        1.27 / Math.max(...boxes.map((t) => t.w)),
        1.23 / Math.max(...boxes.map((t) => t.h)),
        1.46 / b.h
      ) *
      (1 + R.n() * 0.016 * amount);
    const shapes = raw.map((ps) =>
      ps.map((p) => p.map(([x, y]) => [(x - b.x1) * k, (y - baseline) * k + (letters ? 0.041 : 0)]))
    );
    return { shapes, k, angle };
  }

  function place(ps, x, y, size) {
    return ps.map((p) => p.map(([a, b]) => [x + a * size, y + b * size]));
  }
  return { random, select, ink, phrase, place, bounds, clip, dist };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = PenModel;

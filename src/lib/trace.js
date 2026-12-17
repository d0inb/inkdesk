/* Binary ink to pen paths. Works in a plain browser and Node. */
const InkTrace = (() => {
  const hypot = Math.hypot;
  function thin(a, w, h) {
    let change = 1;
    const cut = new Int32Array(w * h);
    for (let z = 0; change && z < 128; z++) {
      change = 0;
      for (let pass = 0; pass < 2; pass++) {
        let m = 0;
        for (let i = w + 1; i < a.length - w - 1; i++) {
          if (!a[i]) continue;
          const p2 = a[i - w],
            p3 = a[i - w + 1],
            p4 = a[i + 1],
            p5 = a[i + w + 1],
            p6 = a[i + w],
            p7 = a[i + w - 1],
            p8 = a[i - 1],
            p9 = a[i - w - 1];
          const C = (!p2 & (p3 | p4)) + (!p4 & (p5 | p6)) + (!p6 & (p7 | p8)) + (!p8 & (p9 | p2));
          if (C !== 1) continue;
          const N = Math.min(
            (p9 | p2) + (p3 | p4) + (p5 | p6) + (p7 | p8),
            (p2 | p3) + (p4 | p5) + (p6 | p7) + (p8 | p9)
          );
          if (N < 2 || N > 3) continue;
          if (pass ? (p2 | p3 | !p5) & p4 : (p6 | p7 | !p9) & p8) continue;
          cut[m++] = i;
        }
        for (let i = 0; i < m; i++) a[cut[i]] = 0;
        change += m;
      }
    }
    return a;
  }
  function clean(a, w, h, min) {
    const q = new Int32Array(a.length),
      used = new Uint8Array(a.length);
    const OFF = [1, -1, w, -w, w - 1, w + 1, -w + 1, -w - 1];
    for (let i = 0; i < a.length; i++)
      if (a[i] && !used[i]) {
        let n = 1;
        q[0] = i;
        used[i] = 1;
        for (let k = 0; k < n; k++)
          for (let dx of OFF) {
            let p = q[k] + dx;
            if (a[p] && !used[p]) {
              q[n++] = p;
              used[p] = 1;
            }
          }
        if (n < min) for (let k = 0; k < n; k++) a[q[k]] = 0;
      }
  }
  const dist = (a, b) => hypot(a[0] - b[0], a[1] - b[1]);
  function length(ps) {
    let s = 0;
    for (let i = 1; i < ps.length; i++) s += dist(ps[i - 1], ps[i]);
    return s;
  }
  function simplify(p, e = 0.7) {
    if (p.length <= 2) return p;
    const keep = new Uint8Array(p.length);
    keep[0] = keep[p.length - 1] = 1;
    const todo = [0, p.length - 1];
    while (todo.length) {
      let b = todo.pop(),
        a = todo.pop(),
        [x, y] = p[a],
        dx = p[b][0] - x,
        dy = p[b][1] - y,
        l = dx * dx + dy * dy;
      let j = 0,
        d = e * e;
      for (let i = a + 1; i < b; i++) {
        let u = p[i][0] - x,
          v = p[i][1] - y,
          t = l ? Math.max(0, Math.min(1, (u * dx + v * dy) / l)) : 0,
          m = (u - t * dx) ** 2 + (v - t * dy) ** 2;
        if (m > d) {
          j = i;
          d = m;
        }
      }
      if (j) {
        keep[j] = 1;
        todo.push(a, j, j, b);
      }
    }
    return p.filter((_, i) => keep[i]);
  }
  function smooth(p, rounds = 2) {
    if (p.length < 3) return p;
    for (let t = 0; t < rounds; t++)
      p = p.map((a, i) =>
        !i || i === p.length - 1
          ? a
          : [(p[i - 1][0] + 2 * a[0] + p[i + 1][0]) / 4, (p[i - 1][1] + 2 * a[1] + p[i + 1][1]) / 4]
      );
    return p;
  }
  function trace(src, w, h, opts = {}) {
    let a = src.slice();
    const S = opts.scale || 1;
    for (let x = 0; x < w; x++) a[x] = a[(h - 1) * w + x] = 0;
    for (let y = 0; y < h; y++) a[y * w] = a[y * w + w - 1] = 0;
    clean(a, w, h, opts.minArea || Math.max(7, 16 * S * S));
    thin(a, w, h);
    const xy = (i) => [i % w, Math.floor(i / w)];
    let N = new Map(),
      V = new Map(),
      verts = [],
      edges = [],
      balls = [];
    for (let i = w; i < a.length - w; i++)
      if (a[i]) {
        let ns = [];
        for (let o of [-1, 1, -w, w]) if (a[i + o]) ns.push(i + o);
        for (let x of [1, -1])
          for (let y of [w, -w]) if (a[i + x + y] && !a[i + x] && !a[i + y]) ns.push(i + x + y);
        N.set(i, ns);
      }
    function vertex(ps) {
      let x = 0,
        y = 0,
        id = verts.length;
      for (let p of ps) {
        V.set(p, id);
        x += p % w;
        y += Math.floor(p / w);
      }
      verts.push({ ps, pos: [x / ps.length, y / ps.length], inc: [] });
      return id;
    }
    for (let [i, ns] of N)
      if (!V.has(i)) {
        if (!ns.length) {
          let [x, y] = xy(i);
          balls.push([
            [x - S * 0.7, y - S * 0.85],
            [x + S * 0.7, y + S * 0.85],
          ]);
          continue;
        }
        if (ns.length === 1) vertex([i]);
        if (ns.length > 2) {
          let members = [i];
          V.set(i, -1);
          for (let k = 0; k < members.length; k++)
            for (let p of N.get(members[k]))
              if (N.get(p).length > 2 && !V.has(p)) {
                V.set(p, -1);
                members.push(p);
              }
          vertex(members);
        }
      }
    let passed = new Set();
    const leg = (i, j) => Math.min(i, j) * a.length + Math.max(i, j);
    function walk(start, next, from) {
      let p = [verts[from].pos],
        u = start,
        v = next;
      passed.add(leg(u, v));
      while (!V.has(v)) {
        p.push(xy(v));
        let n = N.get(v);
        let z = n[0] === u ? n[1] : n[0];
        u = v;
        v = z;
        passed.add(leg(u, v));
      }
      const to = V.get(v);
      p.push(verts[to].pos);
      edges.push({ p, from, to, len: length(p) });
    }
    for (let [i, id] of V)
      for (let j of N.get(i)) if (V.get(j) !== id && !passed.has(leg(i, j))) walk(i, j, id);
    for (let [i, n] of N)
      if (n.length === 2 && !V.has(i) && !passed.has(leg(i, n[0]))) walk(i, n[0], vertex([i]));
    let deg = Array(verts.length).fill(0);
    for (let e of edges) {
      deg[e.from]++;
      deg[e.to]++;
    }
    for (let e of edges)
      if (
        (e.from === e.to && e.len < S * 5.2 && deg[e.from] > 2) ||
        (e.len < S * (opts.trim ?? 3.9) &&
          ((deg[e.from] === 1 && deg[e.to] > 2) || (deg[e.to] === 1 && deg[e.from] > 2)))
      ) {
        e.dead = true;
        deg[e.from]--;
        deg[e.to]--;
      }
    const E = (k) => edges[k >> 1],
      forward = (k) => (k % 2 ? E(k).p.slice().reverse() : E(k).p);
    edges.forEach((e, i) => {
      if (!e.dead) {
        verts[e.from].inc.push(i * 2);
        verts[e.to].inc.push(i * 2 + 1);
      }
    });
    function angle(k) {
      let ps = forward(k),
        p = ps[0],
        q = p;
      for (let v of ps) {
        q = v;
        if (dist(q, p) > 6 * S) break;
      }
      return Math.atan2(q[1] - p[1], q[0] - p[0]);
    }
    let pair = new Map();
    for (let { inc } of verts) {
      const arr = inc.slice();
      while (arr.length > 1) {
        let best = -1,
          u,
          v;
        for (let i = 0; i < arr.length; i++)
          for (let j = i + 1; j < arr.length; j++) {
            let r = arr[i],
              s = arr[j],
              value = -Math.cos(angle(r) - angle(s)) + (E(r) === E(s) ? 0.15 : 0);
            if (value > best || u == null) {
              u = r;
              v = s;
              best = value;
            }
          }
        pair.set(u, v);
        pair.set(v, u);
        arr.splice(arr.indexOf(u), 1);
        arr.splice(arr.indexOf(v), 1);
      }
    }
    let paths = [];
    function collect(k) {
      let p = [];
      while (k != null && !E(k).done) {
        let e = E(k);
        e.done = true;
        let q = forward(k);
        p.push(...(p.length ? q.slice(1) : q));
        k = pair.get(k ^ 1);
      }
      if (p.length >= 2) {
        if (length(p) < S * 2 && p.length < 3) {
          let [x, y] = p[0];
          p = [
            [x - S * 0.75, y - S * 0.85],
            [x + S * 0.75, y + S * 0.85],
          ];
        }
        paths.push(simplify(smooth(p, opts.rounds ?? 3), opts.eps ?? 0.66 * S));
      }
    }
    for (let { inc } of verts) for (let k of inc) if (!pair.has(k)) collect(k);
    for (let { inc } of verts) for (let k of inc) collect(k);
    paths.push(...balls);
    return paths.filter((x) => x.length > 1);
  }
  function sortPaths(paths) {
    let work = paths.map((p) => p.slice()),
      ret = [],
      p = [0, 0];
    while (work.length) {
      let best = Infinity,
        k = 0,
        rev = false;
      for (let i = 0; i < work.length; i++) {
        let q = work[i];
        for (let j of [0, q.length - 1]) {
          let [x, y] = q[j],
            d = dist(q[j], p) + 0.17 * x + 0.21 * y;
          if (d < best) {
            k = i;
            rev = j > 0;
            best = d;
          }
        }
      }
      let q = work.splice(k, 1)[0];
      if (rev) q.reverse();
      ret.push(q);
      p = q[q.length - 1];
    }
    return ret;
  }
  return { thin, clean, trace, sortPaths, simplify, smooth, length, dist };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = InkTrace;

// Smooth only freshly traced photos. Hand-recorded strokes and the reviewed library bypass this step.
function refinePhotoInk(paths, scale, mask, w, h) {
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]),
    key = (p) => p[0] + ':' + p[1];
  const counts = new Map();
  for (let p of paths)
    for (let j of [0, p.length - 1]) {
      const a = p[j];
      counts.set(key(a), (counts.get(key(a)) || 0) + 1);
    }
  const on = (x, y) =>
    x >= 1 && y >= 1 && x < w - 1 && y < h - 1 && mask[Math.round(y) * w + Math.round(x)] === 1;
  // Extend a free endpoint along its tangent only where ink is continuous.
  function tip(p) {
    const a = p[0];
    if (counts.get(key(a)) > 1 || p.length < 2) return a;
    let b = p[1];
    for (let v of p) {
      b = v;
      if (dist(a, b) >= 6 * scale) break;
    }
    const d = dist(a, b);
    if (d < 2 * scale) return a;
    const dx = (a[0] - b[0]) / d,
      dy = (a[1] - b[1]) / d;
    let r = 0;
    for (let u = 0.4; u <= 5.2 * scale; u += 0.4) {
      if (!on(a[0] + u * dx, a[1] + u * dy)) break;
      r = u;
    }
    r = Math.max(0, Math.min(3.5 * scale, r - 0.95 * scale) * 0.86);
    return [a[0] + r * dx, a[1] + r * dy];
  }
  return paths.map((p) => {
    let q = [tip(p), ...p.slice(1, -1), tip(p.slice().reverse())],
      out = [q[0]];
    for (let i = 1; i < q.length - 1; i++) {
      const a = q[i - 1],
        b = q[i],
        c = q[i + 1],
        d = dist(a, b),
        e = dist(b, c);
      if (!d || !e) continue;
      const dot = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (d * e);
      if (dot < 0.19 || counts.get(key(b)) || !on(...b)) {
        out.push(b);
        continue;
      }
      const t = Math.min(d * 0.43, e * 0.43, (dot > 0.85 ? 6 : 3.1) * scale);
      const r = [b[0] + ((a[0] - b[0]) * t) / d, b[1] + ((a[1] - b[1]) * t) / d],
        s = [b[0] + ((c[0] - b[0]) * t) / e, b[1] + ((c[1] - b[1]) * t) / e];
      const arc = [r];
      for (let j = 1; j < 5; j++) {
        let u = j / 5,
          v = 1 - u;
        arc.push([0, 1].map((k) => v * v * r[k] + 2 * u * v * b[k] + u * u * s[k]));
      }
      arc.push(s);
      if (arc.every((a) => on(...a))) out.push(...arc);
      else out.push(b);
    }
    out.push(q.at(-1));
    return out;
  });
}

const InkPhotoRefine = refinePhotoInk;
if (typeof module !== 'undefined' && module.exports) module.exports = refinePhotoInk;

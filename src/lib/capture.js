const PenCapture = (() => {
  const T = typeof InkTrace !== 'undefined' ? InkTrace : require('./trace'),
    M = typeof PenModel !== 'undefined' ? PenModel : require('../layout/model');
  const { bounds, clip, dist } = M;
  const refinePhotoInk = typeof InkPhotoRefine === 'function' ? InkPhotoRefine : require('./refine');
  const plan = {
    x: 15,
    y: 29,
    dx: 18,
    dy: 20,
    cols: 10,
    rows: 12,
    marks: [
      [12, 13],
      [198, 13],
      [198, 284],
      [12, 284],
    ],
  };
  function project(quad) {
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad;
    let u = x1 - x2,
      v = x3 - x2,
      a = x0 - x1 + x2 - x3,
      b = y0 - y1 + y2 - y3,
      c = y1 - y2,
      d = y3 - y2;
    let z = u * d - v * c;
    if (!isFinite(z) || Math.abs(z) < 0.01) throw Error('四个角的位置过近');
    let g = (a * d - v * b) / z,
      h = (u * b - a * c) / z;
    let A = x1 - x0 + g * x1,
      B = x3 - x0 + h * x3,
      C = y1 - y0 + g * y1,
      D = y3 - y0 + h * y3;
    return (r, t) => {
      let U = (r - 12) / 186,
        V = (t - 13) / 271,
        q = 1 + g * U + h * V;
      return [(A * U + B * V + x0) / q, (C * U + D * V + y0) / q];
    };
  }
  function cell(i) {
    let { x, y, dx, dy, cols } = plan;
    let r = x + (i % cols) * dx,
      t = y + Math.floor(i / cols) * dy;
    return [r + 1, t + 4.9, r + dx - 1, t + dy - 0.85];
  }
  function grayscale(data, w, h) {
    const y = new Uint8Array(w * h);
    for (let i = 0; i < y.length; i++)
      y[i] = (data[4 * i] * 77 + data[4 * i + 1] * 150 + data[4 * i + 2] * 29) >> 8;
    return { y, w, h };
  }
  function findMarkers(img) {
    const { y, w, h } = img;
    let step = Math.max(1, Math.floor(Math.max(w, h) / 1500)),
      W = Math.floor(w / step),
      H = Math.floor(h / step);
    let v = new Uint8Array(W * H),
      dots = [],
      pix = new Uint8Array(v.length);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) pix[j * W + i] = y[j * step * w + i * step];
    let hist = new Uint32Array(256);
    for (let p of pix) hist[p]++;
    let i = 0,
      u = pix.length * 0.008;
    while (u > 0 && i < 255) u -= hist[i++];
    let threshold = clip(i + 10, 48, 158);
    let offsets = [1, -1, W, -W],
      q = new Int32Array(v.length),
      s = Math.min(W, H) * 0.021;
    for (let k = W + 1; k < pix.length - W - 1; k++)
      if (!v[k] && pix[k] < threshold) {
        let minX = W,
          minY = H,
          maxX = 0,
          maxY = 0,
          n = 1;
        v[k] = 1;
        q[0] = k;
        for (let a = 0; a < n; a++) {
          let b = q[a],
            x = b % W,
            t = (b / W) | 0;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (t < minY) minY = t;
          if (t > maxY) maxY = t;
          for (let o of offsets) {
            let z = b + o;
            if (!v[z] && pix[z] < threshold) {
              v[z] = 1;
              q[n++] = z;
            }
          }
        }
        let dx = maxX - minX + 1,
          dy = maxY - minY + 1;
        if (
          dx < s * 0.39 ||
          dy < s * 0.39 ||
          dx > s * 2.4 ||
          dy > s * 2.4 ||
          dx / dy < 0.59 ||
          dx / dy > 1.62 ||
          n / (dx * dy) < 0.53
        )
          continue;
        dots.push({
          x: (minX + maxX) * 0.5 * step,
          y: (minY + maxY) * 0.5 * step,
          fill: n / (dx * dy),
          a: dx * dy,
        });
      }
    let found = 0;
    let quad = plan.marks.map(([a, b]) => {
      let xx = (w * a) / 210,
        yy = (h * b) / 297,
        closest = 0.33,
        best = null;
      for (let d of dots) {
        let r =
          Math.hypot((d.x - xx) / w, (d.y - yy) / h) +
          0.26 * (1 - d.fill) +
          0.037 * Math.abs(Math.log(d.a / (s * s)));
        if (r < closest) {
          closest = r;
          best = d;
        }
      }
      if (best) {
        found++;
        return [best.x, best.y];
      }
      return [xx, yy];
    });
    return { quad, found };
  }
  function sample(img, rect, proj, level = 1, symbol = '', opts = {}) {
    let [x0, y0, x1, y1] = rect,
      { w: W, h: H, y: src } = img;
    if (proj) {
      x0 += 0.8;
      x1 -= 0.8;
      y0 += 0.74;
      y1 -= 0.74;
    }
    let map = proj || ((u, v) => [u, v]);
    let cw = dist(map(x0, y0), map(x1, y0)),
      ch = dist(map(x0, y0), map(x0, y1));
    if (cw < 5 || ch < 5 || !isFinite(cw + ch)) return null;
    let scale = clip(176 / Math.max(cw, ch), 0.001, 2.7);
    let w = Math.max(12, Math.round(cw * scale)),
      h = Math.max(12, Math.round(ch * scale)),
      a = new Uint8Array(w * h),
      bg = new Uint8Array(a.length);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let [xx, yy] = map(x0 + ((x + 0.5) / w) * (x1 - x0), y0 + ((y + 0.5) / h) * (y1 - y0));
        let i = Math.floor(xx),
          j = Math.floor(yy),
          u = xx - i,
          v = yy - j,
          t = j * W + i;
        a[y * w + x] =
          i < 0 || j < 0 || i >= W - 1 || j >= H - 1
            ? 255
            : Math.round(
                (src[t] * (1 - u) + src[t + 1] * u) * (1 - v) +
                  (src[t + W] * (1 - u) + src[t + W + 1] * u) * v
              );
      }
    let med = new Uint8Array(w * h),
      r = Math.max(6, Math.round(Math.max(w, h) * 0.085));
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let p = 0;
        for (let k = Math.max(0, i - r); k <= Math.min(i + r, w - 1); k += 2) p = Math.max(p, a[j * w + k]);
        med[j * w + i] = p;
      }
    let hist = new Uint32Array(256);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let p = 0;
        for (let k = Math.max(0, j - r); k <= Math.min(j + r, h - 1); k += 2) p = Math.max(p, med[k * w + i]);
        let t = j * w + i;
        let n = (bg[t] = clip(Math.round(((p - a[t]) * 220) / Math.max(108, p)), 0, 255));
        hist[n]++;
      }
    const sparse =
      '·.,。:：∶°一二丨/\\—-−+＋＝ⅠⅡ₁₂₃₄²³⁴√≒＜[]()（）！!iIl1t'.includes(symbol) && symbol.length === 1;
    let max = 255,
      n = w * h * (sparse ? 0.00115 : 0.012);
    while (n > 0 && max > 1) n -= hist[max--];
    if (max < (sparse ? 28 : 16)) return null;
    let th = clip(Math.max(25, max * 0.44) * level, 17, 176);
    let bw = new Uint8Array((w + 8) * (h + 8)),
      ink = 0;
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++)
        if (bg[j * w + i] >= th) {
          bw[(j + 4) * (w + 8) + i + 4] = 1;
          ink++;
        }
    if (ink < (sparse ? 9 : 16) || ink > h * w * 0.62) return null;
    let paths = T.trace(bw, w + 8, h + 8, {
      minArea: sparse ? Math.max(6, Math.floor(w * h * 0.00029)) : Math.max(8, Math.floor(w * h * 0.00068)),
      scale: Math.max(w, h) / 154,
      rounds: 4,
      trim: 3.25,
      eps: 0.71,
    });
    if (!paths.length) return null;
    if (opts.refine !== false) paths = refinePhotoInk(paths, Math.max(w, h) / 154, bw, w + 8, h + 8);
    if (typeof opts.onTrace === 'function') opts.onTrace(paths, w, h);
    return paths;
  }
  function vector(paths, ch) {
    if (!paths?.length || !ch || !ch.trim()) throw Error('请先写字或在照片上框选单字');
    let ps = paths.filter((p) => p.length >= 2 && T.length(p) > 0.01);
    if (!ps.length) throw Error('没有找到清晰笔画');
    let { x1, y1, w, h } = bounds(ps);
    if (Math.max(w, h) < 1) throw Error('笔迹太小');
    let hh = 0.975,
      ww = 1.12,
      lift = 0;
    if (/[0-9A-Za-z]/.test(ch)) {
      hh = 0.79;
      ww = 0.73;
      lift = 0.06;
    }
    if ('（《〈[）]》〉()'.includes(ch)) {
      hh = 0.75;
      ww = 0.49;
    }
    if ('²³⁴⁰¹⁵⁶⁷⁸⁹'.includes(ch)) {
      hh = 0.415;
      ww = 0.385;
      lift = -0.29;
    }
    if ('₀₁₂₃₄₅₆₇₈₉'.includes(ch)) {
      hh = 0.415;
      ww = 0.385;
      lift = 0.3;
    }
    if ('+-−＋＝=÷≈∶＜＞<>×±√'.includes(ch)) {
      hh = 0.63;
      ww = 0.66;
      lift = 0.025;
    }
    if ('°·'.includes(ch)) {
      ww = hh = ch === '°' ? 0.225 : 0.105;
      lift = ch === '°' ? -0.32 : 0.03;
    }
    if ('①②③④⑤⑥⑦⑧⑨⑩'.includes(ch)) {
      hh = ww = 0.79;
    }
    if ('ⅠⅡⅢ'.includes(ch)) {
      hh = 0.805;
      ww = 0.72;
    }
    if ('gipqnsotfh'.includes(ch)) {
      hh = 'ifth'.includes(ch) ? 0.72 : 'gpq'.includes(ch) ? 0.73 : 0.54;
      ww = 0.61;
      lift = 'gpq'.includes(ch) ? 0.2 : (0.89 - hh) / 2;
    }
    if ('。.,，、；：'.includes(ch)) {
      hh = ww = '；：'.includes(ch) ? 0.35 : 0.18;
      lift = 0.34;
    }
    if (ch === '-') {
      hh = 0.13;
      ww = 0.45;
    }
    if (ch === '—') {
      hh = 0.18;
      ww = 0.92;
    }
    if (ch === '一') {
      hh = 0.47;
      ww = 0.95;
    }
    let s = Math.min(hh / (h || 0.0001), ww / (w || 0.0001));
    const usable = ps
      .map((p) =>
        T.simplify(T.smooth(p, 1), 0.004 / s).map(([x, y]) => [
          Math.round((x - x1 - w * 0.5) * s * 1000),
          Math.round(((y - y1 - h * 0.5) * s + lift) * 1000),
        ])
      )
      .filter((p) => p.length >= 2 && T.length(p) > 0.1);
    if (!usable.length) throw Error('没有找到清晰笔画');
    return usable;
  }
  function sheet(cells, id) {
    const esc = (v) =>
      String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    let s = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297" font-family="Microsoft YaHei, PingFang SC, sans-serif">',
      '<rect width="210" height="297" fill="white"/>',
    ];
    for (let [x, y] of plan.marks)
      s.push('<rect x="' + (x - 2.4) + '" y="' + (y - 2.4) + '" width="4.8" height="4.8" fill="black"/>');
    s.push(
      '<text x="20" y="15.5" font-size="5" font-weight="bold" fill="#173e35">我的笔迹  /  采字纸</text>',
      '<text x="189" y="15.5" text-anchor="end" font-size="3.6" fill="#36504b">' + esc(id) + '</text>',
      '<text x="15" y="24" fill="#50655e" font-size="3.15">在每个提示字下方的白框内写一个字。保持平时的字形，避开框线，拍照时保留四角的黑方块。</text>'
    );
    for (let [i, c] of cells.entries()) {
      let [a, b, x, y] = cell(i),
        cx = (a + x) / 2;
      s.push(
        '<rect x="' +
          (a + 0.28) +
          '" y="' +
          (b + 0.2) +
          '" rx=".4" width="' +
          (x - a - 0.56) +
          '" height="' +
          (y - b - 0.4) +
          '" stroke="#d4ddd8" stroke-width=".12" fill="none"/>',
        '<text x="' +
          cx +
          '" y="' +
          (b - 1) +
          '" text-anchor="middle" font-size="3.8" fill="#274c43">' +
          esc(c) +
          '</text>'
      );
    }
    s.push(
      '<text x="15" y="276" font-size="3.3" fill="#516761">手写采集用纸  ·  A4  ·  按原尺寸打印</text>',
      '<text x="195" y="276" text-anchor="end" font-size="3.3" fill="#516761">' + cells.length + ' 字</text>',
      '</svg>'
    );
    return s.join('');
  }
  return { plan, project, cell, grayscale, findMarkers, sample, vector, sheet };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = PenCapture;

const Paper = (() => {
  const M = typeof PenModel !== 'undefined' ? PenModel : require('./model');
  const Ink = typeof InkTrace !== 'undefined' ? InkTrace : require('../lib/trace');
  const { clip, bounds, random } = M;
  const Variation = typeof InkVariation !== 'undefined' ? InkVariation : require('./variation');
  const originals = typeof InkHeadlines === 'undefined' ? {} : InkHeadlines;
  function getOriginal(text) {
    return Object.hasOwn(originals, text) ? originals[text] : null;
  }
  // All characters in a photographed line share one translation and scale, including joins across glyphs.
  function matchLine(chars, frame, maxWidth, size) {
    let scale = Math.min(size * frame.steps, maxWidth) / frame.w;
    for (let i = 0; i < chars.length; i++) {
      let c = chars[i],
        g = frame.glyphs[i],
        box = bounds(g.paths),
        next = frame.glyphs[i + 1];
      if (c.gid === g.id) c.ps = g.paths;
      else {
        // Respect disabled or edited samples without moving surrounding handwriting.
        let k = Math.min(box.w / Math.max(c.b.w, 0.002), box.h / Math.max(c.b.h, 0.002));
        c.ps = c.ps.map((p) =>
          p.map(([x, y]) => [
            (x - c.b.x1 - c.b.w / 2) * k + box.x1 + box.w / 2,
            (y - c.b.y1 - c.b.h / 2) * k + box.y1 + box.h / 2,
          ])
        );
      }
      c.b = bounds(c.ps);
      c.sx = c.sy = scale;
      c.space = 0;
      c.west = -box.x1 * scale;
      c.w = ((next ? bounds(next.paths).x1 : frame.w) - box.x1) * scale;
      c.fromLine = frame.key;
      c.isOriginal = c.gid === g.id;
    }
  }
  function matchPhrase(chars, start, length, size, rng, form) {
    const li = chars.slice(start, start + length);
    if (li.length < 2 || li.some((c) => !c.g?.r || c.sp)) return;
    let { shapes, k, angle } = M.phrase(
      li.map((c) => c.g),
      rng,
      form
    );
    let boxes = shapes.map(bounds);
    if (
      boxes.some(
        (b, i) => i && (b.x1 <= boxes[i - 1].x1 || b.x2 <= boxes[i - 1].x2 || b.x1 - boxes[i - 1].x2 > 0.52)
      )
    )
      return;
    let tag = li[0].src,
      id = li[0].g.r[0];
    for (let [j, c] of li.entries()) {
      let b = boxes[j];
      c.b = b;
      c.ps = shapes[j];
      c.sx = c.sy = size;
      c.west = -b.x1 * size;
      c.w = ((boxes[j + 1]?.x1 ?? b.x2) - b.x1) * size;
      c.fromPhrase = tag;
      c.sourceRow = id;
      c.phraseScale = k * size;
      c.phraseAngle = angle;
      if (j) {
        c.space = 0;
        c.tied = true;
      }
    }
  }
  const defaults = {
    size: 6.4,
    gap: 0.69,
    jitter: 0.29,
    bob: 0.24,
    wave: 0.44,
    form: 0.63,
    pitch: 12.2,
    margin: 16,
    shiftX: 0,
    reach: 236,
    top: 30.5,
    pen: 0.32,
    indent: 2,
    seed: 1827,
    head: true,
    keepTitles: true,
    phrases: true,
    swap: true,
    align: 'left',
    ink: '#18232c',
  };
  const noStart = '，。、！？）》】〕〉；：”’…％,.!?;:)]}';
  const noEnd = '（《【〔〈“‘([{';
  const compact = '，。、；：！？';
  const keepPair = new Set(
    '我们 他们 大家 自己 今天 明天 时间 需要 生活 学习 注意 设计 工作 说明 安排 位置 采用 方法 资料 其中 可以 通过 完成 学校 按照 因为 所以 还有'.split(
      ' '
    )
  );
  function missing(s, book) {
    let out = new Map();
    for (let c of s) if (c.trim() && !book[c]?.length) out.set(c, (out.get(c) || 0) + 1);
    return Array.from(out, ([c, n]) => ({ c, n }));
  }
  function rowsOf(text) {
    return text.replace(/\r\n?/g, '\n').replace(/\t/g, '　　').split('\n');
  }

  // Keep at least the editor's existing 5 mm paper margin on either side.
  // Only this paper constraint is known before a pen and its holder have been tested.
  function horizontal(cfg) {
    const margin = Number.isFinite(cfg?.margin) ? cfg.margin : defaults.margin,
      limit = Math.max(0, Math.floor((margin - 5) * 2) / 2);
    const requested = Number.isFinite(cfg?.shiftX) ? cfg.shiftX : 0;
    const shift = clip(Math.round(requested * 2) / 2, -limit, limit) || 0;
    return {
      shift,
      limit,
      left: margin + shift,
      right: margin - shift,
      x1: margin + shift,
      x2: 210 - margin + shift,
      width: 210 - 2 * margin,
    };
  }
  // Translate the finished geometry once. Sample selection, wrapping, simplification,
  // per-character overrides and page fitting see precisely the same source positions.
  function translatePage(page, dx) {
    if (!dx) return page;
    const x = (v) => (Math.round(v * 1000) + Math.round(dx * 1000)) / 1000;
    for (const g of page.items) {
      for (const path of g.paths) for (const pt of path) pt[0] = x(pt[0]);
      if (g.miss) {
        g.b.x1 += dx;
        g.b.x2 += dx;
      } else if (g.paths.length) g.b = bounds(g.paths);
    }
    // page.paths shares the point arrays with items. Never translate it a second time.
    for (const r of page.rows) r.x += dx;
    if (page.images) for (const img of page.images) img[0] += dx;
    if (page.rules)
      for (const rule of page.rules) {
        rule[0] = x(rule[0]);
        rule[2] = x(rule[2]);
      }
    if (Number.isFinite(page.dx)) page.dx += dx;
    return page;
  }
  function layout(text, book, custom = {}, opts = {}) {
    let cfg = { ...defaults, ...custom };
    cfg.shiftX = horizontal(cfg).shift;
    let { size, gap, jitter, bob, wave, form, pitch, margin, reach, top, pen, indent, seed, head, swap } =
      cfg;
    const R = random(seed),
      phraseR = random(seed ^ 0x5ed7234d),
      pick = M.select(book, seed),
      X = 210 - margin,
      left = margin,
      full = X - left,
      end = Math.min(297 - top, reach),
      bottom = top + end;
    let pages = [],
      pg,
      prevY = 0,
      basePitch = Math.max(size * 1.22, pitch),
      num = 0,
      sourceIndex = 0;
    const approxMissing = missing(text, book),
      bad = !text.trim();
    // Only the layout stream expands tabs and folds CRLF. Pin offsets always refer to the original UTF-16 text.
    let rawIndex = null;
    if (/[\r\t]/.test(text)) {
      rawIndex = [];
      for (let i = 0; i < text.length; i++) {
        rawIndex.push(i);
        if (text[i] === '\t') rawIndex.push(i);
        if (text[i] === '\r' && text[i + 1] === '\n') i++;
      }
    }
    let maxR = 0;
    function startPage() {
      pg = { items: [], rows: [], id: pages.length, paths: [], w: 210, h: 297 };
      pages.push(pg);
      prevY = top;
    }
    startPage();
    let lastKind = '';
    for (let [idx, s] of rowsOf(text).entries()) {
      let trim = s.trim(),
        kind = 'body';
      if (head) {
        if (
          idx === 0 &&
          trim &&
          [...trim].length <= 24 &&
          !/[。！？，；]/.test(trim) &&
          (s.includes('说明') || s.includes('设计') || s.includes('概况') || opts.titleFirst)
        )
          kind = 'title';
        else if (/^[一二三四五六七八九十]+[、 .．]/.test(trim) && trim.length <= 32) kind = 'sub';
      }
      const frame =
        head && cfg.keepTitles && getOriginal(trim) && !missing(trim, book).length ? getOriginal(trim) : null;
      if (frame) kind = frame.key === 'H' ? 'sub' : 'title';
      if (opts.short) kind = 'short';
      if (!trim) {
        prevY += basePitch * 0.91;
        lastKind = 'blank';
        sourceIndex += s.length + 1;
        continue;
      }
      let lineS = kind === 'title' ? size * 1.34 : kind === 'sub' ? size * 1.102 : size;
      let chars = [],
        prev = '',
        runS = R.n() * 0.5,
        runSkew = R.n() * 0.011;
      let nextRef = 0,
        parStart = sourceIndex,
        queue = [],
        groups = [];
      for (let ch of s) {
        if (frame && !ch.trim()) {
          sourceIndex += ch.length;
          continue;
        }
        if (!ch.trim()) {
          chars.push({ ch, sp: true, w: ch === '　' ? lineS : lineS * 0.42, src: sourceIndex });
          sourceIndex += ch.length;
          prev = ch;
          continue;
        }
        let at = sourceIndex - parStart;
        let useGroups = cfg.phrases && swap && !frame && !getOriginal(trim);
        if (useGroups && !queue.length) {
          queue = pick.run(s, at);
          if (queue.length > 1) groups.push([chars.length, queue.length]);
        }
        let suggested = queue.shift();

        let g = pick(ch, !swap, frame?.glyphs[nextRef++]?.id, suggested),
          miss = !g;
        let inkR = random(Math.floor(R() * 0x7fffffff));
        runSkew = runSkew * 0.73 + R.n() * 0.012;
        const amp = clip(form, 0, 1.5) * (compact.includes(ch) ? 0.64 : 1);
        let ps = miss
          ? []
          : frame
            ? M.ink(g, inkR, 0, 0)
            : M.ink(g, inkR, amp, (g.r?.[7] || 0) + runSkew * form * 0.35);
        let b = miss ? { x1: -0.4, x2: 0.4, y1: -0.45, y2: 0.45, w: 0.8, h: 0.9 } : bounds(ps);
        let sx = lineS,
          sy = lineS;
        if (b.h > 1.215 || b.w > 1.25) sx = sy = lineS * Math.min(1.215 / b.h, 1.25 / b.w);
        let extra = 0;
        if (compact.includes(ch)) extra = 0.32 * lineS;
        if (ch === '.') extra = 0.12 * lineS;
        if ('《》（）'.includes(ch)) extra = 0.06 * lineS;
        if (ch === '1') extra += 0.1 * lineS;
        let natural = b.w * sx + extra,
          w = natural;
        if (/[\u3400-\u9fff]/u.test(ch)) w = Math.max(lineS * 0.525, natural);
        if (/[a-zA-Z0-9]/.test(ch)) w = Math.max(lineS * 0.23, natural);
        let y = R.g(),
          west = (w - b.w * sx) * (compact.includes(ch) ? 0.18 : 0.5) - b.x1 * sx;
        runS = runS * 0.63 + 0.5 * R.n();
        let space =
          gap +
          (kind === 'title' ? 0.26 * lineS : kind === 'sub' ? 0.032 * lineS : 0) +
          jitter * (clip(R.g(), -1.7, 1.75) * 0.79 + runS * 0.85);
        if (/[0-9A-Za-z.]/.test(ch) && /[0-9A-Za-z.]/.test(prev)) space *= 0.65;
        space = Math.max(0.11, pen * 0.6, space);
        if (noStart.includes(ch) || noEnd.includes(prev)) space *= 0.91;
        chars.push({ ch, g, ps, sx, sy, gid: g?.id, miss, b, w, extra, west, y, space, src: sourceIndex });
        num++;
        sourceIndex += ch.length;
        prev = ch;
      }
      sourceIndex++;
      if (frame) matchLine(chars, frame, full - 4.8, size);
      else for (let [start, length] of groups) matchPhrase(chars, start, length, lineS, phraseR, form);
      let begin = 0,
        paraline = 0;
      while (begin < chars.length) {
        let center = kind === 'title' || cfg.align === 'center' || kind === 'short';
        let offset = kind === 'body' && !paraline && !center && !/^[\s　]/.test(s) ? indent * size : 0;
        let rowWave = frame ? 0.65 : wave;
        let slight = center ? 0 : clip(R.g() * 0.35 * rowWave, -0.8, 0.8) + 0.8 * rowWave;
        let rightLimit = full - offset - slight - Math.max(0.45, pen * 1.3);
        let j = begin,
          measured = 0;
        for (; j < chars.length; j++) {
          let c = chars[j],
            sp = j === begin || c.sp || chars[j - 1].sp ? 0 : c.space;
          if (measured + sp + c.w > rightLimit && j > begin) break;
          measured += sp + c.w;
        }
        if (j < chars.length && j > begin + 1) {
          // Prefer a complete closing phrase to a last line containing only one word and punctuation.
          const stop = j,
            leftCount = chars.length - j;
          if (leftCount <= 5 && j - begin >= 12) {
            let floor = begin + Math.ceil((j - begin) * 0.66),
              candidate = Math.max(floor, chars.length - 7);
            for (let k = Math.min(candidate, j - 1); k >= floor; k--) {
              if ('《（【“'.includes(chars[k].ch) || '。！？；，、'.includes(chars[k - 1].ch)) {
                candidate = k;
                break;
              }
            }
            j = Math.min(candidate, j);
          }

          for (let attempt = 0; attempt < 10 && j > begin + 1; attempt++) {
            const before = j;
            while (j > begin + 1 && (chars[j].tied || keepPair.has(chars[j - 1].ch + chars[j].ch))) j--;
            while (j > begin + 1 && (noStart.includes(chars[j].ch) || noEnd.includes(chars[j - 1].ch))) j--;
            if (/[A-Za-z0-9²³⁴₁₂₃₄]/.test(chars[j].ch) && /[A-Za-z0-9.²³⁴₁₂₃₄]/.test(chars[j - 1].ch)) {
              let word = j;
              while (word > begin && /[A-Za-z0-9.²³⁴₁₂₃₄-]/.test(chars[word - 1].ch)) word--;
              if (j - word <= 16 && word > begin + 1) j = word;
            }
            if (j === before) break;
          }
          if (j <= begin || chars[j].tied) {
            let k = stop;
            while (k > begin && chars[k].tied) k--;
            if (k > begin) j = k;
          }
        }
        let li = chars.slice(begin, j);
        if (!li.length) throw Error('排版宽度不足');
        while (li.length > 1 && li.at(-1).sp) li.pop();
        let used = 0;
        for (let [i, c] of li.entries()) {
          c.off = used + (i && !c.sp && !li[i - 1].sp ? c.space : 0);
          used = c.off + c.w;
        }
        let origin = left + (center ? (full - used) / 2 : offset + slight + 0.26);
        let phase = R() * Math.PI * 2,
          slope = R.n() * 0.92 * wave,
          rate = R() * 0.42 + 0.68;
        let flow = R.n() * 0.4,
          dy = R.n() * 0.15;
        let y1 = Infinity,
          y2 = -Infinity,
          phraseDy = 0;
        for (let c of li) {
          if (c.sp) continue;
          let t = (c.off + c.w / 2) / Math.max(used, 1);
          dy = dy * 0.6 + R.n() * 0.27;
          flow = clip(flow * 0.78 + dy, -0.85, 0.85);
          let base =
            wave * (0.59 * Math.sin(phase + t * Math.PI * 2 * rate) + 0.55 * flow) + slope * (t - 0.5);
          c.dy = (base + bob * clip(c.y * 0.83, -1.65, 1.65)) * (kind === 'title' ? 0.71 : 1);
          if (c.fromLine) c.dy = 0;
          else if (c.tied) c.dy = phraseDy;
          else phraseDy = c.dy;
          c.cx = origin + c.off + c.west;
          y1 = Math.min(y1, c.dy + c.b.y1 * c.sy);
          y2 = Math.max(y2, c.dy + c.b.y2 * c.sy);
        }
        if (!isFinite(y1)) {
          begin = j;
          continue;
        }
        let step =
          basePitch +
          (lastKind === 'title'
            ? size * 0.7
            : lastKind === 'sub'
              ? size * 0.27
              : kind === 'sub' && paraline === 0
                ? size * 0.34
                : 0);
        if (!paraline && lastKind === 'body' && kind === 'body') step += size * 0.11;
        step += clip(R.g(), -1.4, 1.4) * 0.42 * rowWave;
        let y = pg.rows.length
          ? Math.max(prevY + step, pg.rows.at(-1).maxY + Math.max(0.63, pen * 1.7) - y1)
          : Math.max(top, prevY) - y1 + 0.55;
        if (y + y2 + pen / 2 > bottom - 0.22) {
          if (pg.rows.length) startPage();
          y = top - y1 + 0.55;
        }
        let record = {
          txt: li.map((z) => z.ch).join(''),
          kind,
          x: origin,
          y,
          used,
          maxY: y + y2,
          minY: y + y1,
          count: 0,
          index: idx,
        };
        for (let c of li)
          if (!c.sp) {
            const h = y + c.dy;
            let paths = [];
            if (!c.miss) {
              let precision = opts.precision ?? (c.fromLine ? 0.009 : 0.011);
              // Quantize a photographed line in its own frame. Moving it only translates the exported points.
              const ox = c.fromLine ? c.cx : 0,
                oy = c.fromLine ? h - frame.h * 0.5 * c.sy : 0;
              const xUnits = Math.round(ox * 1000),
                yUnits = Math.round(oy * 1000);
              for (let p of c.ps) {
                let q = Ink.simplify(
                  p.map(([a, b]) => [c.cx - ox + c.sx * a, h - oy + c.sy * b]),
                  precision
                );
                q = q.map(([x, y]) => [
                  (Math.round(x * 1000) + xUnits) / 1000,
                  (Math.round(y * 1000) + yUnits) / 1000,
                ]);
                q = q.filter((p, i) => !i || M.dist(p, q[i - 1]) > 0.004);
                if (q.length > 1 && Ink.length(q) > 0.021) paths.push(q);
              }
            }
            let b = c.miss
              ? {
                  x1: c.cx - c.sx * 0.38,
                  x2: c.cx + c.sx * 0.38,
                  y1: h - c.sy * 0.45,
                  y2: h + c.sy * 0.45,
                  w: c.sx * 0.76,
                  h: c.sy * 0.9,
                }
              : bounds(paths);
            if (!Number.isFinite(b.x1)) throw Error('字形没有有效笔画  ' + c.ch);
            let item = {
              ch: c.ch,
              gid: c.gid,
              src: rawIndex ? rawIndex[c.src] : c.src,
              cy: h,
              b,
              miss: c.miss,
              paths,
              row: pg.rows.length,
            };
            if (c.fromPhrase !== undefined) {
              item.fromPhrase = c.fromPhrase;
              item.sourceRow = c.sourceRow;
              item.phraseScale = c.phraseScale;
              item.phraseAngle = c.phraseAngle;
            }
            if (c.fromLine) {
              item.fromLine = c.fromLine;
              item.isOriginal = c.isOriginal;
              record.fromLine = c.fromLine;
            }
            pg.items.push(item);
            if (!opts.lazy) pg.paths.push(...paths);
            record.count++;
          }
        pg.rows.push(record);
        prevY = y;
        lastKind = kind;
        begin = j;
        paraline++;
        while (begin < chars.length && chars[begin].sp) begin++;
      }
    }
    for (let p of pages) {
      Variation.apply(p, cfg);
      if (opts.pins)
        for (let item of p.items) {
          if (item.fromLine || item.miss) continue;
          const pin = opts.pins[item.src];
          if (!pin || pin.ch !== item.ch) continue;
          const g = book[item.ch]?.find((t) => t.id === pin.id);
          if (!g) continue;
          if (g.id !== item.gid) Object.assign(item, replaceOne(item, g));
          item.pinned = true;
        }
      if (opts.pins && !opts.lazy && p.items.some((item) => item.pinned))
        p.paths = p.items.flatMap((it) => it.paths);
      translatePage(p, cfg.shiftX);
      stats(p, cfg);
    }
    return { pages, cfg, missing: approxMissing, count: num, empty: bad };
  }
  // A local choice is fitted into its existing footprint. Reflow and neighbors are untouched.
  function replaceOne(item, g) {
    if (item.miss || item.fromLine || item.gid === g.id) return item;
    const cell = item.b,
      ps = M.ink(g, M.random(1), 0, g.r?.[7] || 0),
      b = bounds(ps);
    const sz = Math.min(
      Math.max(0.04, cell.w) / Math.max(0.00001, b.w),
      Math.max(0.04, cell.h) / Math.max(0.00001, b.h)
    );
    const x = cell.x1 + cell.w * 0.5 - (b.x1 + b.w * 0.5) * sz,
      y = cell.y1 + cell.h * 0.5 - (b.y1 + b.h * 0.5) * sz;
    const paths = M.place(ps, x, y, sz)
      .map((p) =>
        Ink.simplify(p, 0.009)
          .map((t) => t.map((v) => Math.round(v * 1000) / 1000))
          .filter((pt, i, q) => !i || M.dist(pt, q[i - 1]) > 0.002)
      )
      .filter((t) => t.length > 1 && Ink.length(t) > 0.005);
    if (!paths.length) return item;
    return {
      ...item,
      gid: g.id,
      paths,
      b: bounds(paths),
      sourceRow: undefined,
      fromPhrase: undefined,
      phraseAngle: undefined,
      phraseScale: undefined,
      pinned: true,
    };
  }
  function stats(p, cfg) {
    let b = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity },
      down = 0,
      up = 0,
      n = 0,
      last = null;
    for (let g of p.items) {
      let r = g.b;
      b.x1 = Math.min(r.x1, b.x1);
      b.x2 = Math.max(r.x2, b.x2);
      b.y1 = Math.min(r.y1, b.y1);
      b.y2 = Math.max(r.y2, b.y2);
      for (let path of g.paths) {
        if (last) up += M.dist(last, path[0]);
        last = path.at(-1);
        down += Ink.length(path);
        n++;
      }
    }
    if (!p.items.length) b = { x1: 0, y1: 0, x2: 0, y2: 0 };
    b.w = b.x2 - b.x1;
    b.h = b.y2 - b.y1;
    p.b = b;
    p.down = down;
    p.up = up;
    p.penRuns = n;
    const area = horizontal(cfg);
    p.fit =
      !!n &&
      b.w + cfg.pen < 210 &&
      b.h + cfg.pen <= cfg.reach + 0.001 &&
      b.x1 >= area.x1 - 0.01 &&
      b.x2 <= area.x2 + 0.01 &&
      b.y1 >= cfg.top - 0.01 &&
      b.y2 <= cfg.top + cfg.reach + 0.01;
    return p;
  }
  // Paper coordinates stay fixed. A hand-adjusted frame can extend past the original preset.
  function frameOptions(page, cfg) {
    if (!page?.inkFrame) return cfg;
    const top = Math.min(
      cfg.top,
      Math.max(5, Math.floor((page.b.y1 - cfg.pen / 2 + 0.000001) * 1000) / 1000)
    );
    const bottom = Math.max(
      cfg.top + cfg.reach,
      Math.min(292, Math.ceil((page.b.y2 + cfg.pen / 2 - 0.000001) * 1000) / 1000)
    );
    return { ...cfg, margin: 5, shiftX: 0, top, reach: Math.round((bottom - top) * 1000) / 1000 };
  }
  function svg(page, cfg, box = 'paper') {
    cfg = frameOptions(page, cfg);
    if (page.items.some((i) => i.miss) || !page.penRuns) throw Error('本页含有未录入的字，无法生成完整路径');
    if (!page.fit) throw Error('笔迹超过设定范围');
    let pad = 1.5,
      b = page.b;
    let dx = 0,
      dy = 0,
      w = 210,
      h = 297;
    if (box === 'trim') {
      dx = b.x1 - pad;
      dy = b.y1 - pad;
      w = b.w + 2 * pad;
      h = b.h + 2 * pad;
    } else if (box === 'window') {
      dy = cfg.top;
      h = cfg.reach;
    }
    const n = (x) => String(Math.round(x * 1000) / 1000);
    let output = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        n(w) +
        'mm" height="' +
        n(h) +
        'mm" viewBox="0 0 ' +
        n(w) +
        ' ' +
        n(h) +
        '">',
      '<g fill="none" stroke="' +
        (/^(#[a-f0-9]{6})$/i.test(cfg.ink) ? cfg.ink : '#18232c') +
        '" stroke-width="' +
        n(cfg.pen) +
        '" stroke-linecap="round" stroke-linejoin="round">',
    ];
    for (let i of page.items)
      for (let path of i.paths) {
        let a = [];
        for (let j = 0; j < path.length; j++) {
          let [x, y] = path[j];
          a.push((j ? 'L' : 'M') + n(x - dx) + ' ' + n(y - dy));
        }
        output.push('<path d="' + a.join('') + '"/>');
      }
    output.push('</g>', '</svg>');
    return output.join('\n');
  }
  return {
    defaults,
    missing,
    layout,
    svg,
    frameOptions,
    stats,
    rowsOf,
    getOriginal,
    replaceOne,
    horizontal,
    translatePage,
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Paper;

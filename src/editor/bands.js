// Split long A4 layouts into two 210 × 236 mm canvases without cutting a glyph.
const SheetBands = (() => {
  const P = typeof Paper !== 'undefined' ? Paper : require('../layout/paper');
  const height = 236,
    mm = (n) => Math.round(n * 1000) / 1000;
  function zone(cfg) {
    const delta = mm(cfg.reach - height),
      upper = cfg.top,
      lower = mm(cfg.top + delta);
    return {
      height,
      delta,
      upper,
      lower,
      upperCenter: mm(upper + height / 2),
      lowerCenter: mm(lower + height / 2),
    };
  }
  function bounds(page, cfg) {
    let x1 = Infinity,
      x2 = -Infinity,
      y1 = Infinity,
      y2 = -Infinity;
    for (const g of page?.items || [])
      if (!g.rule && !g.miss && g.paths?.length) {
        x1 = Math.min(x1, g.b.x1);
        x2 = Math.max(x2, g.b.x2);
        y1 = Math.min(y1, g.b.y1);
        y2 = Math.max(y2, g.b.y2);
      }
    if (!Number.isFinite(x1)) return null;
    const pad = cfg.pen / 2;
    return {
      left: mm(x1 - pad),
      right: mm(210 - x2 - pad),
      top: mm(y1 - pad),
      bottom: mm(297 - y2 - pad),
      h: mm(y2 - y1 + cfg.pen),
      within: y1 - pad >= 20.5 - 0.000001 && y2 + pad <= 276.5 + 0.000001,
    };
  }
  function parts(page, cfg, allowGaps = false) {
    cfg = P.frameOptions(page, cfg);
    if (!page.fit || !page.penRuns) throw Error('请先检查纸面排版范围。');
    if (!allowGaps && page.items.some((g) => g.miss))
      throw Error('本页还有缺字。请先补录或明确选择留空试写。');
    if (!(cfg.reach > height && cfg.reach <= 287)) throw Error('当前高度无需分段。');
    const z = zone(cfg),
      rows = new Map(),
      out = [[], []],
      r = cfg.pen / 2 - 0.001;
    for (const [i, g] of page.items.entries()) {
      if (g.rule || g.miss || !g.paths.length) continue;
      const id = g.row ?? i;
      if (!rows.has(id)) rows.set(id, { a: Infinity, b: -Infinity, items: [] });
      const row = rows.get(id);
      row.items.push(g);
      row.a = Math.min(row.a, g.b.y1);
      row.b = Math.max(row.b, g.b.y2);
    }
    for (const row of rows.values()) {
      const top = row.a >= z.upper + r && row.b <= z.upper + height - r,
        bot = row.a >= z.lower + r && row.b <= z.lower + height - r;
      if (!top && !bot) throw Error('有一整行无法放进任一分段。请缩小字形或改用完整 A4。');
      const index = top && (!bot || (row.a + row.b) / 2 <= 148.5) ? 0 : 1;
      out[index].push(...row.items);
    }
    const files = [];
    for (const [index, items] of out.entries()) {
      if (!items.length) continue;
      const setting = { ...cfg, reach: height, top: index === 0 ? z.upper : z.lower };
      const part = P.stats({ items }, setting);
      if (!part.fit) throw Error('分段超出画布，未生成文件。');
      files.push({
        index,
        top: setting.top,
        runs: part.penRuns,
        label: index === 0 ? '01-上段' : '02-下段',
        svg: P.svg(part, setting, 'window'),
      });
    }
    if (
      !files.length ||
      files.reduce((n, f) => n + f.runs, 0) !==
        page.items.filter((g) => !g.rule && !g.miss).reduce((n, g) => n + g.paths.length, 0)
    )
      throw Error('分段校验未通过。');
    return files;
  }
  function instructions(cfg) {
    const z = zone(cfg);
    return (
      [
        'A4 纵向｜分段对位',
        '',
        '每个 SVG 都是 210 × 236 mm，包含空白。按 100% 原尺寸导入，保留画布，不要按笔迹外框居中或缩放。',
        '每段的水平中心对准 A4 纸的横向中心。两段使用同一张纸，保持纸面朝向和左右位置不变。',
        '01 上段的画布中心对准距纸顶 ' +
          z.upperCenter +
          ' mm 处。画布覆盖距纸顶 ' +
          z.upper +
          ' 至 ' +
          mm(z.upper + height) +
          ' mm。',
        '02 下段的画布中心对准距纸顶 ' +
          z.lowerCenter +
          ' mm 处。画布覆盖距纸顶 ' +
          z.lower +
          ' 至 ' +
          mm(z.lower + height) +
          ' mm。',
        '两次对位相差 ' + z.delta + ' mm。等设备停止后再重新定位。若某一段没有笔迹，不会生成那一段。',
        '先用废纸复核笔夹、纸张固定和落点。无法保留画布尺寸或无法重新定位时，请勿继续写正式稿。',
      ].join('\r\n') + '\r\n'
    );
  }
  function add(archive, stem, page, cfg, allow = false) {
    cfg = P.frameOptions(page, cfg);
    const general = '00-分段对位说明.txt',
      note = '\uFEFF' + instructions(cfg);
    const entry = archive.files.find(([name]) => name === general);
    const separator = '\r\n按页对位';
    if (!entry) archive.file(general, note);
    else if (entry[1].split(separator)[0] !== note) {
      // A single ZIP may mix pages with different crop extents. Name each exception explicitly.
      if (!entry[1].includes(separator))
        entry[1] += separator + '\r\n以下各页请改用相应文件名的对位说明。其余页面沿用上方位置。\r\n';
      const file = stem + '-分段对位说明.txt';
      entry[1] += file + '\r\n';
      archive.file(file, note);
    }
    for (const part of parts(page, cfg, allow)) archive.file(stem + '-' + part.label + '.svg', part.svg);
    return archive;
  }
  // A4 paper coordinates, independent of the overlapping 236 mm calibration canvases.
  const target = 130.4,
    clearance = 0.1;
  function visible(page, g) {
    return !g.rule && !g.omitted && !page.rows?.[g.row]?.omitted;
  }
  function gap(page, cfg) {
    const rows = new Map(),
      radius = cfg.pen / 2;
    if (!Number.isFinite(radius) || radius <= 0) throw Error('请检查笔宽设置。');
    // Keep all glyphs of a line together, even if its punctuation is vertically isolated.
    for (const g of page.items) {
      if (!visible(page, g) || g.miss || !g.paths?.length) continue;
      const id = g.row ?? g,
        { y1, y2 } = g.b;
      if (!Number.isFinite(y1) || !Number.isFinite(y2) || y1 > y2) throw Error('笔迹坐标无效，无法分段。');
      const row = rows.get(id) || { a: Infinity, b: -Infinity };
      row.a = Math.min(row.a, y1 - radius);
      row.b = Math.max(row.b, y2 + radius);
      rows.set(id, row);
    }
    // Sweep the union across ALL columns. Only a full-width blank strip is safe.
    let exact, inner, outer;
    function consider(top, bottom) {
      // Round inwards to the SVG's 0.001 mm grid, including half-micron pen radii.
      const lo = Math.ceil((top + clearance) * 1000 - 1e-7),
        hi = Math.floor((bottom - clearance) * 1000 + 1e-7);
      if (lo > hi) return;
      const edge = top === 0 || bottom === 297;
      const safe = lo <= target * 1000 && target * 1000 <= hi;
      const aim = safe || edge ? target : (top + bottom) / 2;
      const cut = Math.max(lo, Math.min(hi, Math.round(aim * 1000))) / 1000;
      const band = { cut, top, bottom, target, clearance };
      const nearer = (other) => !other || Math.abs(cut - target) < Math.abs(other.cut - target) - 1e-9;
      if (safe) exact = band;
      else if (!edge && nearer(inner)) inner = band;
      else if (edge && nearer(outer)) outer = band;
    }
    let cursor = 0;
    for (const row of [...rows.values()].sort((r, s) => r.a - s.a)) {
      if (row.a > cursor) consider(cursor, Math.min(297, row.a));
      cursor = Math.max(cursor, row.b);
      if (cursor >= 297) break;
    }
    if (cursor < 297) consider(cursor, 297);
    // A single line can cover the target with no interline gap on either side.
    if (!exact && !inner && !outer) throw Error('整页没有可安全分段的空隙，请改用完整 A4。');
    return exact || inner || outer;
  }
  function gapParts(page, cfg, allowGaps = false) {
    cfg = P.frameOptions(page, cfg);
    const glyphs = page.items.filter((g) => visible(page, g));
    if (!allowGaps && glyphs.some((g) => g.miss)) throw Error('本页还有缺字。请先补录或明确选择留空试写。');
    const ink = glyphs.filter((g) => !g.miss && g.paths?.length);
    if (!ink.length) return [];
    if (!page.fit || !page.penRuns) throw Error('请先检查纸面排版范围。');
    const { cut } = gap(page, cfg),
      out = [[], []],
      radius = cfg.pen / 2;
    // Preserve the original pen order inside each part, including interleaved columns.
    for (const g of ink) {
      const { x1, x2, y1, y2 } = g.b;
      if (x1 < radius - 1e-8 || x2 > 210 - radius + 1e-8 || y1 < radius - 1e-8 || y2 > 297 - radius + 1e-8)
        throw Error('笔迹超出 A4 纸面，未生成文件。');
      if (y2 + radius <= cut - clearance + 1e-8) out[0].push(g);
      else if (y1 - radius >= cut + clearance - 1e-8) out[1].push(g);
      else throw Error('分界处有笔迹，未生成文件。');
    }
    const files = [];
    for (const [index, items] of out.entries()) {
      if (!items.length) continue;
      const top = index ? cut : 0,
        height = index ? mm(297 - cut) : cut,
        label = index ? '2_LOWER' : '1_UPPER';
      const setting = { ...cfg, top, reach: height },
        part = P.stats({ items }, setting);
      if (!part.fit) throw Error('分段超出画布，未生成文件。');
      const note =
        '<!-- A4 210 x 297 mm | ' +
        label +
        ' | paper-top offset: ' +
        top.toFixed(3) +
        ' mm | cut from paper top: ' +
        cut.toFixed(3) +
        ' mm -->';
      const svg = P.svg(part, setting, 'window').replace('<g ', note + '\n<g ');
      files.push({ index, cut, top, height, runs: part.penRuns, svg, label });
    }
    if (files.reduce((n, f) => n + f.runs, 0) !== ink.reduce((n, g) => n + g.paths.length, 0))
      throw Error('分段校验未通过。');
    return files;
  }
  function addGap(archive, pageNo, page, cfg, allowGaps = false) {
    if (!Number.isSafeInteger(pageNo) || pageNo < 1) throw Error('请检查分段页码。');
    const files = gapParts(page, cfg, allowGaps),
      stem = 'P' + String(pageNo).padStart(2, '0') + '_';
    const cut = files[0]?.cut ?? target;
    const lines = [
      'A4 纵向｜第 ' + pageNo + ' 页',
      '本页分界距纸顶 ' + cut.toFixed(3) + ' mm。',
      '',
      '按 100% 原尺寸导入，保留画布和留白。画布左边缘对齐纸张左边缘，所有高度均从纸顶向下量。',
    ];
    for (const part of files) {
      const name = stem + part.label + '.svg';
      archive.file(name, part.svg);
      lines.push(
        '',
        name + '  ' + (part.index ? '下段' : '上段') + '  210 × ' + part.height.toFixed(3) + ' mm',
        '画布上缘距纸顶 ' +
          part.top.toFixed(3) +
          ' mm，下缘距纸顶 ' +
          mm(part.top + part.height).toFixed(3) +
          ' mm。'
      );
    }
    if (files.length < 2)
      lines.push('', files.length ? '无笔迹的另一段已跳过。' : '本页无笔迹，未生成 SVG。');
    archive.file(stem + 'ALIGNMENT.txt', '\uFEFF' + lines.join('\r\n') + '\r\n');
    return archive;
  }
  return { zone, bounds, parts, instructions, add, height, gap, gapParts, addGap };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SheetBands;

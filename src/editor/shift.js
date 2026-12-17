// A proof has only single-line strokes. Its 210 mm-wide viewport uses the same coordinates as a manuscript.
const ShiftProof = (() => {
  const P = typeof Paper !== 'undefined' ? Paper : require('../layout/paper');
  const mm = (v) => Math.round(v * 1000) / 1000;
  function make(config, stage = 'sides') {
    if (!['sides', 'corners'].includes(stage)) throw Error('请选择试写方式。');
    const cfg = { ...P.defaults, ...config },
      area = P.horizontal(cfg);
    const pen = cfg.pen,
      r = Math.ceil(pen * 500) / 1000;
    if (
      ![area.left, area.right, cfg.top, cfg.reach, pen].every(Number.isFinite) ||
      area.left < 5 ||
      area.right < 5 ||
      area.width < 90 ||
      cfg.top < 0 ||
      cfg.reach < 60 ||
      cfg.reach > 287 ||
      cfg.top + cfg.reach > 297 ||
      pen < 0.15 ||
      pen > 0.8
    )
      throw Error('试写范围超出纸面，请检查纸张设置。');
    if (stage === 'sides' && cfg.reach > 236) {
      cfg.reach = 236;
      cfg.top = 30.5;
    }
    const left = mm(area.x1 + r),
      right = mm(area.x2 - r),
      top = mm(cfg.top + r),
      bottom = mm(cfg.top + cfg.reach - r);
    const cx = mm((left + right) / 2),
      cy = mm((top + bottom) / 2),
      paths = [];
    function path(...points) {
      paths.push(points.map((xy) => xy.map(mm)));
    }
    // Start near the middle. The 50 mm span and the inner 10 mm ticks make scaling visible.
    path([cx - 25, cy], [cx + 25, cy]);
    for (const x of [-25, -15, -5, 5, 15, 25]) {
      const h = Math.abs(x) === 25 ? 3 : 1.45;
      path([cx + x, cy - h], [cx + x, cy + h]);
    }
    // Two inward tabs on the left and one on the right distinguish a mirrored import.
    path([left + 4, cy - 4], [left, cy - 4], [left, cy + 4], [left + 4, cy + 4]);
    path([right - 4, cy], [right, cy]);
    path([right, cy - 4], [right, cy + 4]);
    if (stage === 'corners') {
      path([right - 6, top], [right, top], [right, top + 6]);
      path([left + 6, top], [left, top], [left, top + 6]);
      path([left, bottom - 6], [left, bottom], [left + 6, bottom]);
      path([right - 6, bottom], [right, bottom], [right, bottom - 6]);
    }
    const items = paths.map((p) => ({
      paths: [p],
      b: {
        x1: Math.min(...p.map((v) => v[0])),
        x2: Math.max(...p.map((v) => v[0])),
        y1: Math.min(...p.map((v) => v[1])),
        y2: Math.max(...p.map((v) => v[1])),
      },
    }));
    const page = P.stats({ items, paths }, cfg);
    if (!page.fit) throw Error('试写标记超出书写区，请检查设置。');
    return { page, cfg, area, stage, left, right, top, bottom, cx, cy };
  }
  function svg(proof, size = 'window') {
    if (size !== 'window' && size !== 'paper') throw Error('边界试写需保留纸张宽度。');
    return P.svg(proof.page, proof.cfg, size);
  }
  function name(proof, size = 'window') {
    const x = proof.area.shift;
    return (
      'A1-' +
      (proof.stage === 'sides' ? '01-左右试写' : '02-四角试写') +
      '-' +
      (x === 0 ? '居中' : (x > 0 ? '右移' : '左移') + Math.abs(x) + 'mm') +
      '-210x' +
      (size === 'window' ? proof.cfg.reach : 297) +
      '.svg'
    );
  }
  return { make, svg, name };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = ShiftProof;

function signedShift(n) {
  return n ? (n > 0 ? '右移 ' : '左移 ') + fmt(Math.abs(n)) + ' mm' : '居中';
}
function syncShiftControls(c, area) {
  const limit = area.limit;
  for (const [button, preset] of [
    ['equalPaper', paper10],
    ['oldPaper', paperPrevious],
  ]) {
    $(button).setAttribute(
      'aria-pressed',
      String(c.margin === preset.margin && c.reach === preset.reach && !area.shift)
    );
  }
  for (const [id, n] of [
    ['marginLeft', area.left],
    ['marginRight', area.right],
  ]) {
    if (!state.paged) {
      const field = $(id);
      field.disabled = false;
      field.min = '5';
      field.max = '85';
      field.step = '0.5';
      if (document.activeElement !== field) field.value = String(fmt(n));
    }
  }
  for (const id of ['r_shiftX', 'n_shiftX']) {
    const input = $(id);
    input.min = String(-limit);
    input.max = String(limit);
    input.disabled = !limit;
    input.title = limit
      ? '负数向左，正数向右。可平移 −' + fmt(limit) + ' 至 +' + fmt(limit) + ' mm。'
      : '要平移，请先增大基础留白。';
  }
  for (const [id, sign] of [
    ['shiftLeft', -1],
    ['shiftCenter', 0],
    ['shiftRight', 1],
  ]) {
    const v = Math.min(8, limit),
      button = $(id);
    button.setAttribute('aria-pressed', String(sign === 0 ? !area.shift : !!v && area.shift === sign * v));
    if (!sign) continue;
    const direction = sign > 0 ? '右移' : '左移',
      text = direction + ' ' + fmt(v);
    if (button.dataset.amount !== String(v)) {
      button.innerHTML = sign > 0 ? text + icon('right') : icon('left') + text;
      button.dataset.amount = String(v);
    }
    button.disabled = !limit;
    button.title = limit
      ? (sign > 0 ? '给左侧装订留白，' : '给右侧装订留白，') + text + ' mm'
      : '请先增大基础留白';
  }
  $('shiftCaption').textContent = limit
    ? '向右移动可给左侧留出装订位。当前最多可平移 ' + fmt(limit) + ' mm。'
    : '两侧已各留 5 mm，增大基础留白后可平移。';
}
function updatePaperMap(c, area) {
  const x = 11 + (area.left * 104) / 210,
    w = (area.width * 104) / 210,
    y = 5 + (c.top * 148) / 297,
    h = (c.reach * 148) / 297;
  const zone = area.shift > 0 ? 11 : 115 - (area.right * 104) / 210;
  const gutter = area.shift
    ? '<rect x="' +
      zone +
      '" y="6" width="' +
      (Math.max(area.left, area.right) * 104) / 210 +
      '" height="146" fill="#f4e8d3"/>'
    : '';
  $('map').innerHTML =
    '<rect x="11" y="5" width="104" height="148" rx="2" fill="white" stroke="#becfc9"/>' +
    gutter +
    '<rect x="' +
    x +
    '" y="' +
    y +
    '" width="' +
    w +
    '" height="' +
    h +
    '" fill="#deefe7" stroke="#348065" stroke-width="1.2" stroke-dasharray="3 2"/>' +
    '<path d="M63 5v6m0 136v6" stroke="#92aaa0" stroke-width="1.3"/>';
  $('area').textContent = fmt(area.width) + ' × ' + fmt(c.reach) + ' mm';
  $('margs').textContent =
    '左 ' + fmt(area.left) + ' mm  ·  右 ' + fmt(area.right) + ' mm\n上下各 ' + fmt(c.top) + ' mm';
  $('map').setAttribute(
    'aria-label',
    'A4 纵向，书写区' + signedShift(area.shift) + '，' + $('margs').textContent
  );
}
function updateInkClearance(page, cfg) {
  const tag = $('inkClearance'),
    status = $('penReachNote'),
    b = SheetBands.bounds(page, cfg);
  tag.textContent = b
    ? '本页笔迹高 ' + fmt(b.h) + ' mm，距左 ' + fmt(b.left) + '、右 ' + fmt(b.right) + ' mm。'
    : '本页暂无可书写的笔迹。';
  const over = !!b && !b.within;
  status.classList.toggle('warn', (!!b && !page.fit) || over);
  status.textContent = !b
    ? '纸面范围由你设定，实机行程请先试写。'
    : !page.fit
      ? '本页有文字超出排版范围，请先调整。'
      : over
        ? '本页笔迹超出居中 256 mm 范围，建议分段导出。'
        : '排版范围不代表笔尖行程。实际落点请先试写确认。';
}
function initShiftPanel() {
  for (const [id, preset] of [
    ['equalPaper', paper10],
    ['oldPaper', paperPrevious],
  ])
    on(id, () => {
      clearInkMargins();
      Object.assign(state.cfg, preset);
      render();
      scheduleSave();
    });
  for (const [id, side] of [
    ['marginLeft', 'left'],
    ['marginRight', 'right'],
  ]) {
    const input = $(id);
    const commit = () => {
      if (state.paged) return;
      const a = Paper.horizontal(state.cfg);
      if (!input.value.trim() || !Number.isFinite(input.valueAsNumber)) {
        input.value = String(a[side]);
        return;
      }
      const wanted = Math.round(input.valueAsNumber * 2) / 2;
      let other = side === 'left' ? a.right : a.left;
      const value = PenModel.clip(wanted, 5, 85);
      // Each of the two original controls moves by 0.5 mm. Keep the requested edge exact.
      if (!Number.isInteger(other + value)) other += 0.5;
      other = Math.min(90 - value, other);
      const [left, right] = side === 'left' ? [value, other] : [other, value];
      state.cfg.margin = (left + right) / 2;
      state.cfg.shiftX = (left - right) / 2;
      input.value = String(value);
      render();
      scheduleSave();
      if (wanted !== value || other !== (side === 'left' ? a.right : a.left))
        toast('已调整到可用范围，左 ' + left + ' mm，右 ' + right + ' mm。');
    };
    input.addEventListener('change', commit);
    input.addEventListener('focus', () => input.select());
    input.addEventListener('keydown', (e) => {
      if (state.paged) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      }
      if (e.key === 'Escape') {
        input.value = String(Paper.horizontal(state.cfg)[side]);
        input.blur();
      }
    });
  }
  for (const [id, sign] of [
    ['shiftLeft', -1],
    ['shiftCenter', 0],
    ['shiftRight', 1],
  ])
    on(id, () => {
      state.cfg.shiftX = sign * Math.min(8, Paper.horizontal(state.cfg).limit);
      render();
      scheduleSave();
    });
  on('shiftProof', shiftProofDialog);
}
function shiftExportHint(cfg, mode, page) {
  if (mode === 'gap') return gapHint(page, cfg);
  if (mode === 'trim') return '紧贴笔迹会裁掉装订留白。要保留左右平移，请选「只裁上下留白」或「完整 A4」。';
  if (mode === 'split') {
    const z = SheetBands.zone(cfg);
    return (
      '预览为两段合并的位置。每段按 100% 导入，画布中心分别对准距纸顶 ' +
      z.upperCenter +
      ' 和 ' +
      z.lowerCenter +
      ' mm 处。先看 ZIP 内的对位说明。'
    );
  }
  const a = Paper.horizontal(cfg),
    b = SheetBands.bounds(page, cfg);
  const pos =
    page.inkFrame && b
      ? '本页笔迹距左 ' + b.left + ' mm，距右 ' + b.right + ' mm。'
      : a.shift
        ? '书写区' + signedShift(a.shift) + '，左留 ' + fmt(a.left) + ' mm，右留 ' + fmt(a.right) + ' mm。'
        : '';
  const full =
    cfg.reach > 256 && b
      ? b.within
        ? '本页笔迹高 ' + fmt(b.h) + ' mm，位于居中 256 mm 范围内。'
        : '本页笔迹超出居中 256 mm 范围，建议分段导出。'
      : '';
  return pos + full + '按 100% 导入，对齐画布中心，关闭自动缩放和按笔迹居中。请先试写。';
}
function shiftProofDialog() {
  const cfg = { ...state.cfg, pen: state.paged ? state.cfg.pagePen : state.cfg.pen };
  const body = dialog('边界试写', '用废纸核对实际落笔位置。试写图只含短线和刻度，不会改动文稿。');
  $('dialog').dataset.view = 'shiftProof';
  let stage = 'sides',
    size = 'window',
    proof;
  const tabs = elem('div', 'segment shiftSteps'),
    sides = btn('1　测左右', () => choose('sides')),
    corners = btn('2　测四角', () => choose('corners'));
  sides.id = 'proofSides';
  corners.id = 'proofCorners';
  tabs.append(sides, corners);
  const panel = elem('div', 'shiftExample'),
    preview = elem('div', 'shiftSample'),
    canvas = elem('canvas'),
    figure = elem('div', 'shiftFigure'),
    values = elem('div', 'shiftValues');
  canvas.id = 'shiftProofPreview';
  canvas.setAttribute('aria-label', '当前试写图及纸面位置');
  const legend = elem('small', '', '虚线只在预览中显示');
  preview.append(canvas);
  figure.append(preview, legend);
  const desc = elem('div', 'shiftMeasure'),
    headline = elem('h3'),
    steps = elem('ol'),
    direction = elem('li'),
    measure = elem('li'),
    last = elem('li');
  steps.append(direction, measure, last);
  desc.append(headline, values, steps);
  panel.append(figure, desc);
  const output = elem('label', 'proofFormat'),
    outputSize = elem('select');
  outputSize.id = 'proofFormat';
  outputSize.setAttribute('aria-label', '试写 SVG 画布尺寸');

  output.append(elem('span', '', '画布尺寸'), outputSize);
  const warning = elem('p', 'proofAdvice');
  body.append(tabs, panel, output, warning);
  const save = btn(
    '保存试写 SVG',
    async () => {
      if (size === 'split') {
        try {
          const zip = SheetBands.add(new DeskArchive(), 'A1-四角试写', proof.page, proof.cfg);
          const data = await zip.generateAsync();
          download(data, 'A1-四角试写-分段.zip', 'application/zip');
          ExportPrefs.notice('已生成分段试写包，请先看对位说明。');
        } catch (e) {
          toast(e.message);
        }
        return;
      }
      download(ShiftProof.svg(proof, size), ShiftProof.name(proof, size), 'image/svg+xml;charset=utf-8');
      ExportPrefs.notice('已生成试写 SVG。请按原尺寸导入，先确认行程和纸张位置。');
    },
    'strong'
  );
  save.id = 'shiftProofSave';
  foot(btn('关闭', closeDlg, 'left'), save);
  function draw() {
    const a = proof.area,
      cfg = proof.cfg,
      dy = size === 'window' ? cfg.top : 0,
      h = size === 'window' ? cfg.reach : 297;
    const k = 5;
    canvas.width = 210 * k;
    canvas.height = Math.round(h * k);
    const ctx = canvas.getContext('2d');
    ctx.scale(k, k);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 210, h);
    ctx.translate(0, -dy);
    ctx.fillStyle = '#edf6f1';
    ctx.fillRect(a.x1, cfg.top, a.width, cfg.reach);
    ctx.strokeStyle = '#8fb8a5';
    ctx.lineWidth = 0.65;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(a.x1, cfg.top, a.width, cfg.reach);
    ctx.setLineDash([]);
    // Slightly thicken the preview at thumbnail scale. The SVG uses the actual configured stroke.
    drawInk(ctx, proof.page, { pen: 1.3, ink: '#173b35' });
    save.textContent = size === 'split' ? '保存分段试写包' : '保存试写 SVG';
    const z = SheetBands.zone(cfg);
    warning.textContent =
      size === 'split'
        ? '上、下段画布中心分别对准距纸顶 ' +
          z.upperCenter +
          ' 和 ' +
          z.lowerCenter +
          ' mm 处，两次相差 ' +
          z.delta +
          ' mm。用同一张纸，保持左右不动。'
        : size === 'paper' && stage === 'corners' && cfg.reach > 256
          ? '四角跨距超过 A1 标称 256 mm，请用分段方式或已验证的分区流程。'
          : '画布中心对准 A4 纸心。请保留画布尺寸。如有截断或位置不符，先停下核对。';
  }
  function choose(next) {
    stage = next;
    proof = ShiftProof.make(cfg, stage);
    outputSize.replaceChildren();
    if (stage === 'corners' && cfg.reach > 256)
      outputSize.add(new Option('上下分段 · 各 210 × 236 mm', 'split'));
    else outputSize.add(new Option('居中 · 210 × ' + proof.cfg.reach + ' mm', 'window'));
    outputSize.add(new Option('完整 A4 · 210 × 297 mm', 'paper'));
    size = stage === 'corners' && cfg.reach > 256 ? 'split' : 'window';
    outputSize.value = size;
    for (const [button, n] of [
      [sides, 'sides'],
      [corners, 'corners'],
    ]) {
      button.classList.toggle('on', stage === n);
      button.setAttribute('aria-pressed', String(stage === n));
    }
    const a = proof.area,
      first = stage === 'sides';
    headline.textContent = first ? '先看左右能否写全' : '再看四角是否齐全';
    values.textContent =
      '左 ' +
      fmt(a.left) +
      ' mm  ·  右 ' +
      fmt(a.right) +
      ' mm' +
      (first ? '' : '  ·  上下各 ' + fmt(cfg.top) + ' mm');
    direction.textContent = first
      ? '固定废纸和笔夹，按 100% 导入。关闭自动缩放和按笔迹居中。'
      : '左右试写通过后，保持笔夹和缩放不变。分段时按说明重新对位。';
    measure.textContent = first
      ? '中间横线应长 50 mm。左侧是两个短横，右侧是一个。'
      : '四个直角都应完整，量一下左右和上下边距。';
    last.textContent = first
      ? '量两端竖线到纸边的距离。' + (a.shift ? '两边若变得一样宽，检查自动居中。' : '确认后再试写四角。')
      : '若某侧不完整，先检查定位，再向另一侧平移或缩小书写区。';
    draw();
  }
  outputSize.onchange = () => {
    size = outputSize.value;
    draw();
  };
  choose(stage);
}

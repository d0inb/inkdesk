// Standalone browser/Node module. No SVG rendering, network, file or printer access.
(() => {
  'use strict';

  // Positions, pen widths and offsets use integer micrometres at every boundary.
  const W = 210000,
    H = 297000,
    TRAVEL = 250000,
    CLEARANCE = 100;
  const source = new WeakMap();
  const mm = (u) => (u / 1000).toFixed(3);
  const fromSvg = (s) => Math.round(Number(s) * 1000);
  const error = (message) => {
    throw new Error(message);
  };

  function microns(n, label) {
    if (
      !Number.isFinite(n) ||
      !Number.isSafeInteger(Math.round(n * 1000)) ||
      Math.round(n * 1000) / 1000 !== n
    )
      error(label + '应为毫米数值，最多保留三位小数。');
    return Math.round(n * 1000);
  }

  function checkBand(part, cut, offset) {
    if (part !== 'upper' && part !== 'lower') error('请选择上段或下段。');
    if (!(cut > 0 && cut < H)) error('分界位置必须在纸顶和纸底之间。');
    if (offset !== (part === 'upper' ? 0 : cut))
      error('对位值不符。上段应对准纸顶，下段应对准本页实际分界。');
  }

  function checkPoint(x, y, spec, number) {
    const { part, cut, offset, radius } = spec;
    if (x < radius || x > W - radius || y < radius || y > H - radius)
      error('第 ' + number + ' 笔超出 A4 纸面，请检查笔宽和坐标。');
    if (!part) return;
    const gap = part === 'upper' ? cut - y : y - cut;
    if (gap < CLEARANCE + radius) error('第 ' + number + ' 笔触及分界或落在另一段，请重新按行间分段。');
    // 256 mm bed, allowing 3 mm positioning space on each side, as in the A1 profile.
    if (y - offset > TRAVEL) error('第 ' + number + ' 笔距对位点超过 250 毫米，请调整分界。');
  }

  // Read exactly the output of Paper.svg / SheetBands.gapParts. Every byte must
  // belong to a known token; never skip an unrecognised path, transform or tag.
  const header =
    /^(?:\uFEFF)?<\?xml version="1\.0" encoding="UTF-8"\?>[ \t\r\n]*<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="210mm" height="((?:0|[1-9]\d{0,2})(?:\.\d{1,3})?)mm" viewBox="0 0 210 \1">[ \t\r\n]*/;
  const note =
    /<!-- A4 210 x 297 mm \| (1_UPPER|2_LOWER) \| paper-top offset: ((?:0|[1-9]\d{0,2})\.\d{3}) mm \| cut from paper top: ((?:0|[1-9]\d{0,2})\.\d{3}) mm -->[ \t\r\n]*/y;
  const group =
    /<g fill="none" stroke="#[\da-fA-F]{6}" stroke-width="((?:0|[1-9]\d{0,2})(?:\.\d{1,3})?)" stroke-linecap="round" stroke-linejoin="round">[ \t\r\n]*/y;
  const point = /([ML])((?:0|[1-9]\d{0,2})(?:\.\d{1,3})?) ((?:0|[1-9]\d{0,2})(?:\.\d{1,3})?)/y;
  const closePath = /"\/>[ \t\r\n]*/y;
  const closeSvg = /<\/g>[ \t\r\n]*<\/svg>[ \t\r\n]*/y;

  function parse(svgText, offsetMm = 0) {
    if (typeof svgText !== 'string') error('请提供排版台导出的 SVG 原文。');
    const offset = microns(offsetMm, '对位值');
    const root = header.exec(svgText);
    if (!root) error('仅支持排版台导出的原尺寸 A4 或行间分段 SVG，请检查画布和坐标系。');
    let index = root[0].length;
    const read = (pattern) => {
      pattern.lastIndex = index;
      const match = pattern.exec(svgText);
      if (match) index = pattern.lastIndex;
      return match;
    };

    const height = fromSvg(root[1]),
      tag = read(note);
    let part = null,
      cut = null;
    if (tag) {
      part = tag[1] === '1_UPPER' ? 'upper' : 'lower';
      cut = fromSvg(tag[3]);
      checkBand(part, cut, offset);
      if (fromSvg(tag[2]) !== offset || height !== (part === 'upper' ? cut : H - cut))
        error('SVG 的分段标记、对位值或画布高度不一致。');
    } else if (height !== H || offset !== 0) {
      error('分段 SVG 缺少有效对位标记。完整 A4 的对位值应为 0。');
    }

    const style = read(group);
    if (!style || !fromSvg(style[1])) error('SVG 笔宽、样式或变换不受支持，请重新导出单线笔迹。');
    const spec = { part, cut, offset, radius: fromSvg(style[1]) / 2 };
    const paths = [],
      prefix = '<path d="';
    while (svgText.startsWith(prefix, index)) {
      index += prefix.length;
      const stroke = [],
        number = paths.length + 1;
      let moved = false,
        coord;
      while ((coord = read(point))) {
        if (coord[1] !== (stroke.length ? 'L' : 'M'))
          error('第 ' + number + ' 笔含有错误的起笔或多个子路径。');
        const x = fromSvg(coord[2]),
          y = fromSvg(coord[3]) + offset;
        checkPoint(x, y, spec, number);
        if (stroke.length && (x / 1000 !== stroke[0][0] || y / 1000 !== stroke[0][1])) moved = true;
        stroke.push(Object.freeze([x / 1000, y / 1000]));
      }
      if (!read(closePath)) error('第 ' + number + ' 笔存在无效坐标或指令，仅接受绝对 M、L 单线路径。');
      if (!moved) error('第 ' + number + ' 笔不完整，至少需要两个不同的点。');
      paths.push(Object.freeze(stroke));
    }
    if (!read(closeSvg) || index !== svgText.length) error('SVG 含未知图元、变换或残缺内容，无法逐笔核对。');
    if (!paths.length) error('SVG 没有可书写的笔迹。');
    // Keep provenance off the array so equality/serialization remain ordinary.
    // A parsed segment cannot silently lose strokes or be given a different cut.
    source.set(paths, spec);
    return Object.freeze(paths);
  }

  function make(paths, options) {
    if (!options || typeof options !== 'object') error('请填写分段参数和实测笔高。');
    const { page, part, feed = 8000 } = options;
    if (!Number.isSafeInteger(page) || page < 1) error('页码应为正整数。');
    if (feed !== 8000) error('此 A1 配置仅支持 F8000 进给。');
    const cut = microns(options.cut, '分界位置'),
      offset = microns(options.offset, '对位值');
    checkBand(part, cut, offset);
    const down = microns(options.down, '实测落笔高度'),
      up = microns(options.up, '实测抬笔高度');
    if (down < 0 || up > 256000 || up <= down)
      error('请核对实测高度，落笔须不低于 0，抬笔须高于落笔且不超过 256 毫米。');
    if (!Array.isArray(paths) || !paths.length) error('本段没有可书写的笔迹。');
    const original = source.get(paths);
    if (original?.part && (original.part !== part || original.cut !== cut || original.offset !== offset))
      error('请求的分段或对位值与 SVG 原始分界不一致。');
    const spec = { part, cut, offset, radius: original?.radius ?? 0 };

    const stem = 'P' + String(page).padStart(2, '0'),
      upper = part === 'upper';
    const name = stem + (upper ? '_1_UPPER.gcode' : '_2_LOWER.gcode');
    const raise = 'G1 Z' + mm(up) + ' F8000',
      lower = 'G1 Z' + mm(down) + ' F8000';
    const lines = [
      '; Ink A1 A4 ' + stem + (upper ? ' 01 UPPER' : ' 02 LOWER'),
      '; Alignment from paper top-left: X0.000 Y' + mm(offset) + ' mm',
      '; Cut from paper top: ' + mm(cut) + ' mm',
      '; Align the raised pen tip with the left-edge start mark. Paper XY: right +X, down -Y.',
      '; Use the established machine Z reference and calibrated writing heights.',
      'G21',
      'G90',
      'G92 X0.000 Y297.000',
      raise,
      'M400',
      '; Text',
    ];

    let points = 0;
    for (let i = 0; i < paths.length; i++) {
      const stroke = paths[i],
        n = i + 1;
      if (!Array.isArray(stroke) || stroke.length < 2) error('第 ' + n + ' 笔不完整。');
      let x0,
        y0,
        moved = false;
      for (let j = 0; j < stroke.length; j++) {
        const pt = stroke[j];
        if (!Array.isArray(pt) || pt.length !== 2) error('第 ' + n + ' 笔有不完整的坐标。');
        const x = microns(pt[0], '笔迹 X 坐标'),
          y = microns(pt[1], '笔迹 Y 坐标');
        checkPoint(x, y, spec, n);
        lines.push('G1 X' + mm(x) + ' Y' + mm(H - y + offset) + ' F8000');
        if (!j) {
          x0 = x;
          y0 = y;
          lines.push(lower);
        } else if (x !== x0 || y !== y0) moved = true;
        points++;
      }
      if (!moved) error('第 ' + n + ' 笔所有点重合，请检查原笔迹。');
      lines.push(raise);
    }
    lines.push('G1 X0.000 Y297.000 F8000', 'M400');
    return { name, text: lines.join('\n') + '\n', strokes: paths.length, points };
  }

  globalThis.InkA1Engine = Object.freeze({ parse, make });
})();

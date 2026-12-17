// Only handwriting selected by the person using this installation enters the library.
function testLine() {
  const body = dialog('单行试笔', '输入一行已收录的字。导出时紧贴笔迹，当前文稿和排版保持不变。');
  $('dialog').dataset.view = 'strip';
  const input = elem('input'),
    c = elem('canvas'),
    info = elem('p', 'smallnote'),
    chips = elem('div', 'chips'),
    bar = elem('input'),
    val = elem('output'),
    slider = elem('label', 'slider');
  const save = btn(
    '保存试写 SVG',
    () => {
      try {
        if (!save.disabled && page)
          download(Paper.svg(page, opts, 'trim'), '单行试笔.svg', 'image/svg+xml;charset=utf-8');
      } catch (e) {
        toast(e.message);
      }
    },
    'strong'
  );
  input.id = 'stripInput';
  c.id = 'stripCanvas';
  save.id = 'stripSave';
  input.maxLength = 96;
  input.placeholder = '输入想试写的文字';
  input.setAttribute('aria-label', '试写内容');
  c.width = 1500;
  c.height = 360;
  c.setAttribute('aria-label', '单行试笔预览');
  const available = Object.keys(book).filter((ch) => book[ch]?.length);
  const first = (state.text.split(/[\r\n]/).find((s) => s.trim()) || '').trim();
  input.value =
    first && [...first].every((ch) => !ch.trim() || book[ch]?.length)
      ? [...first].slice(0, 12).join('')
      : available.slice(0, 8).join('');
  bar.type = 'range';
  bar.id = 'stripPen';
  bar.min = 0.15;
  bar.max = 0.8;
  bar.step = 0.01;
  bar.value = String(state.paged ? state.cfg.pagePen : state.cfg.pen);
  bar.setAttribute('aria-label', '试写线宽');
  slider.append(elem('span', '', '模拟线宽'), bar, val);
  let page, opts;
  function redraw() {
    page = null;
    save.disabled = true;
    chips.replaceChildren();
    const str = input.value.trim(),
      pen = Number(bar.value);
    updateRange(bar, pen, val, pen.toFixed(2) + ' mm');
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    c.hidden = true;
    info.classList.remove('warn');
    if (!str) {
      info.textContent = available.length
        ? '输入自己已收录的字符，就能预览一行笔迹。'
        : '还没有笔迹。点「补录单字」手写或从照片中框选。';
      return;
    }
    try {
      const test = Paper.layout(
        str,
        book,
        { ...state.cfg, pen, head: false, indent: 0, shiftX: 0 },
        { short: true }
      );
      if (test.missing.length) {
        info.textContent = '还有 ' + test.missing.length + ' 种字符未收录。点击下方字符补录。';
        info.classList.add('warn');
        for (const q of test.missing) chips.append(btn(q.c, () => captureDialog(q.c)));
        return;
      }
      if (test.pages.length !== 1 || test.pages[0].rows.length !== 1 || !test.pages[0].fit)
        throw Error('这行超过了书写区，请减少几个字后再试。');
      page = test.pages[0];
      opts = test.cfg;
      const b = page.b,
        k = Math.min(1450 / (b.w + pen), 300 / (b.h + pen));
      ctx.translate(c.width / 2, c.height / 2);
      ctx.scale(k, k);
      ctx.translate(-b.x1 - b.w / 2, -b.y1 - b.h / 2);
      drawInk(ctx, page, opts);
      c.hidden = false;
      info.textContent =
        '笔迹 ' + fmt(b.w) + ' × ' + fmt(b.h) + ' mm，导出时四边各留 1.5 mm。实写粗细由笔尖决定。';
      save.disabled = false;
    } catch (e) {
      info.classList.add('warn');
      info.textContent = e.message;
    }
  }
  input.oninput = bar.oninput = redraw;
  body.append(input, c, info, chips, slider);
  ExportPrefs.target(body);
  foot(
    btn('补录单字', () => captureDialog(Paper.missing(input.value, book)[0]?.c || ''), 'left'),
    btn('关闭', closeDlg),
    save
  );
  redraw();
  input.focus();
  input.select();
}
function saveLibrary() {
  const custom = Object.create(null);
  for (const [c, forms] of Object.entries(book)) if (forms.length) custom[c] = forms.map((g) => ({ p: g.p }));
  if (!Object.keys(custom).length) return toast('请先录入或启用笔迹。');
  download(JSON.stringify({ inkDeskLibrary: 1, custom }), '我的单线笔迹库.json', 'application/json');
}
function decodeOwnLibrary(obj, em = 1024, flip = false) {
  const foreign = !!obj?.glyphs && typeof obj.glyphs === 'object' && !Array.isArray(obj.glyphs);
  const src = foreign ? obj.glyphs : obj?.ver === 1 || obj?.inkDeskLibrary === 1 ? obj?.custom : null;
  if (!src || typeof src !== 'object' || Array.isArray(src))
    throw Error('请选择排版台的字库或文稿备份，或带有 glyphs 和单线坐标的 JSON。');
  const result = [],
    off = new Set(!foreign && Array.isArray(obj.off) ? obj.off : []);
  let duplicate = 0,
    total = 0;
  if (foreign && (!Number.isInteger(em) || em < 16 || em > 65536)) throw Error('请检查字框单位。');
  for (const [char, data] of Object.entries(src)) {
    if ([...char].length !== 1 || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(char))
      throw Error('字库键名必须是单个有效字符。');
    if (!char.trim()) continue;
    const fail = () => {
      throw Error('“' + char + '”的笔画格式或坐标不符合要求。请检查字框单位或字库文件。');
    };
    const samples = foreign ? [{ p: data?.strokes || data }] : data;
    if (!Array.isArray(samples) || samples.length > 500) fail();
    const known = new Set((catalog[char] || []).map((g) => JSON.stringify(g.p)));
    for (const g of samples) {
      if (!foreign && off.has(g?.id)) continue;
      if (!Array.isArray(g?.p) || !g.p.length || g.p.length > 800) fail();
      const p = g.p.map((stroke) => {
        const points = foreign && stroke?.points ? stroke.points : stroke;
        if (!Array.isArray(points) || points.length < 2 || points.length >= 15000) fail();
        if ((total += points.length) > 2500000) throw Error('笔迹总量过大，请分批导入。');
        return points.map((q) => {
          const v = foreign && !Array.isArray(q) && q ? [q.x, q.y] : q;
          if (!Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite)) fail();
          let [x, y] = v;
          if (foreign) {
            if (v.some((z) => z < -0.5 * em || z > 1.5 * em)) fail();
            x = Math.round((x / em - 0.5) * 1000);
            y = Math.round((y / em - 0.5) * (flip ? -1000 : 1000));
          }
          if (Math.max(Math.abs(x), Math.abs(y)) > 3000) fail();
          return [x, y];
        });
      });
      if (
        p.some((line) => InkTrace.length(line) <= 0.1) ||
        !p.some((line) => {
          const b = PenModel.bounds([line]);
          return Math.max(b.w, b.h) > 8;
        })
      )
        fail();
      const key = JSON.stringify(p);
      if (known.has(key)) {
        duplicate++;
        continue;
      }
      known.add(key);
      result.push({ char, p });
    }
  }
  if (!result.length && !duplicate) throw Error('文件里没有可用的笔迹。');
  return { result, duplicate };
}
function showLibraryImport(obj, name) {
  const foreign = !!obj?.glyphs,
    units = obj?.unitsPerEm ?? obj?.emSize ?? obj?.units ?? 1024;
  const em = elem('input'),
    axis = elem('select'),
    preview = elem('div'),
    info = elem('p', 'info'),
    bar = elem('label'),
    status = elem('p', 'smallnote');
  const area = dialog('只导入笔迹', '确认后合并到本机字库，当前正文、排版和打印机设置保持不变。');
  const save = btn('合并笔迹', commit, 'strong');
  let result = [];
  preview.id = 'libraryPreview';
  info.id = 'libraryCount';
  save.id = 'libraryApply';
  bar.id = 'libraryAxis';
  area.append(elem('b', '', name.slice(0, 160)));
  if (foreign) {
    em.type = 'number';
    em.min = '16';
    em.max = '65536';
    em.value = String(Number.isInteger(units) ? units : 1024);
    em.setAttribute('aria-label', '字框单位');
    axis.add(new Option('原点在左上，向下为正', 'down'));
    axis.add(new Option('原点在左下，向上为正', 'up'));
    axis.setAttribute('aria-label', '坐标方向');
    bar.append(document.createTextNode('字框单位'), em, axis);
    area.append(bar);
    em.oninput = axis.onchange = inspect;
  }
  area.append(info, preview, status);
  foot(btn('取消', closeDlg, 'left'), save);
  function inspect() {
    preview.replaceChildren();
    save.disabled = true;
    info.classList.remove('warn');
    result = [];
    try {
      const plan = decodeOwnLibrary(obj, Number(em.value), axis.value === 'up');
      result = plan.result;
      const types = new Set(result.map((it) => it.char)).size;
      info.textContent =
        '将增加 ' +
        types +
        ' 种字符的 ' +
        result.length +
        ' 份写法。' +
        (plan.duplicate ? '已跳过 ' + plan.duplicate + ' 份重复笔迹。' : '');
      for (const { char, p } of result.slice(0, 24)) {
        const el = elem('div');
        el.append(glyphCanvas({ p }), elem('span', '', char));
        preview.append(el);
      }
      status.textContent = !types
        ? '当前字库已经包含这些笔迹。'
        : (result.length > 24 ? '仅预览前 24 份。' : '') +
          (foreign ? '请确认预览方向与字形大小，再合并。' : '只合并启用的写法，重复笔迹保持原有状态。');
      save.disabled = !types;
    } catch (e) {
      info.classList.add('warn');
      info.textContent = e.message;
      status.textContent = '未改动当前字库。';
    }
  }
  function commit() {
    if (!result.length || save.disabled) return;
    const old = state.custom;
    try {
      const next = { ...old };
      const changed = new Set();
      for (const { char, p } of result) {
        if (!changed.has(char)) {
          next[char] = (old[char] || []).slice();
          changed.add(char);
        }
        next[char].push({
          id: 'own_' + Date.now().toString(36) + '_' + rnd().toString(36) + '_' + next[char].length,
          p,
        });
      }
      if (needsRecovery) throw Error('请先导出并处理未载入的本机记录。');
      state.custom = next;
      rebuild();
      render();
      localStorage.setItem(storeKey, JSON.stringify(state));
      clearTimeout(saveTimer);
      dirty = false;
      storageWarning = false;
      saveLabel('已保存到本机');
      closeDlg();
      setTimeout(() => toast('已合并 ' + result.length + ' 份笔迹'), 80);
    } catch (e) {
      state.custom = old;
      rebuild();
      render();
      info.classList.add('warn');
      info.textContent =
        (e.name === 'QuotaExceededError' ? '本机存储空间不足，请先备份并分批调整字库规模。' : e.message) +
        ' 当前字库未更改。';
    }
  }
  inspect();
}

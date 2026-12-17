// Imported pages keep the physical document order. Original PDF bytes only live in memory.

const sourceBytes = new WeakMap();
const sourcePages = (s) => s?.pages || [];
const selectedSources = (p) => p.selected.map((n) => sourcePages(p.source)[n - 1]);
const sourceLine = (p) =>
  p.lines.find((l) => l.s.trim())?.s.trim() || (p.images.length ? '图片页' : '空白页');
const activeLabel = (p) => '原第 ' + p.number + ' 页';
const hasWordBridge = () =>
  location.protocol === 'https:' &&
  location.hostname === 'inkdesk-blank.local' &&
  typeof window.chrome?.webview?.postMessage === 'function';
function pageBaseName(name) {
  return (
    name
      .replace(/\.(pdf|docx)$/i, '')
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
      .trim()
      .slice(0, 56)
      .replace(/[. ]+$/g, '') || '我的文档'
  );
}
function decodePageBytes(s) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(s);
  const raw = atob(s),
    a = new Uint8Array(raw.length);
  for (let i = 0; i < a.length; i++) a[i] = raw.charCodeAt(i);
  return a;
}
function encodePageBytes(b) {
  if (typeof b.toBase64 === 'function') return b.toBase64();
  const chunks = [];
  for (let i = 0; i < b.length; i += 24576)
    chunks.push(btoa(String.fromCharCode(...b.subarray(i, i + 24576))));
  return chunks.join('');
}
function bytesFor(src) {
  return sourceBytes.get(src);
}
function validatePageGeometry(raw) {
  const bad = () => {
    throw Error('文档的页面数据不完整或超过可处理范围。请重新导入文档。');
  };
  const vec = (v) =>
    Array.isArray(v) && v.length === 4 && v.every((n) => Number.isFinite(n) && Math.abs(n) < 20000);
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 300) bad();
  let chars = 0,
    segments = 0;
  const pages = raw.map((p, i) => {
    if (
      !p ||
      ![p.w, p.h].every((n) => Number.isFinite(n) && n > 0 && n <= 5000) ||
      !Array.isArray(p.lines) ||
      !Array.isArray(p.rules) ||
      !Array.isArray(p.images)
    )
      bad();
    if (!p.rules.every(vec) || !p.images.every(vec) || p.images.some((r) => r[2] < 0 || r[3] < 0)) bad();
    segments += p.rules.length + p.images.length + p.lines.length;
    if (segments > 250000) bad();
    const lines = p.lines.map((l) => {
      if (
        !l ||
        typeof l.s !== 'string' ||
        l.s.length > 100000 ||
        !vec([l.x, l.y, l.w, l.size]) ||
        l.w <= 0 ||
        l.size <= 0
      )
        bad();
      chars += l.s.length;
      if (chars > 2000000) bad();
      let row = { s: l.s, x: l.x, y: l.y, w: l.w, size: l.size };
      if (l.adv != null) {
        if (
          !Array.isArray(l.adv) ||
          l.adv.length !== [...l.s].length ||
          !l.adv.every((v) => Number.isFinite(v) && v >= 0 && v <= 10000)
        )
          bad();
        row.adv = l.adv.slice();
      }
      return row;
    });
    return {
      number: i + 1,
      w: p.w,
      h: p.h,
      lines,
      rules: p.rules.map((a) => a.slice()),
      images: p.images.map((a) => a.slice()),
    };
  });
  if (!chars) throw Error('没有可提取的正文。请使用能选中文字的 PDF 或 DOCX。');
  return pages;
}
function readPageState(raw) {
  if (!raw.source || !Array.isArray(raw.selected) || !raw.selected.length || raw.selected.length > 300)
    throw Error('备份没有有效的原页选择。');
  let src = {
    name: String(raw.source.name || '导入文档').slice(0, 255),
    pages: validatePageGeometry(raw.source.pages),
  };
  const selected = raw.selected.slice(),
    n = sourcePages(src).length;
  if (
    !selected.includes(raw.current) ||
    selected.some((v, i) => !Number.isInteger(v) || v < 1 || v > n || (i && selected[i - 1] >= v))
  )
    throw Error('备份中的原文档页码无效。');
  const result = { source: src, selected, current: raw.current };
  if (Object.hasOwn(raw, 'omitted')) result.omitted = checkedOmissions(raw.omitted, src);
  if (Object.hasOwn(raw, 'inkMargins')) result.inkMargins = readInkMargins(raw.inkMargins, src);
  if (Object.hasOwn(raw, 'omitSizes')) result.omitSizes = checkedRowGroups(raw.omitSizes, result.omitted);
  return result;
}
function pageSpan(nums) {
  let a = [];
  for (let i = 0; i < nums.length; i++) {
    let start = nums[i];
    while (i + 1 < nums.length && nums[i + 1] === nums[i] + 1) i++;
    a.push(start === nums[i] ? String(start) : start + '-' + nums[i]);
  }
  return a.join(', ');
}
function parseSpan(input, total) {
  const clean = input
    .trim()
    .replace(/[，、；;]+/g, ',')
    .replace(/[‐‑‒–—－~～至到]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s+/g, ',');
  if (!clean) return [];
  const nums = new Set();
  for (const part of clean.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) throw Error('请按 3-5, 8 这样的格式输入页码。');
    const start = Number(m[1]),
      end = Number(m[2] || m[1]);
    if (start < 1 || end < start || end > total)
      throw Error('页码应在 1 到 ' + total + ' 之间，范围从小到大。');
    for (let p = start; p <= end; p++) nums.add(p);
  }
  return Array.from(nums).sort((a, b) => a - b);
}
function pageOffsets(paged) {
  let at = 0;
  return selectedSources(paged).map((p) => {
    let pos = at;
    at += PageInk.text([p]).length + 2;
    return pos;
  });
}
function pageOptions() {
  return pageOptionsFor(state.paged?.source);
}
function layoutSourceAt(
  i,
  pins = state.pins,
  paged = state.paged,
  cfg = pageOptionsFor(paged.source),
  offsets = pageOffsets(paged)
) {
  const source = sourcePages(paged.source)[paged.selected[i] - 1];
  const p = framedPage(source, paged, cfg, { offset: offsets[i], pins });
  p.id = i;
  return p;
}
function makePagedView() {
  const slot = state.paged,
    keys = slot.selected,
    offsets = pageOffsets(slot),
    cfg = pageOptions();
  pgIndex = Math.max(0, Math.min(pgIndex, keys.length - 1));
  slot.current = keys[pgIndex];
  // Only keep detailed points for the open sheet. A 300-page file never creates 300 canvases.
  const pages = keys.map((number, i) => ({ number, id: i }));
  const page = layoutSourceAt(pgIndex, state.pins, slot, cfg, offsets);
  pages[pgIndex] = page;
  const missing = new Map();
  let count = 0;
  for (const g of page.items)
    if (!g.rule) {
      count++;
      if (g.miss) missing.set(g.ch, 1 + (missing.get(g.ch) || 0));
    }
  return {
    pages,
    cfg,
    missing: Array.from(missing, ([c, n]) => ({ c, n })),
    count,
    empty: !count,
    paged: true,
    offsets,
  };
}
function transferPins(before, after, sourcePins = state.pins) {
  const pins = {};
  if (!before || before.source !== after.source) return pins;
  const was = pageOffsets(before),
    next = pageOffsets(after);
  for (let [src, pin] of Object.entries(sourcePins)) {
    let old = was.findLastIndex((at) => at <= Number(src)),
      i = after.selected.indexOf(before.selected[old]);
    if (i >= 0) pins[next[i] + Number(src) - was[old]] = pin;
  }
  return pins;
}
function applyPageSelection(source, selected, current) {
  if (!selected.length) return;
  const paged = {
    source,
    selected: selected.slice(),
    current: selected.includes(current) ? current : selected[0],
  };
  const before = state.paged || (prevState?.paged?.source === source ? prevState.paged : null);
  if (before?.source === source && before.tunes) paged.tunes = structuredClone(before.tunes);
  if (before?.source === source && before.inkMargins) paged.inkMargins = structuredClone(before.inkMargins);
  if (before?.source === source && before.omitted) {
    paged.omitted = structuredClone(before.omitted);
    if (before.omitSizes) paged.omitSizes = structuredClone(before.omitSizes);
  }
  const nextText = PageInk.text(selectedSources(paged)),
    nextIndex = selected.indexOf(paged.current),
    pins = transferPins(before, paged, state.paged ? state.pins : prevState?.pins);
  // Check the new page before touching an existing draft.
  layoutSourceAt(nextIndex, pins, paged);
  const switched =
    !state.paged || state.paged.source !== source || state.paged.selected.join() !== selected.join();
  if (switched) historyText();
  if (GlyphUI.active) GlyphUI.exit();
  delete state.tunes;
  state.paged = paged;
  state.text = nextText;
  state.short = false;
  state.pins = pins;
  pgIndex = nextIndex;
  $('text').value = nextText;
  closeDlg();
  showPanel('edit');
  $('edit').scrollTop = 0;
  $('scroll').scrollTop = 0;
  $('scroll').scrollLeft = 0;
  if (switched) zoom = 'auto';
  render();
  scheduleSave();
}
function restoreContent() {
  if (!prevState) return;
  if (GlyphUI.active) GlyphUI.exit();
  GlyphUI.clearHistory();
  const back = prevState;
  historyText();
  if (back.tunes) state.tunes = back.tunes;
  else delete state.tunes;
  state.text = back.text;
  state.short = back.short;
  state.pins = back.pins || {};
  if (back.paged) state.paged = back.paged;
  else delete state.paged;
  pgIndex = back.pgIndex ?? 0;
  zoom = back.zoom ?? 'auto';
  $('text').value = state.text;
  $('scroll').scrollTop = 0;
  render();
  scheduleSave();
}
function jumpToPage(i) {
  if (!docView || !Number.isInteger(i) || i < 0 || i >= docView.pages.length || pgIndex === i) return;
  pgIndex = i;
  if (state.paged) {
    render();
    scheduleSave();
  } else paint();
  $('scroll').scrollTop = 0;
}
function syncPagePanel() {
  const mode = !!state.paged;
  $('pageSource').hidden = $('pagedScale').hidden = $('fixedLayoutTip').hidden = !mode;
  for (let id of ['freeSource', 'styleRanges', 'freePaper', 'examples']) $(id).hidden = mode;
  $('text').readOnly = mode;
  $('phraseSetting').textContent = mode ? '相邻字优先选用同一行原照' : '保留原照中的连写和字距';
  $('guideLabel').textContent = mode ? '显示基础书写区边界' : '显示书写边界和基线';
  if ($('baseArea').dataset.paged !== String(mode)) {
    $('baseArea').open = !mode;
    $('baseArea').dataset.paged = String(mode);
  }
  for (let id of ['docBtn', 'flowBtn']) {
    const on = mode === (id === 'docBtn');
    $(id).classList.toggle('on', on);
    $(id).setAttribute('aria-pressed', String(on));
  }
  document.body.classList.toggle('isPaged', mode);
  syncRowControls();
  if (!mode) {
    $('exportBtn').title = '导出单线 SVG  Ctrl+E';
    return;
  }
  const { source, selected, current } = state.paged,
    pages = sourcePages(source),
    p = docView.pages[pgIndex];
  const name = pageBaseName(source.name);
  $('docName').textContent = name + ' · 第 ' + current + ' 页';
  $('docName').title = source.name;
  $('sourceName').textContent = name;
  $('sourceName').title = source.name;
  $('sourceRange').textContent = '共 ' + pages.length + ' 页  ·  已选 ' + selected.length + ' 页';
  $('sourceRange').title = '原页码 ' + pageSpan(selected);
  const jump = $('pageJump'),
    key = selected.join(',') + '|' + source.name;
  if (jump._source !== source || jump._key !== key) {
    jump.replaceChildren();
    for (const n of selected)
      jump.add(new Option('第 ' + n + ' 页 · ' + sourceLine(pages[n - 1]).slice(0, 24), String(n)));
    jump._source = source;
    jump._key = key;
  }
  jump.value = String(current);
  jump.title = sourceLine(pages[current - 1]);
  jump.disabled = selected.length === 1;
  $('pageFit').value = state.cfg.pageFit;
  syncGapGuide(p, docView.cfg);
  $('textOnlyNote').hidden = !pages[current - 1].rules.length;
  const issues = [];
  if (!docView.count)
    issues.push(
      omittedHere().length
        ? '本页文字已全部删除，恢复后可导出。'
        : p.images.length
          ? '本页没有可提取的文字。'
          : '本页没有正文。'
    );
  $('checkPaper').hidden = !!p.fit || !p.penRuns;
  if (p.penRuns && !p.fit) {
    const minH = Math.ceil(2 * Math.max(148.5 - p.b.y1, p.b.y2 - 148.5) + docView.cfg.pen),
      minM =
        Math.floor(
          2 * (Math.min(p.b.x1 - docView.cfg.shiftX, 210 - p.b.x2 + docView.cfg.shiftX) - docView.cfg.pen / 2)
        ) / 2;
    const hints = [];
    if (minH > state.cfg.reach && minH <= 287) hints.push('高度至少 ' + minH + ' mm');
    if (minM < state.cfg.margin && minM >= 5) hints.push('基础留白不超过 ' + minM + ' mm');
    const outside = outsideRows(p);
    issues.push(
      (outside.length ? outside.length + ' 行超出书写区' + outsideEdges(outside) : '超出书写区') +
        '。' +
        (hints.length && minM >= 5 && minH <= 287 ? '本页需要' + hints.join('，') + '。' : '') +
        '可删除越界行或适配书写区。'
    );
  }
  if (p.frameUnavailable) issues.push('可用笔迹已变化，请重新调整本页边距。');
  if (p.images.length) issues.push('原页有 ' + p.images.length + ' 处插图，已保留位置。');
  const note = $('pageNotice');
  note.hidden = !issues.length;
  note.textContent = issues.join(' ');
  $('librarySummary').textContent = !docView.count
    ? '本页没有待书写的文字。'
    : '原第 ' +
      current +
      ' 页' +
      (docView.missing.length ? '还缺 ' + docView.missing.length + ' 种字符。' : '的正文已有可用笔迹。');
  $('pageUndo').hidden = !prevState;
  $('exportBtn').title = '导出原第 ' + current + ' 页或所选页面的单线 SVG  Ctrl+E';
}
function drawPageMarks(ctx, p, cfg) {
  for (const item of p.items)
    if (item.miss) {
      const b = item.b,
        f = p.number
          ? Math.max(0.7, Math.min(b.h * 0.96, b.w * 1.27, (p.rows[item.row]?.size || cfg.size) * 0.88))
          : cfg.size * 0.76;
      if (!p.number) {
        ctx.fillStyle = '#fff0e3';
        ctx.fillRect(b.x1, b.y1, b.w, b.h);
      }
      ctx.fillStyle = p.number ? '#d07036' : '#ad5429';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '500 ' + f + 'px "Microsoft YaHei"';
      ctx.fillText(item.ch, b.x1 + b.w / 2, b.y1 + b.h / 2, Math.max(0.4, b.w * 1.06));
    }
}

function initPages() {
  initRowEdit();
  const requestFile = () => {
    closeMenus();
    $('readPages').click();
  };
  for (const k of ['openImport', 'fileImport', 'docImport']) on(k, requestFile);
  $('readPages').onchange = (e) => {
    let f = e.target.files[0];
    e.target.value = '';
    if (f) return openDocumentFile(f);
  };
  if (!hasWordBridge()) $('importHint').textContent = '网页版直接导入 PDF，DOCX 请用桌面版';
  on('checkPaper', () => {
    showPanel('page');
    $('baseArea').open = true;
    $('page').scrollTop = 0;
    $('pageRanges').querySelector('input[aria-label="书写区高度"]')?.focus();
  });
  on('pagePick', () => documentPicker());
  on('compareSource', () => documentPicker(undefined, true));
  on('pageUndo', restoreContent);
  on('flowBtn', () => {
    if (!state.paged) {
      $('text').focus();
      return;
    }
    toFlowText();
    $('text').focus();
    toast('已转成可编辑的文字，点「恢复」可回到原页。');
  });
  $('pageJump').onchange = () => {
    if (state.paged) jumpToPage(state.paged.selected.indexOf(+$('pageJump').value));
  };
  $('gapGuide').onchange = () => {
    paint();
    saveViewPrefs();
  };
  $('pageFit').onchange = () => {
    state.cfg.pageFit = $('pageFit').value;
    render();
    scheduleSave();
  };

  document.addEventListener('keydown', (e) => {
    if (
      !state.paged ||
      e.defaultPrevented ||
      e.isComposing ||
      $('dialog').open ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      /^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName)
    )
      return;
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      jumpToPage(pgIndex + (e.key === 'PageUp' ? -1 : 1));
    }
  });
}
function previewInk(cv, p, cfg, marks = true) {
  cv.width = 1260;
  cv.height = 1782;
  const c = cv.getContext('2d');
  c.scale(6, 6);
  c.fillStyle = '#fff';
  c.fillRect(0, 0, 210, 297);
  drawInk(c, p, cfg);
  if (marks) drawPageMarks(c, p, cfg);
}
function schematic(cv, p, tiny = false) {
  const k = (tiny ? 168 : 1536) / Math.max(p.w, p.h);
  cv.width = Math.max(1, Math.round(p.w * k));
  cv.height = Math.max(1, Math.round(p.h * k));
  const c = cv.getContext('2d');
  c.scale(k, k);
  c.fillStyle = '#fff';
  c.fillRect(0, 0, p.w, p.h);
  c.strokeStyle = tiny ? '#89a49d' : '#465854';
  c.lineWidth = tiny ? 0.96 : 0.19;
  c.beginPath();
  if (!tiny)
    for (const [x, y, u, v] of p.rules) {
      c.moveTo(x, y);
      c.lineTo(u, v);
    }
  c.stroke();
  if (!tiny)
    for (const [x, y, w, h] of p.images) {
      c.fillStyle = '#e0ebe6';
      c.fillRect(x, y, w, h);
    }
  c.textBaseline = 'middle';
  c.textAlign = 'left';
  for (const l of p.lines) {
    if (tiny) {
      c.fillStyle = l.size > 4.8 ? '#47605a' : '#9bada8';
      c.fillRect(l.x, l.y - l.size * 0.24, l.w, l.size * 0.48);
      continue;
    }
    c.fillStyle = '#354541';
    c.font = l.size + 'px "SimSun","Microsoft YaHei"';
    let x = l.x;
    if (l.adv?.length) {
      let i = 0;
      for (const ch of l.s) {
        const w = l.adv[i++];
        c.fillText(ch, x, l.y, Math.max(w * 1.05, 0.1));
        x += w;
      }
    } else c.fillText(l.s, l.x, l.y, l.w);
  }
}
function wordPdf(file, bytes, control) {
  return new Promise((resolve, reject) => {
    const bridge = window.chrome.webview,
      id = 'doc-' + Date.now().toString(36) + '-' + rnd().toString(36);
    let settled = false;
    function end(err, pdf) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bridge.removeEventListener('message', receive);
      control.cancelNative = null;
      if (err) reject(err);
      else resolve(pdf);
    }
    function receive(e) {
      const v = e.data;
      if (!v || v.type !== 'inkdesk:docx-result' || v.id !== id) return;
      if (!v.ok || typeof v.pdf !== 'string') {
        end(Error(v.error || 'Word 未返回有效页面。请另存为 PDF 后导入。'));
        return;
      }
      try {
        end(null, decodePageBytes(v.pdf));
      } catch {
        end(Error('读取 Word 导出结果失败。请用 PDF 重试。'));
      }
    }
    control.cancelNative = () => {
      try {
        bridge.postMessage({ type: 'inkdesk:docx-cancel', id });
      } catch {}
      end(Error('已取消 Word 导入。'));
    };
    const timer = setTimeout(() => {
      if (!settled) {
        try {
          bridge.postMessage({ type: 'inkdesk:docx-cancel', id });
        } catch {}
        end(Error('Word 分页时间过长。请检查文档，或将文档另存为 PDF 后导入。'));
      }
    }, 115000);
    bridge.addEventListener('message', receive);
    try {
      bridge.postMessage({ type: 'inkdesk:docx', id, name: file.name, bytes: encodePageBytes(bytes) });
    } catch (err) {
      end(Error('无法启动 Word 分页。请将文档另存为 PDF 后导入。'));
    }
  });
}
async function readImportedPages(file, mode) {
  const control = { active: true },
    native = mode === 'docx';
  let box = dialog('导入文档', file.name),
    stage = elem('div', 'pageLoading'),
    tag = elem('span', 'pageGlyph'),
    left = elem('div'),
    head = elem('h3', '', native ? '正在用 Word 读取原稿分页' : '正在读取 PDF 的文字与表格'),
    indicator = elem('progress'),
    desc = elem('p', 'smallnote', '只在本机读取，源文件保持不变。');
  $('dialog').dataset.view = 'pageImport';
  tag.innerHTML = icon('pages');
  left.append(head, indicator, desc);
  stage.append(tag, left);
  box.append(stage);
  dlgExit = () => {
    control.active = false;
    control.cancelNative?.();
  };
  foot(btn('取消导入', closeDlg));
  try {
    if (native && !hasWordBridge())
      throw Error('请在 Windows 桌面版用 Microsoft Word 导入 DOCX，或将文档另存为 PDF 后在这里导入。');
    if (!file.size) throw Error('文件为空。请检查后重新选择。');
    if (file.size > (native ? 24 : 100) * 1024 * 1024)
      throw Error(
        native
          ? 'DOCX 超过 24 MB。请另存为 PDF，或将文档分成几份。'
          : 'PDF 超过 100 MB。请分成较小的文档后导入。'
      );
    let bytes = new Uint8Array(await file.arrayBuffer());
    if (!control.active) return;
    if (native) bytes = await wordPdf(file, bytes, control);
    if (!control.active) return;
    head.textContent = '正在识别文字、页码和表格线';
    const data = await InkPdf.read(bytes, (done, total) => {
      if (!control.active) throw Error('已取消');
      indicator.max = total;
      indicator.value = done;
      desc.textContent = '已读取 ' + done + ' / ' + total + ' 页';
    });
    if (!control.active || !$('dialog').open) return;
    let source = { name: file.name.slice(0, 255), pages: validatePageGeometry(data.pages) };
    sourceBytes.set(source, bytes);
    documentPicker(source);
  } catch (e) {
    if (!control.active || !$('dialog').open) return;
    head.textContent = '未更改当前文稿';
    indicator.hidden = true;
    desc.textContent = e.message || '无法读取文档。';
    stage.classList.add('failed');
    let input = elem('input');
    input.type = 'file';
    input.accept = '.pdf,.docx';
    input.hidden = true;
    input.onchange = () => {
      if (input.files[0]) openDocumentFile(input.files[0]);
    };
    box.append(input);
    foot(
      btn('返回', closeDlg),
      btn('重新选择', () => input.click(), 'strong')
    );
  }
}
function documentPicker(source = state.paged?.source || prevState?.paged?.source, compare = false) {
  if (!source?.pages?.length) {
    closeMenus();
    $('readPages').click();
    return;
  }
  const pages = sourcePages(source),
    total = pages.length,
    matching = state.paged?.source === source;

  const last = matching ? state.paged : prevState?.paged?.source === source ? prevState.paged : null;
  const holder = dialog(
    '按页排版',
    '选择原文档中的页面，保留标题、缩进、换行和单元格位置，只书写文字。',
    true
  );
  $('dialog').dataset.view = 'pages';
  let focus = last ? last.current : 1,
    selected = new Set(last ? last.selected : [focus]),
    view = compare ? 'original' : 'ink',
    valid = true,
    serial = 0;
  let active = true,
    magnified = false,
    shownPage = 0;
  dlgExit = () => {
    active = false;
    serial++;
  };
  const listing = pages.map((p) => {
    const text = visiblePageText(p, last),
      missing = Paper.missing(text, book);
    const chars = Array.from(text.replace(/\s/g, '')).length;
    return {
      p,
      label: sourceLine(p),
      chars,
      removed: last?.omitted?.[p.number]?.length || 0,
      search: PageInk.text([p]).replace(/\s/g, '').toLowerCase(),
      missing,
    };
  });
  const top = elem('div', 'pickerSource'),
    symbol = elem('span', 'pageGlyph'),
    desc = elem('div', 'sourceMeta'),
    title = elem('b', '', source.name);
  symbol.innerHTML = icon('document');
  title.title = source.name;
  desc.append(
    title,
    elem(
      'small',
      '',
      (source.name.toLowerCase().endsWith('.docx') ? 'Word 分页  ·  ' : 'PDF  ·  ') + total + ' 页'
    )
  );
  const file = elem('input');
  file.type = 'file';
  file.hidden = true;
  file.accept =
    '.docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  file.onchange = () => {
    let f = file.files[0];
    file.value = '';
    if (f) return openDocumentFile(f);
  };
  let choose = btn('导入文档', () => file.click(), 'pickerImport');
  choose.id = 'chooseDocument';
  choose.innerHTML = icon('upload') + (hasWordBridge() ? '导入 Word 或 PDF' : '导入 PDF');
  top.append(symbol, desc, file);

  top.append(choose);
  const main = elem('div', 'pickerBody'),
    left = elem('div', 'pickerLeft'),
    right = elem('div', 'pickerRight'),
    filters = elem('div', 'pickFilters'),
    search = elem('input'),
    list = elem('div', 'pageList');
  search.type = 'search';
  search.placeholder = '搜索正文或输入页码';
  search.setAttribute('aria-label', '搜索原页');
  search.id = 'pageSearch';
  list.id = 'pageList';
  const tools = elem('div', 'pickTools'),
    toolsText = elem('span', 'minor'),
    selectAll = btn(
      '全选',
      () => {
        const vis = matches();
        for (let t of vis) selected.add(t.p.number);
        update(true);
      },
      'link'
    ),
    selectNone = btn(
      '清空',
      () => {
        selected.clear();
        update(true);
      },
      'quiet'
    );
  tools.append(toolsText, selectAll, selectNone);
  filters.append(search, tools);
  left.append(filters, list);
  const previewHead = elem('div', 'previewHead'),
    switcher = elem('div', 'previewTabs'),
    info = elem('span', 'previewNumber'),
    sheet = elem('div', 'pickCanvas'),
    caption = elem('div', 'previewCaption'),
    tip = elem('span');
  const originalBtn = btn('原文档', () => {
      view = 'original';
      preview();
    }),
    inkBtn = btn('手写效果', () => {
      view = 'ink';
      preview();
    });
  originalBtn.id = 'sourceOriginal';
  inkBtn.id = 'sourceInk';
  switcher.append(originalBtn, inkBtn);
  const prev = btn('', () => focusPage(focus - 1), 'icon', '上一原页'),
    next = btn('', () => focusPage(focus + 1), 'icon', '下一原页');
  prev.innerHTML = icon('left');
  next.innerHTML = icon('right');
  prev.setAttribute('aria-label', '上一原页');
  next.setAttribute('aria-label', '下一原页');
  const browse = elem('div', 'group');
  browse.append(prev, info, next);
  previewHead.append(browse, switcher);
  const onlyThis = btn(
    '只选此页',
    () => {
      selected = new Set([focus]);
      update(true);
    },
    'link'
  );
  onlyThis.id = 'onlyThisPage';
  const magnify = btn('', toggleScale, 'icon previewZoom', '放大预览');
  magnify.id = 'pageMagnify';
  magnify.innerHTML = icon('plus');
  magnify.setAttribute('aria-label', '放大预览');
  magnify.setAttribute('aria-pressed', 'false');
  function toggleScale(e) {
    const r = sheet.getBoundingClientRect(),
      cv = sheet.querySelector('canvas'),
      cr = cv?.getBoundingClientRect();
    let at = cr && e?.target === cv ? (e.clientY - cr.top) / Math.max(1, cr.height) : 0;
    magnified = !magnified;
    sheet.classList.toggle('inspect', magnified);
    magnify.title = magnified ? '显示整页' : '放大预览';
    magnify.setAttribute('aria-label', magnify.title);
    magnify.setAttribute('aria-pressed', String(magnified));
    magnify.innerHTML = icon(magnified ? 'fit' : 'plus');
    if (magnified && cv) {
      sheet.scrollTop = Math.max(0, at * cv.offsetHeight - (e?.target === cv ? e.clientY - r.top : 0));
    } else sheet.scrollTop = 0;
  }
  sheet.onclick = (e) => {
    if (e.target?.tagName === 'CANVAS') toggleScale(e);
  };
  caption.append(tip, magnify, onlyThis);
  right.append(previewHead, sheet, caption);
  main.append(left, right);
  holder.append(top, main);
  const rangeWrap = elem('div', 'rangeBox left'),
    range = elem('input'),
    sum = elem('span', 'rangeCount'),
    apply = btn(
      '按原页排版',
      () => {
        if (!valid || !selected.size) return;
        try {
          applyPageSelection(source, sorted(), focus);
        } catch (e) {
          toast('页面读取失败，已保留原稿。' + e.message);
        }
      },
      'strong'
    );
  apply.id = 'applyPages';
  range.type = 'text';
  range.id = 'pageRange';
  range.autocomplete = 'off';
  range.placeholder = '如 3-5, 8';
  range.setAttribute('aria-label', '选择原文档页码');
  const lab = elem('label', '', '页码');
  lab.htmlFor = 'pageRange';
  rangeWrap.append(lab, range, sum);
  sum.setAttribute('aria-live', 'polite');
  foot(rangeWrap, btn('取消', closeDlg, 'cancelPages'), apply);
  function sorted() {
    return [...selected].sort((a, b) => a - b);
  }
  function matches() {
    const q = search.value.toLowerCase().replace(/\s/g, '');
    return !q
      ? listing
      : listing.filter((t) =>
          /^第?\d+页?$/.test(q) ? t.p.number === Number(q.replace(/[第页]/g, '')) : t.search.includes(q)
        );
  }
  function update(sync) {
    if (sync) {
      valid = true;
      range.value = pageSpan(sorted());
    }
    for (const t of listing)
      if (t.row) {
        const checked = selected.has(t.p.number);
        t.checkbox.checked = checked;
        t.row.classList.toggle('picked', checked);
        t.row.classList.toggle('current', t.p.number === focus);
        t.button.setAttribute('aria-current', t.p.number === focus ? 'page' : 'false');
      }
    const ready = selected.size && valid;
    apply.disabled = !ready;
    sum.classList.toggle('warn', !ready);
    if (valid) sum.textContent = selected.size ? '已选 ' + selected.size + ' 页' : '请选择页面';
    range.setAttribute('aria-invalid', String(!valid));
    onlyThis.disabled = selected.size === 1 && selected.has(focus) && valid;
    selectNone.disabled = !selected.size && valid;
    selectAll.disabled = !matches().some((t) => !selected.has(t.p.number));
  }
  function focusPage(n, autoPick = true, scroll = true) {
    if (!Number.isInteger(n) || n < 1 || n > total) return;
    focus = n;
    if (autoPick && selected.size <= 1) selected = new Set([n]);
    update(true);
    if (scroll) listing[n - 1].row?.scrollIntoView({ block: 'nearest' });
    preview();
  }
  const viewConfig = pageOptionsFor(source);
  async function preview() {
    const prior = shownPage === focus && sheet.scrollHeight > 0 ? sheet.scrollTop / sheet.scrollHeight : 0;
    shownPage = focus;
    function alignPreview() {
      if (ticket === serial && active && magnified) sheet.scrollTop = prior * sheet.scrollHeight;
    }
    const ticket = ++serial,
      t = listing[focus - 1],
      p = t.p,
      cv = elem('canvas');
    cv.id = 'documentPagePreview';
    cv.setAttribute('aria-label', '第 ' + focus + ' 页' + (view === 'ink' ? '手写效果' : '原页预览'));
    info.textContent = focus + ' / ' + total;
    prev.disabled = focus <= 1;
    next.disabled = focus >= total;
    sheet.replaceChildren(cv);
    for (const [b, flag] of [
      [originalBtn, view === 'original'],
      [inkBtn, view === 'ink'],
    ]) {
      b.classList.toggle('on', flag);
      b.setAttribute('aria-pressed', String(flag));
    }
    if (view === 'original') {
      schematic(cv, p);
      alignPreview();
      tip.textContent = '原页示意  ·  ' + fmt(p.w) + ' × ' + fmt(p.h) + ' mm';
      try {
        const bytes = bytesFor(source);
        if (!bytes || typeof InkPdf === 'undefined' || typeof InkPdf.preview !== 'function') return;
        const original = elem('canvas');
        const ok = await InkPdf.preview(bytes, focus, original, 1700);
        if (!active || ticket !== serial || ok === false) return;
        original.id = 'documentPagePreview';
        original.setAttribute('aria-label', '第 ' + focus + ' 页原文档');
        const pos = sheet.scrollTop / Math.max(1, sheet.scrollHeight);
        sheet.replaceChildren(original);
        if (magnified) sheet.scrollTop = pos * sheet.scrollHeight;
        tip.textContent = '原文档  ·  ' + fmt(p.w) + ' × ' + fmt(p.h) + ' mm';
      } catch {
        if (active && ticket === serial) tip.textContent = '原页示意  ·  按文字和表格位置绘制';
      }
    } else {
      try {
        const i = matching ? state.paged.selected.indexOf(focus) : -1;
        const page =
          i < 0
            ? framedPage(p, last, viewConfig, {})
            : layoutSourceAt(i, state.pins, state.paged, viewConfig);
        previewInk(cv, page, viewConfig);
        alignPreview();
        tip.textContent =
          (t.chars ? t.chars + ' 字' : t.removed ? '本页已删空' : '无可提取文字') +
          (t.removed ? '  ·  已删 ' + t.removed + ' 行' : '') +
          (t.missing.length ? '  ·  橙色为缺字' : '') +
          (p.images.length ? '  ·  插图留位' : '') +
          '  ·  ' +
          pageScaleLabel(page);
      } catch (err) {
        tip.textContent = '无法绘制这页。' + err.message;
      }
    }
  }
  function populate() {
    list.replaceChildren();
    const vis = matches();
    toolsText.textContent = search.value ? '找到 ' + vis.length + ' 页' : '共 ' + total + ' 页';
    for (const t of listing) t.row = null;
    for (const t of vis) {
      const p = t.p,
        row = elem('div', 'pageListRow'),
        box = elem('input'),
        b = btn('', () => focusPage(p.number, true, false), 'pageListButton'),
        thumb = elem('canvas'),
        details = elem('span', 'pageListMeta');
      row.dataset.page = String(p.number);
      box.type = 'checkbox';
      box.setAttribute('aria-label', '选择第 ' + p.number + ' 页');
      b.setAttribute('aria-label', '预览第 ' + p.number + ' 页 ' + t.label.slice(0, 32));
      box.onchange = () => {
        if (box.checked) {
          selected.add(p.number);
          focusPage(p.number, false, false);
        } else {
          selected.delete(p.number);
          update(true);
        }
      };
      schematic(thumb, p, true);
      thumb.setAttribute('aria-hidden', 'true');
      let name = elem('span', 'lead', t.label);
      name.title = t.label;
      const sub = !t.chars
        ? t.removed
          ? '本页已删空'
          : '无可提取文字'
        : t.missing.length
          ? '还缺 ' + t.missing.length + ' 种'
          : '笔迹齐全';
      const status = elem(
        'small',
        t.missing.length ? 'missing' : !t.chars ? '' : 'okText',
        sub +
          (t.removed && t.chars ? ' · 已删 ' + t.removed + ' 行' : '') +
          (p.images.length ? ' · 含插图' : '')
      );
      details.append(elem('b', '', '第 ' + p.number + ' 页'), name, status);
      b.append(thumb, details);
      row.append(box, b);
      list.append(row);
      t.row = row;
      t.checkbox = box;
      t.button = b;
    }
    if (!vis.length) list.append(elem('p', 'emptyPages', '没有匹配的页面。'));
    update(false);
  }
  search.oninput = () => {
    populate();
    const vis = matches();
    if (vis.length && !vis.some((t) => t.p.number === focus)) focusPage(vis[0].p.number, true, false);
    list.scrollTop = 0;
  };
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && matches().length) {
      e.preventDefault();
      focusPage(matches()[0].p.number);
    }
  });
  range.oninput = () => {
    try {
      const nums = parseSpan(range.value, total);
      valid = true;
      selected = new Set(nums);
      if (nums.length && !selected.has(focus)) {
        focus = nums[0];
        listing[focus - 1].row?.scrollIntoView({ block: 'nearest' });
        preview();
      }
    } catch (e) {
      valid = false;
      sum.textContent = e.message;
    }
    update(false);
  };
  range.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && valid && selected.size) {
      e.preventDefault();
      apply.click();
    }
  });
  populate();
  update(true);
  preview();
  requestAnimationFrame(() => {
    if (active) listing[focus - 1].row?.scrollIntoView({ block: 'nearest' });
  });
}
function pageOptionsFor(source) {
  const cfg = {
    ...state.cfg,
    head: true,
    pageRules: false,
    pen: state.cfg.pagePen ?? (state.cfg.pen === Paper.defaults.pen ? 0.24 : state.cfg.pen),
  };
  cfg.pageMaxScale = PageInk.scaleFor(sourcePages(source), cfg);
  return cfg;
}
function pageSummary(page) {
  const need = new Map();
  let count = 0,
    known = 0;
  for (const it of page.items)
    if (!it.rule) {
      count++;
      if (it.miss) need.set(it.ch, 1 + (need.get(it.ch) || 0));
      else known++;
    }
  return { need, count, known };
}
function fixedPageSvg(page, cfg, size, allowBlank = false) {
  const { need, known } = pageSummary(page);
  if (!known) throw Error(activeLabel(page) + '没有可书写的正文，请先检查原页或补录笔迹。');
  if (!page.fit) throw Error(activeLabel(page) + '超出书写区。请选中越界行删除，或改用「适配书写区」。');
  if (!allowBlank && need.size) throw Error(activeLabel(page) + '有缺字。请先检查页面。');
  return Paper.svg({ ...page, items: page.items.filter((g) => !g.miss && !g.rule) }, cfg, size);
}
function exportOriginalPages() {
  render();
  const slot = state.paged,
    cfg = docView.cfg,
    index = pgIndex,
    p = docView.pages[index],
    sources = selectedSources(slot),
    offsets = docView.offsets;
  const cropCfg = Paper.frameOptions(p, cfg);
  const b = dialog('导出单线 SVG', '保留文档分页和落笔位置。只输出手写文字，不画表格线。');
  $('dialog').classList.add('hasPreview');
  let active = true,
    running = false,
    all = false,
    size = $('gapGuide').checked && !$('gapLine').hidden ? 'gap' : 'paper';
  dlgExit = () => {
    active = false;
  };
  const group = elem('div', 'segment exportScope'),
    current = btn('本页 · 原第 ' + p.number + ' 页', () => setScope(false)),
    batch = btn('所选 ' + sources.length + ' 页 ZIP', () => setScope(true));
  group.append(current, batch);
  if (sources.length > 1) b.append(group);
  const fig = elem('div', 'exportGrid'),
    left = elem('div', 'exportPreview'),
    frame = elem('div', 'exportFrame'),
    cv = elem('canvas'),
    caption = elem('div', 'exportCaption'),
    opts = elem('div', 'dloptions');
  cv.id = 'svgThumb';
  frame.append(cv);
  left.append(frame, caption);
  fig.append(left, opts);
  b.append(fig);
  const meta = elem('div', 'pageExportMeta'),
    warning = elem('div', 'pageExportWarning'),
    message = elem('div'),
    chips = elem('div', 'chips'),
    consent = elem('label', 'check'),
    allow = elem('input'),
    note = elem('span');
  consent.append(allow, note);
  allow.type = 'checkbox';
  allow.id = 'permitGaps';
  warning.append(message, chips, consent);
  const error = elem('p', 'warn exportFailure'),
    save = btn('', () => generate(), 'strong'),
    supplement = btn('本页采字纸', () => sheetDialog(all ? 'current' : 'page'));
  save.id = 'exportPaged';
  error.hidden = true;
  const cancel = btn('取消', closeDlg, 'left');
  const exportHint = elem('div', 'info exportNote shiftExport');
  b.append(meta, exportHint, warning, error);
  ExportPrefs.target(b);
  function sizeOption(value, title, desc, dims) {
    const choice = elem('label', 'dloption'),
      radio = elem('input'),
      info = elem('div');
    radio.type = 'radio';
    radio.name = 'box';
    radio.value = value;
    radio.checked = value === size;
    info.append(elem('b', '', title), elem('small', '', desc));
    choice.append(radio, info, elem('em', '', dims));
    opts.append(choice);
    radio.onchange = () => {
      if (radio.checked) {
        size = value;
        draw();
        refresh();
      }
    };
  }
  sizeOption('paper', '完整 A4', '保留纸张边缘与页内坐标。', '210 × 297 mm');
  sizeOption('window', '只裁上下留白', '保留纸张宽度和左右边距。', '210 × ' + cropCfg.reach + ' mm');
  sizeOption('gap', '行间分段', '逐页避开笔迹，附实际对位距离。', '上下段 ZIP');
  if (cropCfg.reach > 256)
    sizeOption('split', '固定画布分段', '沿用两张等高画布的中心对位方式。', '210 × 236 mm');
  function draw() {
    let h = size === 'window' ? cropCfg.reach : 297;
    cv.width = 1050;
    cv.height = Math.round(h * 5);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.scale(5, 5);
    if (size === 'window') ctx.translate(0, -cropCfg.top);
    drawInk(ctx, p, cfg);
    if (size === 'gap') drawGap(ctx, p, cfg, true);
    exportHint.textContent = shiftExportHint(cropCfg, size, p);
    exportHint.hidden = !isSplit(size) && !p.inkFrame && !cfg.shiftX && cropCfg.reach <= 256;
    caption.textContent =
      '原第 ' + p.number + ' 页 · ' + (size === 'gap' ? gapCaption(p, cfg) : pageScaleLabel(p));
  }
  const checks = sources.map((s, i) => {
    const text = visiblePageText(s, slot),
      miss = Paper.missing(text, book),
      n = [...text].filter((c) => c.trim()).length,
      missN = miss.reduce((a, b) => a + b.n, 0);
    return { i, n, missing: miss, missN, images: s.images.length, number: s.number, empty: n === missN };
  });
  let blocked = false,
    gaps = false;
  function setScope(multi) {
    all = multi;
    allow.checked = false;
    error.hidden = true;
    current.classList.toggle('on', !all);
    batch.classList.toggle('on', all);
    const chosen = all ? checks : [checks[index]],
      need = [...new Set(chosen.flatMap((v) => v.missing.map((m) => m.c)))],
      n = chosen.reduce((a, v) => a + v.n, 0),
      totalMissing = chosen.reduce((a, v) => a + v.missN, 0),
      images = chosen.reduce((a, v) => a + v.images, 0);
    const empty = chosen.filter((v) => v.empty).map((v) => v.number);
    blocked = !!empty.length || !p.fit;
    gaps = !!need.length;
    const facts = [
      (all ? chosen.length + ' 页' : '本页') + '共 ' + n + ' 字',
      '可写 ' + (n - totalMissing) + ' 字',
      images ? '仅文字，保留插图位置' : '仅文字',
    ];
    meta.textContent = facts.join('  ·  ');
    warning.hidden = !blocked && !gaps;
    chips.replaceChildren();
    if (empty.length)
      message.textContent =
        '原第 ' + pageSpan(empty) + ' 页没有可书写的正文。请检查删行记录、补字或重新选页。';
    else if (!p.fit) message.textContent = '本页超出书写区。请返回预览选中越界行删除，或改用「适配书写区」。';
    else message.textContent = '缺 ' + need.length + ' 种笔迹，共 ' + totalMissing + ' 处。';
    for (const ch of need.slice(0, 19))
      chips.append(btn(ch, () => captureDialog(ch), '', '补录“' + ch + '”'));
    if (need.length > 19)
      chips.append(btn('另 ' + (need.length - 19) + ' 种', () => sheetDialog(all ? 'current' : 'page')));
    chips.hidden = !need.length;
    consent.hidden = blocked || !gaps;
    note.textContent = '为缺字留空，导出试写稿';
    supplement.hidden = !need.length;
    supplement.textContent = all ? '所选页采字纸' : '本页采字纸';
    refresh();
  }
  function refresh() {
    save.disabled = blocked || (gaps && !allow.checked) || running;
    save.textContent = (gaps ? '导出留空试写' : '导出') + (all || isSplit(size) ? ' ZIP' : ' SVG');
  }
  allow.onchange = refresh;
  async function generate() {
    if (save.disabled || running) return;
    const permit = gaps && allow.checked,
      base =
        mediaName() +
        (cfg.pageFit === 'relax' ? '-舒展' : '') +
        '-' +
        (size === 'paper' ? 'A4' : size === 'gap' ? '行间分段' : size === 'split' ? '分段' : '书写区') +
        (permit ? '-留空试写' : '');
    const fileName = (n) =>
      base +
      '-第' +
      String(n).padStart(Math.max(2, String(sourcePages(slot.source).length).length), '0') +
      '页.svg';
    const subset = all ? checks : [checks[index]];
    const archive = all || isSplit(size) ? new DeskArchive() : null;
    running = true;
    save.disabled = true;
    error.hidden = true;
    const controls = qa('button,input', b).concat([supplement]);
    const prior = controls.map((z) => z.disabled);
    for (const z of controls) z.disabled = true;
    try {
      for (const [a, rec] of subset.entries()) {
        if (!active) return;
        const page = rec.i === index ? p : layoutSourceAt(rec.i, state.pins, slot, cfg, offsets);
        if (isSplit(size)) {
          if (size === 'gap') SheetBands.addGap(archive, rec.number, page, cfg, permit);
          else SheetBands.add(archive, fileName(rec.number).slice(0, -4), page, cfg, permit);
          save.textContent = '正在分段 ' + (a + 1) + ' / ' + subset.length;
          await new Promise((r) => setTimeout(r, 5));
          continue;
        }
        const content = fixedPageSvg(page, cfg, size, permit);
        if (!archive) download(content, fileName(rec.number), 'image/svg+xml;charset=utf-8');
        else {
          archive.file(fileName(rec.number), content);
          save.textContent = '正在生成 ' + (a + 1) + ' / ' + subset.length;
          await new Promise((r) => setTimeout(r, 5));
        }
      }
      if (archive && active) {
        save.textContent = '正在打包…';
        const z = await archive.generateAsync();
        if (active) download(z, base + '-' + subset.length + '页.zip', 'application/zip');
      }
      if (active) {
        closeDlg();
        ExportPrefs.notice(
          permit
            ? '已生成留空试写稿。'
            : size === 'gap'
              ? '已生成行间分段包，内含每页对位说明。'
              : '已生成原页单线 SVG。'
        );
      }
    } catch (e) {
      if (active) {
        error.hidden = false;
        error.textContent = e.message || '导出失败，请重新选页。';
      }
    } finally {
      running = false;
      if (active) {
        controls.forEach((z, i) => (z.disabled = prior[i]));
        refresh();
      }
    }
  }
  foot(cancel, supplement, save);
  setScope(false);
  draw();
}

// Split previews use the same physical cut as the two exported viewBoxes.
function isSplit(mode) {
  return mode === 'gap' || mode === 'split';
}
function pageScaleLabel(p) {
  return p.spacing ? '舒展排版' : fmt(p.scale * 100) + '%';
}
function pageGap(p, cfg) {
  try {
    const g = SheetBands.gap(p, cfg),
      bounds = SheetBands.bounds(p, cfg);
    return bounds ? { ...g, upper: bounds.top < g.cut, lower: 297 - bounds.bottom > g.cut } : null;
  } catch {
    return null;
  }
}
function gapCaption(p, cfg) {
  const g = pageGap(p, cfg);
  return g
    ? g.upper && g.lower
      ? '分界 ' + g.cut.toFixed(3) + ' mm'
      : g.upper
        ? '仅上段'
        : '仅下段'
    : '无可用分界';
}
function gapHint(p, cfg) {
  const g = pageGap(p, cfg);
  if (!g) return '本页暂无可用的行间分界，请检查可书写的内容。';
  const split = g.cut.toFixed(3) + ' mm';
  const note = !g.lower
    ? '本页仅上段有笔迹。'
    : !g.upper
      ? '本页仅下段有笔迹，画布上缘距纸顶 ' + split + '。'
      : '本页分界距纸顶 ' +
        split +
        '。' +
        (g.cut === g.target ? '' : '已避开 ' + g.target.toFixed(1) + ' mm 处的笔迹。');
  return note + '保留 100% 原尺寸和左右留白，按 ZIP 内每页的对位说明放置。虚线仅供预览。';
}
function syncGapGuide(p, cfg) {
  const setting = $('layoutNote');
  setting.textContent = InkVariation.compactEnabled(cfg)
    ? '保留原分页和换行，按笔画边缘调整字距。'
    : cfg.pageFit === 'relax'
      ? '保留原分页和换行，按笔迹宽度调整间距。'
      : cfg.pageFit === 'fit'
        ? '按原页比例缩小到书写区，保留原有字位。'
        : '按原文档的实际尺寸和坐标放置笔迹。';
  const g = pageGap(p, cfg);
  $('gapLine').hidden = !g || !p.fit;
  $('gapMeasure').textContent = g ? '距纸顶 ' + g.cut.toFixed(3) + ' mm' : '';
  $('gapLine').title = g ? gapHint(p, cfg) : '';
}
function drawGap(ctx, p, cfg, small = false) {
  const g = pageGap(p, cfg);
  if (!g) return;
  const y = g.cut,
    width = Math.min(small ? 0.65 : 0.27, 2 * Math.min(y - g.top, g.bottom - y) * 0.85);
  ctx.save();
  ctx.strokeStyle = '#18836e';
  ctx.fillStyle = '#18836e';
  ctx.lineWidth = Math.max(0.08, width);
  ctx.setLineDash(small ? [3.4, 1.9] : [2.2, 1.45]);
  ctx.beginPath();
  ctx.moveTo(4.5, y);
  ctx.lineTo(205.5, y);
  ctx.stroke();
  ctx.setLineDash([]);
  const h = small ? 1.4 : 0.84;
  ctx.fillRect(0, y - h / 2, 3.4, h);
  ctx.fillRect(206.6, y - h / 2, 3.4, h);
  ctx.restore();
}

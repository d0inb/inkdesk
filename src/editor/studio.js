// Desktop controls shared by the standalone editor and the WebView2 window.
const viewKey = storeKey + '.view';
let prevRulers = '',
  sampleKey = '',
  renderPrefs = null;
function drawRulers(width, cfg, ink) {
  const px = width / 210,
    dpr = Math.min(2.5, Math.max(1, devicePixelRatio || 1));
  const cache = [
    width,
    dpr,
    cfg.margin,
    cfg.shiftX,
    cfg.top,
    cfg.reach,
    ink?.left,
    ink?.right,
    ink?.top,
    ink?.bottom,
  ].join(',');
  if (prevRulers === cache) return;
  prevRulers = cache;
  for (let horizontal of [true, false]) {
    const cv = horizontal ? $('ruleX') : $('ruleY'),
      mm = horizontal ? 210 : 297,
      length = mm * px;
    cv.width = Math.ceil(dpr * (horizontal ? length : 24));
    cv.height = Math.ceil(dpr * (horizontal ? 24 : length));
    const c = cv.getContext('2d');
    c.scale(dpr, dpr);
    c.font = '10px "Segoe UI",sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#768581';
    c.lineWidth = 1 / dpr;
    c.strokeStyle = '#8c9d97';
    c.beginPath();
    for (let i = 0; i < mm; i += px >= 2.3 ? 1 : 5) {
      const a = (Math.round(i * px * dpr) + 0.5) / dpr;
      let s = i % 10 === 0 ? 6 : i % 5 === 0 ? 3.8 : 1.9;
      if (horizontal) {
        c.moveTo(a, 24);
        c.lineTo(a, 24 - s);
      } else {
        c.moveTo(24, a);
        c.lineTo(24 - s, a);
      }
      if (i % 20 === 0 && i >= 10 && mm - i > 3) {
        if (horizontal) c.fillText(String(i / 10), a, 10.8);
        else c.fillText(String(i / 10), 9, a);
      }
    }
    c.stroke();
    c.fillStyle = '#117462';
    const area = Paper.horizontal(cfg),
      limits = ink
        ? horizontal
          ? [ink.left, 210 - ink.right]
          : [ink.top, 297 - ink.bottom]
        : horizontal
          ? [area.x1, area.x2]
          : [cfg.top, cfg.top + cfg.reach];
    for (let u of limits) {
      const x = u * px;
      c.beginPath();
      if (horizontal) {
        c.moveTo(x - 3, 17);
        c.lineTo(x + 3, 17);
        c.lineTo(x, 22);
      } else {
        c.moveTo(17, x - 3);
        c.lineTo(17, x + 3);
        c.lineTo(22, x);
      }
      c.fill();
    }
  }
}
function updateWelcome() {
  const types = Object.keys(book).filter((c) => book[c]?.length).length;
  $('saveLibraryBtn').disabled = types === 0;
  $('blankTitle').textContent = types ? '开始排版' : '从自己的笔迹开始';
  $('blankText').textContent = types
    ? '已收录 ' + types + ' 种字符。输入正文，或导入文档按原页排版。'
    : '先采集几个字，或导入文档，按缺字制作采字纸。';
  $('blankLibrary').textContent = types ? '合并其他笔迹' : '已有字库？导入笔迹';
  $('blankCollect').textContent = types ? '继续采字' : '采集笔迹';
}
function drawStyles() {
  const keys = Object.keys(book).filter((c) => book[c]?.length);
  const chars = [];
  for (const ch of state.text.slice(0, 300)) {
    if (book[ch]?.length && !chars.includes(ch)) chars.push(ch);
    if (chars.length === 2) break;
  }
  for (const c of keys) {
    if (chars.length === 2) break;
    if (!chars.includes(c)) chars.push(c);
  }
  if (chars.length === 1) chars.push(chars[0]);
  const stamp = [state.cfg.ink, ...chars.map((c) => book[c].map((g) => g.id).join(':'))].join('|');
  if (sampleKey === stamp) return;
  sampleKey = stamp;
  for (const [k, b] of qa('#stylePick button').entries()) {
    const cv = b.querySelector('canvas');
    cv.width = 318;
    cv.height = 140;
    const ctx = cv.getContext('2d');
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = 6;
    ctx.strokeStyle = state.cfg.ink;
    if (!chars.length) {
      // Neutral spacing marks only. No specimen is stored in the empty edition.
      const steps = [
          [0, 0, 0, 0],
          [-3, 6, -5, 2],
          [9, -10, 6, -7],
        ][k],
        x = [
          [54, 122, 190, 258],
          [54, 118, 193, 255],
          [57, 111, 191, 251],
        ][k];
      for (let i = 0; i < 4; i++) {
        ctx.save();
        ctx.translate(x[i], 70 + steps[i]);
        ctx.rotate(steps[i] * 0.013);
        const w = [40, 37, 44, 34][i],
          h = 60 + steps[(i + 1) % 4] * 1.25;
        ctx.strokeStyle = state.cfg.ink;
        ctx.lineWidth = 4.7;
        ctx.beginPath();
        ctx.roundRect(-w / 2, -h / 2, w, h, 6);
        ctx.stroke();
        ctx.restore();
      }
      continue;
    }
    for (let j = 0; j < 2; j++) {
      const c = chars[j],
        g = book[c][(k + j) % book[c].length],
        box = PenModel.bounds(g.p);
      const kx = [1.13, 1.045, 0.965][k],
        dy = [
          [0, 0],
          [-6, 6],
          [9, -10],
        ][k][j];
      let unit = Math.min(104, 110000 / Math.max(1, box.w, box.h)) * (1 + dy * 0.006);
      ctx.beginPath();
      for (let p of g.p) {
        let start = true;
        for (let [x, y] of p) {
          ctx[start ? 'moveTo' : 'lineTo'](
            159 + 106 * (j - 0.5) * kx + (unit * (x - box.x1 - box.w / 2)) / 1000,
            70 + dy + (unit * (y - box.y1 - box.h / 2)) / 1000
          );
          start = false;
        }
      }
      ctx.stroke();
    }
  }
}

function updateStudioInfo(missing) {
  let name =
    state.text
      .trim()
      .split(/[\r\n]/)[0]
      .trim() || '空白文稿';
  updateWelcome();

  $('docName').textContent = [...name].slice(0, 22).join('') + ([...name].length > 22 ? '…' : '');
  $('docName').title = name.slice(0, 120);

  $('emptyBtn').disabled = !state.text;
  $('rewrite').disabled = docView.empty;
  $('librarySummary').textContent = missing.length
    ? '当前文稿还有 ' + missing.length + ' 种字符需要补录。'
    : docView.empty
      ? '可以先手写或从照片里采集笔迹。'
      : '当前文稿的每个字都有可用笔迹。';
  let gaps = $('collectGaps');
  gaps.hidden = !missing.length;
  gaps.replaceChildren();
  for (const { c, n } of missing.slice(0, 30))
    gaps.append(btn(c, () => captureDialog(c), '', '补录“' + c + '” · ' + n + ' 次'));
  if (missing.length > 30) gaps.append(btn('更多缺字', () => sheetDialog(state.paged ? 'page' : 'current')));
  drawStyles();
}
function updateViewTools() {
  const guides = $('guides').checked;
  $('guideTool').setAttribute('aria-pressed', String(guides));
  $('guideTool').title = guides ? '隐藏参考线' : '显示参考线';
  $('zoomFit').setAttribute('aria-pressed', String(zoom === 'fit'));
  $('zoomFit').title = zoom === 'fit' ? '恢复舒适阅读' : '显示整张 A4  Ctrl+0';
  $('zoomOut').disabled = typeof zoom === 'number' && zoom <= 0.22;
  $('zoomIn').disabled = typeof zoom === 'number' && zoom >= 3.25;
  for (let b of qa('#zoomMenu button')) {
    let flag = b.dataset.zoom === String(zoom);
    b.classList.toggle('on', flag);
    b.setAttribute('aria-pressed', String(flag));
  }
}
function saveViewPrefs() {
  try {
    localStorage.setItem(
      viewKey,
      JSON.stringify({
        margins: MarginUI.enabled,
        guides: $('guides').checked,
        gapGuide: $('gapGuide').checked,
        advanced: $('moreStyles').open,
      })
    );
  } catch (e) {}
}
function closeMenus() {
  for (let [menu, owner] of [
    ['zoomMenu', 'zoomPct'],
    ['docMenu', 'docNameBtn'],
  ]) {
    $(menu).hidden = true;
    $(owner).setAttribute('aria-expanded', 'false');
  }
}
function showMenu(menu, owner) {
  const show = $(menu).hidden;
  closeMenus();
  $(menu).hidden = !show;
  $(owner).setAttribute('aria-expanded', String(show));
  if (show) $(menu).scrollTop = 0;
}
function setNarrow(flag) {
  document.body.classList.toggle('narrowPanel', flag);
  const which = flag ? '展开设置栏' : '收起设置栏';
  $('collapse').title = which;
  $('collapse').setAttribute('aria-label', which);
  $('collapse').innerHTML = icon(flag ? 'expandIcon' : 'collapseIcon');
  if (docView) paint();
}
function setFocus(flag) {
  document.body.classList.toggle('focused', flag);
  $('focusMode').innerHTML = icon(flag ? 'exitFocus' : 'focusIcon');
  $('focusMode').title = flag ? '退出专注预览  Esc' : '专注预览';
  $('focusMode').setAttribute('aria-pressed', String(flag));
  $('focusMode').setAttribute('aria-label', $('focusMode').title);
  paint();
}
async function openDocumentFile(file, mode = '') {
  if (!file) return;
  mode = mode || file.name.split('.').pop().toLowerCase();
  try {
    if (mode === 'docx' || mode === 'pdf') return await readImportedPages(file, mode);
    if (mode === 'txt') {
      let s = await file.text();
      if (s.includes('\uFFFD')) s = new TextDecoder('gb18030').decode(await file.arrayBuffer());
      changeText(s);
      showPanel('edit');
      $('edit').scrollTop = 0;
      toast('已导入正文，可用「恢复」返回上段');
      return;
    }
    if (mode !== 'json') {
      toast('请选择 DOCX、PDF、TXT 或 JSON 文稿备份。');
      return;
    }
    const obj = JSON.parse((await file.text()).replace(/^\uFEFF/, '')),
      old = state;
    if (obj?.inkDeskLibrary === 1 || obj?.glyphs) {
      showLibraryImport(obj, file.name);
      return;
    }
    // Do not let a malformed archive overwrite a usable document.
    let candidate;
    try {
      loadState(obj);
      rebuild();
      candidate = state;
      const newGlyphs = Object.values(candidate.custom).flat();
      if (newGlyphs.length !== Object.values(obj.custom || {}).flat().length)
        throw Error('备份中有无法识别的笔迹。已保留当前文稿。');
      if (candidate.paged)
        PageInk.layout([selectedSources(candidate.paged)[0]], book, candidate.cfg, { pins: candidate.pins });
      else
        Paper.layout(candidate.text, book, candidate.cfg, {
          short: candidate.short,
          pins: candidate.pins,
          lazy: true,
        });
    } finally {
      state = old;
      rebuild();
    }
    if (!confirm('打开备份会替换当前正文、设置和补录笔迹。确定继续吗？')) return;
    GlyphUI.exit();
    GlyphUI.clearHistory();
    state = candidate;
    rebuild();
    prevState = null;
    lastSeed = null;
    VariationUI.clearHistory();
    if (state.paged) {
      pgIndex = state.paged.selected.indexOf(state.paged.current);
      $('text').value = state.text;
      render();
      scheduleSave();
    } else changeText(state.text, state.short, false);
    showPanel('edit');
    $('edit').scrollTop = 0;
    toast('已恢复文稿和笔迹');
  } catch (err) {
    toast('无法打开文件。' + (err instanceof SyntaxError ? '请选择有效的文稿备份。' : err.message));
  }
}
function initStudio() {
  ExportPrefs.init();
  for (let b of qa('button[title]'))
    if (!b.textContent.trim() && !b.getAttribute('aria-label')) b.setAttribute('aria-label', b.title);
  try {
    renderPrefs = JSON.parse(localStorage.getItem(viewKey) || 'null');
  } catch (e) {}
  if (renderPrefs) {
    MarginUI.enabled = renderPrefs.margins !== false;
    $('gapGuide').checked = !!renderPrefs.gapGuide;
    $('guides').checked = !!renderPrefs.guides;
    $('moreStyles').open = !!renderPrefs.advanced;
    paint();
  }
  $('moreStyles').addEventListener('toggle', saveViewPrefs);
  $('docNameBtn').addEventListener('click', () => showMenu('docMenu', 'docNameBtn'));
  $('zoomPct').addEventListener('click', () => showMenu('zoomMenu', 'zoomPct'));
  for (let b of qa('#zoomMenu button'))
    b.addEventListener('click', () => {
      const z = b.dataset.zoom;
      closeMenus();
      changeZoom(isNaN(+z) ? z : +z);
    });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.docAnchor,.zoomAnchor')) closeMenus();
  });
  document.addEventListener('focusin', (e) => {
    if (!e.target.closest('.docAnchor,.zoomAnchor')) closeMenus();
  });
  for (let [from, to] of [
    ['menuTrial', 'mini'],
    ['menuIntro', 'intro'],
    ['newText', 'emptyBtn'],
    ['menuTxt', 'importTxt'],
    ['menuOpen', 'loadProject'],
    ['quickBackup', 'saveProject'],
  ]) {
    on(from, () => {
      closeMenus();
      if (['mini', 'intro', 'emptyBtn'].includes(to)) {
        showPanel('edit');
        $('edit').scrollTop = 0;
      }
      $(to).click();
    });
  }
  on('openOfficial', () => {
    showPanel('edit');
    documentPicker();
  });
  on('blankOfficial', () => {
    showPanel('edit');
    $('readPages').click();
  });
  on('blankCollect', () => {
    showPanel('collect');
    $('collect').scrollTop = 0;
  });
  for (const k of ['readLibraryBtn', 'fileOfficial', 'blankLibrary']) on(k, () => $('readLibrary').click());
  on('saveLibraryBtn', saveLibrary);
  $('readLibrary').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      if (f.size > 32 * 1024 * 1024) throw Error('字库文件过大，请分批导入。');
      showLibraryImport(JSON.parse((await f.text()).replace(/^\uFEFF/, '')), f.name);
    } catch (err) {
      toast(err instanceof SyntaxError ? '无法解析文件，请选择有效的 JSON 字库。' : err.message);
    }
  };
  on('writeHere', () => captureDialog(docView.missing[0]?.c || ''));
  on('pickPhoto', () => captureDialog(docView.missing[0]?.c || '', 'image'));
  on('resetPage', () => {
    clearInkMargins();
    state.cfg.pageFit = 'relax';
    state.cfg.pageRules = false;
    state.cfg.pagePen = 0.24;
    for (let k of ['margin', 'shiftX', 'reach', 'top', 'indent', 'head', 'ink', 'pen'])
      state.cfg[k] = Paper.defaults[k];
    Object.assign(state.cfg, paper10);
    $('guides').checked = false;
    saveViewPrefs();
    render();
    scheduleSave();
  });
  on('collapse', () => setNarrow(!document.body.classList.contains('narrowPanel')));
  on('focusMode', () => setFocus(!document.body.classList.contains('focused')));
  on('guideTool', () => $('guides').click());
  on('recoverUnreadable', () => {
    if (originalRecord) download(originalRecord, '笔迹排版台-未载入记录.json', 'application/json');
  });
  $('scroll').addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || !e.deltaY) return;
      e.preventDefault();
      const base = (210 * 96) / 25.4;
      changeZoom(
        PenModel.clip(($('paper').offsetWidth / base) * (e.deltaY < 0 ? 1.105 : 1 / 1.105), 0.22, 3.25),
        e
      );
    },
    { passive: false }
  );
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || $('dialog').open) return;
    const k = e.key.toLowerCase(),
      mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (k === 'escape') {
      if (!$('docMenu').hidden || !$('zoomMenu').hidden) {
        const target = $('docMenu').hidden ? 'zoomPct' : 'docNameBtn';
        closeMenus();
        $(target).focus();
      } else if (document.body.classList.contains('focused')) setFocus(false);
      return;
    }
    if (k === 'f1') {
      e.preventDefault();
      helpDialog();
      return;
    }
    if (!mod) return;
    if (!['o', 's', 'e', '0', '+', '=', '-'].includes(k)) return;
    e.preventDefault();
    closeMenus();
    if (k === 'o') $('readAny').click();
    if (k === 's') $('saveProject').click();
    if (k === 'e' && !docView.empty) exportDialog();
    if (k === '0') changeZoom('fit');
    if (k === '+' || k === '=') $('zoomIn').click();
    if (k === '-') $('zoomOut').click();
  });
  const isFile = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  document.addEventListener('dragover', (e) => {
    if (!isFile(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = $('dialog').open ? 'none' : 'copy';
    if (!$('dialog').open) $('fileDrop').hidden = false;
  });
  document.addEventListener('dragleave', (e) => {
    if (e.relatedTarget == null) $('fileDrop').hidden = true;
  });
  document.addEventListener('drop', (e) => {
    $('fileDrop').hidden = true;
    if (!isFile(e)) return;
    e.preventDefault();
    if ($('dialog').open) return;
    if (e.dataTransfer.files.length !== 1) {
      toast('一次只能打开一份文稿。');
      return;
    }
    openDocumentFile(e.dataTransfer.files[0]);
  });
  const mq = matchMedia('(max-width:860px)');
  mq.addEventListener('change', () => {
    if (mq.matches) setNarrow(false);
  });
  if (needsRecovery) toast('未能读入上次的文稿。已保留旧记录，可在「文稿」中导出。');
  else if (!storageWarning) persist();
}

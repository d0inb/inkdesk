const $ = (id) => document.getElementById(id),
  qa = (sel, root = document) => [...root.querySelectorAll(sel)],
  on = (id, fn) => $(id).addEventListener('click', fn);
const elem = (tag, cls = '', text = null) => {
  let e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== null) e.textContent = text;
  return e;
};
const btn = (label, fn, cls = '', title = '') => {
  let b = elem('button', cls, label);
  b.type = 'button';
  b.title = title;
  b.onclick = fn;
  return b;
};
const icon = (name) => '<svg class="ic" aria-hidden="true"><use href="#' + name + '"/></svg>';
const number = (v, def, min, max) =>
  Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : def;
const fmt = (n) => Math.round(n * 10) / 10;
const rnd = () => 1 + Math.floor(Math.random() * 2147483645);

const paper10 = { margin: 10, reach: 277, top: 10, shiftX: 0 },
  paperPrevious = { margin: 16, reach: 236, top: 30.5, shiftX: 0 };
const storeKey = 'blank.inkdesk.1';
let initial = {
  ver: 1,
  text: '',
  cfg: {
    ...Paper.defaults,
    ...paper10,
    inkGap: 0.24,
    keepSourceGap: false,
    variation: InkVariation.read(null),
    pageFit: 'relax',
    pageLayout: 2,
    pageInk: 100,
    pagePen: 0.24,
    pageRules: false,
  },
  custom: {},
  off: [],
  pins: {},
  jobs: bundledSheets,
  short: false,
};
let state = structuredClone(initial),
  book = {},
  catalog = {},
  prevState = null,
  pgIndex = 0,
  lastSeed = null,
  docView = null,
  seedUndo = null,
  zoom = 'auto',
  paintTimer,
  saveTimer,
  msgTimer,
  uiReady = false;
let needsRecovery = false,
  originalRecord = null,
  storageWarning = false,
  dirty = false;
let dlgExit = null,
  focusSource = null,
  loadImageTask = 0;
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const ranges = {
  pageInk: ['字形大小', 75, 110, 1, 0],
  inkGap: ['目标字距', 0, 1.8, 0.01, 2],
  size: ['字高', 3, 10, 0.1, 1],
  gap: ['基础字距', 0, 2.8, 0.01, 2],
  jitter: ['横向微调', 0, 1.45, 0.01, 2],
  bob: ['纵向微调', 0, 1.25, 0.01, 2],
  wave: ['整行起伏', 0, 1.8, 0.01, 2],
  form: ['大小与角度', 0, 1.45, 0.01, 0],
  pitch: ['行距', 6, 20, 0.1, 1],
  margin: ['基础留白', 5, 45, 0.5, 1],
  shiftX: ['左右平移', -40, 40, 0.5, 1],
  reach: ['书写区高度', 60, 287, 1, 0],
  pen: ['笔尖宽度', 0.15, 0.8, 0.01, 2],
};
function normalizeConfig(o) {
  let c = {
    ...Paper.defaults,
    pageInk: 100,
    inkGap: 0.24,
    keepSourceGap: o?.keepSourceGap === true,
    pageLayout: 2,
    pageFit: ['relax', 'original', 'fit'].includes(o?.pageFit) ? o.pageFit : 'fit',
    pagePen: number(
      o?.pagePen,
      o?.pen != null && o.pen !== Paper.defaults.pen ? number(o.pen, 0.24, 0.15, 0.8) : 0.24,
      0.15,
      0.8
    ),
    pageRules: false,
  };
  for (let k of Object.keys(ranges)) {
    let [, lo, hi] = ranges[k];
    c[k] = number(o?.[k], c[k], lo, hi);
  }
  if (o && o.phrases === undefined) {
    for (const [key, style] of Object.entries(oldPresets))
      if (Object.entries(style).every(([k, v]) => o[k] === v)) {
        Object.assign(c, presets[key]);
        break;
      }
  }
  for (let k of ['head', 'swap', 'keepTitles', 'phrases']) if (typeof o?.[k] === 'boolean') c[k] = o[k];
  c.seed = Math.floor(number(o?.seed, c.seed, 1, 2147483647));
  c.top = (297 - c.reach) / 2;
  c.indent = Math.round(number(o?.indent, c.indent, 0, 2));
  if (/^#[0-9a-f]{6}$/i.test(o?.ink || '')) c.ink = o.ink;
  const style = Object.keys(presets).find((id) =>
    Object.entries(presets[id]).every(([key, x]) => c[key] === x)
  );
  c.variation = InkVariation.read(o?.variation, style);
  c.shiftX = Paper.horizontal(c).shift;
  c.pitch = Math.max(Math.ceil(c.size * 1.22 * 10) / 10, c.pitch);
  return c;
}
function loadState(obj) {
  if (obj?.ver !== 1 || typeof obj.text !== 'string' || !obj.cfg) throw Error('请打开从本工具保存的文稿备份');
  const safe = {
    ver: 1,
    text: obj.text,
    cfg: normalizeConfig(obj.cfg),
    custom: {},
    off: [],
    pins: {},
    jobs: [],
    short: !!obj.short && !/[\r\n]/.test(obj.text),
  };
  if (Array.isArray(obj.off)) safe.off = [...new Set(obj.off.filter((x) => typeof x === 'string'))];
  for (let [ch, list] of Object.entries(obj.custom || {})) {
    if ([...ch].length !== 1 || !ch.trim() || !Array.isArray(list)) continue;
    for (let g of list) {
      if (!g || !Array.isArray(g.p) || !g.p.length || g.p.length > 800 || !/^own_[a-z0-9_]{1,75}$/.test(g.id))
        continue;
      if (
        g.p.every(
          (p) =>
            Array.isArray(p) &&
            p.length > 1 &&
            p.length < 15000 &&
            p.every(
              (v) =>
                Array.isArray(v) &&
                v.length === 2 &&
                v.every((t) => Number.isFinite(t) && Math.abs(t) <= 3000)
            )
        )
      ) {
        const paths = g.p.filter((p) => InkTrace.length(p) > 0.1);
        if (
          !paths.some((p) => {
            const b = PenModel.bounds([p]);
            return Math.max(b.w, b.h) > 8;
          })
        )
          throw Error('“' + ch + '”的笔迹数据不完整。请重新导入有效的备份。');
        const rec = { id: g.id, p: paths };
        if (typeof g.replaces === 'string' && baseBook[ch]?.some((z) => z.id === g.replaces))
          rec.replaces = g.replaces;
        (safe.custom[ch] ??= []).push(rec);
      }
    }
  }
  if (Array.isArray(obj.jobs))
    for (let job of obj.jobs) {
      if (validJob(job)) safe.jobs.push({ name: job.name, cells: job.cells.slice() });
    }

  for (const [key, q] of Object.entries(obj.pins || {})) {
    const i = Number(key);
    if (
      !Number.isSafeInteger(i) ||
      i < 0 ||
      i >= safe.text.length ||
      typeof q?.ch !== 'string' ||
      [...q.ch].length !== 1 ||
      !safe.text.startsWith(q.ch, i)
    )
      continue;
    if ([...(baseBook[q.ch] || []), ...(safe.custom[q.ch] || [])].some((g) => g.id === q.id))
      safe.pins[i] = { ch: q.ch, id: q.id };
  }
  if (obj.paged != null) {
    safe.paged = readPageState(obj.paged);
    if (safe.text !== PageInk.text(selectedSources(safe.paged))) throw Error('备份正文与原页数据不一致。');
    safe.short = false;
  }
  GlyphRecords.load(safe, obj);
  state = safe;
}
function rebuild() {
  let off = new Set(state.off);
  for (let [key, p] of Object.entries(state.pins)) if (off.has(p.id)) delete state.pins[key];
  catalog = Object.create(null);
  book = Object.create(null);
  for (let c of new Set([...Object.keys(baseBook), ...Object.keys(state.custom)])) {
    catalog[c] = [...(baseBook[c] || []), ...(state.custom[c] || [])];
    book[c] = catalog[c].filter((g) => !off.has(g.id));
  }
}
function saveLabel(note, kind = 'done') {
  const el = $('saveState');
  el.classList.toggle('warn', kind === 'issue');
  el.innerHTML =
    (kind === 'issue' ? icon('help') : kind === 'saving' ? icon('save') : icon('done')) + esc(note);
  el.title = kind === 'issue' ? '可在「文稿」中导出备份' : '文稿和补录笔迹仅保存在本机';
}
function restoreSession() {
  let raw;
  try {
    raw = localStorage.getItem(storeKey);
    if (raw) {
      const data = JSON.parse(raw);
      loadState(data);
      // Apply the requested 10 mm paper setup once to the local pre-shift draft only.
      // Explicitly loaded JSON keeps its recorded dimensions, and later edits take precedence.
      if (!Object.hasOwn(data.cfg, 'shiftX')) Object.assign(state.cfg, paper10);
      // Adopt the new layout once in the local draft. Imported backups keep their saved mode.
      if (!Object.hasOwn(data.cfg, 'pageLayout')) state.cfg.pageFit = 'relax';
      if (Object.values(state.custom).flat().length !== Object.values(data.custom || {}).flat().length)
        throw Error('笔迹未能完整恢复');
    }
    originalRecord = localStorage.getItem(storeKey + '.recovery');
    saveLabel(raw ? '已保存到本机' : '本机离线');
  } catch (err) {
    if (raw) {
      originalRecord = raw;
      needsRecovery = true;
      state = structuredClone(initial);
      saveLabel('旧稿未载入', 'issue');
    } else {
      storageWarning = true;
      saveLabel('请手动备份', 'issue');
    }
  }
  $('recoverUnreadable').hidden = !originalRecord;
}
function persist() {
  clearTimeout(saveTimer);
  if (needsRecovery && !dirty && JSON.stringify(state) === JSON.stringify(initial)) return;
  try {
    if (needsRecovery) {
      if (!localStorage.getItem(storeKey + '.recovery'))
        localStorage.setItem(storeKey + '.recovery', originalRecord);
      else if (localStorage.getItem(storeKey + '.recovery') !== originalRecord) {
        saveLabel('请先备份文稿', 'issue');
        return;
      }
      needsRecovery = false;
    }
    localStorage.setItem(storeKey, JSON.stringify(state));
    dirty = false;
    storageWarning = false;
    saveLabel('已保存到本机');
  } catch (e) {
    saveLabel('请手动备份', 'issue');
    if (!storageWarning) toast('本机储存空间不足或不可用，请用「保存备份」保留文稿和笔迹。');
    storageWarning = true;
  }
}
function scheduleSave() {
  dirty = true;
  clearTimeout(saveTimer);
  saveLabel('正在保存', 'saving');
  saveTimer = setTimeout(persist, 320);
}

function toast(msg) {
  let e = $('toast'),
    holder = $('dialog').open ? $('dialog') : document.body;
  if (e.parentNode !== holder) holder.append(e);
  e.textContent = msg;
  e.hidden = false;
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => (e.hidden = true), 3900);
}
function dialog(title, desc = '', large = false) {
  closeMenus();
  let d = $('dialog');
  $('toast').hidden = true;
  loadImageTask++;
  if (dlgExit) {
    dlgExit();
    dlgExit = null;
  }
  $('dlgBody').replaceChildren();
  $('dlgFoot').replaceChildren();
  $('dlgTitle').textContent = title;
  $('dlgDesc').textContent = desc;
  d.classList.toggle('large', large);
  d.classList.remove('hasPreview');
  $('dlgBody').scrollTop = 0;
  if (!d.open) d.showModal();
  d.dataset.view =
    title === '笔迹库'
      ? 'library'
      : title === '导出单线 SVG'
        ? 'export'
        : title === '按页排版'
          ? 'pages'
          : 'other';
  return $('dlgBody');
}
function foot(...nodes) {
  $('dlgFoot').replaceChildren(...nodes.filter(Boolean));
}
function closeDlg() {
  if ($('dialog').open) $('dialog').close();
}
function download(data, name, type = 'application/octet-stream') {
  let blob = data instanceof Blob ? data : new Blob([data], { type });
  if (ExportPrefs.route(blob, name)) return;
  let url = URL.createObjectURL(blob),
    a = elem('a');
  a.download = name;
  a.href = url;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function showPanel(target) {
  if (!$(target)) return;
  if (GlyphUI.active) GlyphUI.exit();
  if (document.body.classList.contains('narrowPanel')) setNarrow(false);
  for (let el of qa('.sidePanel')) el.hidden = el.id !== target;
  for (let el of qa('#nav button[data-panel]')) {
    const active = el.dataset.panel === target;
    el.classList.toggle('on', active);
    el.setAttribute('aria-pressed', String(active));
  }
  closeMenus();
}
function createRange(key, target) {
  let [title, min, max, step, digits] = ranges[key],
    lab = elem('div', 'slider'),
    range = elem('input'),
    o = elem('output');
  range.type = 'range';
  range.id = 'r_' + key;
  range.min = min;
  range.max = max;
  range.step = step;
  range.setAttribute('aria-label', title);
  o.id = 'o_' + key;
  o.hidden = true;
  let caption = elem('label', '', title),
    wrap = elem('div', 'numberBox'),
    edit = elem('input'),
    unit = key === 'form' || key === 'pageInk' ? '%' : 'mm',
    factor = key === 'form' ? 100 : 1;
  caption.htmlFor = range.id;
  edit.type = 'number';
  edit.id = 'n_' + key;
  edit.min = min * factor;
  edit.max = max * factor;
  edit.step = step * factor;
  edit.inputMode = 'decimal';
  edit.setAttribute('aria-label', title + '数值（' + unit + '）');
  edit.title = title + '，' + edit.min + ' – ' + edit.max + ' ' + unit;
  wrap.append(edit, elem('em', '', unit));
  lab.append(caption, range, wrap, o);
  $(target).append(lab);
  function put(v) {
    const old = state.cfg.shiftX;
    if (key === 'inkGap') state.cfg.keepSourceGap = false;
    state.cfg[state.paged && key === 'pen' ? 'pagePen' : key] = +v;
    state.cfg = normalizeConfig(state.cfg);
    syncControls();
    queuePaint();
    if ((key === 'shiftX' && +v !== state.cfg.shiftX) || (key === 'margin' && old !== state.cfg.shiftX))
      toast('已将平移量限制为 ' + signedShift(state.cfg.shiftX) + '，纸张两侧各保留至少 5 mm。');
  }
  range.addEventListener('input', () => put(range.value));
  const sync = () => {
    edit.value =
      key === 'form'
        ? String(Math.round(state.cfg[key] * 100))
        : state.cfg[state.paged && key === 'pen' ? 'pagePen' : key].toFixed(digits);
  };
  const commit = () => {
    if (edit.value !== '' && Number.isFinite(edit.valueAsNumber)) {
      let v = Math.round((edit.valueAsNumber / factor - min) / step) * step + min;
      put(+PenModel.clip(v, min, max).toFixed(4));
    }
    sync();
  };
  edit.addEventListener('change', commit);
  edit.addEventListener('focus', () => edit.select());
  edit.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      sync();
      edit.blur();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      edit.blur();
    }
  });
}
function updateRange(input, val, o, str) {
  input.value = String(val);
  input.style.setProperty(
    '--p',
    (+input.max === +input.min ? 50 : (100 * (val - input.min)) / (input.max - input.min)) + '%'
  );
  o.textContent = str;
  input.setAttribute('aria-valuetext', str);
}

const oldPresets = {
  tidy: { gap: 0.75, jitter: 0.12, bob: 0.14, wave: 0.17, form: 0.38 },
  normal: { gap: 0.72, jitter: 0.41, bob: 0.37, wave: 0.65, form: 0.86 },
  relaxed: { gap: 0.59, jitter: 0.59, bob: 0.52, wave: 0.95, form: 1.13 },
};
const presets = {
  tidy: { gap: 0.78, jitter: 0.1, bob: 0.1, wave: 0.16, form: 0.28 },
  normal: { gap: 0.69, jitter: 0.29, bob: 0.24, wave: 0.44, form: 0.63 },
  relaxed: { gap: 0.58, jitter: 0.45, bob: 0.38, wave: 0.72, form: 1.06 },
};
function syncControls() {
  let c = state.paged ? { ...state.cfg, pen: state.cfg.pagePen } : state.cfg;
  const area = Paper.horizontal(c);
  syncShiftControls(c, area);
  for (let [k, [name, min, max, step, digits]] of Object.entries(ranges)) {
    const num = $('n_' + k);
    if (document.activeElement !== num)
      num.value = k === 'form' ? String(Math.round(c[k] * 100)) : c[k].toFixed(digits);
    updateRange(
      $('r_' + k),
      c[k],
      $('o_' + k),
      k === 'form' ? Math.round(c[k] * 100) + '%' : c[k].toFixed(digits) + (k === 'pageInk' ? '%' : ' mm')
    );
  }
  for (let k of ['swap', 'head', 'keepTitles', 'phrases']) $(k).checked = c[k];
  $('keepTitles').disabled = !state.paged && !c.head;
  $('phrases').disabled = !c.swap;
  $('phrases').checked = c.swap && c.phrases;
  $('keepTitles').parentElement.hidden = !Object.keys(InkHeadlines).length;
  $('phrases').parentElement.hidden = !Object.values(book).some((list) => list.some((g) => g.r));
  $('indent').value = String(c.indent);
  $('seed').value = String(c.seed);
  for (let b of qa('#colors button')) b.classList.toggle('on', b.dataset.color === c.ink);
  let presetFound = false;
  for (let b of qa('#stylePick button')) {
    const matched =
      VariationUI.matched(c.variation, b.dataset.style) &&
      Object.entries(presets[b.dataset.style]).every(([k, v]) => Math.abs(c[k] - v) < 0.0001);
    b.classList.toggle('on', matched);
    b.setAttribute('aria-pressed', String(matched));
    if (matched) presetFound = true;
  }
  $('customStyle').hidden = presetFound || !c.variation?.enabled;
  VariationUI.sync();
  for (let b of qa('#colors button')) b.setAttribute('aria-pressed', String(b.dataset.color === c.ink));
  updatePaperMap(c, area);
  $('backSeed').disabled = lastSeed == null;
  $('undoText').disabled = $('pageUndo').disabled = !prevState;
}
function queuePaint(delay = 55) {
  clearTimeout(paintTimer);
  paintTimer = setTimeout(render, delay);
  scheduleSave();
}
function movePins(s, span = null) {
  const before = state.text;
  if (before === s) return;
  GlyphRecords.move(s, span);
  GlyphUI.clearHistory();
  const pins = state.pins;
  state.pins = {};
  if (!Object.keys(pins).length) return;
  let l = 0,
    r = 0,
    n = Math.min(s.length, before.length);
  while (l < n && before[l] === s[l]) l++;
  while (r < n - l && before[before.length - 1 - r] === s[s.length - 1 - r]) r++;
  for (let [i, v] of Object.entries(pins)) {
    let j = +i < l ? +i : +i >= before.length - r ? +i + s.length - before.length : -1;
    if (j >= 0 && s.startsWith(v.ch, j)) state.pins[j] = v;
  }
}
function historyText() {
  prevState = {
    text: state.text,
    short: state.short,
    pins: structuredClone(state.pins),
    tunes: state.tunes ? structuredClone(state.tunes) : undefined,
    paged: copyRowDraft(state.paged),
    pgIndex,
    zoom,
  };
  $('undoText').disabled = false;
}
function changeText(s, short = false, save = true, pins = null, tunes = null) {
  if (GlyphUI.active) GlyphUI.exit();
  GlyphUI.clearHistory();
  if (save) historyText();
  if (state.paged) zoom = 'auto';
  delete state.paged;
  if (pins) state.pins = pins;
  else movePins(s);
  if (tunes) GlyphRecords.store(tunes);
  state.short = short;
  state.text = s;
  $('text').value = s;
  pgIndex = 0;
  $('scroll').scrollTop = 0;
  $('text').scrollTop = 0;
  render();
  scheduleSave();
}
function render() {
  clearTimeout(paintTimer);
  paintTimer = null;
  let libCount = 0,
    forms = 0;
  for (let list of Object.values(book))
    if (list.length) {
      libCount++;
      forms += list.length;
    }
  $('sampleInfo').textContent = libCount + ' 种字符  ·  ' + forms.toLocaleString('zh-CN') + ' 份手写样本';
  $('glyphTotal').textContent = libCount;
  $('styleTotal').textContent = forms.toLocaleString('zh-CN');
  $('addedTotal').textContent = Object.values(state.custom).flat().length;
  docView = state.paged
    ? makePagedView()
    : GlyphRecords.flow(Paper.layout(state.text, book, state.cfg, { short: state.short, pins: state.pins }));
  const visible = state.paged ? [docView.pages[pgIndex]] : docView.pages;
  const pinCount = state.paged
    ? Object.keys(state.pins).length
    : docView.pages.reduce((n, p) => n + p.items.filter((t) => t.pinned).length, 0);
  $('unpinAll').hidden = !pinCount;
  $('unpinAll').textContent = '恢复自动选择（' + pinCount + ' 处）';
  let refs = visible.flatMap((p) => p.rows.filter((r) => r.fromLine && !r.omitted)),
    note = $('lineNote');
  const replaced = visible
    .flatMap((p) => p.items.filter((i) => i.fromLine && !i.isOriginal))
    .map((i) => i.ch);
  note.hidden = !refs.length;
  note.textContent = refs.length ? '已保留 ' + refs.length + ' 行原笔迹。' : '';

  pgIndex = Math.min(pgIndex, docView.pages.length - 1);
  const n = docView.count,
    m = docView.missing,
    l = m.reduce((a, b) => a + b.n, 0);
  $('count').textContent = n + ' 字';
  let st = $('coverage');
  st.className = l ? 'warn' : 'ok';
  st.innerHTML = l
    ? icon('help') +
      (state.paged
        ? n - l + ' / ' + n + ' 字 · 缺 ' + m.length + ' 种'
        : '已匹配 ' + (n - l) + ' / ' + n + ' 字，缺 ' + m.length + ' 种')
    : n
      ? icon('done') + '全部匹配原笔迹'
      : state.paged
        ? '本页无文字'
        : '等待输入';
  let gaps = $('gaps');
  gaps.hidden = !l;
  gaps.replaceChildren();
  for (let { c, n } of m.slice(0, 9))
    gaps.append(btn(c, () => captureDialog(c), '', '补录“' + c + '” · 文中 ' + n + ' 次'));
  if (m.length > 9)
    gaps.append(btn('另 ' + (m.length - 9) + ' 种', () => sheetDialog(state.paged ? 'page' : 'current')));
  $('refill').textContent = m.length > 4 ? '制作采字纸' : '补录笔迹';
  updateStudioInfo(m);
  syncPagePanel();
  $('exportBtn').disabled = docView.empty;
  syncControls();
  paint();
}
function drawInk(ctx, page, cfg) {
  ctx.lineWidth = cfg.pen;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = cfg.ink;
  for (let item of page.items) {
    if (item.miss) continue;
    ctx.beginPath();
    for (let ps of item.paths) {
      ctx.moveTo(...ps[0]);
      for (let j = 1; j < ps.length; j++) ctx.lineTo(...ps[j]);
    }
    ctx.stroke();
  }
}
function paint() {
  if (!docView) return;
  let p = docView.pages[pgIndex],
    cfg = docView.cfg,
    sc = $('scroll'),
    paper = $('paper'),
    cv = $('paperInk'),
    count = docView.pages.length;
  $('prev').disabled = pgIndex === 0;
  $('next').disabled = pgIndex === count - 1;
  $('pageNo').textContent = state.paged ? '原第 ' + p.number + ' 页' : pgIndex + 1 + ' / ' + count;
  $('pageNo').title = state.paged
    ? '已选 ' +
      count +
      ' 页中的第 ' +
      (pgIndex + 1) +
      ' 页，共 ' +
      sourcePages(state.paged.source).length +
      ' 页'
    : '';
  let compact = window.matchMedia('(max-width:860px)').matches;
  const available = Math.max(155, sc.clientWidth - (compact ? 36 : sc.clientWidth < 650 ? 66 : 94)),
    base = (210 * 96) / 25.4;
  const readable = Math.max(600, Math.min(1020, Math.max(sc.clientHeight * 0.94, sc.clientWidth * 0.726)));
  const contentHeightLimit = compact ? readable : Math.max(readable * 0.935, sc.clientHeight - 63);
  let width =
    zoom === 'auto'
      ? Math.min(available, readable, Math.max(Math.min(578, readable), contentHeightLimit))
      : zoom === 'width'
        ? available
        : zoom === 'fit'
          ? Math.min(available, (Math.max(145, sc.clientHeight - (compact ? 37 : 75)) * 210) / 297)
          : base * zoom;
  width = Math.round(width);
  paper.style.width = width + 'px';
  $('zoomPct').textContent = Math.round((width / base) * 100) + '%';
  const margins = inkMeasure(p, cfg);
  drawRulers(width, cfg, MarginUI.enabled ? margins : null);
  updateViewTools();
  updateInkClearance(p, cfg);
  MarginUI.sync(p, cfg, margins);
  const k = Math.min(16, Math.max(5.8, (width / 210) * Math.max(devicePixelRatio || 1, 1.75)));
  cv.width = Math.round(210 * k);
  cv.height = Math.round(297 * k);
  let ctx = cv.getContext('2d');
  ctx.scale(cv.width / 210, cv.height / 297);
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, 210, 297);
  if ($('guides').checked) {
    ctx.lineWidth = 0.14;
    ctx.setLineDash([1.4, 1.1]);
    ctx.strokeStyle = margins && MarginUI.enabled ? '#aab7b3' : '#73b29b';
    const area = Paper.horizontal(cfg);
    ctx.strokeRect(area.x1, cfg.top, area.width, cfg.reach);
    ctx.setLineDash([]);
    ctx.strokeStyle = '#d0e1dd';
    ctx.lineWidth = 0.11;
    if (!state.paged)
      for (let l of p.rows) {
        ctx.beginPath();
        ctx.moveTo(area.x1, l.y + cfg.size * 0.5);
        ctx.lineTo(area.x2, l.y + cfg.size * 0.5);
        ctx.stroke();
      }
  }
  if (state.paged && $('gapGuide').checked && !$('gapLine').hidden) drawGap(ctx, p, cfg);
  drawInk(ctx, p, cfg);
  drawPageMarks(ctx, p, cfg);
  $('hoverBox').hidden = true;
  $('blank').hidden = !!state.paged || !docView.empty;
  paintRowSelection();
  GlyphUI.sync();
  let l = state.paged ? docView.count : p.items.length,
    stamp = p.penRuns
      ? '笔迹 ' +
        fmt(margins ? InkFrame.span(margins, 'left') : p.b.w) +
        ' × ' +
        fmt(margins ? margins.h : p.b.h) +
        ' mm'
      : '空白页';
  $('foot').textContent = state.paged
    ? '原第 ' + p.number + ' 页  ·  ' + l + ' 字  ·  ' + pageScaleLabel(p) + '  ·  ' + stamp
    : l + ' 字  ·  ' + p.rows.length + ' 行  ·  ' + stamp;
}
function hitTest(e) {
  const r = $('paperInk').getBoundingClientRect(),
    x = ((e.clientX - r.left) * 210) / r.width,
    y = ((e.clientY - r.top) * 297) / r.height;
  let best = Infinity,
    found = null;
  for (let g of docView.pages[pgIndex].items) {
    if (g.rule) continue;
    let b = g.b,
      dx = Math.max(b.x1 - x, 0, x - b.x2),
      dy = Math.max(b.y1 - y, 0, y - b.y2);
    let diff = Math.hypot(dx, dy);
    if (diff < 0.95 && diff < best) {
      best = diff;
      found = g;
    }
  }
  return found;
}
function changeZoom(next, ev = null) {
  const r = $('scroll'),
    old = $('paper').getBoundingClientRect(),
    view = r.getBoundingClientRect();
  const cx = ev?.clientX ?? view.left + r.clientWidth / 2,
    cy = ev?.clientY ?? view.top + r.clientHeight / 2;
  const u = (cx - old.left) / Math.max(1, old.width),
    v = (cy - old.top) / Math.max(1, old.height);
  const atStart = r.scrollTop < 1;
  zoom = next;
  paint();
  const now = $('paper').getBoundingClientRect();
  r.scrollLeft += now.left + u * now.width - cx;
  if (next === 'fit' || (atStart && !ev)) r.scrollTop = 0;
  else r.scrollTop += now.top + v * now.height - cy;
}
function randomize(old = false) {
  if (!old && !state.paged && docView.count && docView.pages.every((p) => p.items.every((g) => g.fromLine))) {
    showPanel('edit');
    $('keepTitles').scrollIntoView({ block: 'nearest' });
    toast('已保留整行笔迹。取消勾选「保留标题原笔迹和间距」后，可以逐字更换写法。');
    return;
  }
  const cur = state.cfg.seed;
  state.cfg.seed = old && lastSeed ? lastSeed : rnd();
  lastSeed = cur;
  render();
  scheduleSave();
}
function mediaName() {
  if (state.paged) return pageBaseName(state.paged.source.name);
  return (
    state.text
      .trim()
      .slice(0, 18)
      .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
      .trim() || '我的笔迹'
  );
}
function exportDialog() {
  if (state.paged) return exportOriginalPages();
  render();
  if (docView.empty) {
    toast('输入正文后即可导出。');
    return;
  }
  let p = docView.pages[pgIndex],
    cfg = docView.cfg,
    all = docView.pages,
    body = dialog('导出单线 SVG', '只导出笔画中线。参考线、纸张背景和提示文字不会写入 SVG。');
  if (docView.missing.length) {
    body.append(
      elem(
        'div',
        'info warn',
        '全文还有 ' + docView.missing.length + ' 种字符没有可用原样。补录后再导出，可避免遗漏和混入其他字体。'
      )
    );
    let chips = elem('div', 'chips');
    for (let q of docView.missing.slice(0, 60)) chips.append(btn(q.c, () => captureDialog(q.c)));
    body.append(elem('div', 'spacer'), chips);
    foot(
      btn('返回编辑', closeDlg, 'left'),
      btn('制作采字纸', () => sheetDialog(state.paged ? 'page' : 'current')),
      btn('立即补录', () => captureDialog(docView.missing[0].c), 'strong')
    );
    return;
  }
  let stats = elem('div', 'stats');
  for (let [a, b] of [
    ['本页字数', p.items.length + ' 字'],
    ['笔迹宽高', fmt(p.b.w) + ' × ' + fmt(p.b.h) + ' mm'],
    ['落笔路径', fmt(p.down / 1000) + ' 米'],
  ]) {
    let el = elem('div');
    el.append(elem('small', '', a), elem('b', '', b));
    stats.append(el);
  }
  body.append(stats);
  let options = elem('div', 'dloptions'),
    choice = state.short && !cfg.shiftX ? 'trim' : 'window';
  const preview = elem('div', 'exportPreview'),
    frame = elem('div', 'exportFrame'),
    cv = elem('canvas'),
    caption = elem('div', 'exportCaption'),
    captionText = elem('span'),
    fig = elem('div', 'exportGrid');
  cv.id = 'svgThumb';
  cv.setAttribute('aria-label', '本页 SVG 实际导出范围预览');
  frame.append(cv);
  caption.append(captionText);
  preview.append(frame, caption);
  fig.append(preview, options);
  function previewExport() {
    const crop = choice === 'trim',
      x = crop ? p.b.x1 - 1.5 : 0,
      y = crop ? p.b.y1 - 1.5 : choice === 'window' ? cfg.top : 0;
    const w = crop ? p.b.w + 3 : 210,
      h = crop ? p.b.h + 3 : choice === 'window' ? cfg.reach : 297;
    const k = 1240 / Math.max(w, h);
    cv.width = Math.round(w * k);
    cv.height = Math.round(h * k);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.scale(k, k);
    ctx.translate(-x, -y);
    drawInk(ctx, p, cfg);
    if (choice === 'gap') drawGap(ctx, p, cfg, true);
    captionText.textContent =
      '第 ' +
      (pgIndex + 1) +
      ' 页  ·  ' +
      (choice === 'gap' ? gapCaption(p, cfg) : fmt(w) + ' × ' + fmt(h) + ' mm');
    exportHint.textContent = shiftExportHint(cfg, choice, p);
    saveOne.textContent = isSplit(choice) ? '保存分段 ZIP' : all.length > 1 ? '保存本页 SVG' : '保存 SVG';
  }
  $('dialog').classList.add('hasPreview');
  function select(value, title, note, dims) {
    let label = elem('label', 'dloption'),
      input = elem('input');
    input.type = 'radio';
    input.name = 'box';
    input.checked = choice === value;
    input.value = value;
    input.onchange = () => {
      choice = value;
      previewExport();
    };
    let info = elem('div');
    info.append(elem('b', '', title), elem('small', '', note));
    label.append(input, info, elem('em', '', dims));
    options.append(label);
  }
  select('window', '只裁上下留白', '保留纸张宽度和左右边距。', '210 × ' + cfg.reach + ' mm');
  select('paper', '完整 A4', '保留整张纸的留白和落笔坐标。', '210 × 297 mm');
  select(
    'trim',
    '紧贴笔迹',
    '裁去页边距，左右平移不会保留。',
    fmt(p.b.w + 3) + ' × ' + fmt(p.b.h + 3) + ' mm'
  );
  select('gap', '行间分段', '从纸顶 130.4 mm 附近选一处空隙。', '上下段 ZIP');
  if (cfg.reach > 256) select('split', '固定画布分段', '沿用两张等高画布的中心对位方式。', '210 × 236 mm');
  const saveOne = btn('', () => save(false), 'strong');
  const exportHint = elem('div', 'info exportNote');
  body.append(fig, exportHint);
  ExportPrefs.target(body);
  previewExport();
  async function save(allPages) {
    try {
      if (isSplit(choice)) {
        const zip = new DeskArchive(),
          list = allPages ? all : [p];
        for (const [i, q] of list.entries()) {
          const n = (allPages ? i : pgIndex) + 1;
          if (choice === 'gap') SheetBands.addGap(zip, n, q, cfg);
          else SheetBands.add(zip, mediaName() + '-第' + String(n).padStart(2, '0') + '页', q, cfg);
        }
        download(
          await zip.generateAsync(),
          mediaName() + (choice === 'gap' ? '-行间分段.zip' : '-分段.zip'),
          'application/zip'
        );
        closeDlg();
        ExportPrefs.notice('已生成分段文件，使用前请先看对位说明。');
        return;
      }
      let name = mediaName() + '-' + { window: '书写区', paper: 'A4', trim: '笔迹' }[choice];
      let index = (i) => String(i + 1).padStart(Math.max(2, all.length.toString().length), '0');
      if (allPages) {
        let zip = new DeskArchive();
        for (let [i, q] of all.entries()) zip.file(name + '-' + index(i) + '.svg', Paper.svg(q, cfg, choice));
        let blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
        download(blob, name + '.zip');
      } else
        download(
          Paper.svg(p, cfg, choice),
          name + (all.length > 1 ? '-' + index(pgIndex) : '') + '.svg',
          'image/svg+xml;charset=utf-8'
        );
      closeDlg();
      ExportPrefs.notice('已生成单线 SVG');
    } catch (e) {
      toast(e.message);
    }
  }
  foot(
    btn('取消', closeDlg, 'left'),
    all.length > 1 ? btn('全部 ' + all.length + ' 页 ZIP', () => save(true)) : null,
    saveOne
  );
}
function helpDialog() {
  let b = dialog('使用说明', '文字和照片仅在本机处理。');
  b.className = 'help';
  b.innerHTML =
    '<div class="help"><h3>导入文档，按原页书写</h3><p>点「按页排版」选择 PDF 或 DOCX，也可以点「导入文档」或拖入 PDF。Windows 桌面版还可以用本机的 Microsoft Word 打开 DOCX 副本。若要与 WPS 当前显示一致，先在 WPS 导出 PDF 再导入。请使用有文字层的文档。在选页窗口点击纸张可放大查看。</p><p>点选页码、勾选多页或输入页码范围（如 3-5,8）。「舒展排版」保留每页和每行的内容，按可用空间调整字形大小、字距和行距。数字和英文沿用你的笔迹，表格内只写文字。需要沿用原文档坐标，可选「适配书写区」或「原稿尺寸 100%」。切到「自由排版」可编辑正文，点「恢复」可回到原页。</p><p>橙色标记表示没有原样的字。可单独制作本页采字纸。插图位置会留空。明确勾选留空试写后，未收录的字会留空，SVG 不会混入印刷体或提示框。</p><h3>只调纸上的几个字</h3><p>点预览工具条的「选字」，再点字或拖框。Ctrl 可以增减单字，Shift 可以连续选择，也可以开启「多选」逐个点。点空白或「取消选择」只取消高亮。「完成」或 Esc 退出，调整自动随文稿保存。</p><p>100% 为该处原有大小，负数向上或向左，正数向下或向右。方向键微移 0.1 mm，按住 Shift 微移 0.5 mm。「局部随机变化」让选中的字各自浮动，「换一组」只改变本次选中的字。遇到连笔、邻字或边界时会显示实际生效值。复原选中可取消局部设置，Ctrl+Z 撤回，Ctrl+Y 重做。换页会清空当前选择。</p><h3>选中和删除整行</h3><p>按页排版时，点大标题或越界行，再点「删除本行」或按 Delete。点「选行」后可点任意一行，右键也能直接选行。按住 Ctrl 点选多行。点纸上空白处或按 Esc 可取消。表格中只选当前单元格内的那行文字。</p><p>删除只影响手写稿，其他字留在原位。按 Ctrl+Z 或点「撤销删除」恢复。在「已删除」中也可以单独找回某一行。保存备份会保留删行记录。</p><h3>装订留白和左右平移</h3><p>「纸张 → 左右平移」用毫米设置整页位置，正数往右，负数往左。比如基础留白 16 mm 时右移 8 mm，书写区左侧留 24 mm，右侧留 8 mm。所有页一起移动，字号和换行保持不变。基础留白决定书写区宽度，调整它可能引起重新排版。</p><p>先在废纸上做「边界试写」。按 100% 导入并按画布中心定位，关掉按笔迹居中和自动缩放。先量中间线是否长 50 mm，再核对左右距离和四角。每次移动纸张或更换笔夹后需重新核对。导出「完整 A4」或「只裁上下留白」保留水平位置，「紧贴笔迹」会裁去装订留白。</p><h3>先试写一行</h3><p>点「单行试笔」，输入已收录的字符，选择「保存试写 SVG」。在现有写字软件中按 100% 导入，核对笔迹宽高和落笔位置，确认后再写整页。</p><h3>建立自己的字库</h3><p>在「采字」里手写、框选照片或制作采字纸。同一个字可以保存不同写法。已有排版台备份时，点「只导入笔迹」可以保留当前文稿。「打开文稿备份」则会恢复整个备份，包括当时的字库。</p><h3>调整随机变化范围</h3><p>点预览上方的「变化范围」，或在左侧「排版 → 书写风格」中调整。拖动一条线上的两个滑块，也可直接输入两端的数值。负数表示上浮或收紧，正数表示下沉或放宽。字距按原有笔迹之间的距离增减，单字大小按原字等比缩放。想只改一项，可把另外两项收回到 0 mm 或 100%。</p><p>「换一组」会保留选中的笔迹，只调整位置和大小。「上一组」可切回刚才的排列。关闭开关可对比原排版。随机结果随文稿保存，重开和导出时不会重抽。按页排版保留每行内容、空格和待补位置。靠近行边、表格或相邻文字时会自动减小变化。</p><p>「工整」「自然」「随手」各有一组范围。下方的「原排版微调」保留原有的行内起伏与角度控制。「换一种写法」还会重新选择手写样本。</p><h3>核对和补字</h3><p>点正文中的字，或选行后点「查看单字」，可查看本次用到的写法。框选照片时可以勾选「在原照上核对轨迹」检查红色中线。用左右箭头对照不同写法。选「仅替换此处」可以固定正文中这个位置的字，不会重排其他字。若想取消，点这个字再选「恢复自动选择」。点「停用这份」再点「应用」，整篇都会避开这份写法。新补录的字只保存单线。遇到相邻笔画混入，选「修剪笔画」逐段点掉多余的线。保存时会停用旧样本，原样仍可恢复。没有原样的字在预览中用浅橙色提示，补全后即可完整导出。支持手写板、普通照片框选和采字纸整页导入。用 A4 纸按 100% 打印，写完打开「采字 → 导入采字纸照片」，根据右上角编号选页。只写一部分也能导入。</p><h3>行间分段</h3><p>勾选「预览分界线」查看本页实际分界。导出 SVG 时选「行间分段」，程序在距纸顶 130.4 mm 附近检查整行笔迹和笔宽，必要时把分界移入空白。每页独立计算，绿色虚线不写入 SVG。</p><p>解压后按 100% 原尺寸保留画布。上段的画布左上角对齐纸张左上角，下段的画布左上角对齐原纸左边缘标出的分界。下段坐标已经扣除分界距离。每页的 ALIGNMENT.txt 和 SVG 文件头记录实际数值。空段自动跳过。沿用等高画布对位时选「固定画布分段」。</p><h3>选择导出尺寸</h3><p>完整 A4 为 210 × 297 mm。四边各留 1 cm 时，排版范围为 190 × 277 mm。只裁上下后，画布保留 210 mm 纸宽，高 277 mm。A1 的标称打印高度方向行程为 256 mm，笔夹可达范围需要试写。笔迹超出居中行程时可选分段导出。导入后保持实际大小，按纸张中心定位。支架偏移和可用行程要以你们的实际设置为准。</p><h3>查找导出文件</h3><p>桌面版默认存到桌面的「笔迹排版台导出（独立版）」文件夹。在左侧「设置」可以更改位置，也能定位最近导出的文件。自动保存时，同名文件会加编号。文稿备份单独选择位置。</p><h3>拓竹 A1</h3><p>顶部的「A1 写字」可在没有文稿时配对自己的设备。换笔或换笔架后，重新核对两项实测 Z 高度。可导出书写文件，或检查连接后把文件上传到存储卡。上传不会自动运行。</p><h3>保存自己的字库</h3><p>用「保存备份」导出 JSON 文件。按页文稿同时保存文字和页面位置，原文件不写入备份。重开导入的文稿后，「原文档」会按已保存的位置显示示意图。浏览器版和桌面版各自保存当前文稿，切换时在「文稿 → 打开文稿备份」中恢复。备份含有个人笔迹，请妥善保管。</p><div class="info">照片只能提供墨迹形状。工具按中线重建轨迹，笔顺、提笔次数和笔压不等同于原始书写过程。导出的 SVG 交给你们已有的写字软件处理。</div></div>';
  b.className = '';
  const keys = elem('div', 'hotkeys');
  for (let [a, c] of [
    ['打开文档或备份', 'Ctrl + O'],
    ['保存备份', 'Ctrl + S'],
    ['导出 SVG', 'Ctrl + E'],
    ['整页预览', 'Ctrl + 0'],
    ['缩放纸面', 'Ctrl + 滚轮'],
    ['退出专注预览', 'Esc'],
  ]) {
    let t = elem('div');
    t.append(elem('span', '', a), elem('kbd', '', c));
    keys.append(t);
  }
  b.prepend(keys);
  foot(btn('知道了', closeDlg, 'strong'));
}
function initDesk() {
  restoreSession();
  rebuild();
  $('text').value = state.text;
  pgIndex = state.paged ? state.paged.selected.indexOf(state.paged.current) : 0;
  createRange('pageInk', 'pagedScale');
  createRange('inkGap', 'pagedScale');
  initPages();
  VariationUI.init();
  GlyphUI.init();
  for (let k of ['size', 'gap', 'pitch']) createRange(k, 'styleRanges');
  for (let k of ['jitter', 'bob', 'wave', 'form']) createRange(k, 'variationRanges');
  for (let k of ['margin', 'reach']) createRange(k, 'pageRanges');
  createRange('shiftX', 'shiftRange');
  createRange('pen', 'penRange');
  initShiftPanel();
  MarginUI.init();
  for (let b of qa('#nav button[data-panel]')) b.onclick = () => showPanel(b.dataset.panel);
  for (let b of qa('#stylePick button'))
    b.onclick = () => {
      Object.assign(state.cfg, presets[b.dataset.style]);
      VariationUI.preset(b.dataset.style);
      syncControls();
      queuePaint(0);
    };
  for (let b of qa('#colors button')) {
    b.style.backgroundColor = b.dataset.color;
    b.onclick = () => {
      state.cfg.ink = b.dataset.color;
      render();
      scheduleSave();
    };
  }
  let textSpan = null;
  $('text').onbeforeinput = (e) => {
    const t = e.target;
    textSpan = state.paged
      ? null
      : { text: t.value, start: t.selectionStart, end: t.selectionEnd, kind: e.inputType || '' };
  };
  $('text').oninput = (e) => {
    if (state.paged) return;
    movePins(e.target.value, textSpan);
    textSpan = null;
    state.text = e.target.value;
    state.short = false;
    pgIndex = 0;
    queuePaint(130);
  };
  $('text').onpaste = historyText;
  on('resetStyle', () => {
    VariationUI.preset('normal');
    state.cfg.pageInk = 100;
    state.cfg.inkGap = 0.24;
    state.cfg.keepSourceGap = false;
    for (let k of ['size', 'gap', 'jitter', 'wave', 'bob', 'pitch', 'form', 'swap', 'keepTitles', 'phrases'])
      state.cfg[k] = Paper.defaults[k];
    render();
    scheduleSave();
  });
  for (let k of ['head', 'swap', 'keepTitles', 'phrases'])
    $(k).onchange = () => {
      state.cfg[k] = $(k).checked;
      render();
      scheduleSave();
    };
  $('indent').onchange = () => {
    state.cfg.indent = +$('indent').value;
    render();
    scheduleSave();
  };
  $('guides').onchange = () => {
    paint();
    saveViewPrefs();
  };
  $('seed').onchange = () => {
    lastSeed = state.cfg.seed;
    state.cfg.seed = Math.floor(number($('seed').value, 1827, 1, 2147483647));
    render();
    scheduleSave();
  };
  on('titleProof', testLine);
  on('mini', testLine);
  on('intro', () => sheetDialog());
  on('emptyBtn', () => {
    showPanel('edit');
    if (state.paged || state.text) changeText('');
    $('text').focus();
  });
  on('undoText', restoreContent);
  on('exportBtn', exportDialog);
  on('docBtn', () => documentPicker());
  on('refill', () => {
    render();
    if (docView.missing.length > 4) sheetDialog(state.paged ? 'page' : 'current');
    else captureDialog(docView.missing[0]?.c || '');
  });
  on('manage', () => libraryDialog());
  on('libBtn', () => libraryDialog());
  on('helpBtn', helpDialog);
  on('closeDialog', closeDlg);
  on('sheets', () => sheetDialog());
  on('sheetImport', () => gridDialog());
  $('dialog').addEventListener('close', () => {
    if ($('dialog').open) return;
    loadImageTask++;
    if (dlgExit) {
      dlgExit();
      dlgExit = null;
    }
    $('toast').hidden = true;
    document.body.append($('toast'));
    $('dlgBody').replaceChildren();
  });
  on('unpinAll', () => {
    state.pins = {};
    render();
    persist();
  });
  on('rewrite', () => randomize(false));
  on('backSeed', () => randomize(true));
  on('prev', () => jumpToPage(pgIndex - 1));
  on('next', () => jumpToPage(pgIndex + 1));
  on('zoomFit', () => changeZoom(zoom === 'fit' ? 'auto' : 'fit'));
  for (let [id, d] of [
    ['zoomIn', 1],
    ['zoomOut', -1],
  ])
    on(id, () =>
      changeZoom(
        PenModel.clip(($('paper').offsetWidth / ((210 * 96) / 25.4)) * (d > 0 ? 1.19 : 1 / 1.19), 0.22, 3.25)
      )
    );
  $('paperInk').onpointermove = (e) => {
    if (e.pointerType === 'touch') return;
    let g = hitTest(e),
      el = $('hoverBox');
    if (GlyphUI.dragging) {
      el.hidden = true;
      return;
    }
    if (!GlyphUI.active && rowHover(e, g)) return;
    $('paperInk').style.cursor = GlyphUI.active ? 'crosshair' : g ? 'pointer' : 'default';
    el.hidden = !g;
    if (!g) {
      $('paperInk').title = '';
      return;
    }
    let b = g.b;
    el.style.left = (100 * (b.x1 - 0.35)) / 210 + '%';
    el.style.top = (100 * (b.y1 - 0.35)) / 297 + '%';
    el.style.width = (100 * (b.w + 0.7)) / 210 + '%';
    el.style.height = (100 * (b.h + 0.7)) / 297 + '%';
    $('paperInk').title =
      g.ch + ' · ' + (g.miss ? '补录此字' : GlyphUI.active ? '选中并微调' : '查看原样或微调');
  };
  $('paperInk').onpointerleave = () => {
    $('hoverBox').hidden = $('rowHover').hidden = true;
  };
  $('paperInk').onclick = (e) => {
    const g = hitTest(e);
    if (GlyphUI.pick(e, g) || handleRowClick(e, g) || !g) return;
    if (g.miss) captureDialog(g.ch);
    else detailDialog(g.ch, g.gid, null, g);
  };
  on('saveProject', () =>
    download(JSON.stringify(state), '笔迹文稿-' + mediaName() + '.json', 'application/json')
  );
  on('loadProject', () => $('readProject').click());
  on('importTxt', () => $('readTxt').click());
  for (let [id, mode] of [
    ['readProject', 'json'],
    ['readTxt', 'txt'],
    ['readAny', ''],
  ])
    $(id).onchange = (e) => {
      let file = e.target.files[0];
      e.target.value = '';
      if (file) return openDocumentFile(file, mode);
    };

  let timer;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(paint, 120);
  });
  window.addEventListener('pagehide', () => {
    if (uiReady) persist();
  });
  render();
  uiReady = true;
}

// Preview-only selection. Each command is one reversible change to the
// chosen occurrences, not an edit to a glyph sample or the global preset.
const GlyphUI = (() => {
  'use strict';
  const R = GlyphRecords,
    fields = new Map(),
    undo = [],
    redo = [];
  const page = () => docView?.pages?.[pgIndex];
  const offset = () => (state.paged ? docView.offsets[pgIndex] : 0);
  const visible = (g) => !g.rule && !g.miss && g.paths?.length;
  const chosen = () => page()?.items.filter((g) => ids.has(g.src) && visible(g)) || [];
  const edits = () => R.get() || {};
  let mode = false,
    ids = new Set(),
    anchor = null,
    scope = null,
    number = null,
    priorScroll = 0,
    drag = null,
    blockClick = false,
    slide = null;
  const specs = [
    ['size', 'Size', '字形大小', '%'],
    ['dy', 'Dy', '上下位置', 'mm'],
    ['dx', 'Dx', '左右位置', 'mm'],
    ['lift', 'Lift', '上下浮动', 'mm'],
    ['swing', 'Swing', '大小变化', '%'],
  ];
  const signed = (v, d = 2) => (v > 0 ? '+' : '') + v.toFixed(d);
  const local = (g) => g.src - offset();
  const value = (g, k, map = edits()) => map[local(g)]?.[k] ?? R.defaults[k];
  const getBox = (el, b, pad = 0.34) => {
    el.style.left = ((b.x1 - pad) / 210) * 100 + '%';
    el.style.width = ((b.x2 - b.x1 + pad * 2) / 210) * 100 + '%';
    el.style.top = ((b.y1 - pad) / 297) * 100 + '%';
    el.style.height = ((b.y2 - b.y1 + pad * 2) / 297) * 100 + '%';
  };
  function clearHistory() {
    undo.length = redo.length = 0;
    slide = null;
  }
  function context() {
    const owner = state.paged || state,
      n = state.paged ? state.paged.current : pgIndex;
    if (scope === owner && number === n) return;
    scope = owner;
    number = n;
    clearHistory();
    ids.clear();
    anchor = null;
    cancelDrag();
  }
  function initField([key, id, label, unit]) {
    const spread = key === 'lift' || key === 'swing',
      digits = unit === '%' ? 0 : 2;
    const [lo, hi, step] = R.limits[key],
      wrap = elem('div', 'glyphControl'),
      lab = elem('label', '', label);
    const bar = elem('input'),
      edit = elem('input'),
      box = elem('div', 'numberBox'),
      suffix = elem('em', '', unit);
    edit.id = 'tune' + id;
    bar.id = edit.id + 'Range';
    bar.type = 'range';
    edit.type = 'number';
    edit.inputMode = 'decimal';
    lab.htmlFor = edit.id;
    for (const el of [edit, bar]) {
      el.min = lo;
      el.max = hi;
      el.step = step;
      el.setAttribute('aria-label', '选中字' + label + (el === bar ? '滑块' : '数值') + '（' + unit + '）');
      el.title =
        (key === 'dy'
          ? '负数上移，正数下移'
          : key === 'dx'
            ? '负数左移，正数右移'
            : spread
              ? '每个字随机增减的最大幅度'
              : '100% 保持当前大小') +
        ' · ' +
        lo +
        ' ～ ' +
        hi +
        ' ' +
        unit;
    }
    if (spread) box.append(elem('em', 'tunePlus', '±'));
    box.append(edit, suffix);
    wrap.append(lab, bar, box);
    $(spread ? 'glyphSpread' : 'glyphFixed').append(wrap);
    const refresh = () => {
      const f = fields.get(key);
      edit.value = f.mixed ? '' : f.val.toFixed(digits);
      edit.placeholder = f.mixed ? '混合' : '';
    };
    const commit = () => {
      if (edit.value !== '' && Number.isFinite(edit.valueAsNumber))
        change(key, R.clamp(edit.valueAsNumber, key));
      refresh();
    };
    edit.addEventListener('change', commit);
    edit.addEventListener('focus', () => edit.select());
    edit.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
        edit.blur();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        refresh();
        edit.blur();
      }
    });
    bar.addEventListener('input', () => {
      if (!slide || slide.k !== key) slide = { k: key, started: false };
      change(key, R.clamp(+bar.value, key), false, slide);
    });
    for (const ev of ['change', 'blur', 'pointercancel'])
      bar.addEventListener(ev, () => {
        slide = null;
      });
    fields.set(key, { bar, edit, wrap, refresh, unit, digits, val: R.defaults[key], mixed: false });
  }
  function showFields(list, map) {
    for (const [key, f] of fields) {
      const x = list.length ? value(list[0], key, map) : R.defaults[key],
        mixed = list.some((g) => value(g, key, map) !== x);
      f.mixed = mixed;
      f.val = x;
      const { edit, bar, unit, digits, wrap } = f;
      if (document.activeElement !== edit || edit.disabled) f.refresh();
      edit.disabled = bar.disabled = !list.length;
      wrap.classList.toggle('mixed', mixed);
      const t = mixed ? R.defaults[key] : x;
      bar.value = String(t);
      bar.style.setProperty('--p', (100 * (t - Number(bar.min))) / (Number(bar.max) - Number(bar.min)) + '%');
      bar.setAttribute('aria-valuetext', mixed ? '所选字的值不同' : t.toFixed(digits) + ' ' + unit);
    }
  }
  function controls() {
    const list = chosen(),
      map = edits(),
      n = list.length,
      p = page(),
      all = p.items.filter((g) => visible(g) && map[local(g)]);
    const fixed = list.filter((g) => g.tune?.limited),
      multi = [...fields.keys()].some(
        (k) => n && list.some((g) => value(g, k, map) !== value(list[0], k, map))
      );
    $('glyphSelectionLabel').textContent = '已选 ' + n + ' 字';
    $('glyphChars').textContent = n
      ? list
          .slice(0, 19)
          .map((g) => g.ch)
          .join('') + (n > 19 ? '…' : '')
      : '在纸面上选择要调整的字';
    $('glyphChars').classList.toggle('empty', !n);
    $('glyphClear').disabled = $('glyphRow').disabled = !n;
    $('glyphReset').disabled = !list.some((g) => map[local(g)]);
    $('glyphEdited').disabled = !all.length;
    $('glyphEdited').textContent = '已调整 ' + all.length + ' 字';
    $('glyphUndo').disabled = !undo.length;
    $('glyphRedo').disabled = !redo.length;
    $('glyphRoll').disabled = !list.some((g) => {
      const r = map[local(g)];
      return r?.lift || r?.swing;
    });
    $('glyphChooseHint').textContent =
      $('glyphAdd').getAttribute('aria-pressed') === 'true'
        ? '连续点选可增减字，拖框可追加一片。'
        : '点选或拖框，Ctrl 加选，Shift 连选。';
    const out = $('glyphActual');
    out.classList.toggle('limited', !!fixed.length);
    if (
      n === 1 &&
      list[0].tune &&
      (fixed.length || map[local(list[0])]?.lift || map[local(list[0])]?.swing)
    ) {
      const t = list[0].tune;
      out.textContent =
        (fixed.length ? '避开相邻笔迹或边界，实际 ' : '实际 ') +
        Number(t.size.toFixed(1)) +
        '% · 上下 ' +
        signed(t.dy) +
        ' · 左右 ' +
        signed(t.dx) +
        ' mm';
    } else if (fixed.length) out.textContent = fixed.length + ' 字的大小或位置已微调，避免碰到邻字或边界。';
    else
      out.textContent = multi
        ? '「混合」表示各字的值不同。只改动你操作的这一项。'
        : '负数向上或向左，正数向下或向右。';
    showFields(list, map);
  }
  function marks() {
    const layer = $('glyphMarks');
    layer.replaceChildren();
    if (!mode) return;
    for (const g of chosen()) {
      const el = elem('div', 'glyphMark');
      el.dataset.src = String(g.src);
      getBox(el, g.b, Math.max(0.26, docView.cfg.pen * 0.65));
      layer.append(el);
    }
  }
  function sync() {
    context();
    const p = page();
    $('glyphMode').disabled = !p?.items?.some(visible) && !mode;
    $('glyphMode').setAttribute('aria-pressed', String(mode));
    $('glyphPanel').hidden = !mode;
    document.body.classList.toggle('glyphEditing', mode);
    $('glyphMarks').hidden = !mode;
    if (!mode) return;
    ids = new Set(chosen().map((g) => g.src));
    if (!ids.size) anchor = null;
    $('paperHint').textContent = '点选或拖框 · Ctrl 加选 · Shift 连选';
    $('paperInk').style.cursor = 'crosshair';
    marks();
    controls();
  }
  function select(list, last) {
    slide = null;
    ids = new Set(list);
    anchor = last ?? [...ids].at(-1) ?? null;
    $('hoverBox').hidden = $('rowHover').hidden = true;
    $('scroll').focus({ preventScroll: true });
    marks();
    controls();
  }
  function open(item) {
    if (paintTimer != null) render();
    if (!page()?.items.some(visible)) return;
    if (!mode) priorScroll = $('edit').scrollTop;
    if (document.body.classList.contains('focused')) setFocus(false);
    showPanel('edit');
    clearRowSelection(true);
    $('rowFeedback').hidden = true;
    mode = true;
    sync();
    $('edit').scrollTop = 0;
    if (item) {
      const cur = page().items.find((g) => g.src === item.src && visible(g));
      if (cur) select([cur.src]);
    } else $('scroll').focus({ preventScroll: true });
  }
  function exit() {
    if (!mode) return;
    mode = false;
    slide = null;
    cancelDrag();
    ids.clear();
    anchor = null;
    blockClick = false;
    $('glyphAdd').setAttribute('aria-pressed', 'false');
    $('glyphMarks').replaceChildren();
    $('hoverBox').hidden = true;
    $('paperInk').style.cursor = 'default';
    $('paperInk').title = '';
    sync();
    $('edit').scrollTop = priorScroll;
    showRowMode();
    if (state.paged && MarginUI.enabled) $('paperHint').textContent = '拖线先调间距，右键选行';
  }
  function repaint(next, changed = null, batch = null) {
    const p = R.update(page(), docView.cfg, next, offset(), changed);
    if (!p) {
      controls();
      toast('原位已被相邻笔迹占用，可以把相邻的字一起选中再调整。');
      return;
    }
    if (changed) remember(batch);
    R.store(next);
    docView.pages[pgIndex] = p;
    syncPagePanel();
    paint();
    scheduleSave();
  }
  function remember(batch) {
    if (batch?.started) return;
    undo.push({ map: edits(), sel: [...ids], anchor });
    if (undo.length > 60) undo.shift();
    redo.length = 0;
    if (batch) batch.started = true;
  }
  function restore(back) {
    const from = back ? undo : redo,
      to = back ? redo : undo;
    if (!from.length) return;
    const old = from.pop();
    to.push({ map: edits(), sel: [...ids], anchor });
    slide = null;
    ids = new Set(old.sel);
    anchor = old.anchor;
    repaint(old.map);
  }
  function change(k, v, relative = false, batch = null) {
    const group = chosen(),
      before = edits();
    if (!group.length) return;
    if (!batch) slide = null;
    const next = { ...before };
    const changed = new Set();
    let ord = 1;
    for (const r of Object.values(before)) ord = Math.max(ord, (r.ord || 0) + 1);
    for (const g of group) {
      const i = local(g),
        old = before[i],
        t = { ...old, ch: g.ch };
      if (k === 'reset') {
        if (old) {
          delete next[i];
          changed.add(i);
        }
        continue;
      }
      if (k === 'roll') {
        if (!(t.swing || t.lift)) continue;
        t.seed = rnd();
      } else {
        const x = R.clamp(relative ? value(g, k, before) + v : v, k);
        if (x === value(g, k, before)) continue;
        if (x === R.defaults[k]) delete t[k];
        else t[k] = x;
        if (t.swing || t.lift) t.seed = t.seed || rnd();
        else delete t.seed;
      }
      changed.add(i);
      t.ord = ord;
      if (Object.keys(R.limits).some((key) => t[key] != null)) next[i] = t;
      else delete next[i];
    }
    if (!changed.size) return;
    repaint(next, changed, batch);
  }
  function multiple(e) {
    return e.ctrlKey || e.metaKey || $('glyphAdd').getAttribute('aria-pressed') === 'true';
  }
  function pick(e, g) {
    if (!mode) return false;
    if (blockClick) {
      blockClick = false;
      return true;
    }
    if (!g) {
      if (!multiple(e)) select([]);
      return true;
    }
    if (!visible(g)) {
      toast('「' + g.ch + '」还没有可调的笔迹，请先补录。');
      return true;
    }
    const multi = multiple(e),
      next = multi ? new Set(ids) : new Set();
    if (e.shiftKey && anchor != null) {
      const lo = Math.min(anchor, g.src),
        hi = Math.max(anchor, g.src);
      for (const h of page().items) if (visible(h) && h.src >= lo && h.src <= hi) next.add(h.src);
      select(next, anchor);
    } else {
      if (multi && next.has(g.src)) next.delete(g.src);
      else next.add(g.src);
      select(next, next.has(g.src) ? g.src : undefined);
    }
    return true;
  }
  function cancelDrag() {
    if (drag) {
      try {
        $('paperInk').releasePointerCapture(drag.pointer);
      } catch {}
    }
    drag = null;
    $('glyphMarquee').hidden = true;
  }
  function pointerDown(e) {
    if (!mode || e.button !== 0 || e.isPrimary === false || $('dialog').open) return;
    blockClick = false;
    drag = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      rect: $('paperInk').getBoundingClientRect(),
      multi: multiple(e),
      active: false,
    };
    try {
      $('paperInk').setPointerCapture(e.pointerId);
    } catch {}
  }
  function pointerMove(e) {
    if (!drag || e.pointerId !== drag.pointer) return;
    if (!drag.active && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
    const r = drag.rect,
      X = (n) => PenModel.clip(((n - r.left) * 210) / r.width, 0, 210),
      Y = (n) => PenModel.clip(((n - r.top) * 297) / r.height, 0, 297);
    const x = X(drag.x),
      y = Y(drag.y),
      u = X(e.clientX),
      v = Y(e.clientY);
    drag.active = true;
    drag.b = { x1: Math.min(x, u), x2: Math.max(x, u), y1: Math.min(y, v), y2: Math.max(y, v) };
    getBox($('glyphMarquee'), drag.b, 0);
    $('glyphMarquee').hidden = false;
    $('hoverBox').hidden = true;
  }
  function pointerUp(e) {
    if (!drag || drag.pointer !== e.pointerId) return;
    pointerMove(e);
    const d = drag;
    cancelDrag();
    if (!d.active) return;
    const b = d.b,
      next = d.multi ? new Set(ids) : new Set();
    for (const g of page().items) {
      if (!visible(g)) continue;
      const z = g.b,
        x = (z.x1 + z.x2) / 2,
        y = (z.y1 + z.y2) / 2;
      const coverX = x >= b.x1 && x <= b.x2,
        coverY = y >= b.y1 && y <= b.y2;
      if (
        (coverX || (b.x2 - b.x1 < 1.2 && z.x1 <= b.x2 && z.x2 >= b.x1)) &&
        (coverY || (b.y2 - b.y1 < 1.2 && z.y1 <= b.y2 && z.y2 >= b.y1))
      )
        next.add(g.src);
    }
    select(next);
    blockClick = true;
    setTimeout(() => (blockClick = false), 100);
  }
  function key(e) {
    if (
      !mode ||
      e.defaultPrevented ||
      e.isComposing ||
      e.altKey ||
      $('dialog').open ||
      !$('zoomMenu').hidden ||
      !$('docMenu').hidden
    )
      return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (drag?.active) cancelDrag();
      else exit();
      return;
    }
    if (
      (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) &&
        !(e.target.type === 'range' && (e.ctrlKey || e.metaKey))) ||
      e.target?.isContentEditable
    )
      return;
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') {
        e.preventDefault();
        restore(k === 'z' && !e.shiftKey);
      } else if (k === 'a') {
        e.preventDefault();
        select(
          page()
            .items.filter(visible)
            .map((g) => g.src)
        );
      }
      return;
    }
    const arrows = {
      ArrowLeft: ['dx', -1],
      ArrowRight: ['dx', 1],
      ArrowUp: ['dy', -1],
      ArrowDown: ['dy', 1],
    };
    if (!ids.size || !Object.hasOwn(arrows, e.key)) return;
    const [k, dir] = arrows[e.key];
    e.preventDefault();
    change(k, dir * (e.shiftKey ? 0.5 : 0.1), true);
  }
  function init() {
    for (const spec of specs) initField(spec);
    on('glyphMode', () => (mode ? exit() : open()));
    on('glyphDone', exit);
    on('glyphClear', () => select([]));
    on('glyphAdd', () => {
      const el = $('glyphAdd');
      el.setAttribute('aria-pressed', String(el.getAttribute('aria-pressed') !== 'true'));
      controls();
    });
    on('glyphEdited', () => {
      const m = edits();
      select(
        page()
          .items.filter((g) => visible(g) && m[local(g)])
          .map((g) => g.src)
      );
    });
    on('glyphRow', () => {
      const rows = new Set(chosen().map((g) => g.row));
      select(
        page()
          .items.filter((g) => visible(g) && rows.has(g.row))
          .map((g) => g.src)
      );
    });
    on('glyphReset', () => change('reset'));
    on('glyphRoll', () => change('roll'));
    on('glyphUndo', () => restore(true));
    on('glyphRedo', () => restore(false));
    const cv = $('paperInk');
    cv.addEventListener('pointerdown', pointerDown);
    cv.addEventListener('pointermove', pointerMove);
    cv.addEventListener('pointerup', pointerUp);
    cv.addEventListener('pointercancel', cancelDrag);
    cv.addEventListener('lostpointercapture', cancelDrag);
    window.addEventListener('blur', cancelDrag);
    document.addEventListener('keydown', key);
    for (const id of ['variationJump', 'focusMode', 'collapse']) $(id).addEventListener('click', exit, true);
  }
  return {
    init,
    open,
    exit,
    sync,
    pick,
    clearHistory,
    get active() {
      return mode;
    },
    get dragging() {
      return !!drag?.active;
    },
  };
})();

// Per-document variation. The underlying handwriting seed and selected
// photographs stay put when the user only rerolls the arrangement.
const VariationUI = (() => {
  'use strict';
  const keys = Object.keys(InkVariation.limits);
  const fields = new Map();
  const groups = [
    ['dy', '上下浮动', '上浮', '下沉'],
    ['gap', '字距变化', '收紧', '放宽'],
    ['size', '单字大小', '最小', '最大'],
    ['line', '行距变化', '', '上下限'],
  ];
  let lastRoll = null;
  function matched(v, style) {
    return !!v?.enabled && keys.every((k) => v[k] === InkVariation.presets[style][k]);
  }
  function preset(style) {
    state.cfg.variation = { ...InkVariation.presets[style], roll: 0 };
    lastRoll = null;
  }
  function current() {
    return state.cfg.variation ?? (state.cfg.variation = InkVariation.read(null));
  }
  function apply(key, value, instant = false) {
    const v = current();
    state.cfg.variation = InkVariation.read({ ...v, [key]: value });
    syncControls();
    if (instant) {
      render();
      scheduleSave();
    } else queuePaint(38);
  }
  function roll(back) {
    const v = current();
    if (back && lastRoll == null) return;
    const was = v.roll || 0;
    let next = back ? lastRoll : rnd();
    if (next === was) next = was === 2147483646 ? 1 : was + 1;
    lastRoll = was;
    apply('roll', next, true);
  }
  function pair(host, id, title, low, high) {
    const size = id === 'size',
      unit = size ? '%' : 'mm',
      digits = size ? 0 : 2;
    const row = elem('div', 'varRow'),
      head = elem('div', 'varTop'),
      label = elem('strong', 'varName', title);
    const values = elem('div', 'varValues'),
      track = elem('div', 'varTrack');
    label.id = 'label_' + id;
    row.setAttribute('role', 'group');
    row.setAttribute('aria-labelledby', label.id);
    const single = id === 'line';
    if (single) {
      track.classList.add('singleTrack');
      values.append(elem('span', 'varPlus', '每行 ±'));
      row.title = '每行可在原位置上下移动的最大距离，自动避开相邻笔迹。';
    }
    for (const [side, text] of single
      ? [['Max', '每行最大偏移']]
      : [
          ['Min', low],
          ['Max', high],
        ]) {
      const key = id + side,
        [min, max] = InkVariation.limits[key],
        name = title + ' · ' + text + '（' + unit + '）';
      const edit = elem('input'),
        bar = elem('input'),
        cell = elem('div', 'varNumber'),
        suffix = elem('em', '', unit);
      edit.id = 'v_' + key;
      edit.type = 'number';
      edit.inputMode = 'decimal';
      bar.id = 'vr_' + key;
      bar.type = 'range';
      for (const el of [edit, bar]) {
        el.min = min;
        el.max = max;
        el.step = size ? 1 : 0.01;
        el.setAttribute('aria-label', name + (el === bar ? '滑块' : '数值'));
        el.title = text + '，范围 ' + min + ' ～ ' + max + ' ' + unit;
      }
      // The rail and the value box share the same precision.
      if (!single && side === 'Max') values.append(elem('span', 'varTo', '至'));
      cell.append(edit, suffix);
      values.append(cell);
      track.append(bar);
      const sync = () => {
        edit.value = current()[key].toFixed(digits);
      };
      const commit = () => {
        if (edit.value !== '' && Number.isFinite(edit.valueAsNumber)) {
          const value = edit.valueAsNumber;
          apply(key, +clipValue(value, min, max).toFixed(digits), true);
        }
        sync();
      };
      edit.addEventListener('change', commit);
      edit.addEventListener('focus', () => edit.select());
      edit.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          sync();
          edit.blur();
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          edit.blur();
        }
      });
      bar.addEventListener('input', () => apply(key, Number(bar.value)));
      bar.addEventListener('change', () => {
        if (paintTimer) render();
      });
      fields.set(key, { edit, bar, min, max, side, sync, digits, unit });
    }
    head.append(label, values);
    row.append(head, track);
    host.append(row);
  }
  function clipValue(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }
  function sync() {
    const v = current(),
      enabled = v.enabled;
    const c = state.cfg,
      original = !!c.keepSourceGap,
      isClose = !original && c.inkGap === 0;
    $('inkGapOptions').hidden = !state.paged;
    $('pagedScale').dataset.sourceGap = original ? 'yes' : 'no';
    const photo =
      !original &&
      c.inkGap === 0.24 &&
      matched(v, 'normal') &&
      ['jitter', 'bob', 'wave', 'form'].every((k) => c[k] === presets.normal[k]);
    for (const [id, value] of [
      ['gapPhoto', photo],
      ['gapClose', isClose],
      ['gapSource', original],
    ]) {
      $(id).setAttribute('aria-pressed', String(value));
    }
    $('inkGapHint').textContent = original
      ? '沿用原排版的基础间距。拖动上方滑块可改用目标字距。'
      : isClose
        ? '已尽量贴近，保留笔尖间隙。空格和分栏不变。'
        : '按相邻汉字的笔画边缘计算。调到 0 时尽量贴近，保留笔尖间隙。';
    $('variationEnabled').checked = enabled;
    $('variationBox').dataset.enabled = enabled ? 'yes' : 'no';
    for (const [k, f] of fields) {
      const { edit, bar, min, max, side, digits, unit } = f;
      if (document.activeElement !== edit) f.sync();
      const value = v[k],
        pct = (100 * (value - min)) / (max - min);
      bar.value = String(value);
      bar.style.setProperty('--p', pct + '%');
      bar.setAttribute('aria-valuetext', value.toFixed(digits) + ' ' + unit);
      edit.disabled = bar.disabled = !enabled;
    }
    const active = InkVariation.active(state.cfg);
    const p = docView?.pages?.[pgIndex],
      available = p?.items?.some((g) => !g.rule && !g.miss && !g.fromLine);
    $('variationAgain').disabled = !active || !available;
    $('variationUndo').disabled = lastRoll == null || !active || !available;
    $('variationHint').textContent = !enabled
      ? '已暂停随机变化，保留上次设置。'
      : !active
        ? '当前范围不产生额外变化。拖开滑块即可调整。'
        : !available && p?.items?.some((g) => g.fromLine)
          ? '本页仅有整行原照。取消「保留标题原笔迹和间距」后可逐字调整。'
          : state.paged && isClose
            ? '目标字距为 0，已限制字距放宽幅度。高低、大小和行距仍可变化。'
            : '单字与整行分别起伏。负值向上或收紧，正值向下或放宽。';
  }
  function init() {
    for (const args of groups) pair($('variationFields'), ...args);
    $('variationEnabled').addEventListener('change', () =>
      apply('enabled', $('variationEnabled').checked, true)
    );
    function gapMode(mode) {
      const c = state.cfg;
      c.keepSourceGap = mode === 'source';
      if (mode === 'photo') {
        c.inkGap = 0.24;
        preset('normal');
        for (const k of ['bob', 'jitter', 'wave', 'form']) c[k] = presets.normal[k];
      } else if (mode === 'close') c.inkGap = 0;
      render();
      scheduleSave();
    }
    on('gapPhoto', () => gapMode('photo'));
    on('gapClose', () => gapMode('close'));
    on('gapSource', () => gapMode('source'));
    on('variationAgain', () => roll(false));
    on('variationUndo', () => roll(true));
    on('variationJump', () => {
      if (document.body.classList.contains('focused')) setFocus(false);
      showPanel('edit');
      const el = $('variationBox');
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      el.focus({ preventScroll: true });
    });
    on('variationDefault', () => {
      preset('normal');
      render();
      scheduleSave();
    });
  }
  return {
    init,
    sync,
    matched,
    preset,
    clearHistory() {
      lastRoll = null;
    },
  };
})();

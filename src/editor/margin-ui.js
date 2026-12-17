// The guides live outside the canvas. Only original pen paths go to SVG.
const MarginUI = (() => {
  'use strict';
  const F = InkFrame,
    labels = { left: '左', right: '右', top: '上', bottom: '下' };
  const input = (id) => $('margin' + id[0].toUpperCase() + id.slice(1));
  const edge = (id) => $('edge-' + id);
  let enabled = true,
    drag = null,
    queued = false;
  const outer = (id) => id === 'left' || id === 'top';
  const valueText = (n) => String(F.mm(n));
  const shown = () => !!(state.paged && enabled && inkMeasure());
  function updatePaperMapBaseText(cfg) {
    const a = Paper.horizontal(cfg);
    $('margs').textContent =
      '左 ' + fmt(a.left) + ' mm  ·  右 ' + fmt(a.right) + ' mm\n上下各 ' + fmt(cfg.top) + ' mm';
  }
  function actualMap(b, page, cfg) {
    const w = F.span(b, 'left'),
      h = F.span(b, 'top');
    updatePaperMap({ ...cfg, top: b.top, reach: h }, { left: b.left, right: b.right, width: w, shift: 0 });
    updatePaperMapBaseText(cfg);
    $('inkMargs').textContent =
      '左 ' +
      fmt(b.left) +
      '  ·  右 ' +
      fmt(b.right) +
      ' mm\n上 ' +
      fmt(b.top) +
      '  ·  下 ' +
      fmt(b.bottom) +
      ' mm';
    $('map').setAttribute('aria-label', '本页实际笔迹范围，' + $('inkMargs').textContent);
  }
  function sync(page, cfg, b) {
    const mode = !!state.paged,
      tool = $('marginTool'),
      guides = $('marginGuides');
    tool.hidden = !mode;
    tool.disabled = !b;
    tool.setAttribute('aria-pressed', String(enabled));
    tool.title = enabled ? '隐藏边距线，保留当前排版' : '显示边距线，拖动可调整本页文字到纸边的距离';
    guides.hidden = !mode || !enabled || !b;
    $('marginHeading').hidden = $('marginVertical').hidden = $('marginHelp').hidden = !mode;
    $('marginReset').disabled = !currentInkMargins();
    $('baseMeasure').textContent = fmt(210 - 2 * cfg.margin) + ' × ' + fmt(cfg.reach) + ' mm';
    $('baseNote').textContent = currentInkMargins()
      ? '本页已单独调整。点「恢复」即可重新按基础范围排版。'
      : '基础留白决定书写区宽度，高度从纸张中心向上下展开。';
    if (mode && !rowUI.mode)
      $('paperHint').textContent = enabled && b ? '拖线先调间距，右键选行' : '点击标题或右键选行';
    $('marginTen').disabled = !b;
    $('areaTitle').textContent = mode && b ? '本页笔迹范围' : '纸面排版范围';
    $('margs').hidden = !!b;
    $('inkMargs').hidden = !b;
    if (!mode) return;
    const target = drag?.target || b;
    for (const id of F.sides) {
      const field = input(id),
        el = edge(id);
      field.disabled = !b;
      if (!b) {
        field.value = '';
        continue;
      }
      const v = b[id],
        text = valueText(v);
      const { min, max } = F.limits(target, id, drag?.origin || page.inkOrigin || b);
      field.min = String(min);
      field.max = String(max);
      field.step = 'any';
      if (document.activeElement !== field || drag) field.value = text;
      el.style[id] = (v / F.size(id)) * 100 + '%';
      el.setAttribute('aria-valuenow', text);
      el.setAttribute('aria-valuemin', String(Math.min(min, v)));
      el.setAttribute('aria-valuemax', String(Math.max(v, max)));
      el.setAttribute('aria-valuetext', labels[id] + '边距 ' + text + ' 毫米');
      el.title = labels[id] + '边距 ' + text + ' mm · 拖动或用方向键微调';
    }
    if (b) {
      actualMap(b, page, cfg);
      const ref = drag?.origin || page.inkOrigin || b;
      const w = F.limits(b, 'left', ref).floor,
        h = F.limits(b, 'top', ref).floor;
      $('marginHelp').textContent =
        '从纸边量到最外一笔。拖动先调字距或行距，放不下时再等比缩字。最小范围 ' +
        fmt(w) +
        ' × ' +
        fmt(h) +
        ' mm。';
    } else $('marginHelp').textContent = '有可写笔迹时，即可拖动四条边距线。';
  }
  function coord(id, event, rect) {
    const scale = F.size(id),
      u = F.horizontal(id)
        ? (event.clientX - rect.left) / rect.width
        : (event.clientY - rect.top) / rect.height;
    return (outer(id) ? u : 1 - u) * scale;
  }
  function drawBubble(d, setting) {
    const b = $('marginBubble'),
      x = F.horizontal(d.id),
      id = d.id;
    const at = d.last,
      rect = d.rect;
    const pos = (outer(id) ? setting.value : F.size(id) - setting.value) / F.size(id);
    const u = x ? pos : (at.clientX - rect.left) / rect.width,
      v = x ? (at.clientY - rect.top) / rect.height : pos;
    b.textContent =
      labels[id] +
      '边距  ' +
      valueText(setting.value) +
      ' mm' +
      (setting.atLimit ? (setting.value <= 5 ? ' · 纸边下限' : ' · 已到最小' + (x ? '宽度' : '高度')) : '');
    b.hidden = false;
    b.style.left = Math.min(0.97, Math.max(0.03, u)) * 100 + '%';
    b.style.top = Math.min(0.96, Math.max(0.04, v)) * 100 + '%';
    b.style.transform =
      'translate(' +
      (u > 0.5 ? 'calc(-100% - 12px)' : '12px') +
      ', ' +
      (v > 0.5 ? 'calc(-100% - 10px)' : '10px') +
      ')';
  }
  function start(e, id) {
    if (drag || e.button !== 0 || e.isPrimary === false || !shown() || $('dialog').open) return;
    const change = newMarginEdit();
    if (!change) return;
    const rect = $('paperInk').getBoundingClientRect(),
      el = edge(id),
      down = coord(id, e, rect);
    if (!(rect.width > 0 && rect.height > 0)) return;
    const delta = down - change.target[id],
      px = (F.horizontal(id) ? rect.width : rect.height) / F.size(id);
    drag = {
      ...change,
      id,
      el,
      rect,
      pointer: e.pointerId,
      last: e,
      down,
      delta: Math.abs(delta) * px < 1 ? 0 : delta,
      px,
      moved: false,
    };
    e.preventDefault();
    e.stopPropagation();
    el.focus({ preventScroll: true });
    try {
      el.setPointerCapture(e.pointerId);
    } catch {}
    $('hoverBox').hidden = $('rowHover').hidden = true;
    $('marginGuides').classList.add('isDragging');
    el.classList.add('grabbed');
    drawBubble(drag, { value: change.target[id] });
  }
  function preview(d) {
    if (!d || drag !== d || docView !== d.view || pgIndex !== d.index) return;
    const at = coord(d.id, d.last, d.rect);
    if (!d.moved && Math.abs(at - d.down) * d.px < 0.8) return;
    d.moved = true;
    const value = Math.abs(at - d.down) * d.px < 0.6 ? d.target[d.id] : Math.round((at - d.delta) * 2) / 2;
    const setting = evaluateMargin(d, d.id, value);
    drawBubble(d, setting);
    if (setting.value === d.value) return;
    d.value = setting.value;
    try {
      const reset = setting.value === d.target[d.id];
      const page = reset ? d.page : marginResult(d, setting.target);
      d.next = reset ? null : { page, target: setting.target };
      docView.pages[pgIndex] = page;
      syncGapGuide(page, d.cfg);
      paint();
    } catch (err) {
      d.next = null;
      docView.pages[pgIndex] = d.page;
      syncGapGuide(d.page, d.cfg);
      paint();
      $('marginBubble').textContent = err.message;
    }
  }
  function move(e) {
    if (!drag || drag.pointer !== e.pointerId) return;
    const d = drag;
    d.last = e;
    e.preventDefault();
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      preview(d);
    });
  }
  function end(e, cancel = false) {
    if (!drag || (e && e.pointerId !== drag.pointer)) return;
    const d = drag,
      valid = state.paged === d.slot && docView === d.view && pgIndex === d.index;
    if (valid && !cancel && e) {
      d.last = e;
      preview(d);
    }
    drag = null;
    d.el.classList.remove('grabbed');
    $('marginGuides').classList.remove('isDragging');
    $('marginBubble').hidden = true;
    try {
      d.el.releasePointerCapture(d.pointer);
    } catch {}
    if (!valid) return;
    if (cancel || !d.next) {
      docView.pages[pgIndex] = d.page;
      syncGapGuide(d.page, d.cfg);
      paint();
      // The outer edge of each slider overlaps the paper. A click just inside
      // the ink can still pick a letter without treating a handle tap as a click.
      if (!cancel && !d.moved && e && d.delta * d.px > 1.5 && hitTest(e)) $('paperInk').onclick(e);
      return;
    }
    setMarginRecord(d, d.next.target, d.next.page);
  }
  function change(id, wanted) {
    const d = newMarginEdit();
    if (!d) return;
    if (!Number.isFinite(wanted)) {
      input(id).value = valueText(d.target[id]);
      return;
    }
    const { target, value, atLimit } = evaluateMargin(d, id, wanted);
    try {
      if (value !== d.target[id]) setMarginRecord(d, target, marginResult(d, target));
      if (atLimit) toast(labels[id] + '边距已限制为 ' + valueText(value) + ' mm。');
    } catch (err) {
      toast(err.message);
    }
    input(id).value = valueText(inkMeasure()[id]);
  }
  function key(e, id) {
    const keys = F.horizontal(id) ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (!keys.includes(e.key) || !inkMeasure() || drag) return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 0.1 : 0.5;
    change(id, F.mm(inkMeasure()[id] + (keys.indexOf(e.key) ? 1 : -1) * (outer(id) ? 1 : -1) * step));
  }
  function init() {
    for (const id of F.sides) {
      const el = edge(id),
        field = input(id);
      el.addEventListener('pointerdown', (e) => start(e, id));
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', (e) => end(e));
      el.addEventListener('pointercancel', (e) => end(e, true));
      el.addEventListener('lostpointercapture', (e) => end(e, true));
      el.addEventListener('keydown', (e) => key(e, id));
      el.addEventListener('click', (e) => e.stopPropagation());
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (!drag) $('paperInk').oncontextmenu?.(e);
      });
      field.addEventListener('change', () => {
        if (state.paged) change(id, field.valueAsNumber);
      });
      field.addEventListener('focus', () => field.select());
      field.addEventListener('keydown', (e) => {
        if (!state.paged) return;
        if (e.key === 'Escape') {
          const b = inkMeasure();
          if (b) field.value = valueText(b[id]);
          field.blur();
          e.preventDefault();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          field.blur();
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          change(id, F.mm(inkMeasure()[id] + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.1 : 0.5)));
        }
      });
    }
    on('marginTool', () => {
      end(null, true);
      enabled = !enabled;
      paint();
      saveViewPrefs();
    });
    on('marginReset', () => {
      if (!currentInkMargins()) return;
      clearInkMargins();
      render();
      scheduleSave();
    });
    on('marginTen', () => {
      const d = newMarginEdit();
      if (!d) return;
      const t = { ...d.target, left: 10, right: 10, top: 10, bottom: 10 };
      try {
        setMarginRecord(d, t, marginResult(d, t));
      } catch (err) {
        toast(err.message);
      }
    });
    window.addEventListener('blur', () => end(null, true));
    document.addEventListener(
      'keydown',
      (e) => {
        if (!drag) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation?.();
          end(null, true);
        } else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) {
          e.preventDefault();
          e.stopImmediatePropagation?.();
        }
      },
      true
    );
  }
  return {
    sync,
    init,
    change,
    shown,
    get enabled() {
      return enabled;
    },
    set enabled(v) {
      enabled = !!v;
    },
    get dragging() {
      return !!drag;
    },
  };
})();

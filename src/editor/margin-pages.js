// Page overrides use physical source page numbers, even when pages are reselected.
function readInkMargins(raw, src) {
  const fail = () => {
    throw Error('备份中的本页笔迹边距无效。请检查文稿备份。');
  };
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') fail();
  const pages = sourcePages(src),
    result = {};
  for (const [key, t] of Object.entries(raw)) {
    const n = +key;
    if (
      !Number.isInteger(n) ||
      n < 1 ||
      n > pages.length ||
      String(n) !== key ||
      !t ||
      !InkFrame.sides.every((id) => Number.isFinite(t[id]) && t[id] >= 0 && t[id] < InkFrame.size(id)) ||
      InkFrame.span(t, 'left') < 0.1 ||
      InkFrame.span(t, 'top') < 0.1
    )
      fail();
    const value = InkFrame.outer(t);
    if (t.omitted != null) value.omitted = checkedOmissions({ [key]: t.omitted }, src)[key];
    if (t.shift != null) {
      if (!Number.isFinite(t.shift) || Math.abs(t.shift) > 40) fail();
      value.shift = t.shift;
    }
    result[key] = value;
  }
  return result;
}
function framedPage(source, paged, cfg, options, override = paged?.inkMargins?.[source.number]) {
  return GlyphRecords.page(
    unadjustedPage(source, paged, cfg, options, override),
    cfg,
    paged,
    options.offset || 0
  );
}
function unadjustedPage(source, paged, cfg, options, override) {
  const base = () => PageInk.layout([source], book, cfg, { ...options, omitted: paged?.omitted }).pages[0];
  if (!override) return base();
  const hidden = paged?.omitted?.[source.number] || [];
  const full = PageInk.layout([source], book, cfg, options).pages[0];
  const target = adjustedTarget(override, cfg);
  // An edit is anchored to exactly the rows visible at the time of the edit.
  // Later deletions do not move a single vertex on the surviving lines.
  try {
    const result = InkFrame.resize(full, cfg, target, hidden);
    if (result === full) return base();
    if (!result.fit && result.penRuns && target.omitted?.some((i) => !hidden.includes(i))) {
      // A previously hidden outer line has returned. Keep it on the same sheet.
      return InkFrame.resize(full, cfg, { ...target, omitted: hidden }, hidden);
    }
    return result;
  } catch {
    // A page can become sparse after disabling handwriting samples.
    const original = base();
    original.frameUnavailable = true;
    return original;
  }
}
function adjustedTarget(t, cfg) {
  const delta = (cfg.shiftX || 0) - (t.shift || 0);
  if (!delta) return t;
  const d = PenModel.clip(delta, 5 - t.left, t.right - 5);
  return { ...t, left: InkFrame.mm(t.left + d), right: InkFrame.mm(t.right - d) };
}
function currentInkMargins() {
  const slot = state.paged;
  return slot?.inkMargins?.[slot.current];
}
function clearInkMargins() {
  const slot = state.paged;
  if (!slot?.inkMargins) return;
  delete slot.inkMargins[slot.current];
  if (!Object.keys(slot.inkMargins).length) delete slot.inkMargins;
}
function marginBase() {
  const slot = state.paged,
    page = docView.pages[pgIndex];
  if (!currentInkMargins() && !omittedHere(slot).length && !GlyphRecords.get()) return page;
  const src = sourcePages(slot.source)[slot.current - 1];
  const base = PageInk.layout([src], book, docView.cfg, {
    offset: docView.offsets[pgIndex],
    pins: state.pins,
  }).pages[0];
  base.id = pgIndex;
  return base;
}
function inkMeasure(page = docView?.pages[pgIndex], cfg = docView?.cfg) {
  return state.paged && page && cfg ? SheetBands.bounds(page, cfg) : null;
}
function frameExtent(base, hidden, cfg) {
  const skip = new Set(hidden);
  return SheetBands.bounds(skip.size ? { items: base.items.filter((g) => !skip.has(g.row)) } : base, cfg);
}
function newMarginEdit() {
  const slot = state.paged,
    b = inkMeasure();
  if (!slot || !b) return null;
  const base = marginBase(),
    hidden = omittedHere(slot).slice(),
    cfg = docView.cfg;
  const origin = frameExtent(base, hidden, cfg);
  if (!origin) return null;
  const target = InkFrame.outer(b);
  if (hidden.length) target.omitted = hidden;
  if (cfg.shiftX) target.shift = cfg.shiftX;
  return {
    slot,
    base,
    hidden,
    cfg,
    origin,
    target,
    number: slot.current,
    index: pgIndex,
    view: docView,
    page: docView.pages[pgIndex],
  };
}
function evaluateMargin(change, id, wanted) {
  const { min, max, floor } = InkFrame.limits(change.target, id, change.origin);
  const value = InkFrame.mm(PenModel.clip(wanted, min, max));
  const target = { ...change.target, [id]: value };
  return { target, value, atLimit: value !== wanted, floor };
}
function marginResult(change, target) {
  const p = marginRawResult(change, target);
  return GlyphRecords.page(
    p === change.base ? { ...p } : p,
    change.cfg,
    change.slot,
    change.view.offsets[change.index]
  );
}
function marginRawResult(change, target) {
  if (InkFrame.sides.every((id) => target[id] === change.origin[id]))
    return change.hidden.length
      ? unadjustedPage(
          sourcePages(change.slot.source)[change.number - 1],
          change.slot,
          change.cfg,
          { offset: change.view.offsets[change.index], pins: state.pins },
          null
        )
      : change.base;
  return InkFrame.resize(change.base, change.cfg, target, change.hidden);
}
function setMarginRecord(change, target, page) {
  if (change.slot !== state.paged || change.index !== pgIndex || change.number !== state.paged.current)
    return;
  if (!target || InkFrame.sides.every((id) => target[id] === change.origin[id])) clearInkMargins();
  else (state.paged.inkMargins ??= {})[change.number] = target;
  docView.pages[pgIndex] = page;
  syncPagePanel();
  syncControls();
  paint();
  scheduleSave();
}

// The source, its UTF-16 offsets and all page transforms stay immutable during row edits.
const rowMeta = new WeakMap();
const rowUI = { slot: null, number: null, mode: false, indices: [], src: null, feedbackTimer: null };
function checkedOmissions(value, source) {
  const fail = () => {
    throw Error('备份中的删行记录无效。请检查原文稿或选择其他备份。');
  };
  if (!value || Array.isArray(value) || typeof value !== 'object') fail();
  const pages = sourcePages(source),
    copy = {};
  for (const [key, list] of Object.entries(value)) {
    const n = Number(key);
    if (
      !Number.isSafeInteger(n) ||
      n < 1 ||
      n > pages.length ||
      String(n) !== key ||
      !Array.isArray(list) ||
      !list.length
    )
      fail();
    const rows = pages[n - 1].lines;
    if (
      list.length > rows.length ||
      list.some((i) => !Number.isInteger(i) || i < 0 || i >= rows.length || !rows[i].s.trim()) ||
      new Set(list).size !== list.length
    )
      fail();
    copy[key] = list.slice();
  }
  return copy;
}
function copyRowDraft(paged) {
  if (!paged) return;
  const next = { ...paged, selected: paged.selected.slice() };
  if (paged.tunes) next.tunes = structuredClone(paged.tunes);
  if (paged.inkMargins) next.inkMargins = structuredClone(paged.inkMargins);
  if (paged.omitted) next.omitted = structuredClone(paged.omitted);
  if (paged.omitSizes) next.omitSizes = structuredClone(paged.omitSizes);
  return next;
}
function omittedHere(slot = state.paged) {
  return slot?.omitted?.[slot.current] || [];
}
function visiblePageText(page, paged = state.paged) {
  const hidden = paged?.omitted?.[page.number];
  if (!hidden?.length) return PageInk.text([page]);
  const removed = new Set(hidden);
  return page.lines
    .filter((l, i) => !removed.has(i))
    .map((l) => l.s)
    .join('\n');
}
function visibleDraftText() {
  return state.paged?.omitted
    ? selectedSources(state.paged)
        .map((page) => visiblePageText(page))
        .join('\n\n')
    : state.text;
}
function toFlowText() {
  const paged = state.paged,
    next = visibleDraftText(),
    tunes = GlyphRecords.toFlow(paged);
  if (!paged?.omitted || !Object.keys(state.pins).length) {
    changeText(next, false, true, null, tunes);
    return;
  }
  // Translate pins by source line, including repeated text and supplementary code points.
  const pins = {},
    offsets = pageOffsets(paged);
  let at = 0;
  for (const [p, page] of selectedSources(paged).entries()) {
    const removed = new Set(paged.omitted[page.number]);
    let src = offsets[p],
      first = true;
    if (p) at += 2;
    for (const [i, line] of page.lines.entries()) {
      if (!removed.has(i)) {
        if (!first) at++;
        first = false;
        for (let j = 0; j < line.s.length; j++) if (state.pins[src + j]) pins[at + j] = state.pins[src + j];
        at += line.s.length;
      }
      src += line.s.length + 1;
    }
  }
  changeText(next, false, true, pins, tunes);
}
// Store group lengths only when an action deleted several lines. A reopened
// draft must undo the same action as the live editor, even after a partial restore.
function checkedRowGroups(raw, omitted) {
  const fail = () => {
    throw Error('备份中的删行分组无效。请检查备份。');
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !omitted) fail();
  const result = {};
  for (const [key, sizes] of Object.entries(raw)) {
    if (
      !Object.hasOwn(omitted, key) ||
      !Array.isArray(sizes) ||
      !sizes.length ||
      sizes.length > omitted[key].length ||
      sizes.some((v) => !Number.isSafeInteger(v) || v < 1 || v > omitted[key].length) ||
      sizes.reduce((a, b) => a + b, 0) !== omitted[key].length
    )
      fail();
    result[key] = sizes.slice();
  }
  return result;
}
function pageUndoStack(slot) {
  const ids = omittedHere(slot),
    sizes = slot.omitSizes?.[slot.current];
  if (!sizes) return ids.map((id) => [id]);
  let offset = 0;
  return sizes.map((size) => ids.slice(offset, (offset += size)));
}
function setPageGroups(slot, groups) {
  const sizes = groups.map((g) => g.length);
  if (sizes.some((n) => n > 1)) (slot.omitSizes ??= {})[slot.current] = sizes;
  else if (slot.omitSizes) {
    delete slot.omitSizes[slot.current];
    if (!Object.keys(slot.omitSizes).length) delete slot.omitSizes;
  }
}
function omitPageRows(list) {
  const slot = state.paged,
    p = docView?.pages[pgIndex];
  if (!slot || !Array.isArray(list) || p?.number !== slot.current) return false;
  const added = [...new Set(list)].filter(
    (n) => Number.isInteger(n) && p.rows[n]?.count && !p.rows[n].omitted
  );
  if (!added.length) return false;
  const groups = pageUndoStack(slot);
  (slot.omitted ??= {})[slot.current] = omittedHere(slot).concat(added);
  groups.push(added);
  setPageGroups(slot, groups);
  clearRowSelection();
  render();
  scheduleSave();
  const text =
    added.length === 1
      ? '已删除「' + shortRowText(p.rows[added[0]].txt, 13) + '」'
      : '已删除 ' + added.length + ' 行';
  rowFeedback(text, true);
  return true;
}
function restorePageRows(list) {
  const slot = state.paged;
  if (!slot || !Array.isArray(list)) return false;
  const ids = new Set(list),
    old = omittedHere(slot),
    kept = old.filter((i) => !ids.has(i));
  if (old.length === kept.length) return false;
  const groups = pageUndoStack(slot);
  if (kept.length) slot.omitted[slot.current] = kept;
  else {
    delete slot.omitted[slot.current];
    if (!Object.keys(slot.omitted).length) delete slot.omitted;
  }
  for (let i = groups.length - 1; i >= 0; i--) {
    groups[i] = groups[i].filter((n) => !ids.has(n));
    if (!groups[i].length) groups.splice(i, 1);
  }
  setPageGroups(slot, groups);
  clearRowSelection();
  render();
  scheduleSave();
  rowFeedback('已恢复 ' + (old.length - kept.length) + ' 行', false);
  return true;
}
function undoPageRows() {
  const slot = state.paged,
    last = omittedHere(slot).at(-1);
  if (last == null) return false;
  return restorePageRows(pageUndoStack(slot).at(-1) || [last]);
}
function shortRowText(s, n = 24) {
  const chars = [...s.trim().replace(/\s+/g, ' ')];
  return chars.slice(0, n).join('') + (chars.length > n ? '…' : '');
}
function rowFeedback(text, undo) {
  clearTimeout(rowUI.feedbackTimer);
  $('rowMessage').textContent = text;
  $('rowQuickUndo').hidden = !undo;
  $('rowFeedback').hidden = false;
  rowUI.feedbackTimer = setTimeout(() => ($('rowFeedback').hidden = true), undo ? 4900 : 2300);
}
function deletedRowDialog() {
  const slot = state.paged,
    hidden = omittedHere(slot);
  if (!hidden.length) return;
  const source = sourcePages(slot.source)[slot.current - 1];
  const body = dialog(
    '本页已删除的行',
    '原第 ' + slot.current + ' 页 · 选一行恢复到原位。原文档始终保留全部内容。'
  );
  const rows = elem('div', 'removedRows');
  body.append(rows);
  const restore = (list) => {
    closeDlg();
    if (slot === state.paged) restorePageRows(list);
  };
  for (const i of hidden.slice().reverse()) {
    const row = elem('div'),
      s = source.lines[i].s,
      detail = elem('div'),
      label = elem('span', '', shortRowText(s, 62));
    label.title = s;
    detail.append(elem('small', '', '原第 ' + (i + 1) + ' 行'), label);
    row.append(
      detail,
      btn('恢复', () => restore([i]), 'link', '恢复这一行')
    );
    rows.append(row);
  }
  foot(
    btn('恢复本页全部', () => restore(hidden), 'left'),
    btn('关闭', closeDlg, 'strong')
  );
}

// Cache the union of real glyph bounds per PDF line. Separate cells at the same height stay independent.
function rowInfo(page) {
  if (rowMeta.has(page)) return rowMeta.get(page);
  const cfg = Paper.frameOptions(page, docView.cfg),
    area = Paper.horizontal(cfg),
    pad = cfg.pen / 2 - 0.001,
    mid = page.rows
      .filter((r) => r.count)
      .map((r) => r.size)
      .sort((a, b) => a - b);
  const bodySize = mid[Math.floor(mid.length / 2)] || cfg.size;
  const rows = page.rows.map((row) => ({
    row,
    index: row.index,
    x1: Infinity,
    x2: -Infinity,
    y1: Infinity,
    y2: -Infinity,
    edges: [],
    items: [],
  }));
  for (const g of page.items) {
    if (g.rule) continue;
    const b = g.b,
      r = rows[g.row];
    r.items.push(g);
    r.x1 = Math.min(r.x1, b.x1);
    r.x2 = Math.max(r.x2, b.x2);
    r.y1 = Math.min(r.y1, b.y1);
    r.y2 = Math.max(r.y2, b.y2);
  }
  const drawn = rows.filter((r) => r.items.length);
  for (const r of drawn) {
    const ink = page.inkFrame ? r.items.filter((g) => !g.miss && g.paths?.length) : null;
    const wall = (edge, bad) => (ink ? ink.some((g) => bad(g.b[edge])) : bad(r[edge]));
    if (wall('y1', (v) => v < cfg.top + pad)) r.edges.push('上');
    if (wall('y2', (v) => v > Math.min(297, cfg.top + cfg.reach) - pad)) r.edges.push('下');
    if (wall('x1', (v) => v < area.x1 + pad)) r.edges.push('左');
    if (wall('x2', (v) => v > area.x2 - pad)) r.edges.push('右');
    const row = r.row,
      centered = Math.abs(row.x + row.used / 2 - 105 - area.shift) < 7;
    r.title = !!(
      row.fromLine ||
      row.kind === 'title' ||
      Paper.getOriginal(row.txt.trim()) ||
      row.size >= bodySize * 1.2 ||
      (centered && row.size >= 6 && row.txt.trim().length <= 42)
    );
  }
  const result = { rows, drawn, outside: drawn.filter((r) => r.edges.length) };
  rowMeta.set(page, result);
  return result;
}
function outsideRows(page) {
  return rowInfo(page).outside;
}
function outsideEdges(rows) {
  const edges = [...new Set(rows.flatMap((r) => r.edges))];
  return edges.length === 1 ? edges[0] + '边界' : '';
}
function syncRowControls() {
  const slot = state.paged,
    mode = !!slot,
    page = docView.pages[pgIndex];
  if (rowUI.slot !== slot || rowUI.number !== slot?.current) {
    rowUI.slot = slot;
    rowUI.number = slot?.current;
    rowUI.mode = false;
    clearRowSelection();
    $('rowFeedback').hidden = true;
  }
  $('rowMode').hidden = !mode;
  $('rowMode').disabled = !docView.count;
  if (!docView.count) rowUI.mode = false;
  showRowMode();
  const removed = omittedHere(slot);
  $('rowHistory').hidden = $('rowUndo').hidden = $('rowUndo').disabled = !removed.length;
  $('rowHistoryCount').textContent = '已删除 ' + removed.length + ' 行';
  if (!mode) return;
  const problem = outsideRows(page);
  $('rowIssueActions').hidden = !problem.length && (!page.penRuns || page.fit);
  $('findOverflow').hidden = !problem.length;
  $('findOverflowLabel').textContent =
    problem.length === 1 && problem[0].title
      ? '选中越界标题'
      : problem.length > 1
        ? '定位越界行'
        : '选中越界行';
  $('findOverflow').title = problem.length > 1 ? '依次选中本页越界的文字' : '定位并选中超出书写区的文字';
}
function showRowMode() {
  $('rowMode').setAttribute('aria-pressed', String(rowUI.mode));
  $('paperHint').textContent = !state.paged
    ? '点击纸上的字可更换写法'
    : rowUI.mode
      ? '点击选行，按住 Ctrl 可多选'
      : '点击标题或右键选行';
}
function clearRowSelection(exitMode = false) {
  rowUI.indices = [];
  rowUI.src = null;
  if (exitMode) {
    rowUI.mode = false;
    showRowMode();
  }
  $('rowSelection').hidden = $('rowHover').hidden = $('hoverBox').hidden = true;
  $('rowMarks').replaceChildren();
}
function boxForRow(el, r) {
  const pad = Math.min(1.1, Math.max(0.37, (r.y2 - r.y1) * 0.16));
  const x1 = Math.max(0, r.x1 - 1),
    x2 = Math.min(210, r.x2 + 1),
    y1 = Math.max(0, r.y1 - pad),
    y2 = Math.min(297, r.y2 + pad);
  el.style.left = (100 * x1) / 210 + '%';
  el.style.top = (100 * y1) / 297 + '%';
  el.style.width = (100 * Math.max(0, x2 - x1)) / 210 + '%';
  el.style.height = (100 * Math.max(0, y2 - y1)) / 297 + '%';
  el.classList.toggle('outside', !!r.edges.length);
}
function rowAt(e, g) {
  const p = docView.pages[pgIndex],
    meta = rowInfo(p);
  if (g) return meta.rows[g.row];
  const b = $('paperInk').getBoundingClientRect();
  const x = (210 * (e.clientX - b.left)) / b.width,
    y = (297 * (e.clientY - b.top)) / b.height;
  let best = null,
    score = Infinity;
  for (const r of meta.drawn) {
    const dx = Math.max(0, r.x1 - x, x - r.x2),
      dy = Math.max(0, r.y1 - y, y - r.y2);
    if (dx > 1.4 || dy > 1) continue;
    const d = dx + dy + Math.abs(r.row.y - y) * 0.08;
    if (d < score) {
      score = d;
      best = r;
    }
  }
  return best;
}
function rowAutoPick(r, e) {
  return r && (rowUI.mode || r.title || r.edges.length || e.ctrlKey || e.metaKey || e.type === 'contextmenu');
}
function rowHover(e, g) {
  const el = $('rowHover');
  el.hidden = true;
  if (!state.paged) return false;
  const r = rowAt(e, g);
  if (!rowAutoPick(r, e)) return false;
  $('hoverBox').hidden = true;
  $('paperInk').style.cursor = 'pointer';
  $('paperInk').title = (r.edges.length ? '超出书写区 · ' : '') + '点击选中本行';
  if (!rowUI.indices.includes(r.index)) {
    boxForRow(el, r);
    el.hidden = false;
  }
  return true;
}
function handleRowClick(e, g) {
  if (!state.paged) return false;
  const r = rowAt(e, g);
  if (!rowAutoPick(r, e)) {
    clearRowSelection();
    return false;
  }
  selectPageRow(r, g, e.ctrlKey || e.metaKey);
  return true;
}
function selectPageRow(r, g, multiple = false) {
  if (GlyphUI.active) GlyphUI.exit();
  if (!r?.items.length) return;
  let ids = multiple ? rowUI.indices.filter((i) => i !== r.index) : [];
  if (!multiple || !rowUI.indices.includes(r.index)) ids.push(r.index);
  rowUI.indices = ids;
  rowUI.src = g?.src ?? null;
  $('rowFeedback').hidden = $('hoverBox').hidden = $('rowHover').hidden = true;
  $('scroll').focus({ preventScroll: true });
  paintRowSelection();
}
function locateOverflow() {
  if (!state.paged) return;
  const rows = outsideRows(docView.pages[pgIndex]);
  if (!rows.length) return;
  const k = (rows.findIndex((r) => r.index === rowUI.indices.at(-1)) + 1) % rows.length,
    r = rows[k];
  selectPageRow(r, r.items[0]);
  const sc = $('scroll'),
    rect = sc.getBoundingClientRect(),
    canvas = $('paperInk').getBoundingClientRect();
  const top = canvas.top + (canvas.height * r.y1) / 297,
    bot = canvas.top + (canvas.height * r.y2) / 297;
  const left = canvas.left + (canvas.width * r.x1) / 210,
    right = canvas.left + (canvas.width * r.x2) / 210;
  if (top < rect.top + 55 || bot > rect.bottom - 55)
    sc.scrollTop += (top + bot) / 2 - rect.top - sc.clientHeight * 0.32;
  if (right < rect.left + 20 || left > rect.right - 20)
    sc.scrollLeft += (left + right) / 2 - rect.left - sc.clientWidth / 2;
  placeRowToolbar();
}
function selectedRowFrames() {
  if (
    !state.paged ||
    rowUI.slot !== state.paged ||
    rowUI.number !== state.paged.current ||
    !rowUI.indices.length
  )
    return [];
  const frames = rowInfo(docView.pages[pgIndex]).rows;
  return rowUI.indices.map((i) => frames[i]).filter((r) => r?.items.length);
}
function selectedGlyph(r) {
  return r?.items.find((g) => g.src === rowUI.src) || r?.items[0];
}
function paintRowSelection() {
  const selected = selectedRowFrames(),
    bar = $('rowSelection'),
    marks = $('rowMarks');
  $('rowHover').hidden = true;
  marks.replaceChildren();
  bar.hidden = !selected.length;
  if (!selected.length) return;
  const last = selected.at(-1),
    single = selected.length === 1,
    overflow = selected.some((r) => r.edges.length);
  for (const r of selected) {
    const mark = elem('div', 'rowMark selected');
    boxForRow(mark, r);
    marks.append(mark);
  }
  const label = $('rowLabel');
  label.classList.toggle('outside', overflow);
  label.textContent = single
    ? overflow
      ? '超出书写区'
      : last.title
        ? '已选标题'
        : '已选本行'
    : '已选 ' + selected.length + ' 行';
  label.title = single ? last.row.txt : '按 Ctrl 点击可增减选中的行';
  $('rowGlyph').hidden = !single;
  const glyph = selectedGlyph(last);
  $('rowGlyphLabel').textContent = glyph.miss ? '补录「' + glyph.ch + '」' : '查看单字';
  $('rowGlyph').title = glyph.miss ? '补录「' + glyph.ch + '」' : '查看「' + glyph.ch + '」的写法';
  $('rowDeleteLabel').textContent = single ? '删除本行' : '删除 ' + selected.length + ' 行';
  placeRowToolbar();
}
function placeRowToolbar() {
  const bar = $('rowSelection');
  if (bar.hidden) return;
  const r = selectedRowFrames().at(-1);
  if (!r) {
    bar.hidden = true;
    return;
  }
  const frame = $('studio').getBoundingClientRect(),
    view = $('scroll').getBoundingClientRect(),
    cv = $('paperInk').getBoundingClientRect();
  const x1 = cv.left + (r.x1 * cv.width) / 210,
    x2 = cv.left + (r.x2 * cv.width) / 210;
  const y1 = cv.top + (r.y1 * cv.height) / 297,
    y2 = cv.top + (r.y2 * cv.height) / 297;
  const off = y2 < view.top || y1 > view.bottom || x2 < view.left || x1 > view.right;
  const selected = selectedRowFrames();
  const label =
    selected.length > 1
      ? '已选 ' + selected.length + ' 行'
      : off
        ? '「' + shortRowText(r.row.txt, 8) + '」'
        : r.edges.length
          ? '超出书写区'
          : r.title
            ? '已选标题'
            : '已选本行';
  if ($('rowLabel').textContent !== label) $('rowLabel').textContent = label;
  const w = bar.offsetWidth,
    h = bar.offsetHeight,
    lo = view.top + 8,
    hi = view.bottom - h - 10;
  const above = y1 - h - 12 >= lo,
    anchorX = above ? (x1 + x2 - w) / 2 : x2 - w;
  const x = PenModel.clip(anchorX, view.left + 10, Math.max(view.left + 10, view.right - w - 14));
  const y = PenModel.clip(above ? y1 - h - 12 : y2 + 12, lo, Math.max(lo, hi));
  bar.style.left = Math.round(x - frame.left) + 'px';
  bar.style.top = Math.round(y - frame.top) + 'px';
}
function deleteSelectedRows() {
  const frames = selectedRowFrames();
  if (!frames.length) return;
  if (omitPageRows(frames.map((r) => r.index))) $('scroll').focus({ preventScroll: true });
}
function initRowEdit() {
  on('rowMode', () => {
    GlyphUI.exit();
    rowUI.mode = !rowUI.mode;
    clearRowSelection();
    showRowMode();
    $('scroll').focus({ preventScroll: true });
  });
  on('findOverflow', locateOverflow);
  on('rowCancel', () => clearRowSelection(true));
  on('rowDelete', deleteSelectedRows);
  on('rowUndo', undoPageRows);
  on('rowQuickUndo', undoPageRows);
  on('rowHistoryOpen', deletedRowDialog);
  on('rowGlyph', () => {
    const selected = selectedRowFrames();
    if (selected.length !== 1) return;
    const g = selectedGlyph(selected[0]);
    clearRowSelection();
    if (g.miss) captureDialog(g.ch);
    else detailDialog(g.ch, g.gid, null, g);
  });
  $('paperInk').oncontextmenu = (e) => {
    if (!state.paged || $('dialog').open) return;
    const g = hitTest(e),
      r = rowAt(e, g);
    if (!r) return;
    e.preventDefault();
    selectPageRow(r, g, e.ctrlKey || e.metaKey);
  };
  $('scroll').addEventListener('scroll', placeRowToolbar, { passive: true });
  $('scroll').addEventListener('click', (e) => {
    if (e.target !== $('paperInk')) clearRowSelection();
  });
  document.addEventListener('keydown', (e) => {
    if (
      GlyphUI.active ||
      !state.paged ||
      e.defaultPrevented ||
      e.isComposing ||
      $('dialog').open ||
      e.altKey ||
      e.shiftKey ||
      e.target?.isContentEditable ||
      /^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName)
    )
      return;
    if (e.target === document && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
    if (!$('docMenu').hidden || !$('zoomMenu').hidden) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === 'z' && omittedHere().length) {
        e.preventDefault();
        if (!e.repeat) undoPageRows();
      }
      return;
    }
    if (e.key === 'Escape' && (rowUI.indices.length || rowUI.mode)) {
      e.preventDefault();
      clearRowSelection(true);
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && rowUI.indices.length) {
      e.preventDefault();
      if (!e.repeat) deleteSelectedRows();
    }
  });
}

// A reversible edit of paths from a single sample. No stroke is generated here.
function trimDialog(ch, current, back) {
  const entries = catalog[ch] || [];
  if (!entries.length) return captureDialog(ch);
  const root = dialog(
    '修剪“' + ch + '”的笔画',
    '点一下多余的线段即可排除，再点一次恢复。浅灰色线段不会写入修正版。',
    true
  );
  const panel = elem('div', 'trimGrid'),
    board = elem('div', 'trimBoard'),
    side = elem('div', 'trimSide'),
    top = elem('div', 'spread');
  const chooser = elem('select'),
    counter = elem('span', 'muted left'),
    canvas = elem('canvas'),
    preview = elem('div', 'trimProof');
  const undo = btn('撤销一步', () => {
      let i = history.pop();
      if (i === undefined) return;
      toggle(i, false);
    }),
    reset = btn('全部保留', () => {
      cut.clear();
      history = [];
      hover = -1;
      renderSample();
    });
  const tools = elem('div', 'flex'),
    note = elem('p', 'minor', '新样本只使用保留的笔画。保存后原样会停用，可在字库里重新启用。');
  const save = btn('保存修正版', commit, 'strong'),
    cut = new Set();
  canvas.id = 'trimCanvas';
  canvas.width = canvas.height = 860;
  canvas.setAttribute('aria-label', '点击要移除的笔画');
  const ctx = canvas.getContext('2d');
  let history = [],
    pick = entries.findIndex((g) => g.id === current),
    hover = -1,
    paths = [],
    candidate = null;
  if (pick < 0)
    pick = Math.max(
      0,
      entries.findIndex((g) => !state.off.includes(g.id))
    );
  for (let [i, g] of entries.entries())
    chooser.add(
      new Option(
        (g.id.startsWith('own_fix_') ? '修订 ' : g.id.startsWith('own_') ? '补录 ' : '原样 ') +
          (i + 1) +
          (state.off.includes(g.id) ? ' · 已停用' : ''),
        String(i)
      )
    );
  chooser.setAttribute('aria-label', '选择要修剪的原样');
  chooser.value = String(pick);
  function choose(index) {
    pick = index;
    cut.clear();
    history = [];
    hover = -1;
    let source = entries[pick].p,
      b = PenModel.bounds(source),
      s = 698 / Math.max(1, b.w, b.h);
    paths = source.map((p) =>
      p.map(([x, y]) => [430 + (x - b.x1 - b.w / 2) * s, 430 + (y - b.y1 - b.h / 2) * s])
    );
    renderSample();
  }
  function filtered() {
    const src = entries[pick].p,
      kept = src.filter((_, i) => !cut.has(i));
    if (!kept.length) return null;
    if (!cut.size) return src;
    const a = PenModel.bounds(src),
      b = PenModel.bounds(kept);
    if (Math.max(b.w, b.h) < 3) return null;
    const scale = Math.min(1.65, Math.max(a.w, a.h) / Math.max(b.w, b.h));
    const originY = (a.y1 + a.y2) * 0.5;
    return kept.map((p) =>
      p.map(([x, y]) => [
        Math.round((x - b.x1 - b.w / 2) * scale),
        Math.round((y - b.y1 - b.h / 2) * scale + originY),
      ])
    );
  }
  function draw() {
    ctx.clearRect(0, 0, 860, 860);
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([9, 9]);
    ctx.strokeStyle = '#dee7df';
    ctx.beginPath();
    ctx.moveTo(430, 28);
    ctx.lineTo(430, 832);
    ctx.moveTo(28, 430);
    ctx.lineTo(832, 430);
    ctx.stroke();
    ctx.setLineDash([]);
    let order = paths.map((_, i) => i).sort((a, b) => Number(cut.has(b)) - Number(cut.has(a)));
    for (let i of order.concat(hover >= 0 ? [hover] : [])) {
      let sel = i === hover,
        off = cut.has(i);
      ctx.strokeStyle = sel ? (off ? '#15876d' : '#c46034') : off ? '#cfd6d2' : '#152e32';
      ctx.lineWidth = sel ? 23 : off ? 12 : 18;
      ctx.beginPath();
      for (let [x, y] of paths[i]) ctx.lineTo(x, y);
      ctx.stroke();
    }
  }
  function renderSample() {
    candidate = filtered();
    preview.replaceChildren(glyphCanvas(candidate ? { p: candidate } : null, 320));
    counter.textContent = '保留 ' + (paths.length - cut.size) + ' / ' + paths.length + ' 段';
    undo.disabled = !history.length;
    reset.disabled = !cut.size;
    save.disabled = !cut.size || !candidate;
    draw();
  }
  function nearest(e) {
    const [x, y] = pointAt(e, canvas);
    let best = Math.max(24, (10 * 860) / Math.max(80, canvas.clientWidth)),
      out = -1;
    for (let [i, p] of paths.entries())
      for (let k = 1; k < p.length; k++) {
        let [a, b] = p[k - 1],
          dx = p[k][0] - a,
          dy = p[k][1] - b;
        let t = PenModel.clip(((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1), 0, 1),
          d = Math.hypot(a + t * dx - x, b + t * dy - y);
        if (d < best) {
          out = i;
          best = d;
        }
      }
    return out;
  }
  function toggle(i, store = true) {
    if (i < 0) return;
    if (store) history.push(i);
    if (cut.has(i)) cut.delete(i);
    else cut.add(i);
    hover = -1;
    renderSample();
  }
  canvas.onpointermove = (e) => {
    if (e.pointerType === 'touch') return;
    const i = nearest(e);
    if (i !== hover) {
      hover = i;
      canvas.style.cursor = i < 0 ? 'default' : 'pointer';
      draw();
    }
  };
  canvas.onpointerleave = () => {
    hover = -1;
    draw();
  };
  canvas.onclick = (e) => toggle(nearest(e));
  chooser.onchange = () => {
    if (cut.size && !confirm('切换原样将放弃当前未保存的修剪。继续切换？')) {
      chooser.value = String(pick);
      return;
    }
    choose(+chooser.value);
  };
  function commit() {
    if (!candidate || !cut.size) return;
    const original = entries[pick];
    let id = 'own_fix_' + Date.now().toString(36) + '_' + rnd().toString(36);
    (state.custom[ch] ??= []).push({ id, p: candidate, replaces: original.replaces || original.id });
    state.off = [...new Set([...state.off, original.id])];
    rebuild();
    persist();
    render();
    detailDialog(ch, id, back);
    toast('已保存修正版，原样可重新启用');
  }
  top.append(elem('b', '', '选择笔迹'), chooser);
  tools.append(undo, reset);
  board.append(canvas);
  side.append(top, elem('p', 'minor', '修剪后'), preview, tools, note);
  panel.append(board, side);
  root.append(panel);
  foot(
    counter,
    btn('返回原样', () => detailDialog(ch, entries[pick].id, back)),
    save
  );
  choose(pick);
}

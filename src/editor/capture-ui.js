function glyphCanvas(g, s = 158, ink = '#192b30') {
  let el = elem('canvas');
  el.width = el.height = s;
  let ctx = el.getContext('2d');
  if (g?.p?.length) {
    let b = PenModel.bounds(g.p),
      k = (s * 0.78) / Math.max(1020, b.h, b.w);
    ctx.lineWidth = Math.max(1.28, s * 0.029);
    ctx.strokeStyle = ink;
    ctx.lineCap = ctx.lineJoin = 'round';
    for (let p of g.p) {
      ctx.beginPath();
      p.forEach(([x, y], j) => ctx[j ? 'lineTo' : 'moveTo'](s / 2 + x * k, s / 2 + y * k));
      ctx.stroke();
    }
  }
  return el;
}
function libraryDialog(query = '', mode = visibleDraftText().trim() ? 'article' : 'all') {
  let body = dialog(
    '笔迹库',
    '点击单字查看所有原样。你可以停用误切的样本，也可以为同一个字继续补录不同写法。',
    true
  );
  let bar = elem('div', 'findbar'),
    search = elem('input'),
    filter = elem('select'),
    grid = elem('div', 'tilegrid'),
    cnt = elem('span', 'minor');
  search.type = 'search';
  search.placeholder = '输入单字或一组字';
  search.value = query;
  filter.setAttribute('aria-label', '筛选笔迹');
  for (let [n, v] of [
    ['当前文稿', 'article'],
    ['全部字符', 'all'],
    ['多种写法', 'many'],
    ['只有一种写法', 'single'],
    ['我的补录', 'own'],
    ['已停用的样本', 'off'],
  ])
    filter.add(new Option(n, v));
  filter.value = mode;
  function show() {
    grid.replaceChildren();
    let q = search.value.trim(),
      rows = q
        ? [...new Set([...q])]
        : filter.value === 'article'
          ? [...new Set([...visibleDraftText()].filter((c) => c.trim()))]
          : Object.keys(catalog).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    if (!q)
      rows = rows.filter(
        (c) =>
          ({
            many: book[c]?.length > 1,
            single: book[c]?.length === 1,
            own: state.custom[c]?.length,
            off: catalog[c]?.some((t) => state.off.includes(t.id)),
          })[filter.value] ?? ['all', 'article'].includes(filter.value)
      );
    for (let c of rows) {
      let list = book[c] || [],
        entry = list[0],
        b = btn(
          '',
          () =>
            catalog[c]?.length
              ? detailDialog(c, null, () => libraryDialog(search.value, filter.value))
              : captureDialog(c),
          'tile' + (!entry ? ' off' : '')
        );
      if (entry) b.append(glyphCanvas(entry));
      else {
        let ph = elem('div', 'warn', c);
        ph.style.cssText = 'display:grid;place-items:center;font-size:31px;aspect-ratio:1;width:100%;';
        b.append(ph);
      }
      let meta = elem('div', 'meta');
      meta.append(elem('b', '', c), elem('span', '', entry ? list.length + ' 份' : '补录'));
      b.append(meta);
      grid.append(b);
    }
    cnt.textContent = rows.length + ' 种字符';
    if (!rows.length) {
      let t = elem(
        'p',
        'minor',
        Object.keys(catalog).length
          ? '这里还没有符合条件的字形。'
          : '字库还是空的。先补录单字、制作采字纸，或在「采字」中导入已有笔迹。'
      );
      t.style.gridColumn = '1 / -1';
      grid.append(t);
    }
  }
  search.oninput = show;
  filter.onchange = () => {
    search.value = '';
    show();
  };
  bar.append(search, filter, cnt);
  body.append(bar, grid);
  show();
  foot(
    btn('导入采字纸', () => gridDialog(), 'left'),
    btn('制作采字纸', () => sheetDialog()),
    btn('补录单字', () => captureDialog([...search.value.trim()][0] || ''), 'strong')
  );
}
function detailDialog(ch, current = null, back = null, item = null) {
  const entries = catalog[ch] || [];
  if (!entries.length) return captureDialog(ch);
  const idx = entries.findIndex((t) => t.id === current),
    hidden = new Set(state.off);
  let selected =
    idx >= 0
      ? idx
      : Math.max(
          0,
          entries.findIndex((t) => !hidden.has(t.id))
        );
  const body = dialog(
    '“' + ch + '” 的写法',
    idx >= 0 && item
      ? '已选中纸上用的这一份。点小图核对其他写法。' +
          (item.fromLine || entries.length < 2 ? '' : '想保留其他字的位置，选「仅替换此处」。')
      : '点下方小图切换写法，核对笔画或调整启用状态。'
  );
  const grid = elem('div', 'tilegrid glyphList'),
    stat = elem('p', 'minor glyphStat'),
    active = elem('span', 'muted left');
  const bar = elem('div', 'spread glyphBar'),
    nav = elem('div', 'group'),
    select = elem('select'),
    lab = elem('label', 'check'),
    overlay = elem('input');
  const compare = elem('div', 'glyphPair'),
    photo = elem('div', 'glyphPane'),
    drawing = elem('div', 'glyphPane');
  const left = elem('div', 'glyphStack'),
    right = elem('div', 'glyphStack'),
    image = elem('img'),
    over = elem('canvas'),
    ink = elem('canvas');
  const caption = elem('span'),
    source = elem('span'),
    actions = elem('div', 'spread glyphActions'),
    status = elem('div', 'minor'),
    buttons = elem('div', 'group');
  const backBtn = btn('', () => choose(selected - 1), 'icon', '上一份'),
    nextBtn = btn('', () => choose(selected + 1), 'icon', '下一份');
  const enable = btn(
    '',
    () => {
      let id = entries[selected].id;
      if (hidden.has(id)) hidden.delete(id);
      else hidden.add(id);
      show();
    },
    'small'
  );
  const exportOne = btn('单字试写', saveOne, 'small');
  const pin = btn(
    '仅替换此处',
    () => {
      const g = entries[selected];
      if (!item || item.fromLine || hidden.has(g.id)) return;
      if (item.pinned && g.id === item.gid) {
        delete state.pins[item.src];
        apply();
        closeDlg();
        toast('此处已恢复自动选择');
        return;
      }
      if (g.id === item.gid) return;
      state.pins[item.src] = { ch, id: g.id };
      apply();
      closeDlg();
      toast('已替换这一处“' + ch + '”');
    },
    'small accent'
  );
  pin.id = 'pinGlyph';
  select.id = 'glyphPick';
  select.setAttribute('aria-label', '选择原样');
  overlay.id = 'glyphOverlay';
  overlay.type = 'checkbox';
  overlay.checked = false;
  backBtn.innerHTML = icon('left');
  nextBtn.innerHTML = icon('right');
  backBtn.disabled = nextBtn.disabled = entries.length < 2;
  backBtn.setAttribute('aria-label', '上一份');
  nextBtn.setAttribute('aria-label', '下一份');
  image.id = 'glyphPhoto';
  image.alt = '手写原照局部';
  over.id = 'glyphTrace';
  ink.id = 'glyphPath';
  ink.setAttribute('aria-label', '原字的单线轨迹');
  over.width = over.height = ink.width = ink.height = 480;
  over.hidden = true;
  exportOne.id = 'glyphSave';
  enable.id = 'glyphToggle';
  nav.append(backBtn, select, nextBtn);
  lab.append(overlay, document.createTextNode('叠加轨迹'));
  bar.append(nav, lab);
  left.append(image, over);
  right.append(ink);
  photo.append(left, source);
  drawing.append(right, caption);
  compare.append(photo, drawing);
  if (item) {
    const tune = btn(
      '微调此字',
      () => {
        closeDlg();
        GlyphUI.open(item);
      },
      'small accent',
      '只调整纸上的这一个字'
    );
    tune.id = 'glyphFromDetail';
    buttons.append(tune);
  }
  buttons.append(exportOne, enable, pin);
  actions.append(status, buttons);
  body.append(bar, compare, actions, grid, stat);
  const label = (g, n) =>
    (g.id.startsWith('own_fix_') ? '修订 ' : g.id.startsWith('own_') ? '补录 ' : '原样 ') + (n + 1);
  const tiles = entries.map((g, j) => {
    let b = btn('', () => choose(j), 'tile');
    b.title = '查看' + label(g, j);
    b.setAttribute('aria-label', b.title);
    const m = elem('div', 'meta');
    m.append(elem('span', '', label(g, j)), elem('span', 'dot'));
    b.append(glyphCanvas(g), m);
    grid.append(b);
    return b;
  });
  function choose(j) {
    selected = (j + entries.length) % entries.length;
    show();
    const t = tiles[selected],
      at = t.offsetTop - tiles[0].offsetTop;
    if (at < grid.scrollTop) grid.scrollTop = at;
    else if (at + t.offsetHeight > grid.scrollTop + grid.clientHeight)
      grid.scrollTop = at + t.offsetHeight - grid.clientHeight + 2;
  }
  function plot(cv, g, ref, red) {
    const ctx = cv.getContext('2d'),
      w = cv.width;
    ctx.clearRect(0, 0, w, w);
    const b = PenModel.bounds(g.p),
      span = ref ? ref[1] : Math.max(1, b.w / 1000, b.h / 1000) * 1.2,
      dy = ref ? ref[2] : (b.y1 + b.y2) / 2000,
      cx = ref ? 0 : (b.x1 + b.x2) / 2000;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = red ? '#f13e24' : state.cfg.ink;
    ctx.lineWidth = red
      ? Math.max(3.8, w * 0.01)
      : Math.max(2, (w * state.cfg.pen) / (span * state.cfg.size));
    for (const p of g.p) {
      ctx.beginPath();
      for (const [x, y] of p)
        ctx.lineTo(w * (0.5 + (x * 0.001 - cx) / span), w * (0.5 + (y * 0.001 - dy) / span));
      ctx.stroke();
    }
  }
  function show() {
    const g = entries[selected],
      ref = glyphPhotos[g.id],
      count = entries.filter((t) => !hidden.has(t.id)).length;
    select.replaceChildren();
    entries.forEach((t, j) => {
      const off = hidden.has(t.id),
        b = tiles[j],
        paper = item && j === idx;
      select.add(new Option(label(t, j) + (paper ? ' · 纸上' : '') + (off ? ' · 停用' : ''), String(j)));
      b.classList.toggle('off', off);
      b.classList.toggle('hit', selected === j);
      b.ariaPressed = String(selected === j);
      b.querySelector('.dot').textContent = off ? '已停用' : paper ? '纸上' : '启用';
    });
    select.value = String(selected);
    pin.hidden = !item || !!item.fromLine || entries.length < 2;
    const undo = item?.pinned && g.id === item.gid;
    pin.textContent = undo ? '恢复自动选择' : '仅替换此处';
    pin.disabled = hidden.has(g.id) || (!undo && g.id === item?.gid);
    photo.hidden = lab.hidden = !ref;
    compare.classList.toggle('solo', !ref);
    over.hidden = !ref || !overlay.checked;
    if (ref) {
      image.src = ref[0];
      source.textContent = '手写原照';
      plot(over, g, ref, true);
    } else image.removeAttribute('src');
    plot(ink, g, ref, false);
    caption.textContent = ref ? '单线轨迹' : '我的补录 · 单线轨迹';
    status.textContent =
      selected + 1 + ' / ' + entries.length + ' 份' + (item && idx === selected ? ' · 纸上用字' : '');
    enable.textContent = hidden.has(g.id) ? '启用这份' : '停用这份';
    enable.classList.toggle('accent', hidden.has(g.id));
    active.textContent = count + ' / ' + entries.length + ' 份启用';
    stat.textContent = !count
      ? '此字的写法都已停用。可重新启用一份，或添加新写法。'
      : !ref
        ? '自行补录或修剪的写法只保存了单线。'
        : count === 1
          ? '只启用了一份写法。再写几次这个字，就能轮换不同的笔画和连笔。'
          : '只轮换已启用的写法。点「应用」后更新预览。';
  }
  function saveOne() {
    const g = entries[selected];
    let cfg = state.cfg,
      p;
    if (item && (idx === selected || (!item.fromLine && !item.pinned))) {
      p = Paper.stats({ items: [Paper.replaceOne(item, g)] }, cfg);
    } else if (item?.pinned) {
      let q = (
        state.paged
          ? layoutSourceAt(pgIndex, {}).items
          : Paper.layout(state.text, book, cfg, { short: state.short }).pages.flatMap((x) => x.items)
      ).find((t) => t.src === item.src);
      p = Paper.stats({ items: [Paper.replaceOne(q, g)] }, cfg);
    } else {
      let a = Paper.layout(
        ch,
        { [ch]: [g] },
        { ...cfg, head: false, form: 0, swap: false, indent: 0 },
        { short: true }
      );
      p = a.pages[0];
      cfg = a.cfg;
    }
    try {
      download(
        Paper.svg(p, cfg, 'trim'),
        '单字试写-' + ch.replace(/[\\/:*?"<>|]/g, '字') + '-' + (selected + 1) + '.svg',
        'image/svg+xml;charset=utf-8'
      );
    } catch (e) {
      toast(e.message);
    }
  }
  overlay.onchange = () => {
    over.hidden = !overlay.checked;
  };
  select.onchange = () => choose(+select.value);
  function apply() {
    state.off = [...hidden];
    rebuild();
    render();
    persist();
  }
  foot(
    active,
    btn('查看字库', () => {
      apply();
      if (back) back();
      else libraryDialog();
    }),
    btn('修剪笔画', () => {
      apply();
      trimDialog(ch, entries[selected].id, back);
    }),
    btn('再写一个', () => {
      apply();
      captureDialog(ch);
    }),
    btn(
      '应用',
      () => {
        apply();
        closeDlg();
      },
      'strong'
    )
  );
  choose(selected);
}

function addShape(c, p) {
  if (!c || [...c].length !== 1 || !c.trim() || !p?.length) throw Error('请指定一个字符并录入清晰的笔迹');
  let id = 'own_' + Date.now().toString(36) + '_' + rnd().toString(36);
  (state.custom[c] ??= []).push({ id, p });
}
function pickImage(fn) {
  let el = elem('input');
  el.type = 'file';
  el.accept = 'image/jpeg,image/png,image/webp,image/bmp';
  el.hidden = true;
  $('dlgBody').append(el);
  const token = loadImageTask;
  el.onchange = async () => {
    let f = el.files[0];
    el.remove();
    if (!f) return;
    try {
      let im = await createImageBitmap(f, { imageOrientation: 'from-image' });
      if (token !== loadImageTask || !$('dialog').open) {
        im.close();
        return;
      }
      let k = Math.min(1, 3300 / Math.max(im.width, im.height)),
        c = elem('canvas');
      c.width = Math.round(im.width * k);
      c.height = Math.round(im.height * k);
      let ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(im, 0, 0, c.width, c.height);
      im.close();
      let arr = PenCapture.grayscale(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      fn({ img: arr, src: c });
    } catch (e) {
      toast('无法读取这张照片。请选择清晰的 JPG 或 PNG。');
    }
  };
  el.click();
}
function pointAt(e, c) {
  let r = c.getBoundingClientRect();
  return [
    PenModel.clip(((e.clientX - r.left) * c.width) / r.width, 0, c.width - 1),
    PenModel.clip(((e.clientY - r.top) * c.height) / r.height, 0, c.height - 1),
  ];
}
function adjustLevel(cb) {
  let lab = elem('label', 'slider'),
    r = elem('input'),
    out = elem('output', '', '100%');
  r.type = 'range';
  r.min = 65;
  r.max = 150;
  r.step = 5;
  updateRange(r, 100, out, '100%');
  r.oninput = () => {
    updateRange(r, +r.value, out, r.value + '%');
    cb(100 / +r.value);
  };
  lab.append(elem('span', '', '取墨'), r, out);
  return lab;
}
function captureDialog(initialCh = '', sourceMode = 'draw') {
  let body = dialog('补录自己的笔迹', '一次录入一个字符。同一个字可以重复收录，作为不同原样参与轮换。', true);
  let refine = true,
    tracePreview = null,
    traceOn = true;
  let ch = initialCh,
    mode = sourceMode,
    rows = [],
    newPaths = null,
    view = null,
    drag = null,
    rect = null,
    scale = 1,
    thresh = 1,
    img = null;
  const tabs = elem('div', 'segment'),
    holder = elem('div', 'handgrid'),
    board = elem('div', 'board'),
    right = elem('div', 'rightBox'),
    chips = elem('div', 'chips'),
    sub = elem('div', 'flex'),
    charInput = elem('input'),
    peek = elem('div'),
    status = elem('p', 'minor'),
    extra = elem('div'),
    tools = elem('div', 'flex'),
    want = elem('span', 'muted left');
  charInput.id = 'captureChar';
  charInput.type = 'text';
  charInput.value = ch;
  charInput.autocomplete = 'off';
  charInput.placeholder = '单字';
  charInput.setAttribute('aria-label', '对应文字');
  let label = elem('label', 'spread', '对应文字');
  label.append(charInput);
  const submit = btn('保存并继续', () => commit(true), 'strong'),
    one = btn('保存并返回', () => commit(false));
  const drawToggle = btn('在这里写', () => setMode('draw')),
    photoToggle = btn('从照片框选', () => setMode('image'));
  tabs.append(
    drawToggle,
    photoToggle,
    btn('整页采字', () => sheetDialog())
  );
  right.append(label, peek, status, extra);
  holder.append(board, right);
  body.append(tabs, chips, holder, elem('div', 'spacer'), tools);
  function choose(c) {
    ch = c;
    charInput.value = c;
    preview();
    showChips();
  }
  function showChips() {
    let needed = Paper.missing(visibleDraftText(), book);
    chips.replaceChildren();
    chips.hidden = !needed.length;
    for (let x of needed.slice(0, 100)) chips.append(btn(x.c, () => choose(x.c), ch === x.c ? 'on' : ''));
    want.textContent = ch ? '已有 ' + (book[ch]?.length || 0) + ' 份“' + ch + '”的写法' : '';
  }
  function preview() {
    newPaths = null;
    tracePreview = null;
    let c = [...ch.trim()];
    if (c.length === 1) {
      try {
        let ps =
          mode === 'draw'
            ? rows
            : img && rect
              ? PenCapture.sample(img.img, rect, null, thresh, ch, {
                  refine,
                  onTrace: (paths, w, h) => {
                    tracePreview = { paths, w, h };
                  },
                })
              : null;
        if (ps?.length) newPaths = PenCapture.vector(ps, ch);
      } catch (e) {}
    }
    peek.replaceChildren();
    let can = glyphCanvas(newPaths ? { p: newPaths } : null, 260);
    can.id = 'capturePreview';
    peek.append(can);
    if (mode === 'image' && tracePreview && img && rect) {
      const [x, y, a, b] = rect,
        { paths, w, h } = tracePreview;
      const lab = elem('label', 'check'),
        toggle = elem('input'),
        crop = elem('canvas');
      toggle.type = 'checkbox';
      toggle.checked = traceOn;
      toggle.id = 'previewCaptureLines';
      lab.append(toggle, document.createTextNode('在原照上核对轨迹'));
      const z = 360 / Math.max(w, h);
      crop.id = 'captureCloseup';
      crop.width = Math.round(w * z);
      crop.height = Math.round(h * z);
      const ctx = crop.getContext('2d');
      function review() {
        ctx.drawImage(img.src, x, y, a - x, b - y, 0, 0, crop.width, crop.height);
        if (!traceOn) return;
        ctx.lineWidth = 3;
        ctx.lineJoin = ctx.lineCap = 'round';
        ctx.strokeStyle = '#f23920';
        for (let p of paths) {
          ctx.beginPath();
          for (let [u, v] of p) ctx.lineTo(((u - 3.5) / w) * crop.width, ((v - 3.5) / h) * crop.height);
          ctx.stroke();
        }
      }
      toggle.onchange = () => {
        traceOn = toggle.checked;
        review();
      };
      peek.append(lab, crop);
      review();
    }
    submit.disabled = one.disabled = !newPaths;
    status.textContent = !ch
      ? '在上方输入照片或画板中对应的一个字。'
      : c.length !== 1
        ? '每次只录入一个字符。'
        : newPaths
          ? '预览提取的单线。确认笔画完整后再保存。'
          : mode === 'draw'
            ? '请写在虚线内。每次抬笔会保留为独立一笔。'
            : rect
              ? '没有提取到清晰笔迹。请缩小选框或调整取墨。'
              : '在照片上拖一个框，圈住单个字的全部笔画。';
  }
  function setMode(next) {
    mode = next;
    drag = null;
    rect = null;
    extra.replaceChildren();
    board.replaceChildren();
    tools.replaceChildren();
    extra.replaceChildren();
    drawToggle.classList.toggle('on', mode === 'draw');
    photoToggle.classList.toggle('on', mode === 'image');
    if (mode === 'draw') drawBoard();
    else imageBoard();
    preview();
  }
  function drawBoard() {
    let cv = elem('canvas');
    cv.width = cv.height = 610;
    cv.id = 'penCanvas';
    let ctx = cv.getContext('2d');
    view = cv;
    function show() {
      ctx.clearRect(0, 0, 610, 610);
      ctx.strokeStyle = '#d2e1d7';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([9, 9]);
      ctx.strokeRect(30, 30, 550, 550);
      ctx.beginPath();
      ctx.moveTo(30, 305);
      ctx.lineTo(580, 305);
      ctx.moveTo(305, 30);
      ctx.lineTo(305, 580);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = '#16282a';
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.lineWidth = 14;
      for (let p of rows) {
        ctx.beginPath();
        ctx.moveTo(...p[0]);
        for (let i = 1; i < p.length; i++) ctx.lineTo(...p[i]);
        if (p.length === 1) ctx.lineTo(p[0][0] + 1, p[0][1] + 2);
        ctx.stroke();
      }
    }
    cv.onpointerdown = (e) => {
      e.preventDefault();
      if (drag != null) return;
      drag = e.pointerId;
      cv.setPointerCapture(drag);
      rows.push([pointAt(e, cv)]);
      show();
    };
    cv.onpointermove = (e) => {
      if (e.pointerId !== drag) return;
      let p = rows.at(-1);
      for (let ev of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) {
        let q = pointAt(ev, cv);
        if (PenModel.dist(p.at(-1), q) >= 1.3) p.push(q);
      }
      show();
    };
    cv.onpointerup = cv.onpointercancel = (e) => {
      if (e.pointerId !== drag) return;
      let p = rows.at(-1);
      if (p.length === 1) p.push([p[0][0] + 4, p[0][1] + 7]);
      drag = null;
      show();
      preview();
    };
    tools.append(
      btn('撤销一笔', () => {
        rows.pop();
        show();
        preview();
      }),
      btn('重写', () => {
        rows = [];
        show();
        preview();
      }),
      elem('small', '', '可用鼠标、触控笔或手指书写')
    );
    board.append(cv);
    show();
    view.repaint = show;
  }
  function imageBoard() {
    function openPhoto() {
      pickImage((p) => {
        img = p;
        rect = null;
        setMode('image');
      });
    }
    if (!img) {
      let blk = elem('div', 'drop'),
        el = elem('div');
      el.append(
        btn('选择手写照片', openPhoto, 'strong'),
        elem('p', '', '支持一张照片上写多个字。每保存一个字后，继续圈选下一个。')
      );
      blk.append(el);
      board.append(blk);
      return;
    }
    let cv = elem('canvas');
    cv.width = img.src.width;
    cv.height = img.src.height;
    let ctx = cv.getContext('2d');
    view = cv;
    function show() {
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img.src, 0, 0);
      if (rect) {
        let [x, y, a, b] = rect;
        ctx.fillStyle = '#001d2355';
        ctx.beginPath();
        ctx.rect(0, 0, cv.width, cv.height);
        ctx.rect(x, y, a - x, b - y);
        ctx.fill('evenodd');
        ctx.strokeStyle = '#0f8665';
        ctx.lineWidth = Math.max(cv.width, cv.height) / 430;
        ctx.strokeRect(x, y, a - x, b - y);
      }
    }
    let start = null;
    cv.onpointerdown = (e) => {
      e.preventDefault();
      if (drag !== null) return;
      drag = e.pointerId;
      cv.setPointerCapture(drag);
      start = pointAt(e, cv);
      rect = null;
      show();
    };
    cv.onpointermove = (e) => {
      if (drag !== e.pointerId) return;
      let [x, y] = pointAt(e, cv);
      rect = [Math.min(start[0], x), Math.min(start[1], y), Math.max(start[0], x), Math.max(start[1], y)];
      show();
    };
    cv.onpointerup = cv.onpointercancel = (e) => {
      if (drag !== e.pointerId) return;
      drag = null;
      preview();
    };
    board.append(cv);
    tools.append(
      btn('换张照片', openPhoto),
      btn('清除选框', () => {
        rect = null;
        show();
        preview();
      }),
      elem('small', '', '只框一个字，排除相邻笔画和表格线。')
    );
    let refineLabel = elem('label', 'check'),
      smooth = elem('input');
    smooth.type = 'checkbox';
    smooth.id = 'refineCapture';
    smooth.checked = refine;
    smooth.onchange = () => {
      refine = smooth.checked;
      preview();
    };
    refineLabel.append(smooth, document.createTextNode('沿墨迹修整线头和弯折'));
    extra.append(
      adjustLevel((v) => {
        thresh = v;
        preview();
      }),
      refineLabel
    );
    show();
    view.repaint = show;
  }
  function commit(again) {
    if (!newPaths) return;
    let old = ch;
    addShape(old, newPaths);
    rebuild();
    persist();
    render();
    if (!again) {
      closeDlg();
      return;
    }
    rows = [];
    rect = null;
    if (view?.repaint) view.repaint();
    let m = Paper.missing(visibleDraftText(), book);
    choose(m[0]?.c || old);
    toast('已保存“' + old + '”的第 ' + book[old].length + ' 份写法');
  }
  charInput.oninput = () => {
    ch = charInput.value.trim();
    preview();
    showChips();
  };
  charInput.onchange = () => {
    choose([...charInput.value.trim()][0] || '');
  };
  foot(want, btn('返回', closeDlg), one, submit);
  setMode(mode);
  showChips();
}

const updatedSheets = [];
function validJob(j) {
  return (
    j &&
    typeof j.name === 'string' &&
    j.name.length < 160 &&
    Array.isArray(j.cells) &&
    j.cells.length > 0 &&
    j.cells.length <= 120 &&
    j.cells.every((c) => typeof c === 'string' && [...c].length === 1 && c.trim())
  );
}
function codeFor(a) {
  let v = 2166136261;
  for (let ch of a.join('')) v = Math.imul(v ^ ch.codePointAt(0), 16777619);
  return (v >>> 0).toString(36).toUpperCase().padStart(7, '0').slice(-5);
}
function makeJobs(chars, n = 1) {
  let set = [...new Set(chars.filter((c) => c.trim()))],
    pages = [],
    ps = Math.floor(120 / n);
  for (let i = 0; i < set.length; i += ps) {
    let cells = set.slice(i, i + ps).flatMap((c) => Array(n).fill(c));
    pages.push({
      name: '采字 ' + codeFor(cells) + ' · ' + (pages.length + 1) + ' / ' + Math.ceil(set.length / ps),
      cells,
    });
  }
  return pages;
}

function sameSheet(a, b) {
  return a.name === b.name && a.cells.join('') === b.cells.join('');
}
function listedSheets(jobs) {
  return jobs.slice();
}

function importShownSheet(jobs, idx) {
  if (!jobs[idx]) return gridDialog();
  if (!listedSheets(state.jobs).some((j) => sameSheet(j, jobs[idx]))) rememberJobs(jobs);
  gridDialog(listedSheets(state.jobs).findIndex((j) => sameSheet(j, jobs[idx])));
}

function firstUnfinished(jobs, library) {
  return Math.max(
    0,
    jobs.findIndex((job) => job.cells.some((c) => !library[c]?.length))
  );
}
function rememberJobs(pages) {
  let names = new Set(pages.map((p) => p.name));
  state.jobs = pages.concat(state.jobs.filter((j) => !names.has(j.name)));
  persist();
}
function sheetDialog(which = '') {
  let body = dialog(
    '制作 A4 采字纸',
    '在提示字下面写下你的笔迹。每页最多 120 格，写完后用「导入采字纸」提取整页。',
    true
  );
  let panel = elem('div', 'gridPreview'),
    a = elem('div'),
    preview = elem('div'),
    sel = elem('select'),
    times = elem('select'),
    custom = elem('textarea'),
    data = elem('p', 'info'),
    page = elem('span', 'minor'),
    tools = elem('div', 'flex'),
    idx = 0,
    jobs = [];
  for (let [label, value] of [
    [state.paged ? '所选页面中未收录的字' : '当前文字中未收录的字', 'current'],
    ['当前文稿缺字 · 按频次', 'full'],
    ['当前文字中只有一种写法的字', 'single'],
    ['当前文字中所有字符', 'all'],
    ['自选文字', 'custom'],
  ])
    sel.add(new Option(label, value));
  if (state.paged) sel.add(new Option('原第 ' + state.paged.current + ' 页中未收录的字', 'page'));
  sel.value =
    which ||
    (!visibleDraftText().trim()
      ? 'custom'
      : state.paged && docView.missing.length
        ? 'page'
        : Paper.missing(visibleDraftText(), book).length
          ? 'current'
          : 'single');
  for (let i of [1, 2, 3]) times.add(new Option('每字写 ' + i + ' 次', i));
  sel.setAttribute('aria-label', '选择采字内容');
  times.setAttribute('aria-label', '重复次数');
  let bar = elem('div', 'findbar');
  bar.append(sel, times);
  custom.placeholder = '粘贴文字。重复字符会自动合并。';
  custom.style.height = '115px';
  custom.style.margin = '0 0 12px';
  let print = btn('打印采字纸', () => printJobs(jobs), 'strong'),
    save = btn('下载采字包', async () => {
      if (!jobs.length) return;
      rememberJobs(jobs);
      let archive = new DeskArchive();
      archive.file('采字顺序.json', JSON.stringify({ inkSheets: 1, jobs }));
      for (let job of jobs)
        archive.file(
          '采字纸-' + job.name.replace(/[\\/:*?"<>|]/g, '-') + '.svg',
          PenCapture.sheet(job.cells, job.name)
        );
      let html =
        '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><title>我的笔迹 · 采字纸</title><style>body{background:#e8ece8;margin:0}svg{display:block;width:210mm;height:297mm;margin:10mm auto;background:white;break-after:page}svg:last-child{break-after:auto}@page{size:A4 portrait;margin:0}@media print{body{background:white}svg{margin:0}}</style><body>' +
        jobs.map((j) => PenCapture.sheet(j.cells, j.name)).join('') +
        '</body></html>';
      archive.file('打印采字纸.html', html);
      try {
        download(
          await archive.generateAsync({ type: 'blob', compression: 'DEFLATE' }),
          '采字纸-' + codeFor(jobs.flatMap((j) => j.cells)) + '.zip'
        );
        ExportPrefs.notice('采字包已生成，包含打印页和导入顺序');
      } catch (e) {
        toast(e.message);
      }
    });
  function redraw() {
    let list = [];
    if (sel.value === 'full')
      list = Paper.missing(visibleDraftText(), book)
        .sort((a, b) => b.n - a.n)
        .map((t) => t.c);
    else if (sel.value === 'page')
      list = Paper.missing(visiblePageText(selectedSources(state.paged)[pgIndex]), book).map((t) => t.c);
    else if (sel.value === 'current') list = Paper.missing(visibleDraftText(), book).map((t) => t.c);
    else if (sel.value === 'single') list = [...visibleDraftText()].filter((ch) => book[ch]?.length === 1);
    else list = [...(sel.value === 'all' ? visibleDraftText() : custom.value)];
    custom.hidden = sel.value !== 'custom';
    jobs = makeJobs(list, +times.value);
    idx = 0;
    let n = jobs.reduce((s, j) => s + j.cells.length, 0);
    data.textContent = n
      ? n / +times.value + ' 种字符，合计 ' + n + ' 格，共 ' + jobs.length + ' 张 A4。'
      : sel.value === 'custom'
        ? '请在上方粘贴想采集的文字。'
        : '当前选择没有需要采集的字符，可切换采字范围。';

    print.disabled = save.disabled = !n;
    show();
  }
  let prev = btn(
      '上一张',
      () => {
        idx--;
        show();
      },
      'small'
    ),
    next = btn(
      '下一张',
      () => {
        idx++;
        show();
      },
      'small'
    );
  function show() {
    let j = jobs[idx];
    preview.innerHTML = j ? PenCapture.sheet(j.cells, j.name) : '';
    page.textContent = j ? j.name : '';
    prev.disabled = !idx;
    next.disabled = idx >= jobs.length - 1;
    tools.hidden = !j;
  }
  tools.append(prev, page, next);
  a.append(
    bar,
    custom,
    data,
    elem('div', 'spacer'),
    tools,
    elem(
      'p',
      'desc',
      '先保存采字包，再按 A4 实际大小打印。拍照时保持纸面平整、四个黑方块完整可见。整页导入时按纸上的编号选择对应页。'
    ),
    elem('p', 'smallnote', '采字包附带字序文件，换设备也可批量导入。只有选定收录的笔迹才会加入字库。')
  );
  panel.append(a, preview);
  body.append(panel);
  sel.onchange = times.onchange = custom.oninput = redraw;
  foot(
    btn('导入采字纸照片', () => importShownSheet(jobs, idx), 'left'),
    save,
    print
  );
  redraw();
}
function printJobs(jobs) {
  if (!jobs.length) return;
  rememberJobs(jobs);
  let area = $('printArea');
  area.innerHTML = jobs.map((j) => PenCapture.sheet(j.cells, j.name)).join('');
  closeDlg();
  requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
}
function gridDialog(jobIndex) {
  if (jobIndex == null) jobIndex = firstUnfinished(state.jobs, book);

  let body = dialog(
    '导入采字纸照片',
    '根据纸上编号选择对应页，核对四个定位方块，再检查每格的单线笔迹。',
    true
  );
  let options = elem('select'),
    bar = elem('div', 'findbar'),
    box = elem('div', 'gridImport'),
    board = elem('div', 'board'),
    aside = elem('div', 'rightBox'),
    notice = elem('p', 'minor'),
    info = elem('p', 'info'),
    input = elem('input'),
    cv = null,
    img = null,
    quad = null,
    selected = -1,
    threshold = 1,
    got = 0;
  input.type = 'file';
  input.accept = '.json,application/json';
  input.hidden = true;
  let menuJobs = [];
  function refresh() {
    menuJobs = listedSheets(state.jobs);
    options.replaceChildren();
    for (let [i, j] of menuJobs.entries())
      options.add(
        new Option(
          j.name +
            ' · ' +
            j.cells.slice(0, 5).join('') +
            '…' +
            (j.cells.every((c) => book[c]?.length) ? '  已收齐' : ''),
          String(i)
        )
      );
    if (menuJobs.length) options.selectedIndex = Math.min(jobIndex, menuJobs.length - 1);
    options.disabled = !menuJobs.length;
    notice.textContent = menuJobs.length
      ? '按纸张右上角编号选页。绿色圆圈可拖到黑方块中心。'
      : '可以先制作采字纸，或导入采字包中的「采字顺序.json」。';
  }
  input.onchange = async () => {
    try {
      let t = JSON.parse(await input.files[0].text());
      if (t.inkSheets !== 1 || !Array.isArray(t.jobs) || !t.jobs.length || !t.jobs.every(validJob))
        throw Error('请选择采字包中的采字顺序文件');
      rememberJobs(t.jobs);
      jobIndex = 0;
      refresh();
      draw();
      toast('已载入 ' + t.jobs.length + ' 页字序');
    } catch (e) {
      toast(e.message);
    } finally {
      input.value = '';
    }
  };
  let choose = () =>
      pickImage((photo) => {
        img = photo;
        locate();
      }),
    load = btn('选择照片', choose, 'strong wideBtn'),
    review = btn('查看提取结果', scan, 'strong');
  function draw() {
    let job = menuJobs[options.selectedIndex];
    review.disabled = !img || !job;
    if (!img || !quad) return;
    let ctx = cv.getContext('2d');
    ctx.drawImage(img.src, 0, 0);
    let trans;
    try {
      trans = PenCapture.project(quad);
    } catch (e) {
      review.disabled = true;
      return;
    }
    let scale = Math.max(cv.width, cv.height) / 780;
    if (job) {
      ctx.lineWidth = 0.97 * scale;
      ctx.strokeStyle = '#238e75af';
      for (let i = 0; i < job.cells.length; i++) {
        let [x, y, t, b] = PenCapture.cell(i);
        ctx.beginPath();
        ctx.moveTo(...trans(x, y));
        ctx.lineTo(...trans(t, y));
        ctx.lineTo(...trans(t, b));
        ctx.lineTo(...trans(x, b));
        ctx.closePath();
        ctx.stroke();
      }
    }
    for (let [i, [x, y]] of quad.entries()) {
      ctx.lineWidth = 2.3 * scale;
      ctx.strokeStyle = '#099a78';
      ctx.fillStyle = '#3eede341';
      ctx.beginPath();
      ctx.arc(x, y, 16 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - 10 * scale, y);
      ctx.lineTo(x + 10 * scale, y);
      ctx.moveTo(x, y - 10 * scale);
      ctx.lineTo(x, y + 10 * scale);
      ctx.stroke();
    }
  }
  function locate() {
    let z = PenCapture.findMarkers(img.img);
    quad = z.quad;
    got = z.found;
    board.replaceChildren();
    cv = elem('canvas');
    cv.width = img.src.width;
    cv.height = img.src.height;
    board.append(cv);
    load.textContent = '重新选择照片';
    info.textContent = '识别到 ' + got + ' / 4 个定位点。请核对绿色边框是否围住书写区，避免框到提示字。';
    cv.onpointerdown = (e) => {
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      let p = pointAt(e, cv),
        d = quad.map((a) => PenModel.dist(a, p));
      selected = d.indexOf(Math.min(...d));
      if (Math.min(...d) > Math.max(cv.width, cv.height) * 0.17) selected = -1;
    };
    cv.onpointermove = (e) => {
      if (selected < 0) return;
      quad[selected] = pointAt(e, cv);
      draw();
    };
    cv.onpointerup = cv.onpointercancel = () => (selected = -1);
    draw();
  }
  async function scan() {
    let job = menuJobs[options.selectedIndex];
    if (!img || !job) return;
    try {
      let map = PenCapture.project(quad),
        samples = [];
      review.disabled = true;
      for (let i = 0; i < job.cells.length; i++) {
        let ch = job.cells[i],
          paths = PenCapture.sample(img.img, PenCapture.cell(i), map, threshold, ch),
          p = null;
        if (paths)
          try {
            p = PenCapture.vector(paths, ch);
          } catch (e) {}
        samples.push({ ch, p, on: !!p });
        if (i % 12 === 0) {
          review.textContent = '提取 ' + (i + 1) + ' / ' + job.cells.length;
          await new Promise((r) => requestAnimationFrame(r));
          if (!$('dialog').open || !body.contains(box)) return;
        }
      }
      function reviewGrid() {
        let b = dialog(
            '逐格核对原样',
            job.name + ' · 点击可排除不清晰或写错的格子。未选中的字不会加入笔迹库。',
            true
          ),
          tiles = elem('div', 'tilegrid'),
          cnt = elem('span', 'muted left');
        let add = btn(
          '收录所选笔迹',
          () => {
            let k = 0;
            for (let s of samples)
              if (s.on && s.p) {
                addShape(s.ch, s.p);
                k++;
              }
            rebuild();
            persist();
            render();
            closeDlg();
            setTimeout(() => toast('已收录 ' + k + ' 份原样'), 60);
          },
          'strong'
        );
        let refresh = () => {
          let n = samples.filter((q) => q.on).length;
          cnt.textContent = '已选 ' + n + ' / ' + samples.length + ' 格';
          add.disabled = !n;
        };
        for (let [i, s] of samples.entries()) {
          let b = btn(
            '',
            () => {
              s.on = !s.on;
              b.classList.toggle('off', !s.on);
              b.setAttribute('aria-pressed', s.on);
              refresh();
            },
            'tile' + (!s.on ? ' off' : '')
          );
          b.disabled = !s.p;
          b.append(glyphCanvas(s.p ? { p: s.p } : null));
          let label = elem('div', 'meta');
          label.append(elem('b', '', s.ch), elem('span', '', s.p ? '第 ' + (i + 1) + ' 格' : '无笔画'));
          b.append(label);
          tiles.append(b);
        }
        b.append(tiles);
        refresh();
        foot(
          cnt,
          btn('重新定位', () => {
            review.disabled = false;
            review.textContent = '查看提取结果';
            let b = dialog('导入采字纸照片', '调整四角或取墨后重新提取。', true);
            b.append(bar, box);
            foot(
              btn('制作采字纸', () => sheetDialog(), 'left'),
              btn('取消', closeDlg),
              review
            );
            draw();
          }),
          add
        );
      }
      reviewGrid();
    } catch (e) {
      toast(e.message);
      review.disabled = false;
      review.textContent = '查看提取结果';
    }
  }
  options.onchange = draw;
  bar.append(
    options,
    btn('载入字序文件', () => input.click()),
    input
  );
  options.setAttribute('aria-label', '选择采字纸编号');
  let drop = elem('div', 'drop');
  drop.append(btn('选择完整采字纸照片', choose));
  board.append(drop);
  aside.append(
    notice,
    elem('div', 'spacer'),
    load,
    adjustLevel((t) => {
      threshold = t;
    }),
    btn(
      '自动定位四角',
      () => {
        if (img) locate();
      },
      'wideBtn'
    ),
    info
  );
  box.append(board, aside);
  body.append(bar, box);
  refresh();
  draw();
  foot(
    btn('制作采字纸', () => sheetDialog(), 'left'),
    btn('取消', closeDlg),
    review
  );
}

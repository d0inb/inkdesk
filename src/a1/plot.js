// Use the exact same SVG bands as the editor, without re-typesetting the page.
(() => {
  'use strict';
  const waiting = new Map(),
    native =
      location.origin === 'https://inkdesk-blank.local' &&
      location.pathname === '/index.html' &&
      window.chrome?.webview;
  let seq = 0;
  if (native)
    native.addEventListener('message', (ev) => {
      const m = ev.data;
      if (m?.type !== 'InkA1') return;
      const q = waiting.get(m.id);
      if (!q) return;
      clearTimeout(q.timer);
      waiting.delete(m.id);
      if (m.ok) q.ok(m);
      else q.fail(Error(m.message || '没有完成操作，请重试。'));
    });
  function request(command, args = {}) {
    return new Promise((ok, fail) => {
      if (!native) return fail(Error('请用 Windows 桌面版连接打印机。'));
      const id = 'a1-' + Date.now() + '-' + ++seq;
      // A native modal may stay open while its owner checks the printer. It has no network deadline.
      const timer =
        command === 'pair'
          ? null
          : setTimeout(
              () => {
                waiting.delete(id);
                fail(
                  Error(
                    command === 'upload' ? '传卡结果未知，请先核对存储卡。' : '连接超时，请检查打印机和网络。'
                  )
                );
              },
              command === 'upload' ? 270000 : 45000
            );
      waiting.set(id, { ok, fail, timer });
      try {
        native.postMessage('InkA1:' + JSON.stringify({ id, command, ...args }));
      } catch (e) {
        waiting.delete(id);
        clearTimeout(timer);
        fail(Error('没有连上桌面端，请重开排版台。'));
      }
    });
  }
  function assemble(page, cfg, number) {
    if (!page?.items?.length || !page.penRuns) throw Error('本页没有可写的笔迹，请返回排版台检查正文。');
    if (!page.fit) throw Error('本页有笔迹越界。请返回排版台调整留白或页面比例。');
    const actual = page.items.filter((g) => !g.rule && !g.omitted && !page.rows?.[g.row]?.omitted);
    const gaps = actual.filter((g) => g.miss).length;
    const runs = actual.reduce((n, g) => n + (g.miss ? 0 : g.paths.length), 0);
    const parts = SheetBands.gapParts(page, cfg, true).map((b) => {
      const paths = InkA1Engine.parse(b.svg, b.top);
      if (paths.length !== b.runs) throw Error('分段笔数与原稿不符，请重新排版。');
      return { index: b.index, part: b.index ? 'lower' : 'upper', offset: b.top, cut: b.cut, paths };
    });
    if (!parts.length || !runs || parts.reduce((s, b) => s + b.paths.length, 0) !== runs)
      throw Error('分段后笔数不一致，已停止导出。');
    return { number, runs, gaps, parts, cut: parts[0].cut };
  }
  function generate(job, bands, calib) {
    const files = bands.map((b) => {
      const f = InkA1Engine.make(b.paths, {
        page: job.number,
        part: b.part,
        offset: b.offset,
        cut: b.cut,
        ...calib,
        feed: 8000,
      });
      if (f.text.length > 16 * 1024 * 1024) throw Error('单段超过 16 MiB，请减少本页笔迹。');
      return { ...f, top: b.offset, part: b.part };
    });
    if (!files.length) throw Error('请至少选一段。');
    return files;
  }
  function guide(job, files, c) {
    return (
      [
        'A1 装笔书写  /  第 ' + job.number + ' 页  /  竖向 A4',
        '',
        '落笔 Z ' + c.down + ' mm    抬笔 Z ' + c.up + ' mm    进给 8000 mm/min',
        '分界距原纸顶 ' + job.cut.toFixed(3) + ' mm。上下段各自对位，分别在 A1 屏幕上手动启动。',
        ...files.map(
          (f) =>
            f.name +
            '    ' +
            f.strokes +
            ' 笔    ' +
            (f.part === 'upper' ? '对准纸张左上角' : '沿左边缘距原纸顶 ' + f.top.toFixed(3) + ' mm')
        ),
        job.gaps ? '本页留出 ' + job.gaps + ' 处缺字。' : '',
        '',
        '先用废纸试写。确认机器冷却、Z 基准有效，笔尖抬起后与纸面分离，落笔轻触纸面，全程避开夹具。',
        '纸张方向保持不变。上段结束并完全停稳后，移动同一张纸，将抬起的笔尖重新对准下段起点。不要连续运行两段。',
      ].join('\r\n') + '\r\n'
    );
  }
  function renderPaper(cv, job, selected, pen) {
    cv.width = 1260;
    cv.height = 1782;
    const c = cv.getContext('2d');
    c.scale(6, 6);
    c.fillStyle = 'white';
    c.fillRect(0, 0, 210, 297);
    if (!job) return;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.lineWidth = Math.max(0.29, pen);
    for (const p of job.parts) {
      const live = selected.has(p.index);
      c.strokeStyle = live ? '#192f2b' : '#cbd4d1';
      c.beginPath();
      for (const path of p.paths) {
        c.moveTo(...path[0]);
        for (let j = 1; j < path.length; j++) c.lineTo(...path[j]);
      }
      c.stroke();
    }
    c.strokeStyle = '#09826e';
    c.lineWidth = 0.47;
    c.setLineDash([2.3, 1.9]);
    c.beginPath();
    c.moveTo(0, job.cut);
    c.lineTo(210, job.cut);
    c.stroke();
    c.fillStyle = '#09826e';
    for (const x of [0, 205]) c.fillRect(x, job.cut - 0.85, 5, 1.7);
  }

  // Read only this editor's numbered pen-path pairs. No ZIP member is written to disk.
  async function readBands(files) {
    const list = [...files],
      pages = new Map(),
      decoder = new TextDecoder('utf-8', { fatal: true });
    const bad = () => {
      throw Error('请选择排版台导出的「行间分段」ZIP 或 P01_1_UPPER.svg 这样的分段文件。');
    };
    const safe = (yes) => {
      if (!yes) bad();
    };
    const crcTable = Array.from({ length: 256 }, (_, n) => {
      for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
      return n >>> 0;
    });
    function add(name, raw) {
      const m = /^P(0[1-9]|[1-9]\d{1,4})_([12])_(UPPER|LOWER)\.svg$/i.exec(name);
      safe(m && (m[2] === '1') === (m[3].toUpperCase() === 'UPPER'));
      const n = +m[1],
        index = +m[2] - 1,
        svg = decoder.decode(raw),
        tag = svg.match(/cut from paper top: (\d+\.\d{3}) mm/);
      safe(tag);
      const cut = Number(tag[1]),
        top = index ? cut : 0;
      const job = pages.get(n) || { number: n, bands: [], cut };
      safe(job.cut === cut && !job.bands.some((b) => b.index === index));
      safe(svg.includes('| ' + (index ? '2_LOWER' : '1_UPPER') + ' |'));
      const pen = Number(svg.match(/stroke-width="([0-9.]+)"/)?.[1]);
      safe(pen >= 0.15 && pen <= 0.8 && (!job.pen || job.pen === pen));
      job.pen = pen;
      job.bands.push({ index, top, svg });
      pages.set(n, job);
    }
    safe(list.length > 0 && list.length <= 600 && list.reduce((s, f) => s + f.size, 0) <= 48 * 1024 * 1024);
    if (list.length === 1 && /\.zip$/i.test(list[0].name)) {
      const file = new Uint8Array(await list[0].arrayBuffer()),
        v = new DataView(file.buffer),
        end = file.length - 22;
      const u = (i) => v.getUint16(i, true),
        l = (i) => v.getUint32(i, true);
      safe(
        end >= 0 &&
          l(end) === 0x06054b50 &&
          u(end + 20) === 0 &&
          !u(end + 4) &&
          !u(end + 6) &&
          u(end + 8) === u(end + 10)
      );
      let p = l(end + 16),
        total = 0;
      const central = p;
      safe(central + l(end + 12) === end && u(end + 10) <= 1000);
      for (let k = 0; k < u(end + 10); k++) {
        safe(p + 46 <= end && l(p) === 0x02014b50);
        const size = l(p + 24),
          len = l(p + 20),
          method = u(p + 10),
          crc = l(p + 16),
          h = l(p + 42),
          name = decoder.decode(file.subarray(p + 46, p + 46 + u(p + 28)));
        safe(
          (u(p + 8) & ~0x806) === 0 &&
            h + 30 <= central &&
            l(h) === 0x04034b50 &&
            u(h + 8) === method &&
            u(h + 6) === u(p + 8)
        );
        safe(l(h + 14) === crc && l(h + 18) === len && l(h + 22) === size);
        const a = h + 30 + u(h + 26) + u(h + 28);
        safe(a + len <= central && decoder.decode(file.subarray(h + 30, h + 30 + u(h + 26))) === name);
        p += 46 + u(p + 28) + u(p + 30) + u(p + 32);
        const guideFile = /^P\d+_ALIGNMENT\.txt$/i.test(name);
        safe(
          (guideFile || /\.svg$/i.test(name)) &&
            size > 0 &&
            size <= 5 * 1024 * 1024 &&
            (total += size) <= 64 * 1024 * 1024
        );
        const data = file.subarray(a, a + len);
        let raw = data;
        if (method === 8) {
          const stream = new Blob([data])
            .stream()
            .pipeThrough(new DecompressionStream('deflate-raw'))
            .getReader();
          raw = new Uint8Array(size);
          let at = 0;
          try {
            for (;;) {
              let r = await stream.read();
              if (r.done) break;
              safe(at + r.value.length <= size);
              raw.set(r.value, at);
              at += r.value.length;
            }
            safe(at === size);
          } finally {
            await stream.cancel().catch(() => {});
          }
        } else safe(method === 0 && size === len);
        let c = -1;
        for (const x of raw) c = (c >>> 8) ^ crcTable[(c ^ x) & 255];
        if (~c >>> 0 !== crc) throw Error('分段包校验失败，请重新导出。');
        if (!guideFile) add(name, raw);
      }
      safe(p === end);
    } else
      for (const f of list) {
        safe(/\.svg$/i.test(f.name) && f.size <= 5 * 1024 * 1024);
        add(f.name, new Uint8Array(await f.arrayBuffer()));
      }
    safe(pages.size);
    return [...pages.values()].sort((a, b) => a.number - b.number);
  }
  function importedPage(ref) {
    const parts = ref.bands
      .map((b) => ({
        index: b.index,
        part: b.index ? 'lower' : 'upper',
        cut: ref.cut,
        offset: b.top,
        paths: InkA1Engine.parse(b.svg, b.top),
      }))
      .sort((a, b) => a.index - b.index);
    return {
      parts,
      number: ref.number,
      gaps: 0,
      cut: ref.cut,
      pen: ref.pen,
      runs: parts.reduce((n, p) => n + p.paths.length, 0),
    };
  }

  function openPlot() {
    render();
    const slot = state.paged,
      view = docView || { empty: true, pages: [] },
      cfg = view.cfg || { pen: 0.35 },
      original = Math.max(0, Number(pgIndex) || 0);
    let total = view.pages?.length || 0,
      imports = null;
    const b = dialog('A1 写字', '保留本页原笔迹，按行间空隙分段。', true),
      d = $('dialog');
    d.dataset.view = 'a1';
    b.className = '';
    let pos = original,
      job = null,
      selected = new Set(),
      live = true,
      busy = false,
      linked = '',
      ready = false,
      profileLoaded = false,
      confirming = false,
      done = false;
    b.innerHTML =
      '<div class="a1Grid"><div class="a1Stage"><div class="a1Page"><button id="a1Prev" aria-label="预览上一页">' +
      icon('left') +
      '</button><select id="a1Page" aria-label="选择书写页"></select><button id="a1Next" aria-label="预览下一页">' +
      icon('right') +
      '</button></div>' +
      '<canvas id="a1Paper" aria-label="整页笔迹和分段位置"></canvas><small id="a1Cut"></small><div class="a1Sources"><button id="a1Import" title="打开行间分段 ZIP 或上下段 SVG">打开分段稿</button><button id="a1Revert" hidden>回到当前文稿</button><input type="file" accept=".svg,.zip" id="a1Read" hidden multiple></div></div>' +
      '<div class="a1Controls"><section><div class="a1Line"><h3>书写分段</h3><span id="a1Count"></span></div><div class="a1Choices" id="a1Parts"></div>' +
      '<label class="a1Permit" hidden><input type="checkbox" id="a1Permit"><span id="a1PermitText"></span></label><div class="a1Note" id="a1Error" data-type="error" role="alert"></div></section>' +
      '<section><div class="a1Line"><h3>笔尖高度</h3><span>绝对 Z · 毫米</span></div><div class="a1Fields">' +
      '<label>落笔<input type="number" min="0" max="256" step="0.001" id="a1Down" placeholder="实测值"></label>' +
      '<label>抬笔<input type="number" min="0" max="256" step="0.001" id="a1Up" placeholder="实测值"></label></div>' +
      '<p class="a1Help">换笔或调整笔架后，请先复核高度。进给为 8,000 mm/min。</p></section>' +
      '<section><div class="a1Line"><h3>拓竹 A1 · 存储卡</h3><span class="a1Tag" id="a1Tag">未检查</span></div>' +
      '<div class="a1Connect" id="a1Connect"><input hidden id="a1Ip" type="text" placeholder="打印机局域网 IP" aria-label="打印机地址" autocomplete="off" spellcheck="false" maxlength="15"><button id="a1Test" hidden>检查连接</button><button id="a1Pair" disabled>配对我的 A1</button></div>' +
      '<div id="a1Status" class="a1Note" aria-live="polite"></div><div class="a1Prompt" id="a1Prompt" hidden></div></section></div></div>';
    const back = btn('返回编辑', closeDlg),
      save = btn('导出文件', saveFiles),
      send = btn('上传到卡', sendFiles, 'strong');
    save.id = 'a1Save';
    send.id = 'a1Send';
    back.id = 'a1Back';
    const caption = elem('div', 'a1Caption', '仅传到存储卡。每段对位后，在 A1 屏幕上手动启动。');
    foot(back, caption, save, send);
    const pageEl = $('a1Page'),
      down = $('a1Down'),
      up = $('a1Up'),
      ip = $('a1Ip'),
      permit = $('a1Permit'),
      test = $('a1Test'),
      pair = $('a1Pair'),
      status = $('a1Status');
    const key = 'inkdesk-blank.a1.calibration.blank.v1';
    const number = (i) => (imports ? imports[i].number : slot ? slot.selected[i] : i + 1);
    function options() {
      total = imports ? imports.length : view.empty ? 0 : view.pages?.length || 0;
      pageEl.replaceChildren();
      if (!total) pageEl.add(new Option('暂无文稿', '0'));
      for (let i = 0; i < total; i++)
        pageEl.add(
          new Option(
            (imports ? '分段稿 · 第 ' : slot ? '原第 ' : '第 ') +
              number(i) +
              ' 页' +
              (total > 1 ? '  (' + (i + 1) + ' / ' + total + ')' : ''),
            String(i)
          )
        );
      $('a1Revert').hidden = !imports;
    }
    options();
    function chosen() {
      return job ? job.parts.filter((f) => selected.has(f.index)) : [];
    }
    function calib() {
      const arr = [down.valueAsNumber, up.valueAsNumber];
      if (
        arr.some((x) => !Number.isFinite(x) || x < 0 || x > 256 || Math.round(x * 1000) / 1000 !== x) ||
        arr[1] <= arr[0]
      )
        return null;
      return { down: arr[0], up: arr[1] };
    }
    function note(t, kind = '') {
      status.textContent = t;
      status.dataset.type = kind;
    }
    function reset() {
      confirming = false;
      done = false;
      $('a1Prompt').hidden = true;
    }
    function refresh() {
      if (!live) return;
      const ok = calib(),
        files = chosen(),
        blocked = busy || !files.length || !ok || (job.gaps && !permit.checked);
      if (job)
        $('a1Error').textContent = !ok
          ? '请填写实测笔高，抬笔须高于落笔，最多保留三位小数。'
          : !files.length
            ? '请至少选一段。'
            : '';
      for (const el of [pageEl, ip, up, down, permit, ...b.querySelectorAll('.a1Choice input')])
        el.disabled = busy || confirming;
      ip.disabled = ip.disabled || !ready;
      $('a1Import').disabled = $('a1Revert').disabled = busy || confirming;
      $('a1Prev').disabled = busy || confirming || pos === 0;
      $('a1Next').disabled = busy || confirming || pos >= total - 1;
      pageEl.disabled = pageEl.disabled || total <= 1;
      ip.hidden = test.hidden = !ready;
      pair.hidden = !native;
      pair.disabled = !native || !profileLoaded || busy || confirming;
      pair.textContent = ready ? '管理配对' : '配对我的 A1';
      $('a1Connect').dataset.ready = ready ? 'yes' : 'no';
      test.disabled = !ready || busy || confirming || !ip.value.trim();
      save.disabled = busy || (!confirming && blocked);
      save.textContent = confirming ? '取消上传' : files.length > 1 ? '导出 ZIP' : '导出 G-code';
      send.disabled = blocked || !linked || linked !== ip.value.trim() || done;
      send.textContent = confirming ? '确认上传' : done ? '已核验' : '上传到卡';
      $('a1Tag').dataset.ok = linked ? 'yes' : 'no';
      $('a1Tag').textContent = linked
        ? '已连接'
        : ready
          ? '未检查'
          : !native
            ? '本机导出'
            : profileLoaded
              ? '未配对'
              : '读取中';
      $('closeDialog').disabled = busy;
      back.disabled = busy;
    }
    function draw() {
      renderPaper($('a1Paper'), job, selected, job?.pen ?? cfg.pen);
      refresh();
    }
    function select(i) {
      if (busy) return;
      reset();
      pos = i;
      pageEl.value = String(pos);
      job = null;
      selected.clear();
      permit.checked = false;
      permit.parentNode.hidden = true;
      $('a1Parts').replaceChildren();
      $('a1Count').textContent = '';
      $('a1Cut').textContent = '竖向 A4 · 210 × 297 mm';
      if (linked) note('可上传所选分段。传卡后会逐份回读核验。', 'ok');
      $('a1Error').dataset.type = 'error';
      if (!imports && !total) {
        $('a1Error').dataset.type = '';
        $('a1Error').textContent = '暂无笔迹。可先配对 A1，或打开分段稿预览。';
        draw();
        return;
      }
      try {
        if (imports) job = importedPage(imports[i]);
        else {
          const p =
            slot && i !== original ? layoutSourceAt(i, state.pins, slot, cfg, view.offsets) : view.pages[i];
          job = assemble(p, cfg, number(i));
        }
        $('a1Count').textContent = job.runs.toLocaleString('zh-CN') + ' 笔';
        $('a1Cut').textContent =
          '分界距纸顶 ' +
          job.cut.toFixed(3) +
          ' mm' +
          (imports ? ' · 已导入 ' + job.parts.length + ' 段' : '');
        for (const f of job.parts) {
          const row = elem('label', 'a1Choice'),
            ck = elem('input'),
            t = elem('div'),
            meta = elem('div', 'a1Offset');
          ck.type = 'checkbox';
          ck.checked = true;
          ck.id = 'a1Part' + f.index;
          selected.add(f.index);
          t.append(
            elem('b', '', f.index ? '下段' : '上段'),
            elem('small', '', f.paths.length.toLocaleString('zh-CN') + ' 笔')
          );
          meta.append(
            elem('strong', '', f.index ? f.offset.toFixed(3) + ' mm' : '纸张左上角'),
            elem('small', '', f.index ? '沿左边缘，自纸顶量起' : '上段对位点')
          );
          ck.onchange = () => {
            if (ck.checked) selected.add(f.index);
            else selected.delete(f.index);
            reset();
            draw();
          };
          row.append(ck, t, meta);
          $('a1Parts').append(row);
        }
        if (job.gaps) {
          permit.parentNode.hidden = false;
          $('a1PermitText').textContent = '本页缺 ' + job.gaps + ' 处笔迹，保留空位后试写';
        }
      } catch (e) {
        job = null;
        $('a1Error').textContent = e.message;
      }
      draw();
    }

    function filesNow() {
      const c = calib();
      if (!c || !job || (job.gaps && !permit.checked)) throw Error('请先核对笔高和本页缺字。');
      const files = generate(job, chosen(), c);
      try {
        localStorage.setItem(key, JSON.stringify(c));
      } catch {}
      return files;
    }
    async function saveFiles() {
      if (busy) return;
      if (confirming) {
        reset();
        refresh();
        return;
      }
      try {
        const files = filesNow();
        if (files.length === 1) {
          download(files[0].text, files[0].name, 'application/octet-stream');
          return;
        }
        busy = true;
        refresh();
        const archive = new DeskArchive();
        for (const f of files) archive.file(f.name, f.text);
        const stem = files[0].name.split('_')[0];
        archive.file(stem + '_对位说明.txt', '\uFEFF' + guide(job, files, calib()));
        const result = await archive.generateAsync();
        if (live) download(result, 'A1-' + stem + '-书写文件.zip', 'application/zip');
      } catch (e) {
        if (live) note(e.message, 'error');
      } finally {
        busy = false;
        refresh();
      }
    }
    async function check() {
      if (busy) return;
      busy = true;
      reset();
      linked = '';
      refresh();
      note('正在核对打印机身份与存储卡…');
      try {
        const host = ip.value.trim(),
          r = await request('test', { ip: host });
        if (!live) return;
        linked = host;
        note(r.message, 'ok');
      } catch (e) {
        if (live) note(e.message, 'error');
      } finally {
        busy = false;
        refresh();
      }
    }
    async function sendFiles() {
      if (busy || !linked || linked !== ip.value.trim() || send.disabled) return;
      const results = [];
      try {
        const files = filesNow();
        if (!confirming) {
          confirming = true;
          const q = $('a1Prompt');
          q.textContent =
            '将以下文件传到 ' +
            linked +
            ' 的存储卡，传完不会启动书写。\n' +
            files.map((f) => f.name + '  ·  ' + f.strokes + ' 笔').join('\n');
          q.hidden = false;
          refresh();
          q.scrollIntoView({ block: 'nearest' });
          save.focus({ preventScroll: true });
          return;
        }
        busy = true;
        reset();
        refresh();
        for (const [i, f] of files.entries()) {
          note(
            [...results, '正在上传并核验 ' + (i + 1) + ' / ' + files.length + '  ·  ' + f.name].join('\n')
          );
          const r = await request('upload', { ip: linked, name: f.name, text: f.text });
          if (!live) return;
          results.push(r.message);
        }
        done = true;
        note(results.join('\n'), 'ok');
      } catch (e) {
        linked = '';
        if (live) note([...results, e.message].join('\n'), 'error');
      } finally {
        busy = false;
        refresh();
      }
    }
    function stopClose(e) {
      if (busy) e.preventDefault();
      else if (confirming) {
        e.preventDefault();
        reset();
        refresh();
      }
    }
    d.addEventListener('cancel', stopClose);
    dlgExit = () => {
      live = false;
      d.removeEventListener('cancel', stopClose);
      $('closeDialog').disabled = false;
    };
    pageEl.onchange = () => select(Number(pageEl.value));
    $('a1Prev').onclick = () => select(pos - 1);
    $('a1Next').onclick = () => select(pos + 1);
    down.oninput =
      up.oninput =
      permit.onchange =
        () => {
          reset();
          refresh();
        };
    ip.oninput = () => {
      linked = '';
      reset();
      note('请重新检查连接。');
      refresh();
    };
    function applyProfile(p) {
      profileLoaded = true;
      ready = !!p.ready;
      ip.value = ready ? p.ip : '';
      if (p.change === 'removed' || p.change === 'saved') {
        down.value = up.value = '';
        try {
          localStorage.removeItem(key);
        } catch {}
      }
      if (p.change === 'removed') note('已解除配对，可随时配对另一台 A1。', 'ok');
      else if (p.change === 'saved' || p.change === 'updated')
        note('配对已保存。上传前请检查连接，并核对实测笔高。', 'ok');
      else if (ready)
        note(
          (p.studio ? '使用本机 Bambu Studio 保存的访问码。' : '配对信息已在本机加密保存。') +
            '检查连接只读取存储卡目录。'
        );
      else
        note(
          native
            ? '配对时请准备这台 A1 的 IP 地址、序列号和局域网访问码。也可直接导出文件。'
            : '可填写实测笔高并导出文件。配对打印机请使用 Windows 桌面版。'
        );
    }
    async function managePairing() {
      if (!native || busy || confirming || !profileLoaded) return;
      busy = true;
      linked = '';
      reset();
      refresh();
      note('请在 Windows 配对窗口中核对自己的 A1。');
      try {
        const p = await request('pair');
        if (live) applyProfile(p);
      } catch (e) {
        if (live) note(e.message, 'error');
      } finally {
        busy = false;
        refresh();
      }
    }
    pair.onclick = managePairing;
    test.onclick = check;
    $('a1Import').onclick = () => $('a1Read').click();
    $('a1Read').onchange = async (e) => {
      if (busy || confirming) return;
      const input = e.target,
        files = [...input.files];
      input.value = '';
      if (!files.length) return;
      busy = true;
      refresh();
      try {
        const loaded = await readBands(files);
        if (!live) return;
        importedPage(loaded[0]);
        imports = loaded;
        busy = false;
        options();
        select(0);
        note('已打开分段稿。仅使用文件中的笔迹，原文稿未改动。');
      } catch (err) {
        if (live) {
          job = null;
          selected.clear();
          $('a1Count').textContent = '';
          $('a1Cut').textContent = '导入失败';
          $('a1Parts').replaceChildren();
          permit.parentNode.hidden = true;
          $('a1Error').textContent = /[\u4e00-\u9fff]/.test(err.message)
            ? err.message
            : '无法读取分段包，请重新导出。';
          $('a1Revert').hidden = false;
          draw();
        }
      } finally {
        busy = false;
        refresh();
      }
    };
    $('a1Revert').onclick = () => {
      imports = null;
      options();
      select(original);
      note('已回到排版台当前文稿。');
    };
    let pref = {};
    try {
      pref = JSON.parse(localStorage.getItem(key)) || {};
    } catch {}
    down.value = pref.down ?? '';
    up.value = pref.up ?? '';
    select(original);
    note('正在读取本机配对信息…');
    (native ? request('profile') : Promise.resolve({ ready: false }))
      .then((p) => {
        if (!live) return;
        applyProfile(p);
        refresh();
      })
      .catch((e) => {
        if (live) {
          profileLoaded = true;
          note(e.message, 'error');
          refresh();
        }
      });
  }
  $('a1Open').addEventListener('click', openPlot);
})();

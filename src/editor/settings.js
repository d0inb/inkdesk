// Export preferences stay with this installation, outside manuscript backups.
const ExportPrefs = (() => {
  'use strict';
  const bridge =
    location.protocol === 'https:' && location.hostname === 'inkdesk-blank.local'
      ? window.chrome?.webview
      : null;
  const native = !!bridge?.postMessage,
    canPick = !!window.showDirectoryPicker && !native;
  let current = null,
    busy = '',
    seq = 0,
    timeout,
    receiptTimer,
    ready = false;
  let browserFolder = null,
    browserPending = Promise.resolve(),
    watchdog = 0;
  const webKey = 'blank.inkdesk.exportFolder.v1';
  const fallBackName = '浏览器的下载位置';
  const panel = () => $('settings');
  const caption = () => (current?.ask ? '每次询问保存位置' : current?.folder || '读取导出位置…');
  const webConfig = () => ({
    folder: browserFolder?.name || fallBackName,
    isDefault: !browserFolder,
    ask: false,
    lastName: '',
    last: '',
  });
  function inform(message, warning = false) {
    const notice = $('folderStatus');
    notice.textContent = message || '';
    notice.hidden = !message;
    notice.classList.toggle('warn', warning);
    if (warning && (panel().hidden || $('dialog').open)) toast(message);
  }
  function refresh() {
    const root = panel(),
      p = current || {},
      waiting = !!busy;
    root.dataset.ready = ready ? 'yes' : 'no';
    root.dataset.busy = waiting ? 'yes' : 'no';
    root.setAttribute('aria-busy', String(waiting));
    const path = $('exportDirectory');
    path.textContent = p.folder || '正在读取…';
    path.title = p.folder || '';
    $('folderState').textContent = p.ask
      ? '每次询问'
      : native
        ? p.isDefault
          ? '默认位置'
          : '自定义'
        : browserFolder
          ? '已选择'
          : '浏览器管理';
    $('chooseExportDir').disabled = !ready || waiting || (!native && !canPick);
    $('defaultExportDir').disabled = !ready || waiting || !!p.isDefault;
    $('revealExportDir').hidden = !native;
    $('revealExportDir').disabled = !ready || waiting;
    $('askExportFolder').disabled = !ready || waiting;
    $('askExportFolder').checked = !!p.ask;
    $('exportAskRow').hidden = !native;
    $('exportSavingHelp').textContent = native
      ? p.ask
        ? '导出时选择保存位置，默认打开上面的文件夹。'
        : 'SVG、分段 ZIP 和其他导出文件会自动存到这里。重名时自动编号，保留原文件。'
      : browserFolder
        ? '导出时写入所选文件夹。浏览器可能会再次请求授权。'
        : canPick
          ? '可以选择固定文件夹，也可以沿用浏览器的下载设置。'
          : '当前浏览器使用自己的下载设置。桌面版支持固定导出文件夹。';
    $('exportBackupHelp').textContent = native
      ? '文稿备份仍会单独询问保存位置。'
      : '浏览器和桌面版分别保存导出设置。';
    $('settingsLast').hidden = !native && !p.lastName;
    $('lastExportName').textContent = p.lastName || '暂无导出记录';
    $('lastExportName').title = p.last || '';
    $('lastExportDirectory').hidden = !p.last;
    $('lastExportDirectory').textContent = p.last
      ? p.last.slice(0, Math.max(0, p.last.length - p.lastName.length)).replace(/[\\/]$/, '')
      : '';
    $('lastExportDirectory').title = p.last || '';
    $('showLastExport').hidden = !native || !p.lastName;
    $('showLastExport').disabled = !p.lastName || waiting;
    $('receiptOpen').disabled = waiting || !p.lastName;
    for (const row of qa('.exportTarget')) {
      const value = row.querySelector('.targetValue'),
        action = row.querySelector('button');
      if (value) {
        value.textContent = caption();
        value.title = p.folder || '';
      }
      if (action) {
        action.disabled = waiting || !ready;
        action.hidden = !native && !canPick;
      }
    }
  }
  function dismiss() {
    clearTimeout(receiptTimer);
    $('exportReceipt').hidden = true;
  }
  function placeReceipt() {
    const receipt = $('exportReceipt'),
      holder = $('dialog').open ? $('dialog') : document.body;
    if (receipt.parentNode !== holder) holder.append(receipt);
  }
  function saved(p) {
    dismiss();
    clearTimeout(msgTimer);
    $('toast').hidden = true;
    const receipt = $('exportReceipt');
    $('receiptName').textContent = p.lastName;
    $('receiptName').title = p.last || p.lastName;
    $('receiptOpen').hidden = !native;
    receipt.hidden = false;
    placeReceipt();
    receiptTimer = setTimeout(dismiss, 9600);
  }
  function accept(p) {
    if (!p || p.type !== 'InkSettings' || (p.id && busy !== p.id)) return;
    if (p.id) {
      clearTimeout(timeout);
      busy = '';
    }
    current = p;
    ready = true;
    refresh();
    if (p.action === 'saved') {
      saved(p);
      inform(p.message || '', !!p.message);
      return;
    }
    if (p.action === 'cancelled') {
      dismiss();
      $('toast').hidden = true;
      return;
    }
    if (p.action === 'error' || p.message) {
      inform(p.message || '设置未能保存，请重新选择。', true);
      return;
    }
    inform('');
  }
  function request(cmd) {
    if (!native || busy) return;
    const id = String(++seq);
    busy = id;
    refresh();
    const fail = () => {
      if (busy !== id) return;
      busy = '';
      refresh();
      inform('暂时无法读取导出设置，请重新打开排版台。', true);
    };
    try {
      if (cmd !== 'choose') timeout = setTimeout(fail, 10000);
      bridge.postMessage('InkSettings:' + id + '|' + cmd);
    } catch {
      fail();
    }
  }
  function directoryStore(action, handle) {
    return new Promise((resolve, reject) => {
      const request = window.indexedDB.open(webKey, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('prefs');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result,
          tx = db.transaction('prefs', action === 'read' ? 'readonly' : 'readwrite'),
          store = tx.objectStore('prefs');
        let item;
        try {
          item =
            action === 'read'
              ? store.get('folder')
              : action === 'reset'
                ? store.delete('folder')
                : store.put(handle, 'folder');
        } catch (e) {
          db.close();
          reject(e);
          return;
        }
        tx.oncomplete = () => {
          db.close();
          resolve(item.result);
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }
  async function webChoose(reset) {
    if (busy) return;
    ++watchdog;
    busy = 'pick';
    refresh();
    try {
      const selected = reset
        ? null
        : await window.showDirectoryPicker({
            id: 'inkdesk-exports',
            mode: 'readwrite',
            ...(browserFolder ? { startIn: browserFolder } : {}),
          });
      browserFolder = selected;
      current = webConfig();
      inform('');
      try {
        await directoryStore(reset ? 'reset' : 'write', selected);
      } catch {
        inform('已在本窗口中生效。浏览器没有保存此设置。', true);
      }
    } catch (e) {
      if (e.name !== 'AbortError') inform('无法使用该文件夹，请重新选择或使用浏览器下载。', true);
    } finally {
      busy = '';
      ready = true;
      refresh();
    }
  }
  async function webSave(folder, blob, name) {
    if (
      (await folder.queryPermission({ mode: 'readwrite' })) !== 'granted' &&
      (await folder.requestPermission({ mode: 'readwrite' })) !== 'granted'
    )
      throw Error('未取得文件夹的写入权限。请到「设置」重新选择文件夹后再导出。');
    const cut = name.lastIndexOf('.'),
      base = (cut > 0 ? name.slice(0, cut) : name).replace(/[\\/:*?"<>|\x00-\x1f]/g, ' '),
      ext = cut > 0 ? name.slice(cut) : '';
    for (let i = 1; i < 100000; i++) {
      const next = base + (i > 1 ? ' (' + i + ')' : '') + ext;
      try {
        await folder.getFileHandle(next);
        continue;
      } catch (err) {
        if (err.name === 'TypeMismatchError') continue;
        if (err.name !== 'NotFoundError') throw err;
      }
      const file = await folder.getFileHandle(next, { create: true });
      if ((await file.getFile()).size) continue;
      const stream = await file.createWritable();
      try {
        await stream.write(blob);
        await stream.close();
      } catch (err) {
        try {
          await stream.abort();
        } catch {}
        throw err;
      }
      if (browserFolder === folder) {
        current = { ...current, lastName: next, last: folder.name + '/' + next };
        refresh();
      }
      saved({ lastName: next, last: folder.name + '/' + next });
      return;
    }
    throw Error('同名文件过多，请更换文件夹。');
  }
  function route(blob, name) {
    dismiss();
    if (native || !browserFolder || /\.json$/i.test(name)) return false;
    const selected = browserFolder;
    browserPending = browserPending
      .then(() => webSave(selected, blob, name))
      .catch((e) => {
        inform(
          e.message?.includes('未取得')
            ? e.message
            : '未能保存。请检查文件夹或在「设置」中重新选择，再次导出。',
          true
        );
      });
    return true;
  }
  function choose() {
    if (native) request('choose');
    else if (canPick) webChoose(false);
  }
  function target(container) {
    const row = elem('div', 'exportTarget'),
      title = elem('span', 'targetHeading'),
      value = elem('span', 'targetValue');
    title.innerHTML = icon('folder') + '保存至';
    value.textContent = caption();
    value.title = current?.folder || '';
    const change = btn('更改', choose, 'link', '选择导出文件夹');
    change.hidden = !native && !canPick;
    change.disabled = !ready || !!busy;
    row.append(title, value, change);
    container.append(row);
  }
  function init() {
    on('chooseExportDir', choose);
    on('defaultExportDir', () => (native ? request('reset') : webChoose(true)));
    on('revealExportDir', () => request('open'));
    on('showLastExport', () => request('reveal'));
    on('receiptOpen', () => request('reveal'));
    on('receiptDismiss', dismiss);
    $('askExportFolder').addEventListener('change', () =>
      request($('askExportFolder').checked ? 'ask' : 'auto')
    );
    $('dialog').addEventListener('close', () => {
      if (!$('exportReceipt').hidden) placeReceipt();
    });
    $('exportReceipt').addEventListener('pointerenter', () => clearTimeout(receiptTimer));
    $('exportReceipt').addEventListener('pointerleave', () => {
      clearTimeout(receiptTimer);
      receiptTimer = setTimeout(dismiss, 4800);
    });
    $('settingsBtn').addEventListener('click', () => {
      if (native && !ready && !busy) request('info');
    });
    if (native) {
      bridge.addEventListener('message', (e) => accept(e.data));
      request('info');
      return;
    }
    ready = true;
    current = webConfig();
    refresh();
    if (canPick && window.indexedDB) {
      const start = watchdog;
      directoryStore('read')
        .then((handle) => {
          if (handle && handle.kind === 'directory' && start === watchdog) {
            browserFolder = handle;
            current = webConfig();
            refresh();
          }
        })
        .catch(() => {});
    }
  }
  function notice(message) {
    if (!native && !browserFolder) toast(message);
  }
  return { init, target, route, notice };
})();

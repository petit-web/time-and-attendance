// 指定フォルダの JSON ファイルとの同期。Chrome / Edge の File System Access API を使う。
// ファイルは丸ごと上書きせず、必ず「読む → 統合 → 違いがあれば書く」の順に処理する。
(function () {
  'use strict';
  const L = window.Logic;
  const FILE = 'kosu-kintai-data.json';
  // OneDrive が競合時に作る「kosu-kintai-data-端末名.json」も読み取り対象にする
  const COPIES = /^kosu-kintai-data.+\.json$/;

  // フォルダの参照は IndexedDB にしか保存できない
  function store(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('kosu-kintai-sync', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('kv', mode);
        const req = fn(tx.objectStore('kv'));
        tx.oncomplete = () => { open.result.close(); resolve(req.result); };
        tx.onerror = tx.onabort = () => { open.result.close(); reject(tx.error); };
      };
    });
  }

  // host: { getDb, apply(db), busy(), onState(state) }
  window.createSync = function (host) {
    const supported = 'showDirectoryPicker' in window;
    let dir = null, dirty = false, timer = null, running = null, again = false;
    let seen = {}; // 読み込み済みの競合コピー { 名前: 更新時刻 }
    let state = { kind: supported ? 'off' : 'unsupported', folder: '', at: null, message: '' };

    function set(kind, message = '') {
      state = { ...state, kind, message, folder: dir ? dir.name : '' };
      host.onState(state);
    }

    async function readText(handle) {
      const f = await handle.getFile();
      return { text: await f.text(), modified: f.lastModified };
    }
    function parse(text, name) {
      try { return L.normalizeDb(JSON.parse(text)); }
      catch (e) { throw new Error(`${name} を読み込めません。OneDriveの同期が終わっているか確認してください（${e.message}）`); }
    }

    async function once() {
      if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted') return set('permission');
      let main = null, remote = null;
      try { main = await dir.getFileHandle(FILE); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
      if (main) {
        const { text } = await readText(main);
        if (text.trim()) remote = parse(text, FILE); // 読めないファイルは上書きしない
      }
      const copies = [], nowSeen = {};
      for await (const [name, h] of dir.entries()) {
        if (h.kind !== 'file' || !COPIES.test(name)) continue;
        try {
          const { text, modified } = await readText(h);
          nowSeen[name] = modified;
          if (seen[name] !== modified) copies.push(parse(text, name));
        } catch (e) { /* 競合コピーが読めなくても本体の同期は続ける */ }
      }
      if (host.busy()) { again = false; return; } // ダイアログを閉じたときに再実行される

      // ここから書き込み直前までは await を挟まない（途中の入力を取りこぼさないため）
      const local = host.getDb();
      let merged = remote ? L.mergeDb(local, remote) : local;
      for (const c of copies) merged = L.mergeDb(merged, c);
      seen = nowSeen;
      const text = L.canonical(merged);
      if (text !== L.canonical(local)) host.apply(merged);
      dirty = false;
      if (!remote || text !== L.canonical(remote)) {
        try {
          if (!main) main = await dir.getFileHandle(FILE, { create: true });
          const w = await main.createWritable(); // close するまで元のファイルは変わらない
          await w.write(L.canonical(merged, 1));
          await w.close();
        } catch (e) { dirty = true; throw e; }
      }
      if (!dir) return; // 途中で自動保存をやめた
      state.at = new Date();
      set(dirty ? 'saving' : 'ok');
    }

    function run() {
      clearTimeout(timer);
      if (!dir || host.busy()) return Promise.resolve();
      if (running) { again = true; return running; }
      running = (async () => {
        try {
          do { again = false; await once(); } while (again && dir);
        } catch (e) {
          if (!dir) return;
          if (e.name === 'NotAllowedError') set('permission');
          else {
            set('error', e.name === 'NotFoundError' ? '保存先のフォルダが見つかりません。移動や名前の変更をした場合は選び直してください' : e.message);
            timer = setTimeout(run, 10000);
          }
        }
      })().finally(() => { running = null; });
      return running;
    }

    async function choose() {
      const h = await window.showDirectoryPicker({ id: 'kosu-kintai', mode: 'readwrite' });
      if ((await h.requestPermission({ mode: 'readwrite' })) !== 'granted') return false;
      if (running) await running;
      dir = h;
      seen = {};
      state.at = null;
      await store('readwrite', (s) => s.put(h, 'dir'));
      set('saving');
      await run();
      return state.kind === 'ok';
    }

    if (supported) {
      window.addEventListener('focus', run);
      document.addEventListener('visibilitychange', run);
      setInterval(() => { if (!document.hidden) run(); }, 30000);
      window.addEventListener('beforeunload', (e) => {
        if (dir && dirty && (state.kind === 'ok' || state.kind === 'saving')) { run(); e.preventDefault(); }
      });
      store('readonly', (s) => s.get('dir'))
        .then((h) => { if (h && !dir) { dir = h; return run(); } return null; })
        .catch((e) => set('error', e.message));
    }

    return {
      get state() { return state; },
      fileName: FILE,
      choose,
      run,
      changed() { // 入力が保存されるたびに呼ばれる
        if (!dir) return;
        dirty = true;
        if (state.kind === 'ok') set('saving');
        clearTimeout(timer);
        timer = setTimeout(run, 800);
      },
      async resume() { // ブラウザの許可はボタン操作からしか求められない
        if ((await dir.requestPermission({ mode: 'readwrite' })) === 'granted') await run();
      },
      async disconnect() {
        dir = null;
        clearTimeout(timer);
        await store('readwrite', (s) => s.delete('dir'));
        set('off');
      },
    };
  };
})();

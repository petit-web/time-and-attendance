// index.html と同じフォルダに置いた data.js の読み込みと書き出し（半自動の保存）。
// フォルダを選ぶ許可が得られない環境でも、script タグなら隣のファイルを読める。書き込みはダウンロードになる。
(function () {
  'use strict';
  const L = window.Logic;
  const FILE = 'data.js';

  // host: { getDb, apply(db), busy(), download(name, text, type), onState(state) }
  window.createDataFile = function (host) {
    let saved = null;    // 最後に読めた data.js の内容
    let pending = false; // 書き出したが、まだ data.js に反映されていない
    let running = null;
    // kind: loading / missing / broken / saved / unsaved
    let state = { kind: 'loading', pending: false, message: '' };

    function set(kind, message = '') {
      if (kind === 'saved') pending = false;
      state = { kind, pending, message };
      host.onState(state);
    }

    function read() { // 置き換えられた後も読み直せるように、毎回新しい script で読む
      return new Promise((resolve) => {
        delete window.KosuData;
        const s = document.createElement('script');
        s.onload = () => { s.remove(); resolve({ found: true, raw: window.KosuData }); };
        s.onerror = () => { s.remove(); resolve({ found: false }); };
        s.src = `${FILE}?${Date.now()}`;
        document.head.append(s);
      });
    }

    function refresh() { // いまのデータが data.js にすべて入っているか
      if (!saved) return;
      const text = L.canonical(saved);
      set(L.canonical(L.mergeDb(host.getDb(), saved)) === text ? 'saved' : 'unsaved');
    }

    async function once() {
      const { found, raw } = await read();
      if (host.busy()) return; // ダイアログを閉じたときに読み直す
      if (!found) { saved = null; set('missing'); return; }
      try { saved = L.normalizeDb(raw); }
      catch (e) { saved = null; set('broken', e.message); return; }
      const local = host.getDb(), merged = L.mergeDb(local, saved);
      if (L.canonical(merged) !== L.canonical(local)) host.apply(merged);
      refresh();
    }
    function check() {
      if (!running) running = once().finally(() => { running = null; });
      return running;
    }

    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    setInterval(() => { if (!document.hidden && (pending || state.kind !== 'missing')) check(); }, 10000);

    return {
      get state() { return state; },
      fileName: FILE,
      check,
      refresh,
      write() {
        host.download(FILE, L.dataFileText(host.getDb()), 'text/javascript');
        pending = true;
        set(state.kind, state.message);
      },
    };
  };
})();

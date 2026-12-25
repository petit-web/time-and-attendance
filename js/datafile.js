// ダウンロードで書き出し、次からは自動で読み込む保存（フォルダを選ぶ許可が得られない環境向け）。
// システムのフォルダをダウンロードフォルダの中に置けば、書き出したファイルを移動せずに読める。
// 同名のファイルがあるとブラウザは「名前 (1).js」のように番号を付けるので、番号付きも順に読んで統合する。
(function () {
  'use strict';
  const L = window.Logic;
  const NAME = 'kosu-kintai-data';
  // 同じフォルダ、1つ上、2つ上（ZIPの展開でフォルダが二重になった場合）。data.js は以前の版のファイル名
  const PLACES = [['', 'data'], ['', NAME], ['../', NAME], ['../../', NAME]];
  const MAX = 200;

  // host: { getDb, apply(db), busy(), download(name, text, type), onState(state) }
  window.createDataFile = function (host) {
    let files = [];      // 読めたファイルの内容
    let pending = false; // 書き出したが、まだファイルを見つけられていない
    let waiting = false; // 書き出した直後で、ファイルができるのを待っている
    let running = null;
    // kind: loading / missing / broken / saved / unsaved  count: 見つかったファイルの数  bad: 読めないファイル名
    let state = { kind: 'loading', pending: false, waiting: false, count: 0, bad: [] };

    function set(kind, more) {
      if (kind === 'saved') pending = waiting = false;
      state = { ...state, ...more, kind, pending, waiting };
      host.onState(state);
    }

    function read(path) { // 置き換えられた後も読み直せるように、毎回新しい script で読む
      return new Promise((resolve) => {
        delete window.KosuData;
        const s = document.createElement('script');
        s.onload = () => { s.remove(); resolve({ raw: window.KosuData }); };
        s.onerror = () => { s.remove(); resolve(null); };
        s.src = `${encodeURI(path)}?${Date.now()}`;
        document.head.append(s);
      });
    }

    // いまのデータがすべて入ったファイルが1つでもあるか。分かれて入っているだけなら未保存とみなす
    function refresh(more) {
      if (!files.length) { if (more) set(more.bad.length ? 'broken' : 'missing', more); return; }
      const db = host.getDb();
      const all = files.some((f) => L.canonical(L.mergeDb(db, f)) === L.canonical(f));
      set(all ? 'saved' : 'unsaved', more);
    }

    async function once() {
      const found = [], bad = [];
      for (const [dir, name] of PLACES)
        for (let i = 0; i < MAX; i++) {
          const file = `${name}${i ? ` (${i})` : ''}.js`;
          const r = await read(dir + file);
          if (!r) { if (i) break; continue; } // 番号なしだけが消されていることもある
          try { found.push(L.normalizeDb(r.raw)); } catch (e) { bad.push(file); }
        }
      if (host.busy()) return; // ダイアログを閉じたときに読み直す
      files = found;
      const local = host.getDb(), merged = files.reduce((a, b) => L.mergeDb(a, b), local);
      if (L.canonical(merged) !== L.canonical(local)) host.apply(merged);
      refresh({ count: found.length + bad.length, bad });
    }
    function check() {
      if (!running) running = once().finally(() => { running = null; });
      return running;
    }

    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    setInterval(() => { if (!document.hidden && !waiting && (pending || state.kind !== 'missing')) check(); }, 30000);

    return {
      get state() { return state; },
      check,
      refresh: () => refresh(),
      async write() { // 保存を確認できたら true
        host.download(`${NAME}.js`, L.dataFileText(host.getDb()), 'text/javascript');
        pending = waiting = true;
        set(state.kind);
        for (const ms of [400, 800, 1500, 3000]) {
          await new Promise((r) => setTimeout(r, ms));
          if (running) await running;
          await check();
          if (state.kind === 'saved') return true;
        }
        waiting = false;
        set(state.kind);
        return false;
      },
    };
  };
})();

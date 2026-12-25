(function () {
  'use strict';
  const L = window.Logic;
  const KEY = 'kosu-kintai';
  const $ = (sel, el = document) => el.querySelector(sel);
  const main = $('#main'), dialog = $('#dialog'), file = $('#file');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const today = () => L.ymd(new Date());

  let monday = L.mondayOf(today());
  let month = today().slice(0, 7);
  let fromToday = true; // 今月の割り振りを今日以降に限る
  let snapshot;             // 最後に保存した時点の内容。次の保存で変わった項目を見つける
  let pendingReload = false; // ダイアログを開いている間に、別タブで変更があった
  let pendingRender = false; // 入力の途中なので、画面の更新を待っている
  let typing = false;
  let sync = null, dataFile = null;
  let db = load();

  // ---- 保存 ----
  function load() {
    let text = null;
    try {
      text = localStorage.getItem(KEY);
      const d = text ? L.ensureStamps(L.normalizeDb(JSON.parse(text))) : L.defaultDb();
      snapshot = L.flatten(d);
      return d;
    } catch (e) {
      // 読めないデータは上書きせずに別名で残す
      if (text) try { localStorage.setItem(`${KEY}-broken-${Date.now()}`, text); } catch (_) { /* 退避できない */ }
      setTimeout(() => ask('保存データを読み込めませんでした',
        `${e.message}\n空の状態で開いています。バックアップがあれば「設定・バックアップ」から復元してください。`, '閉じる', true));
      const d = L.defaultDb();
      snapshot = L.flatten(d);
      return d;
    }
  }
  function save() {
    snapshot = L.stampChanges(snapshot, db);
    if (pendingReload) { // 別タブの変更を上書きしないように統合してから保存する
      pendingReload = false;
      const mine = db;
      db = L.mergeDb(load(), mine);
      snapshot = L.flatten(db);
    }
    if (sync) sync.changed();
    if (dataFile) dataFile.refresh();
    return persist();
  }
  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify(db));
      return true;
    } catch (e) {
      ask('保存できませんでした', `${e.message}\nこのまま閉じると入力が失われます。「設定・バックアップ」からバックアップを書き出してください。`, '閉じる', true);
      return false;
    }
  }
  window.addEventListener('storage', (e) => { // 別タブでの変更を取り込む
    if (e.key !== KEY) return;
    if (dialog.open) { pendingReload = true; return; }
    db = load();
    dataFile.refresh();
    softRender();
  });

  // 他の端末やタブの変更を表示する。入力途中の欄があれば、確定するまで待つ
  function softRender() {
    if (typing || dialog.open) { pendingRender = true; return; }
    pendingRender = false;
    const el = main.contains(document.activeElement) ? document.activeElement : null;
    const sel = el && (el.id ? `#${el.id}` : Object.entries(el.dataset).map(([k, v]) => `[data-${k}="${CSS.escape(v)}"]`).join(''));
    render();
    const again = sel && $(sel, main);
    if (again) again.focus({ preventScroll: true });
  }
  main.addEventListener('input', (e) => { if (e.target.matches('input:not([type=checkbox])')) typing = true; });
  const settled = () => {
    typing = false;
    if (pendingRender) setTimeout(softRender); // 次の欄へフォーカスが移ってから
  };
  main.addEventListener('change', settled);
  main.addEventListener('focusout', settled);
  dialog.addEventListener('close', () => setTimeout(() => {
    if (dialog.open) return;
    if (pendingReload) { pendingReload = false; db = load(); pendingRender = true; }
    if (pendingRender) softRender();
    sync.run();
    dataFile.check();
  }));

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 4500);
  }

  function ask(title, body, okLabel, only) {
    return new Promise((resolve) => {
      dialog.innerHTML = `<h2>${esc(title)}</h2><p>${esc(body)}</p><div class="actions">
        <button class="primary" value="ok">${esc(okLabel)}</button>${only ? '' : '<button value="no">キャンセル</button>'}</div>`;
      // ボタンの結果はその場で確定する（close イベントは遅れて届くことがある）
      dialog.onclick = (e) => {
        if (!e.target.value) return;
        dialog.close();
        resolve(e.target.value === 'ok');
      };
      dialog.onclose = () => { if (!dialog.open) resolve(false); }; // Esc で閉じたとき
      if (!dialog.open) dialog.showModal();
    });
  }

  const hours = (m) => L.fmtHours(m, db.settings.format);
  const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
  const wd = (d) => L.WEEKDAYS[L.toDate(d).getDay()];
  const dayClass = (d) => (d === today() ? 'today' : L.isHoliday(db, d) ? 'off' : '');

  const KIND = { work: '実績', plan: '予定' };
  const periodErrorText = (e) =>
    `${md(e.date)} ${e.code.code}${e.proc.code && ` ${e.proc.code}`} の${KIND[e.kind]} ${hours(e.min)} は、計上できる期間（${L.fmtPeriod(e.code)}）の外です`;
  function periodErrorHtml(dates, link) {
    const errs = L.periodErrors(db, dates);
    return errs.length ? `<div class="errors"><b>期間外の工数が${errs.length}件あります</b><ul>${errs.map((e) => `<li>${esc(periodErrorText(e))}${
      link ? ` <button class="plain" data-act="goto" data-date="${e.date}">入力を開く</button>` : ''}</li>`).join('')}</ul></div>` : '';
  }

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  // ---- 工数入力（週） ----
  function weekView() {
    const dates = L.weekDates(monday);
    const rows = L.weekRows(db, monday);
    const day = (d) => db.days[d] || {};
    const cells = (fn) => dates.map((d) => `<td class="${dayClass(d)}">${fn(d)}</td>`).join('');
    const input = (row, label, fmt, attrs = '') => `<tr><th colspan="2" class="label">${label}</th>${cells((d) =>
      `<input data-field="${row}" data-date="${d}" value="${esc(fmt(day(d)[row]))}" aria-label="${md(d)} ${label}" autocomplete="off" ${attrs}>`)}<td></td><td></td></tr>`;
    const computed = (id, label) => `<tr><th colspan="2" class="label">${label}</th>${dates.map((d) =>
      `<td class="num ${dayClass(d)}" data-out="${id}" data-date="${d}"></td>`).join('')}<td class="num" data-sum="${id}"></td><td></td></tr>`;

    const cell = (attr, key, d, code, label, value) => {
      const out = !L.inPeriod(code, d);
      return `<input ${attr}="${esc(key)}" data-date="${d}" class="${out ? 'out' : ''}" ${out ? `title="期間外（${L.fmtPeriod(code)}）"` : ''} value="${esc(hours(value))}" aria-label="${md(d)} ${esc(code.code)} ${label}" autocomplete="off">`;
    };
    let prev = null;
    const body = rows.map((k) => {
      const { code, proc } = L.lookup(db, k), order = L.orderKey(k);
      const head = order === prev ? '' : `<tr class="plan-row">
        <th><div class="code">${esc(code.code)}</div><div class="sub name" title="${esc(code.name)}">${esc(code.name)}</div>${L.fmtPeriod(code) ? `<div class="sub">${L.fmtPeriod(code)}</div>` : ''}</th>
        <td class="plan-label">予定</td>${cells((d) => cell('data-pkey', order, d, code, '予定', L.getWork(db, d, order, 'plan')))}
        <td class="num" data-plan-row="${esc(order)}"></td><td></td></tr>`;
      prev = order;
      return `${head}<tr class="work-row"><th></th>
        <td class="name" title="${esc(proc.name)}"><b>${esc(proc.code)}</b> <span class="sub">${esc(proc.name)}</span></td>
        ${cells((d) => cell('data-key', k, d, code, `${esc(proc.code)} 実績`, L.getWork(db, d, k)))}
        <td class="num" data-row="${esc(k)}"></td>
        <td>${L.plannedInWeek(db, monday, k) ? '' : `<button class="plain" data-act="row-del" data-key="${esc(k)}" aria-label="${esc(code.code)} ${esc(proc.code)} の行を外す" title="この行を外す">×</button>`}</td></tr>`;
    }).join('');
    const empty = `<tr><td colspan="11" class="empty">${db.codes.length
      ? `<p>この週に計上するオーダーがまだありません。</p>${L.previousRows(db, monday).length ? '<button data-act="row-copy">直近の週と同じ行を使う</button>' : ''}<button class="primary" data-act="row-add">行を追加</button>`
      : '<p>最初に、計上先のオーダーを登録してください。</p><button class="primary" data-act="code-new">オーダーを登録</button>'}</td></tr>`;

    main.innerHTML = `
      <div class="bar">
        <h2>${+monday.slice(0, 4)}年 ${md(dates[0])} – ${md(dates[6])}</h2>
        <button data-act="week" data-n="-7" aria-label="前の週">←</button>
        <button data-act="week" data-n="0">今週</button>
        <button data-act="week" data-n="7" aria-label="次の週">→</button>
        <span class="push"></span>
        <button data-act="stamp" data-kind="start">いま出勤</button>
        <button data-act="stamp" data-kind="end">いま退勤</button>
      </div>
      <div class="sheet"><table class="week">
        <colgroup><col class="c-code"><col class="c-proc">${'<col>'.repeat(7)}<col class="c-sum"><col class="c-del"></colgroup>
        <thead><tr><th colspan="2">勤怠</th>${dates.map((d) => `<th class="${dayClass(d)}"><span class="day">${md(d)} ${wd(d)}</span>
          <button class="plain kind" data-act="holiday" data-date="${d}" title="平日と休日を切り替える">${L.isHoliday(db, d) ? '休日' : '平日'}</button></th>`).join('')}<th class="num">週計</th><th></th></tr></thead>
        <tbody>${input('place', '勤務場所', (v) => v || '', 'class="place" list="places" maxlength="100"')}${input('start', '出勤', L.fmtTime)}${input('end', '退勤', L.fmtTime)}${input('break', '休憩（分）', (v) => v)}
          ${computed('work', '勤務時間')}${computed('overtime', '残業時間')}</tbody>
        <tbody><tr class="band"><th colspan="11">工数</th></tr>${body || empty}</tbody>
        <tfoot>${computed('plan', '予定計')}${computed('alloc', '実績計')}${computed('diff', '未計上')}</tfoot>
      </table></div>
      <datalist id="places">${L.places(db).map((p) => `<option value="${esc(p)}"></option>`).join('')}</datalist>
      <div id="period"></div>
      ${rows.length ? `<div class="bar" style="margin-top:12px"><button data-act="row-add">行を追加</button></div>` : ''}
      <p class="hint">予定はオーダーごと、実績は工程ごとに入力します。月の合計から予定を割り振るときは「予定作成」を使ってください。</p>
      <p class="hint">時刻は 9:00 や 900、翌日にまたぐ退勤は 25:30。工数は 1.5、1:30、90分 のどれでも入力でき、= を入れるとその日の残り（実績は未計上分、予定は所定時間と月の予定の残りまで）が入ります。Enter と ↑↓ で上下に移動します。</p>`;
    recalc();
  }

  function markOut() { // 期間外の欄に値があれば赤くする
    main.querySelectorAll('input.out').forEach((el) => {
      const { date, key, pkey } = el.dataset;
      const bad = !!L.getWork(db, date, key || pkey, key ? 'work' : 'plan');
      el.classList.toggle('err', bad);
      el.setAttribute('aria-invalid', bad);
    });
  }

  function recalc() { // 入力欄はそのままに、計算結果だけ書き換える
    const dates = L.weekDates(monday);
    for (const d of dates) {
      const c = L.calcDay(db, d);
      const put = (id, html, title) => {
        const el = $(`[data-out="${id}"][data-date="${d}"]`, main);
        el.innerHTML = html;
        el.title = title || '';
      };
      put('work', c.error ? '<span class="bad">要確認</span>' : hours(c.work), c.error);
      put('overtime', c.overtime ? hours(c.overtime) : '');
      put('plan', c.plan ? hours(c.plan) : '');
      put('alloc', c.alloc ? hours(c.alloc) : '');
      let diff = '';
      if (c.diff != null) {
        const pct = c.work ? Math.min(100, (c.alloc / c.work) * 100) : 100;
        const text = c.diff === 0 ? '<span class="ok">完了</span>' : c.diff > 0 ? `<span class="warn">${hours(c.diff)}</span>` : `<span class="bad">${hours(c.diff)}</span>`;
        diff = `${text}<div class="meter ${c.diff < 0 ? 'over' : ''}"><i style="width:${pct}%"></i></div>`;
      } else if (c.alloc && !c.error) diff = '<span class="sub">勤怠未入力</span>';
      put('diff', diff, c.diff < 0 ? '工数が勤務時間を超えています' : '');
    }
    const t = L.totals(db, dates);
    for (const id of ['work', 'overtime', 'plan', 'alloc', 'diff']) $(`[data-sum="${id}"]`, main).textContent = t[id] ? hours(t[id]) : '';
    main.querySelectorAll('[data-row]').forEach((el) => {
      const s = dates.reduce((a, d) => a + (L.getWork(db, d, el.dataset.row) || 0), 0);
      el.textContent = s ? hours(s) : '';
    });
    main.querySelectorAll('[data-plan-row]').forEach((el) => {
      const s = dates.reduce((a, d) => a + (L.getWork(db, d, el.dataset.planRow, 'plan') || 0), 0);
      el.textContent = s ? hours(s) : '';
    });
    markOut();
    $('#period').innerHTML = periodErrorHtml(dates);
  }

  function commit(el) {
    const { date, field, key } = el.dataset;
    if (key) {
      const old = L.getWork(db, date, key);
      let v;
      if (L.clean(el.value) === '=') {
        const c = L.calcDay(db, date);
        v = c.diff == null ? undefined : c.diff + (old || 0);
        if (c.diff == null) toast('先に出勤と退勤を入力してください');
        else if (v <= 0) { v = undefined; toast('この日の未計上はありません'); }
      } else {
        v = L.parseHours(el.value);
        if (v === undefined) toast(`「${el.value}」は工数として読めないため、元に戻しました（1日24時間まで）`);
      }
      if (v !== undefined) {
        L.setWork(db, date, key, v);
        keepRow(key);
        save();
        const err = v && L.periodErrors(db, [date]).find((e) => e.key === key && e.kind === 'work');
        if (err) toast(periodErrorText(err));
      }
      el.value = hours(L.getWork(db, date, key));
    } else if (field === 'place') {
      L.setField(db, date, 'place', el.value.trim() || null);
      save();
      el.value = (db.days[date] || {}).place || '';
      el.title = el.value;
      $('#places').innerHTML = L.places(db).map((p) => `<option value="${esc(p)}"></option>`).join('');
    } else {
      const v = field === 'break' ? L.parseBreak(el.value) : L.parseTime(el.value);
      if (v === undefined) toast(`「${el.value}」は${field === 'break' ? '休憩の分数' : '時刻'}として読めないため、元に戻しました`);
      else { L.setField(db, date, field, v); save(); }
      const now = db.days[date] || {};
      el.value = field === 'break' ? (now.break ?? '') : L.fmtTime(now[field]);
      if (field === 'start') $(`[data-field="break"][data-date="${date}"]`, main).value = now.break ?? '';
      const err = L.calcDay(db, date).error;
      if (v !== undefined && err) toast(`${md(date)}: ${err}`);
    }
    recalc();
  }
  function keepRow(key) { // 値を消しても行が画面から消えないように覚えておく
    const w = db.weeks[monday] || (db.weeks[monday] = []);
    if (!w.includes(key)) w.push(key);
  }

  function pickRows({ dates, label, rows, add, byOrder }) {
    const list = (q) => {
      const words = L.clean(q).toLowerCase().split(/\s+/).filter(Boolean);
      const shown = rows();
      const hit = db.codes.filter((c) => c.active && words.every((w) => `${c.code} ${c.name}`.normalize('NFKC').toLowerCase().includes(w)));
      return hit.map((c) => `<div><span class="code">${esc(c.code)}</span> ${esc(c.name)} <span class="sub">${L.fmtPeriod(c)}</span>${L.overlaps(c, dates) ? '' : ` <span class="bad">${label}は期間外</span>`}<br>${(byOrder ? [{ id: '', code: 'このオーダーを追加', name: '' }] : c.procs).map((p) => {
        const k = `${c.id}/${p.id}`, on = shown.includes(k);
        return `<button data-pick="${esc(k)}" aria-pressed="${on}" ${on ? 'disabled' : ''}>${on && byOrder ? '追加済み' : `${esc(p.code)} ${esc(p.name)}${on ? '（追加済み）' : ''}`}</button>`;
      }).join('')}</div>`).join('') || '<div class="sub">該当する有効なオーダーがありません。</div>';
    };
    dialog.innerHTML = `<h2>${byOrder ? 'オーダーを追加' : '行を追加'}</h2><input class="search" placeholder="オーダーかオーダー名で絞り込み" aria-label="オーダーかオーダー名で絞り込み">
      <div class="pick">${list('')}</div><div class="actions"><button class="primary" value="ok">閉じる</button></div>`;
    const q = $('.search', dialog), box = $('.pick', dialog);
    q.oninput = () => { box.innerHTML = list(q.value); };
    dialog.onclick = (e) => {
      if (e.target.value === 'ok' && e.target.tagName === 'BUTTON') return dialog.close();
      const b = e.target.closest('[data-pick]');
      if (b) { add(b.dataset.pick); save(); box.innerHTML = list(q.value); render(); }
    };
    dialog.onclose = null;
    dialog.showModal();
  }

  // ---- 予定作成（月の合計 → 各日） ----
  const isCurrentMonth = () => month === today().slice(0, 7);
  const planFrom = () => (isCurrentMonth() && fromToday ? today() : '');

  function planView() {
    const dates = L.monthDates(month), rows = L.monthRows(db, month);
    const body = rows.map((k) => {
      const { code } = L.lookup(db, k), name = esc(code.code);
      return `<tr class="plan-row"><th class="s1"><div class="code">${name}</div><div class="sub name" title="${esc(code.name)}">${esc(code.name)}</div>
        ${L.fmtPeriod(code) ? `<div class="sub">${L.fmtPeriod(code)}</div>` : ''}<div class="sub" data-budget="${esc(code.id)}"></div></th>
        <td class="s2"><input data-target="${esc(k)}" value="${esc(hours(L.monthTarget(db, month, k) || null))}" aria-label="${name} 月の予定" autocomplete="off"></td>
        <td class="s3 num" data-left="${esc(k)}"></td>
        <td class="s4"><button data-act="alloc" data-key="${esc(k)}" aria-label="${name} を割り振る">割り振る</button><button class="plain" data-act="alloc-clear" data-key="${esc(k)}" aria-label="${name} の各日の予定を消す">クリア</button><button class="plain" data-act="plan-del" data-key="${esc(k)}" aria-label="${name} の行を外す" title="この行を外す">×</button></td>
        ${dates.map((d) => {
          const out = !L.inPeriod(code, d);
          return `<td class="${dayClass(d)}"><input data-pkey="${esc(k)}" data-date="${d}" class="${out ? 'out' : ''}" ${out ? `title="期間外（${L.fmtPeriod(code)}）"` : ''} value="${esc(hours(L.getWork(db, d, k, 'plan')))}" aria-label="${md(d)} ${name} 予定" autocomplete="off"></td>`;
        }).join('')}</tr>`;
    }).join('');
    const canCopy = L.previousMonthRows(db, month).some((k) => !rows.includes(k));
    const copy = canCopy ? '<button data-act="plan-copy">前の月と同じオーダーを使う</button>' : '';
    main.innerHTML = `
      <div class="bar"><h2>${+month.slice(0, 4)}年${+month.slice(5)}月の予定</h2>
        <button data-act="month" data-n="-1" aria-label="前の月">←</button><button data-act="month" data-n="0">今月</button><button data-act="month" data-n="1" aria-label="次の月">→</button>
        ${isCurrentMonth() ? `<label class="check push" style="margin-bottom:0"><input type="checkbox" id="from-today" ${fromToday ? 'checked' : ''}>今日以降だけを割り振り・クリアの対象にする</label>` : ''}</div>
      <dl class="figures" id="plan-figures"></dl>
      ${rows.length ? `<div class="sheet"><table class="week plan-table" style="width:${492 + dates.length * 46}px">
        <colgroup><col style="width:200px"><col style="width:70px"><col style="width:62px"><col style="width:160px">${'<col style="width:46px">'.repeat(dates.length)}</colgroup>
        <thead><tr><th class="s1">オーダー</th><th class="s2">月の予定</th><th class="s3">残り</th><th class="s4">各日への割り振り</th>${dates.map((d) => `<th class="${dayClass(d)}"><span class="day">${+d.slice(8)}</span><button class="plain" data-act="holiday" data-date="${d}" aria-label="${md(d)} は${L.isHoliday(db, d) ? '休日' : '平日'}。切り替える" title="平日と休日を切り替える">${wd(d)}</button></th>`).join('')}</tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><th class="s1">合計</th><td class="s2 num" data-total="target"></td><td class="s3 num" data-total="left"></td><td class="s4"></td>${dates.map((d) => `<td class="num ${dayClass(d)}" data-plan-day="${d}"></td>`).join('')}</tr></tfoot>
      </table></div>
      <div id="period"></div>
      <div class="bar" style="margin-top:12px"><button data-act="plan-add">オーダーを追加</button>${copy}<button class="primary push" data-act="alloc-all">すべての残りを割り振る</button></div>`
      : `<div class="sheet empty">${db.codes.length ? `<p>この月の予定はまだありません。</p>${copy}<button class="primary" data-act="plan-add">オーダーを追加</button>`
        : '<p>最初に、計上先のオーダーを登録してください。</p><button class="primary" data-act="code-new">オーダーを登録</button>'}</div>`}
      <p class="hint">「月の予定」に合計時間を入れて「割り振る」を押すと、残りの時間が、予定が空欄の平日へ15分単位で均等に入ります。期間外の日と、所定時間まで予定が埋まった日には入りません。祝日や休暇の日は、割り振る前に日付の下の曜日を押して休日に切り替えてください。先に決まっている日を手で入れておくと、その残りだけが割り振られます。</p>`;
    planRecalc();
  }

  function planRecalc() {
    const dates = L.monthDates(month), rows = L.monthRows(db, month);
    let target = 0, placed = 0, leftSum = 0;
    const signed = (m) => (m < 0 ? `<span class="bad">${hours(m)}</span>` : m > 0 ? `<span class="warn">${hours(m)}</span>` : '<span class="ok">完了</span>');
    for (const k of rows) {
      const t = L.monthTarget(db, month, k), a = L.allocated(db, month, k);
      target += t;
      placed += a;
      if (t > a) leftSum += t - a;
      const el = $(`[data-left="${CSS.escape(k)}"]`, main);
      el.innerHTML = t || a ? signed(t - a) : '';
      el.title = a > t ? '各日の予定の合計が、月の予定を超えています' : '';
    }
    main.querySelectorAll('[data-budget]').forEach((el) => {
      const b = L.budgetOf(db, db.codes.find((c) => c.id === el.dataset.budget) || { id: el.dataset.budget });
      el.innerHTML = b.budget == null ? ''
        : `全体 ${hours(b.budget)} ／ ${b.unplanned < 0 ? `<b class="bad">${hours(-b.unplanned)} 超過</b>` : `未予定 ${hours(b.unplanned)}`}`;
      el.title = b.budget == null ? '' : `全体の予定工数 ${hours(b.budget)}、全月分の予定 ${hours(b.planned)}`;
    });
    const workdays = dates.filter((d) => !L.isHoliday(db, d)).length;
    const unit = db.settings.format === 'hm' ? '' : '<small>時間</small>';
    const fig = (label, v, cls) => `<div><dt>${label}</dt><dd class="${cls || ''}">${hours(v)}${unit}</dd></div>`;
    const cap = workdays * db.settings.stdMinutes;
    $('#plan-figures').innerHTML = fig(`所定時間（平日${workdays}日）`, cap) + fig('月の予定の合計', target, target > cap ? 'bad' : '') + fig('各日の予定の合計', placed) + fig('割り振りの残り', leftSum, leftSum ? 'warn' : '');
    if (!rows.length) return;
    $('[data-total=target]', main).textContent = hours(target);
    $('[data-total=left]', main).textContent = hours(leftSum);
    for (const d of dates) {
      const el = $(`[data-plan-day="${d}"]`, main), room = L.planRoom(db, d), p = L.calcDay(db, d).plan;
      el.textContent = p ? hours(p) : '';
      el.classList.toggle('bad', !!p && room < 0);
      el.title = p && room < 0 ? (L.isHoliday(db, d) ? '休日に予定が入っています' : '所定時間を超えています') : '';
    }
    markOut();
    $('#period').innerHTML = periodErrorHtml(dates, true);
  }

  function planCommit(el) {
    const { target, pkey, date } = el.dataset, inWeek = main.dataset.view === 'week';
    if (target) {
      const v = L.parseHours(el.value, L.MAX_TOTAL);
      if (v === undefined) toast(`「${el.value}」は時間として読めないため、元に戻しました`);
      else { L.setMonthTarget(db, month, target, v); save(); }
      el.value = hours(L.monthTarget(db, month, target) || null);
    } else {
      const ym = date.slice(0, 7);
      const old = L.getWork(db, date, pkey, 'plan') || 0;
      let v;
      if (L.clean(el.value) === '=') {
        const t = L.monthTarget(db, ym, pkey);
        const room = Math.min(L.planRoom(db, date), t ? t - L.allocated(db, ym, pkey) : Infinity) + old;
        if (room > 0) v = room;
        else toast('この日に入れられる残りはありません');
      } else {
        v = L.parseHours(el.value);
        if (v === undefined) toast(`「${el.value}」は工数として読めないため、元に戻しました（1日24時間まで）`);
      }
      if (v !== undefined) {
        // 日の予定を消しても行が残るよう、月の行として覚えておく
        L.setMonthTarget(db, ym, pkey, L.monthTarget(db, ym, pkey));
        L.setWork(db, date, pkey, v, 'plan');
        // 週の表では、予定を消しても実績の行が消えないようにする
        if (inWeek) main.querySelectorAll('[data-row]').forEach((x) => { if (L.orderKey(x.dataset.row) === pkey) keepRow(x.dataset.row); });
        save();
        const err = v && L.periodErrors(db, [date]).find((e) => e.key === pkey && e.kind === 'plan');
        if (err) toast(periodErrorText(err));
      }
      el.value = hours(L.getWork(db, date, pkey, 'plan'));
    }
    if (inWeek) recalc();
    else planRecalc();
  }

  function allocate(keys) {
    let placed = 0, left = 0;
    for (const k of keys) {
      const r = L.distribute(db, month, k, planFrom());
      placed += r.placed;
      left += r.left;
    }
    save();
    render();
    if (left) toast(`${hours(left)} 時間分は割り振れませんでした。対象の平日に、空欄で所定時間の空きがある日が足りません`);
    else if (placed) toast(`${hours(placed)} 時間を割り振りました`);
    else toast('割り振る残りがありません。「月の予定」に合計時間を入れてください');
  }

  // ---- 月次集計 ----
  function monthView() {
    const dates = L.monthDates(month);
    const t = L.totals(db, dates);
    const groups = L.aggregate(db, dates);
    const unplaced = L.monthRows(db, month).reduce((a, k) => a + Math.max(0, L.monthTarget(db, month, k) - L.allocated(db, month, k)), 0);
    const fig = (label, v, unit) => `<div><dt>${label}</dt><dd>${v}<small>${unit}</small></dd></div>`;
    const unit = db.settings.format === 'hm' ? '' : '時間';
    const gap = (min, plan) => (plan ? `${min > plan ? '+' : ''}${hours(min - plan)}` : '');
    const pct = (m) => !t.alloc ? '' : `${(Math.round((m / t.alloc) * 1000) / 10).toFixed(1)}%`;
    main.innerHTML = `
      <div class="bar"><h2>${+month.slice(0, 4)}年${+month.slice(5)}月</h2>
        <button data-act="month" data-n="-1" aria-label="前の月">←</button><button data-act="month" data-n="0">今月</button><button data-act="month" data-n="1" aria-label="次の月">→</button></div>
      <dl class="figures">${fig('工数実績', hours(t.alloc), unit)}${fig('工数予定', hours(t.plan), unit)}${fig('勤務時間', hours(t.work), unit)}${fig('残業時間', hours(t.overtime), unit)}${fig('未計上', hours(t.diff), unit)}${fig('勤務日数', t.days, '日')}</dl>
      ${t.incomplete ? `<p class="warn">出退勤が揃っていない、または内容に誤りのある日が${t.incomplete}日あります。その日は勤務時間・残業時間・未計上に含まれていません。</p>` : ''}
      ${t.over ? `<p class="bad">工数が勤務時間を超えている日が${t.over}日あります。</p>` : ''}
      ${unplaced ? `<p class="warn">月の予定のうち ${hours(unplaced)} 時間分が、まだ各日に割り振られていません。下の「予定」には含まれていません。</p>` : ''}
      ${periodErrorHtml(dates, true)}
      <div class="bar"><h3>オーダー別</h3><button class="push" data-act="csv-work" ${groups.length ? '' : 'disabled'}>工数明細をCSVで保存</button></div>
      <div class="sheet"><table><thead><tr><th>オーダー</th><th>オーダー名</th><th>工程</th><th class="num">予定</th><th class="num">実績</th><th class="num">実績−予定</th><th class="num">実績の割合</th></tr></thead><tbody>
      ${groups.map((g) => `<tr class="total"><td class="code">${esc(g.code.code)}</td><td>${esc(g.code.name)}</td><td></td><td class="num">${g.plan ? hours(g.plan) : ''}</td><td class="num">${hours(g.total)}</td><td class="num">${gap(g.total, g.plan)}</td><td class="num">${pct(g.total)}</td></tr>`
        + g.procs.map((p) => `<tr><td></td><td></td><td><b>${esc(p.proc.code)}</b> <span class="sub">${esc(p.proc.name)}</span></td><td></td><td class="num">${hours(p.min)}</td><td></td><td class="num">${pct(p.min)}</td></tr>`).join('')).join('')
        || '<tr><td colspan="7" class="empty">この月の工数はまだありません。</td></tr>'}</tbody></table></div>
      <div class="bar section"><h3>日別の勤怠</h3><button class="push" data-act="csv-att">勤怠をCSVで保存</button></div>
      <div class="sheet"><table class="month-day"><thead><tr><th>日付</th><th>区分</th><th>勤務場所</th><th class="num">出勤</th><th class="num">退勤</th><th class="num">休憩（分）</th><th class="num">勤務時間</th><th class="num">残業時間</th><th class="num">予定計</th><th class="num">実績計</th><th class="num">未計上</th></tr></thead><tbody>
      ${dates.map((d) => {
        const day = db.days[d] || {}, c = L.calcDay(db, d);
        return `<tr class="${dayClass(d)}"><td><button class="plain" data-act="goto" data-date="${d}" title="この週の入力を開く">${md(d)}（${wd(d)}）</button></td><td>${L.isHoliday(db, d) ? '休日' : '平日'}</td><td class="place-cell" title="${esc(day.place)}">${esc(day.place)}</td>
          <td class="num">${L.fmtTime(day.start)}</td><td class="num">${L.fmtTime(day.end)}</td><td class="num">${day.break ?? ''}</td>
          <td class="num">${c.error ? `<span class="bad" title="${esc(c.error)}">要確認</span>` : hours(c.work)}</td><td class="num">${c.overtime ? hours(c.overtime) : ''}</td>
          <td class="num">${c.plan ? hours(c.plan) : ''}</td><td class="num">${c.alloc ? hours(c.alloc) : ''}</td><td class="num ${c.diff < 0 ? 'bad' : c.diff > 0 ? 'warn' : ''}">${hours(c.diff)}</td></tr>`;
      }).join('')}</tbody></table></div>`;
  }

  // ---- 工数マスタ ----
  function masterView() {
    main.innerHTML = `<div class="bar"><h2>工数マスタ</h2><button class="primary push" data-act="code-new">オーダーを登録</button></div>
      <div class="sheet"><table><thead><tr><th>オーダー</th><th>オーダー名</th><th>期間</th><th class="num">全体予定</th><th class="num">予定済み</th><th class="num">実績累計</th><th class="num">残り</th><th>工程</th><th>状態</th><th></th></tr></thead><tbody>
      ${db.codes.map((c) => ({ c, b: L.budgetOf(db, c) })).map(({ c, b }) => `<tr class="${c.active ? '' : 'inactive'}"><td class="code">${esc(c.code)}</td><td>${esc(c.name)}</td><td>${L.fmtPeriod(c) || '<span class="sub">制限なし</span>'}</td>
        <td class="num">${b.budget == null ? '<span class="sub">未設定</span>' : hours(b.budget)}</td><td class="num ${b.unplanned < 0 ? 'bad' : ''}" ${b.unplanned < 0 ? 'title="全体予定を超えています"' : ''}>${b.planned ? hours(b.planned) : ''}</td>
        <td class="num">${b.actual ? hours(b.actual) : ''}</td><td class="num ${b.rest < 0 ? 'bad' : ''}" ${b.rest < 0 ? 'title="実績が全体予定を超えています"' : ''}>${hours(b.rest)}</td>
        <td>${c.procs.map((p) => `<span class="chip"><b>${esc(p.code)}</b> ${esc(p.name)}</span>`).join('')}</td>
        <td>${c.active ? '使用中' : '終了'}</td><td class="num"><button data-act="code-edit" data-id="${esc(c.id)}" aria-label="${esc(c.code)} を編集">編集</button></td></tr>`).join('')
        || '<tr><td colspan="10" class="empty">まだ登録がありません。</td></tr>'}</tbody></table></div>
      <p class="hint">「残り」は全体予定から実績累計を引いた時間です。「予定済み」は各月の予定を全月分合計した時間です。</p>
      <p class="hint">終わった案件は「使用中」を外すと、過去の工数を残したまま行の追加候補に出なくなります。</p>`;
  }

  function editCode(id) {
    const cur = db.codes.find((c) => c.id === id);
    const procRow = (p) => {
      const used = cur && p.id && L.isUsed(db, `${cur.id}/${p.id}`);
      return `<div class="proc" data-id="${esc(p.id || '')}"><input data-p="code" value="${esc(p.code)}" placeholder="TR" aria-label="工程コード"><input data-p="name" value="${esc(p.name)}" placeholder="移動" aria-label="工程名">
        <button type="button" class="plain" data-del ${used ? 'disabled title="工数が計上されているため削除できません"' : 'title="工程を削除"'} aria-label="工程を削除">×</button></div>`;
    };
    const used = cur && L.isUsed(db, `${cur.id}/`);
    dialog.innerHTML = `<form><h2>${cur ? 'オーダーを編集' : 'オーダーを登録'}</h2>
      <div class="field"><label for="f-code">オーダー</label><input id="f-code" class="code" value="${esc(cur ? cur.code : '')}" autocomplete="off" autofocus></div>
      <div class="field"><label for="f-name">オーダー名</label><input id="f-name" value="${esc(cur ? cur.name : '')}" autocomplete="off"></div>
      <div class="field"><label for="f-start">開始日</label><input type="date" id="f-start" max="9999-12-31" value="${esc((cur && cur.start) || '')}"></div>
      <div class="field"><label for="f-end">終了日</label><input type="date" id="f-end" max="9999-12-31" value="${esc((cur && cur.end) || '')}"></div>
      <p class="hint" style="margin-top:0">空欄にすると、その側の期間は制限しません。</p>
      <div class="field"><label for="f-budget">全体の予定工数（時間）</label><input id="f-budget" value="${esc(cur ? hours(cur.budget) : '')}" placeholder="例: 120" autocomplete="off"></div>
      <h3 style="margin:18px 0 8px">工程</h3><div id="procs">${(cur ? cur.procs : db.settings.defaultProcs).map(procRow).join('')}</div>
      <button type="button" data-add>工程を追加</button>
      <label class="check" style="margin-top:16px"><input type="checkbox" id="f-active" ${!cur || cur.active ? 'checked' : ''}>使用中</label>
      <p class="error" role="alert"></p>
      <div class="actions"><button class="primary">保存</button><button type="button" data-cancel>キャンセル</button>
      ${cur ? `<button type="button" class="danger push" data-remove ${used ? 'disabled title="工数が計上されているため削除できません。「使用中」を外してください"' : ''}>削除</button>` : ''}</div></form>`;
    dialog.onclose = null;
    dialog.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if ('add' in b.dataset) {
        $('#procs').insertAdjacentHTML('beforeend', procRow({ code: '', name: '' }));
        $('#procs').lastElementChild.firstElementChild.focus();
      } else if ('del' in b.dataset) b.parentElement.remove();
      else if ('cancel' in b.dataset) dialog.close();
      else if ('remove' in b.dataset) {
        ask('オーダーを削除', `${cur.code} ${cur.name} をマスタから削除します。元に戻せません。`, '削除').then((ok) => {
          if (!ok) return;
          db.codes = db.codes.filter((c) => c.id !== cur.id);
          L.dropRows(db, `${cur.id}/`);
          save(); render();
        });
      }
    };
    $('form', dialog).onsubmit = (e) => {
      e.preventDefault();
      const fail = (m) => { $('.error', dialog).textContent = m; };
      const code = L.clean($('#f-code').value);
      if (!code) return fail('オーダーを入力してください');
      const same = (a, b) => a.toLowerCase() === b.toLowerCase();
      if (db.codes.some((c) => c !== cur && same(c.code, code))) return fail(`${code} はすでに登録されています`);
      if (!$('#f-start').validity.valid || !$('#f-end').validity.valid) return fail('日付が正しくありません');
      const start = $('#f-start').value || null, end = $('#f-end').value || null;
      if (start && end && end < start) return fail('終了日が開始日より前になっています');
      const budget = L.parseHours($('#f-budget').value, L.MAX_TOTAL);
      if (budget === undefined) return fail('全体の予定工数は 120 や 120:30 のように入力してください');
      const procs = [...dialog.querySelectorAll('.proc')].map((r) => ({
        id: r.dataset.id || uid(), code: L.clean($('[data-p=code]', r).value), name: $('[data-p=name]', r).value.trim(),
      })).filter((p) => p.code || p.name);
      if (!procs.length) return fail('工程を1つ以上入力してください');
      if (procs.some((p) => !p.code)) return fail('工程コードが空の行があります');
      if (procs.some((p, i) => procs.findIndex((x) => same(x.code, p.code)) !== i)) return fail('同じ工程コードが2つあります');
      const next = { id: cur ? cur.id : uid(), code, name: $('#f-name').value.trim(), active: $('#f-active').checked, start, end, budget, procs };
      if (cur) {
        cur.procs.filter((p) => !procs.some((x) => x.id === p.id)).forEach((p) => L.dropRows(db, `${cur.id}/${p.id}`));
        Object.assign(cur, next);
      } else db.codes.push(next);
      if (save()) {
        dialog.close();
        const n = L.periodErrors(db, Object.keys(db.days)).filter((x) => x.code.id === next.id).length;
        if (n) toast(`${code} には、期間外に入力済みの工数が${n}件あります`);
      }
      render();
    };
    dialog.showModal();
  }

  // ---- 設定・バックアップ ----
  function settingsView() {
    const s = db.settings;
    const st = sync.state, on = !['off', 'unsupported'].includes(st.kind);
    main.innerHTML = `<section class="panel"><h2>ファイルへの保存（ボタン）</h2>
      <p>「ファイルに保存」を押すと、データがダウンロードフォルダに保存されます。<b>このシステムのフォルダをダウンロードフォルダの中に置いておくと</b>、保存したファイルを移動しなくても、次に開いたとき自動で読み込みます。</p>
      <p id="data-detail"></p>
      <div class="actions"><button class="primary" data-act="data-save">ファイルに保存</button></div>
      <p class="hint">保存するたびに「kosu-kintai-data (1).js」のような番号付きのファイルが増えます。すべて読み込んで新しい内容を使うので、そのままで問題ありません。</p></section>
      <section class="panel"><h2>フォルダへの自動保存</h2>
      ${st.kind === 'unsupported' ? '<p>このブラウザでは使えません。パソコンの Chrome または Edge で開いてください。</p>' : `
      <p>選んだフォルダの ${sync.fileName} に、入力のたびに自動で保存します。OneDriveのフォルダを選び、他の端末でも同じフォルダを選ぶと、同じデータを使えます。</p>
      ${on ? `<p>保存先: <b>${esc(st.folder)}</b><br><span id="sync-detail"></span></p>` : ''}
      <div class="actions">${on ? '' : '<button class="primary" data-act="sync-choose">フォルダを選ぶ</button>'}
        ${on ? '<button data-act="sync-choose">フォルダを変更</button><button data-act="sync-off">自動保存をやめる</button>' : ''}</div>`}</section>
      <section class="panel"><h2>バックアップ</h2>
      <p>${on ? 'フォルダへの自動保存とは別に、その時点のデータを残しておけます。誤って消したときに戻せます。' : '入力内容はこのブラウザの中だけに保存されています。閲覧データを消去すると失われるため、定期的に書き出してください。'}</p>
      <p class="sub">最後の書き出し: ${db.lastBackup ? esc(db.lastBackup) : 'まだありません'}</p>
      <div class="actions"><button class="primary" data-act="backup">バックアップを書き出す</button><button data-act="restore">バックアップから復元</button></div></section>
      <section class="panel"><h2>設定</h2>
      <div class="field"><label for="s-std">1日の所定労働時間</label><input id="s-std" data-set="stdMinutes" value="${hours(s.stdMinutes)}"></div>
      <div class="field"><label for="s-break">休憩の初期値（分）</label><input id="s-break" data-set="breakMinutes" value="${s.breakMinutes}"></div>
      <div class="field"><label for="s-format">時間の表示</label><select id="s-format" data-set="format"><option value="decimal">1.5（小数）</option><option value="hm" ${s.format === 'hm' ? 'selected' : ''}>1:30（時:分）</option></select></div>
      <label class="check"><input type="checkbox" data-set="holidayOvertime" ${s.holidayOvertime ? 'checked' : ''}>休日の勤務はすべて残業時間に数える</label>
      <p class="hint">残業時間は、勤務時間のうち所定労働時間を超えた分です。変更すると過去の日も計算し直されます。</p></section>`;
    showSync();
  }
  const savedPlace = 'このシステムのフォルダを、ダウンロードフォルダの中に置いてください';
  function dataHtml() {
    const st = dataFile.state, button = (label, cls = '') => `<button class="${cls}" data-act="data-save">${label}</button>`;
    if (st.waiting) return '<span class="sub">保存を確認しています…</span>';
    if (st.kind === 'broken') return '<span class="bad">保存したファイルを読み込めません</span>';
    if (st.kind === 'saved') return '<span class="ok">ファイルに保存済み</span>';
    if (st.pending) return `<span class="bad" title="${savedPlace}">保存したファイルが見つかりません</span> ${button('もう一度保存')}`;
    if (st.kind === 'unsaved') return `<span class="bad">未保存の変更があります</span> ${button('ファイルに保存', 'primary')}`;
    if (st.kind === 'missing') return button('ファイルに保存');
    return '';
  }
  function showSync() {
    if (!sync || !dataFile) return;
    const st = sync.state;
    const time = st.at ? L.fmtTime(st.at.getHours() * 60 + st.at.getMinutes()) : '';
    const html = {
      ok: `<span class="ok">フォルダに保存済み ${time}</span>`,
      saving: '<span class="sub">フォルダに保存中…</span>',
      permission: '<span class="bad">フォルダへの保存が止まっています</span> <button class="primary" data-sync="resume">保存を再開</button>',
      error: `<span class="bad" title="${esc(st.message)}">フォルダに保存できません</span> <button data-sync="retry">再試行</button>`,
    }[st.kind] || '';
    const top = html || dataHtml(); // フォルダへの自動保存を使っていれば、そちらの状態を優先する
    const box = $('#sync');
    if (box.innerHTML !== top) box.innerHTML = top;
    const data = $('#data-detail');
    if (data) {
      const d = dataFile.state;
      data.innerHTML = [
        d.pending && !d.waiting ? `<span class="bad">保存したファイルが見つかりません。${savedPlace}。</span>` : {
          missing: '保存したファイルはまだありません。',
          saved: '<span class="ok">いまのデータはファイルに入っています。</span>',
          unsaved: '<span class="bad">ファイルに入っていない変更があります。</span>',
        }[d.kind],
        d.bad.length ? `<span class="bad">読み込めないファイルがあります: ${esc(d.bad.join('、'))}</span>` : '',
        d.count >= 20 ? `保存したファイルが${d.count}個あります。「ファイルに保存済み」と出ているときにすべて削除し、もう一度「ファイルに保存」を押すと1個にまとまります。` : '',
      ].filter(Boolean).join('<br>');
    }
    const detail = $('#sync-detail');
    if (detail) detail.innerHTML = st.kind === 'error' ? `<span class="bad">${esc(st.message)}</span>`
      : st.kind === 'permission' ? '<span class="bad">ブラウザの許可が必要です。画面右上の「保存を再開」を押してください。</span>' : html;
  }
  $('#sync').addEventListener('click', (e) => {
    const k = e.target.dataset.sync;
    if (k === 'resume') sync.resume().catch((err) => toast(err.message));
    else if (k === 'retry') sync.run();
    else if (e.target.dataset.act === 'data-save') actions['data-save']();
  });

  function changeSetting(el) {
    const k = el.dataset.set;
    const v = el.type === 'checkbox' ? el.checked : k === 'stdMinutes' ? L.parseHours(el.value) : k === 'breakMinutes' ? L.parseBreak(el.value) : el.value;
    if (v == null) toast('読み取れないため、元に戻しました');
    else { db.settings[k] = v; if (save()) toast('設定を保存しました'); }
    render();
  }
  file.onchange = async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    let next;
    try { next = L.normalizeDb(JSON.parse(await f.text())); }
    catch (e) { return toast(`復元できません: ${e instanceof SyntaxError ? 'JSONファイルとして読めません' : e.message}`); }
    const n = Object.keys(next.days).length;
    if (!(await ask('バックアップから復元', `${f.name}（オーダー${next.codes.length}件、入力のある日${n}日）で、いまのデータをすべて置き換えます。${['off', 'unsupported'].includes(sync.state.kind) ? '' : '同じフォルダを使っている他の端末のデータも置き換わります。'}`, '置き換える'))) return;
    next.stamps = db.stamps; // 置き換えも「いまの変更」として他の端末に伝える
    db = next;
    if (save()) toast('復元しました');
    render();
  };

  // ---- 操作 ----
  const actions = {
    week: (b) => { monday = +b.dataset.n ? L.addDays(monday, +b.dataset.n) : L.mondayOf(today()); render(); },
    month: (b) => { month = +b.dataset.n ? L.addMonths(month, +b.dataset.n) : today().slice(0, 7); render(); },
    goto: (b) => { monday = L.mondayOf(b.dataset.date); location.hash = 'week'; },
    holiday: (b) => { L.setField(db, b.dataset.date, 'holiday', !L.isHoliday(db, b.dataset.date)); save(); render(); },
    'row-add': () => pickRows({ dates: L.weekDates(monday), label: 'この週', rows: () => L.weekRows(db, monday), add: keepRow }),
    'row-copy': () => { L.previousRows(db, monday).forEach(keepRow); save(); render(); },
    'row-del': async (b) => {
      const key = b.dataset.key;
      const dates = L.weekDates(monday).filter((d) => L.getWork(db, d, key));
      const { code, proc } = L.lookup(db, key);
      if (dates.length && !(await ask('行を外す', `${code.code} ${proc.code} には、この週の実績が${dates.length}日分入っています。入力した実績も消えます。`, '工数を消して外す'))) return;
      dates.forEach((d) => L.setWork(db, d, key, null));
      db.weeks[monday] = (db.weeks[monday] || []).filter((k) => k !== key);
      save(); render();
    },
    'plan-add': () => pickRows({ byOrder: true, dates: L.monthDates(month), label: 'この月', rows: () => L.monthRows(db, month), add: (k) => L.setMonthTarget(db, month, k, 0) }),
    'plan-copy': () => {
      const now = L.monthRows(db, month);
      L.previousMonthRows(db, month).filter((k) => !now.includes(k)).forEach((k) => L.setMonthTarget(db, month, k, 0));
      save(); render();
    },
    'plan-del': async (b) => {
      const key = b.dataset.key, { code } = L.lookup(db, key);
      if ((L.monthTarget(db, month, key) || L.allocated(db, month, key))
        && !(await ask('行を外す', `${code.code} の、この月の予定と各日の予定が消えます。実績は残ります。`, '予定を消して外す'))) return;
      L.removeMonthRow(db, month, key);
      save(); render();
    },
    alloc: (b) => allocate([b.dataset.key]),
    'alloc-all': () => allocate(L.byFewestDays(db, month, L.monthRows(db, month))),
    'alloc-clear': async (b) => {
      const key = b.dataset.key, { code } = L.lookup(db, key), from = planFrom();
      const dates = L.monthDates(month).filter((d) => d >= from && L.getWork(db, d, key, 'plan'));
      if (!dates.length) return toast('消す予定がありません');
      if (!(await ask('各日の予定をクリア', `${code.code} の${from ? '今日以降の' : 'この月の'}予定（${dates.length}日分）を消します。月の予定と実績は残ります。`, 'クリア'))) return;
      L.setMonthTarget(db, month, key, L.monthTarget(db, month, key));
      dates.forEach((d) => L.setWork(db, d, key, null, 'plan'));
      save(); render();
    },
    stamp: async (b) => {
      const kind = b.dataset.kind, label = kind === 'start' ? '出勤' : '退勤';
      const t = L.stampTarget(db, kind, new Date());
      if (!t) return toast('今日の出勤が入力されていません');
      const old = (db.days[t.date] || {})[kind];
      if (old != null && !(await ask(`${label}を上書き`, `${md(t.date)} の${label} ${L.fmtTime(old)} を ${L.fmtTime(t.min)} に変更します。`, '上書き'))) return;
      L.setField(db, t.date, kind, t.min);
      monday = L.mondayOf(t.date);
      if (save()) toast(`${md(t.date)} の${label}を ${L.fmtTime(t.min)} で記録しました`);
      render();
    },
    'code-new': () => editCode(),
    'code-edit': (b) => editCode(b.dataset.id),
    'csv-work': () => download(`工数_${month}.csv`, L.workCsv(db, L.monthDates(month)), 'text/csv'),
    'csv-att': () => download(`勤怠_${month}.csv`, L.attendanceCsv(db, L.monthDates(month)), 'text/csv'),
    backup: () => {
      const n = new Date();
      db.lastBackup = `${today()} ${L.fmtTime(n.getHours() * 60 + n.getMinutes())}`;
      download(`工数勤怠バックアップ_${today()}.json`, JSON.stringify(db, null, 2), 'application/json');
      save(); render();
    },
    'data-save': async () => {
      if (dataFile.state.waiting) return;
      await dataFile.check(); // 新しいファイルがあれば、取り込んでから書き出す
      toast(await dataFile.write() ? '保存しました' : `保存したファイルが見つかりません。${savedPlace}`);
    },
    restore: () => file.click(),
    'sync-choose': async () => {
      try {
        if (await sync.choose()) toast(`「${sync.state.folder}」への自動保存を始めました`);
      } catch (e) {
        if (e.name !== 'AbortError') toast(`フォルダを使えません: ${e.message}`); // AbortError は選択の取り消し
      }
      render();
    },
    'sync-off': async () => {
      if (!(await ask('自動保存をやめる', 'このブラウザからフォルダへの保存を止めます。フォルダのファイルと、このブラウザのデータは残ります。', '自動保存をやめる'))) return;
      await sync.disconnect();
      render();
    },
  };
  main.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (b) actions[b.dataset.act](b);
  });
  main.addEventListener('change', (e) => {
    if (e.target.dataset.set) changeSetting(e.target);
    else if (e.target.id === 'from-today') fromToday = e.target.checked;
    else if (e.target.dataset.target || e.target.dataset.pkey) planCommit(e.target);
    else if (e.target.dataset.date) commit(e.target);
  });
  main.addEventListener('focusin', (e) => { if (e.target.matches('.week input')) e.target.select(); });
  main.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || !e.target.matches('.week input')) return;
    const step = { Enter: e.shiftKey ? -1 : 1, ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const { date } = e.target.dataset;
    const col = [...main.querySelectorAll(date ? `.week input[data-date="${date}"]` : '.week input[data-target]')];
    const next = col[col.indexOf(e.target) + step];
    if (next) next.focus();
    else e.target.blur();
  });

  const views = { week: weekView, plan: planView, month: monthView, master: masterView, settings: settingsView };
  function render() {
    const name = views[location.hash.slice(1)] ? location.hash.slice(1) : 'week';
    document.querySelectorAll('nav a').forEach((a) => {
      if (a.hash === `#${name}`) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    main.classList.toggle('wide', name === 'plan');
    // 描き直しても横スクロールの位置を保つ
    const x = (($('.sheet', main) || {}).scrollLeft) || 0;
    const same = main.dataset.view === name;
    main.dataset.view = name;
    views[name]();
    if (same && x) $('.sheet', main).scrollLeft = x;
  }
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  sync = window.createSync({
    getDb: () => db,
    busy: () => dialog.open,
    apply: (merged) => {
      db = merged;
      snapshot = L.flatten(db);
      persist();
      dataFile.refresh();
      softRender();
    },
    onState: showSync,
  });
  dataFile = window.createDataFile({
    getDb: () => db,
    busy: () => dialog.open,
    download,
    apply: (merged) => {
      db = merged;
      snapshot = L.flatten(db);
      persist();
      sync.changed();
      softRender();
    },
    onState: showSync,
  });
  window.addEventListener('beforeunload', (e) => { // ファイルに保存して使っているときだけ、保存のし忘れを知らせる
    if (['off', 'unsupported'].includes(sync.state.kind) && dataFile.state.kind === 'unsaved') e.preventDefault();
  });
  dataFile.check();
  render();
})();

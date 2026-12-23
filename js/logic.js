// 計算とデータ処理だけを行う（画面には触らない）。時刻・時間はすべて「分」の整数で持つ。
(function (root) {
  'use strict';

  const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

  function defaultDb() {
    return {
      version: 1,
      settings: {
        stdMinutes: 480,        // 所定労働時間
        breakMinutes: 60,       // 出勤を入れたときに自動で入る休憩
        holidayOvertime: true,  // 休日の勤務をすべて残業に数える
        format: 'decimal',      // 時間の表示 decimal: 1.5 / hm: 1:30
        defaultProcs: [{ code: 'TR', name: '移動' }, { code: 'SN', name: '作業' }],
      },
      codes: [],   // { id, code, name, active, start, end, budget, procs: [{ id, code, name }] }
                   // start/end: 計上できる期間（空なら制限なし） budget: 全体の予定工数（分、空なら未設定）
      days: {},    // 'YYYY-MM-DD': { start, end, break, holiday, work: { 'codeId/procId': 分 }, plan: { 'codeId/': 分 }, place: '勤務場所' }
                 // 実績は工程ごと、予定はオーダーごとに持つ
      weeks: {},   // '月曜の日付': ['codeId/procId', ...] その週に表示する行
      monthPlans: {}, // 'YYYY-MM': { 'codeId/': その月の予定合計（分）。0 は行だけ追加した状態 }
      lastBackup: null,
      stamps: {},     // 項目ごとの更新時刻。消した項目の時刻も残し、端末間の統合に使う
    };
  }

  // ---- 日付 ----
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  function toDate(s) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function addDays(s, n) {
    const d = toDate(s);
    d.setDate(d.getDate() + n);
    return ymd(d);
  }
  const mondayOf = (s) => addDays(s, -((toDate(s).getDay() + 6) % 7));
  const weekDates = (monday) => Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  function monthDates(ym) {
    const [y, m] = ym.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    return Array.from({ length: last }, (_, i) => `${ym}-${pad(i + 1)}`);
  }
  function addMonths(ym, n) {
    const [y, m] = ym.split('-').map(Number);
    return ymd(new Date(y, m - 1 + n, 1)).slice(0, 7);
  }

  // ---- 入力の読み取り。空欄は null、読めない値は undefined ----
  const clean = (s) => String(s).normalize('NFKC').replace(/。/g, '.').trim();

  function parseTime(s) { // 9 / 930 / 9:30 / 25:30（翌1:30）
    s = clean(s);
    if (!s) return null;
    const m = /^(\d{1,2}):(\d{2})$/.exec(s) || /^(\d{1,2})(\d{2})$/.exec(s) || /^(\d{1,2})$/.exec(s);
    if (!m) return undefined;
    const h = +m[1], min = +(m[2] || 0);
    return h < 48 && min < 60 ? h * 60 + min : undefined;
  }

  const MAX_TOTAL = 99999 * 60;
  function parseHours(s, max = 1440) { // 1.5 / 1:30 / 90分 / 90m
    s = clean(s);
    if (!s) return null;
    let m, v;
    if ((m = /^(\d{1,5}):(\d{2})$/.exec(s)) && +m[2] < 60) v = +m[1] * 60 + +m[2];
    else if ((m = /^(\d+)(分|m)$/i.exec(s))) v = +m[1];
    else if ((m = /^(\d+\.?\d*|\.\d+)h?$/i.exec(s))) v = Math.round(+m[1] * 60);
    else return undefined;
    return v <= max ? v : undefined;
  }

  function parseBreak(s) { // 60 / 1:00
    s = clean(s);
    if (!s) return null;
    const v = s.includes(':') ? parseHours(s) : /^\d+(分|m)?$/i.test(s) ? parseInt(s, 10) : undefined;
    return v <= 1440 ? v : undefined;
  }

  // ---- 表示 ----
  const fmtTime = (min) => (min == null ? '' : `${Math.floor(min / 60)}:${pad(min % 60)}`);
  function fmtHours(min, format) {
    if (min == null) return '';
    const sign = min < 0 ? '-' : '';
    const a = Math.abs(min);
    if (format === 'hm') return sign + fmtTime(a);
    return sign + String(Math.round((a / 60) * 100) / 100);
  }

  // ---- 勤怠計算 ----
  const sum = (arr) => arr.reduce((a, b) => a + b, 0);

  function isHoliday(db, date) {
    const day = db.days[date];
    if (day && typeof day.holiday === 'boolean') return day.holiday;
    const w = toDate(date).getDay();
    return w === 0 || w === 6;
  }

  // work: 勤務時間（出退勤が揃わないときは null） / diff: まだ工数に計上していない時間
  function calcDay(db, date) {
    const day = db.days[date] || {};
    const alloc = sum(Object.values(day.work || {}));
    const plan = sum(Object.values(day.plan || {}));
    const r = { work: null, overtime: null, alloc, plan, diff: null, error: null };
    if (day.start == null || day.end == null) return r;
    if (day.end < day.start) {
      r.error = '退勤が出勤より前です。翌日にまたぐ場合は 25:30 のように入力してください';
      return r;
    }
    const work = day.end - day.start - (day.break || 0);
    if (work < 0) {
      r.error = '休憩が在社時間より長くなっています';
      return r;
    }
    const std = isHoliday(db, date) && db.settings.holidayOvertime ? 0 : db.settings.stdMinutes;
    r.work = work;
    r.overtime = Math.max(0, work - std);
    r.diff = work - alloc;
    return r;
  }

  function totals(db, dates) {
    const t = { days: 0, work: 0, overtime: 0, alloc: 0, plan: 0, diff: 0, over: 0, incomplete: 0 };
    for (const d of dates) {
      const c = calcDay(db, d);
      const day = db.days[d] || {};
      t.alloc += c.alloc;
      t.plan += c.plan;
      if (c.work == null) {
        // 工数または出退勤の片方だけがある日は集計に入らないので数えておく
        if (c.alloc || day.start != null || day.end != null) t.incomplete++;
        continue;
      }
      t.days++;
      t.work += c.work;
      t.overtime += c.overtime;
      // 不足と超過を相殺すると計上漏れが見えなくなるので、不足だけを合計する
      if (c.diff > 0) t.diff += c.diff;
      else if (c.diff < 0) t.over++;
    }
    return t;
  }

  // 打刻先を決める。0時を過ぎた退勤は、前日が退勤待ちなら前日の 24時台以降として扱う。
  function stampTarget(db, kind, now) {
    const today = ymd(now);
    const min = now.getHours() * 60 + now.getMinutes();
    const has = (d) => db.days[d] && db.days[d].start != null;
    if (kind === 'start' || has(today)) return { date: today, min };
    const prev = addDays(today, -1);
    if (has(prev) && db.days[prev].end == null) return { date: prev, min: min + 1440 };
    return null;
  }

  // ---- 日データの更新。空になった日は消す ----
  function editDay(db, date, fn) {
    const day = db.days[date] || (db.days[date] = {});
    if (!day.work) day.work = {};
    if (!day.plan) day.plan = {};
    fn(day);
    for (const k of ['start', 'end', 'break', 'holiday', 'place']) if (day[k] == null) delete day[k];
    if (!Object.keys(day.work).length) delete day.work;
    if (!Object.keys(day.plan).length) delete day.plan;
    if (!Object.keys(day).length) delete db.days[date];
  }
  function setField(db, date, field, value) {
    editDay(db, date, (day) => {
      const wasEmpty = day.start == null;
      day[field] = value;
      if (field === 'start' && value != null && wasEmpty && day.break == null) day.break = db.settings.breakMinutes;
    });
  }
  // kind: 'work' 実績（key は 'codeId/procId'） / 'plan' 予定（key は 'codeId/'）
  function setWork(db, date, key, min, kind = 'work') {
    editDay(db, date, (day) => {
      if (min) day[kind][key] = min;
      else delete day[kind][key];
    });
  }
  const getWork = (db, date, key, kind = 'work') => ((db.days[date] || {})[kind] || {})[key];
  const dayKeys = (day) => [...Object.keys((day || {}).work || {}), ...Object.keys((day || {}).plan || {})];

  // ---- 計上できる期間（開始日・終了日とも当日を含む） ----
  const inPeriod = (code, date) => !(code.start && date < code.start) && !(code.end && date > code.end);
  const overlaps = (code, dates) => dates.some((d) => inPeriod(code, d));
  function fmtPeriod(code) {
    const f = (d) => (d ? d.split('-').map(Number).join('/') : '');
    return code.start || code.end ? `${f(code.start)}〜${f(code.end)}` : '';
  }
  function periodErrors(db, dates) { // 期間外に入っている実績と予定
    const out = [];
    for (const date of dates)
      for (const key of sortKeys(db, dayKeys(db.days[date]))) {
        const { code, proc } = lookup(db, key);
        if (inPeriod(code, date)) continue;
        for (const kind of ['work', 'plan']) {
          const min = getWork(db, date, key, kind);
          if (min) out.push({ date, key, kind, min, code, proc });
        }
      }
    return out;
  }

  // ---- マスタ ----
  const orderKey = (key) => key.slice(0, key.indexOf('/') + 1); // 'codeId/procId' -> 'codeId/'
  function lookup(db, key) { // オーダー単位の key では proc が空になる
    const [cid, pid] = key.split('/');
    const code = db.codes.find((c) => c.id === cid);
    const proc = code && code.procs.find((p) => p.id === pid);
    return { code: code || { id: cid, code: '（不明）', name: '' }, proc: proc || { id: pid, code: pid ? '?' : '', name: '' } };
  }
  function sortKeys(db, keys) { // マスタの並び順
    const order = new Map();
    db.codes.forEach((c) => {
      order.set(`${c.id}/`, order.size);
      c.procs.forEach((p) => order.set(`${c.id}/${p.id}`, order.size));
    });
    const rank = (k) => (order.has(k) ? order.get(k) : Infinity);
    return [...new Set(keys)].sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)));
  }
  function isUsed(db, prefix) { // 'codeId/' または 'codeId/procId'
    const hit = (k) => (prefix.endsWith('/') ? k.startsWith(prefix) : k === prefix);
    return Object.values(db.days).some((d) => dayKeys(d).some(hit))
      || Object.values(db.monthPlans).some((p) => Object.keys(p).some((k) => p[k] && hit(k)));
  }
  function dropRows(db, prefix) { // 消したマスタを週の行一覧からも外す
    const hit = (k) => (prefix.endsWith('/') ? k.startsWith(prefix) : k === prefix);
    for (const w of Object.keys(db.weeks)) db.weeks[w] = db.weeks[w].filter((k) => !hit(k));
    for (const p of Object.values(db.monthPlans)) Object.keys(p).filter(hit).forEach((k) => delete p[k]);
  }

  // ---- 週の行 ----
  function weekRows(db, monday) {
    const keys = [...(db.weeks[monday] || [])];
    for (const d of weekDates(monday)) keys.push(...Object.keys((db.days[d] || {}).work || {}));
    // 予定のあるオーダーは、実績をすぐ入れられるように全工程を出す
    for (const c of db.codes) if (plannedInWeek(db, monday, `${c.id}/`)) keys.push(...c.procs.map((p) => `${c.id}/${p.id}`));
    return sortKeys(db, keys);
  }
  const plannedInWeek = (db, monday, key) => weekDates(monday).some((d) => getWork(db, d, orderKey(key), 'plan'));
  function previousRows(db, monday) { // 直近の、行がある週（最大1年さかのぼる）
    for (let i = 1, w = monday; i <= 53; i++) {
      w = addDays(w, -7);
      const rows = weekRows(db, w).filter((k) => {
        const { code } = lookup(db, k);
        return code.active && overlaps(code, weekDates(monday));
      });
      if (rows.length) return rows;
    }
    return [];
  }

  // ---- 月の予定と、各日への割り振り ----
  const monthTarget = (db, ym, key) => (db.monthPlans[ym] || {})[key] || 0;
  function setMonthTarget(db, ym, key, min) {
    (db.monthPlans[ym] || (db.monthPlans[ym] = {}))[key] = min || 0;
  }
  const allocated = (db, ym, key) => sum(monthDates(ym).map((d) => getWork(db, d, key, 'plan') || 0));
  function monthRows(db, ym) {
    const keys = Object.keys(db.monthPlans[ym] || {});
    for (const d of monthDates(ym)) keys.push(...Object.keys((db.days[d] || {}).plan || {}));
    return sortKeys(db, keys);
  }
  function previousMonthRows(db, ym) {
    return monthRows(db, addMonths(ym, -1)).filter((k) => {
      const { code } = lookup(db, k);
      return code.active && overlaps(code, monthDates(ym));
    });
  }
  function removeMonthRow(db, ym, key) {
    if (db.monthPlans[ym]) delete db.monthPlans[ym][key];
    monthDates(ym).forEach((d) => setWork(db, d, key, null, 'plan'));
  }
  // その日にあと何分予定を入れられるか（休日は0、所定時間まで）
  const planRoom = (db, date) => (isHoliday(db, date) ? 0 : db.settings.stdMinutes) - calcDay(db, date).plan;

  // 月の予定の残りを、from 以降で予定が空欄の平日へ 15分単位で均等に割り振る。
  // 期間外の日と、所定時間が埋まった日には入れない。入りきらなかった分を left で返す。
  function distribute(db, ym, key, from = '') {
    let left = monthTarget(db, ym, key) - allocated(db, ym, key);
    const { code } = lookup(db, key);
    const days = monthDates(ym)
      .filter((d) => d >= from && !isHoliday(db, d) && inPeriod(code, d) && !getWork(db, d, key, 'plan'))
      .map((d) => ({ d, room: planRoom(db, d), add: 0 }));
    let placed = 0;
    for (let moved = true; left > 0 && moved;) {
      moved = false;
      for (const x of days) {
        const step = Math.min(15, left, x.room - x.add);
        if (step <= 0) continue;
        x.add += step;
        left -= step;
        placed += step;
        moved = true;
      }
    }
    days.forEach((x) => { if (x.add) setWork(db, x.d, key, x.add, 'plan'); });
    return { placed, left: Math.max(0, left) };
  }

  // まとめて割り振る順番。使える日が少ないオーダーを先にして、日が足りなくなるのを防ぐ
  function byFewestDays(db, ym, keys) {
    const count = (k) => monthDates(ym).filter((d) => !isHoliday(db, d) && inPeriod(lookup(db, k).code, d)).length;
    return keys.map((k) => [k, count(k)]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  }

  // オーダー全体の状況。planned は各月の「月の予定」と「各日の予定の合計」の大きいほうを全月分足したもの
  function budgetOf(db, code) {
    const hit = (k) => k.startsWith(`${code.id}/`);
    const byMonth = new Map(); // '月|key' -> 各日の予定の合計
    let actual = 0;
    for (const [d, day] of Object.entries(db.days)) {
      for (const [k, v] of Object.entries(day.work || {})) if (hit(k)) actual += v;
      for (const [k, v] of Object.entries(day.plan || {})) {
        const id = `${d.slice(0, 7)}|${k}`;
        if (hit(k)) byMonth.set(id, (byMonth.get(id) || 0) + v);
      }
    }
    for (const [ym, p] of Object.entries(db.monthPlans))
      for (const [k, v] of Object.entries(p)) if (hit(k)) byMonth.set(`${ym}|${k}`, Math.max(v, byMonth.get(`${ym}|${k}`) || 0));
    const budget = code.budget == null ? null : code.budget;
    const planned = sum([...byMonth.values()]);
    return { budget, planned, actual, unplanned: budget == null ? null : budget - planned, rest: budget == null ? null : budget - actual };
  }

  function places(db) { // 勤務場所の候補。よく使う順
    const n = new Map();
    for (const day of Object.values(db.days)) if (day.place) n.set(day.place, (n.get(day.place) || 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 30).map((x) => x[0]);
  }

  // ---- 集計・CSV ----
  function aggregate(db, dates) { // [{ code, total, plan, procs: [{ proc, min }] }]
    const map = new Map();
    for (const d of dates)
      for (const k of new Set(dayKeys(db.days[d]))) {
        const v = map.get(k) || { min: 0, plan: 0 };
        v.min += getWork(db, d, k) || 0;
        v.plan += getWork(db, d, k, 'plan') || 0;
        map.set(k, v);
      }
    const groups = [];
    for (const k of sortKeys(db, [...map.keys()])) {
      const { code, proc } = lookup(db, k);
      let g = groups.find((x) => x.code.id === code.id);
      if (!g) groups.push((g = { code, total: 0, plan: 0, procs: [] }));
      const v = map.get(k);
      if (proc.id) g.procs.push({ proc, min: v.min });
      g.total += v.min;
      g.plan += v.plan;
    }
    return groups;
  }
  const toCsv = (rows) =>
    '\ufeff' + rows.map((r) => r.map((v) => {
      const s = String(v == null ? '' : v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',')).join('\r\n') + '\r\n';

  function workCsv(db, dates) {
    const rows = [['日付', '曜日', 'オーダー', 'オーダー名', '工程', '工程名', '時間', '予定時間', '期間チェック']];
    for (const d of dates) {
      for (const k of sortKeys(db, dayKeys(db.days[d]))) {
        const { code, proc } = lookup(db, k);
        rows.push([d, WEEKDAYS[toDate(d).getDay()], code.code, code.name, proc.code, proc.name,
          fmtHours(getWork(db, d, k), db.settings.format), fmtHours(getWork(db, d, k, 'plan'), db.settings.format), inPeriod(code, d) ? '' : '期間外']);
      }
    }
    return toCsv(rows);
  }
  function attendanceCsv(db, dates) {
    const f = (m) => fmtHours(m, db.settings.format);
    const rows = [['日付', '曜日', '区分', '出勤', '退勤', '休憩(分)', '勤務時間', '残業時間', '工数予定計', '工数実績計', '未計上', '勤務場所']];
    for (const d of dates) {
      const day = db.days[d] || {};
      const c = calcDay(db, d);
      rows.push([d, WEEKDAYS[toDate(d).getDay()], isHoliday(db, d) ? '休日' : '平日',
        fmtTime(day.start), fmtTime(day.end), day.break, f(c.work), f(c.overtime), c.plan ? f(c.plan) : '', c.alloc ? f(c.alloc) : '', f(c.diff), day.place]);
    }
    return toCsv(rows);
  }

  // ---- 読み込んだJSONの検証。形が違えば例外、知らない項目は捨てる ----
  function normalizeDb(raw) {
    const bad = (m) => { throw new Error(m); };
    const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
    const isMin = (x) => Number.isInteger(x) && x >= 0 && x < 2880;
    if (!isObj(raw) || !Array.isArray(raw.codes) || !isObj(raw.days)) bad('このシステムのバックアップではありません');
    if (raw.version !== 1) bad(`対応していないバージョンです（${raw.version}）`);
    const db = defaultDb();
    const s = isObj(raw.settings) ? raw.settings : {};
    if (isMin(s.stdMinutes)) db.settings.stdMinutes = s.stdMinutes;
    if (isMin(s.breakMinutes)) db.settings.breakMinutes = s.breakMinutes;
    if (typeof s.holidayOvertime === 'boolean') db.settings.holidayOvertime = s.holidayOvertime;
    if (s.format === 'hm') db.settings.format = 'hm';
    if (Array.isArray(s.defaultProcs))
      db.settings.defaultProcs = s.defaultProcs.map((p) => ({ code: String(p.code), name: String(p.name || '') }));
    const isTotal = (x) => Number.isInteger(x) && x >= 0 && x <= MAX_TOTAL;
    const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && ymd(toDate(d)) === d;
    db.codes = raw.codes.map((c) => {
      if (!isObj(c) || !c.id || !c.code || !Array.isArray(c.procs)) bad('工数マスタの形式が正しくありません');
      for (const d of [c.start, c.end]) if (d && !isDate(d)) bad(`${c.code} の期間が正しくありません`);
      if (c.budget != null && !isTotal(c.budget)) bad(`${c.code} の予定工数が正しくありません`);
      if (c.start && c.end && c.end < c.start) bad(`${c.code} の終了日が開始日より前です`);
      return {
        id: String(c.id), code: String(c.code), name: String(c.name || ''), active: c.active !== false,
        start: c.start || null, end: c.end || null, budget: c.budget == null ? null : c.budget,
        procs: c.procs.map((p) => {
          if (!isObj(p) || !p.id || !p.code) bad('工程の形式が正しくありません');
          return { id: String(p.id), code: String(p.code), name: String(p.name || '') };
        }),
      };
    });
    for (const [d, v] of Object.entries(raw.days)) {
      if (!isDate(d) || !isObj(v)) bad(`日付データが正しくありません（${d}）`);
      editDay(db, d, (day) => {
        for (const k of ['start', 'end', 'break']) {
          if (v[k] == null) continue;
          if (!isMin(v[k])) bad(`${d} の時刻が正しくありません`);
          day[k] = v[k];
        }
        if (typeof v.holiday === 'boolean') day.holiday = v.holiday;
        if (typeof v.place === 'string' && v.place) day.place = v.place;
        for (const kind of ['work', 'plan'])
          for (const [k, m] of Object.entries(v[kind] || {})) {
            if (!isMin(m)) bad(`${d} の工数が正しくありません`);
            if (m) day[kind][k] = m;
          }
      });
    }
    if (isObj(raw.weeks))
      for (const [w, keys] of Object.entries(raw.weeks)) if (isDate(w) && Array.isArray(keys)) db.weeks[w] = keys.map(String);
    if (isObj(raw.monthPlans))
      for (const [ym, p] of Object.entries(raw.monthPlans)) {
        if (!isDate(`${ym}-01`) || !isObj(p)) bad(`月の予定が正しくありません（${ym}）`);
        for (const [k, m] of Object.entries(p)) {
          if (!isTotal(m)) bad(`${ym} の予定が正しくありません`);
          setMonthTarget(db, ym, k, m);
        }
      }
    if (isObj(raw.stamps))
      for (const [p, t] of Object.entries(raw.stamps)) if (Number.isSafeInteger(t) && t > 0) db.stamps[p] = t;
    if (typeof raw.lastBackup === 'string') db.lastBackup = raw.lastBackup;
    return planByOrder(db);
  }
  // 以前は予定も工程ごとだった。オーダーごとの合計に直す（どの端末で直しても同じ結果になる）
  function planByOrder(db) {
    const convert = (plan, path) => {
      for (const k of Object.keys(plan || {})) {
        const to = orderKey(k);
        if (to === k) continue;
        plan[to] = (plan[to] || 0) + plan[k];
        delete plan[k];
        const from = db.stamps[path + k];
        if (from) db.stamps[path + to] = Math.max(from, db.stamps[path + to] || 0);
      }
    };
    for (const [d, day] of Object.entries(db.days)) convert(day.plan, `days|${d}|plan|`);
    for (const [ym, p] of Object.entries(db.monthPlans)) convert(p, `monthPlans|${ym}|`);
    for (const p of Object.keys(db.stamps)) if (/^(days\|[^|]+\|plan|monthPlans\|[^|]+)\|.*\/./.test(p)) delete db.stamps[p];
    return db;
  }

  // ---- 端末間の統合 ----
  // データを「項目の場所 → 値」に分解し、項目ごとに更新時刻の新しいほうを採る。
  const SEP = '|';
  function flatten(db) {
    const m = new Map();
    const put = (path, v) => { if (v != null) m.set(path.join(SEP), JSON.stringify(v)); };
    for (const [k, v] of Object.entries(db.settings)) put(['settings', k], v);
    for (const c of db.codes)
      put(['codes', c.id], { id: c.id, code: c.code, name: c.name, active: c.active, start: c.start, end: c.end, budget: c.budget,
        procs: c.procs.map((p) => ({ id: p.id, code: p.code, name: p.name })) });
    for (const [d, day] of Object.entries(db.days)) {
      for (const k of ['start', 'end', 'break', 'holiday', 'place']) put(['days', d, k], day[k]);
      for (const kind of ['work', 'plan']) for (const [k, v] of Object.entries(day[kind] || {})) put(['days', d, kind, k], v);
    }
    for (const [w, keys] of Object.entries(db.weeks)) for (const k of keys) put(['weeks', w, k], true);
    for (const [ym, p] of Object.entries(db.monthPlans)) for (const [k, v] of Object.entries(p)) put(['monthPlans', ym, k], v);
    put(['lastBackup'], db.lastBackup);
    return m;
  }
  function unflatten(map, stamps) {
    const db = defaultDb();
    for (const path of [...map.keys()].sort()) { // オーダーの id は作成順に並ぶので、登録順も保たれる
      const v = JSON.parse(map.get(path));
      const [top, a, b, c] = path.split(SEP);
      if (top === 'settings') db.settings[a] = v;
      else if (top === 'codes') db.codes.push(v);
      else if (top === 'days') {
        const day = db.days[a] || (db.days[a] = {});
        if (c === undefined) day[b] = v;
        else (day[b] || (day[b] = {}))[c] = v;
      } else if (top === 'weeks') (db.weeks[a] || (db.weeks[a] = [])).push(b);
      else if (top === 'monthPlans') (db.monthPlans[a] || (db.monthPlans[a] = {}))[b] = v;
      else if (top === 'lastBackup') db.lastBackup = v;
    }
    for (const p of Object.keys(stamps).sort()) db.stamps[p] = stamps[p];
    return db;
  }
  // 内容が同じなら必ず同じ文字列になる形
  const canonical = (db, indent) => JSON.stringify(unflatten(flatten(db), db.stamps), null, indent);

  const dataFileText = (db) => `window.KosuData = ${canonical(db, 1)};\n`;

  // before（flatten の結果）から変わった項目に時刻を付け、今の flatten を返す
  function stampChanges(before, db, now = Date.now()) {
    const after = flatten(db);
    for (const p of new Set([...before.keys(), ...after.keys()]))
      if (before.get(p) !== after.get(p)) db.stamps[p] = Math.max(now, (db.stamps[p] || 0) + 1);
    return after;
  }
  // 時刻を持たない以前のデータ: 初期値と違う項目だけ、初期値より優先されるようにする
  function ensureStamps(db) {
    if (!Object.keys(db.stamps).length) stampChanges(flatten(defaultDb()), db, 1);
    return db;
  }

  function mergeDb(a, b) {
    const fa = flatten(a), fb = flatten(b), map = new Map(), stamps = {};
    for (const p of new Set([...fa.keys(), ...fb.keys(), ...Object.keys(a.stamps), ...Object.keys(b.stamps)])) {
      const sa = a.stamps[p] || 0, sb = b.stamps[p] || 0, va = fa.get(p), vb = fb.get(p);
      let v;
      if (sa !== sb) v = sa > sb ? va : vb;
      else v = va === undefined ? vb : vb === undefined ? va : va > vb ? va : vb; // どちらの端末でも同じ結果になるように決める
      if (v !== undefined) map.set(p, v);
      if (sa || sb) stamps[p] = Math.max(sa, sb);
    }
    // 片方で消したオーダーや工程に、もう片方で工数が入っていたら、オーダーや工程のほうを復活させる
    const used = new Set();
    for (const p of map.keys()) {
      const [top, , kind, key] = p.split(SEP);
      if (top === 'days' && key) used.add(key);
      else if (top === 'monthPlans' && JSON.parse(map.get(p))) used.add(kind);
    }
    for (const key of [...used].sort()) {
      const [cid, pid] = key.split('/'), p = `codes${SEP}${cid}`;
      const olds = [fa.get(p), fb.get(p)].filter(Boolean).sort().map((x) => JSON.parse(x));
      const src = olds.find((c) => !pid || c.procs.some((x) => x.id === pid));
      if (!src || (!pid && map.has(p))) continue;
      const cur = map.has(p) ? JSON.parse(map.get(p)) : { ...src, procs: pid ? [] : src.procs };
      if (pid) {
        if (cur.procs.some((x) => x.id === pid)) continue;
        cur.procs.push(src.procs.find((x) => x.id === pid));
      }
      map.set(p, JSON.stringify(cur));
      stamps[p] = (stamps[p] || 0) + 1;
    }
    return unflatten(map, stamps);
  }

  const api = {
    flatten, canonical, dataFileText, stampChanges, ensureStamps, mergeDb,
    WEEKDAYS, defaultDb, ymd, toDate, addDays, mondayOf, weekDates, monthDates, addMonths, clean,
    parseTime, parseHours, parseBreak, fmtTime, fmtHours, isHoliday, calcDay, totals, stampTarget,
    setField, setWork, getWork, inPeriod, overlaps, fmtPeriod, periodErrors, lookup, sortKeys, isUsed, dropRows, weekRows, previousRows, aggregate,
    MAX_TOTAL, orderKey, plannedInWeek, places, monthTarget, setMonthTarget, allocated, monthRows, previousMonthRows, removeMonthRow, planRoom, distribute, byFewestDays, budgetOf,
    workCsv, attendanceCsv, normalizeDb,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Logic = api;
})(this);

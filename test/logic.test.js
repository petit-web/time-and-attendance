// 実行: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../js/logic.js');

function sample() {
  const db = L.defaultDb();
  db.codes = [
    { id: 'a', code: 'AB12345678', name: '案件A', active: true, start: null, end: null, budget: null, procs: [{ id: '1', code: 'TR', name: '移動' }, { id: '2', code: 'SN', name: '作業' }] },
    { id: 'b', code: 'CD87654321', name: '案件,B', active: true, start: null, end: null, budget: null, procs: [{ id: '1', code: 'SN', name: '作業' }] },
  ];
  return db;
}

test('時刻の読み取り', () => {
  for (const [s, v] of [['9', 540], ['930', 570], ['0930', 570], ['9:30', 570], ['１８：００', 1080], ['25:30', 1530], ['', null],
    ['9:60', undefined], ['abc', undefined], ['48:00', undefined], ['9.5', undefined]])
    assert.equal(L.parseTime(s), v, s);
});

test('工数の読み取り', () => {
  for (const [s, v] of [['1.5', 90], ['1:30', 90], ['90分', 90], ['90m', 90], ['.25', 15], ['１。５', 90], ['', null], ['0', 0],
    ['90', undefined], ['-1', undefined], ['1:75', undefined], ['x', undefined]])
    assert.equal(L.parseHours(s), v, s);
});

test('表示した小数を読み直しても分がずれない', () => {
  for (let m = 0; m <= 1440; m++) for (const f of ['decimal', 'hm']) assert.equal(L.parseHours(L.fmtHours(m, f)), m);
});

test('休憩の読み取り', () => {
  assert.equal(L.parseBreak('60'), 60);
  assert.equal(L.parseBreak('1:00'), 60);
  assert.equal(L.parseBreak('1.5'), undefined);
  assert.equal(L.parseBreak(''), null);
});

test('勤務時間・残業・未計上', () => {
  const db = sample();
  L.setField(db, '2026-12-23', 'start', 540);
  assert.equal(db.days['2026-12-23'].break, 60, '休憩が自動で入る');
  assert.equal(L.calcDay(db, '2026-12-23').work, null);
  L.setField(db, '2026-12-23', 'end', 1170);
  L.setWork(db, '2026-12-23', 'a/2', 420);
  assert.deepEqual(L.calcDay(db, '2026-12-23'), { work: 570, overtime: 90, alloc: 420, plan: 0, diff: 150, error: null });
});

test('日またぎと入力ミス', () => {
  const db = sample();
  db.days['2026-12-23'] = { start: 1320, end: 1530, break: 0 };
  assert.equal(L.calcDay(db, '2026-12-23').work, 210);
  db.days['2026-12-23'].end = 60;
  assert.match(L.calcDay(db, '2026-12-23').error, /出勤より前/);
  db.days['2026-12-23'] = { start: 540, end: 570, break: 60 };
  assert.match(L.calcDay(db, '2026-12-23').error, /休憩/);
});

test('休日は全時間が残業。設定と日ごとの指定で変えられる', () => {
  const db = sample();
  const sat = '2026-12-26';
  db.days[sat] = { start: 540, end: 720 };
  assert.equal(L.calcDay(db, sat).overtime, 180);
  db.settings.holidayOvertime = false;
  assert.equal(L.calcDay(db, sat).overtime, 0);
  db.settings.holidayOvertime = true;
  db.days[sat].holiday = false;
  assert.equal(L.calcDay(db, sat).overtime, 0);
});

test('0時を過ぎた退勤打刻は前日に付く', () => {
  const db = sample();
  const now = new Date(2026, 11, 24, 1, 15);
  assert.equal(L.stampTarget(db, 'end', now), null);
  db.days['2026-12-23'] = { start: 540 };
  assert.deepEqual(L.stampTarget(db, 'end', now), { date: '2026-12-23', min: 1515 });
  db.days['2026-12-24'] = { start: 0 };
  assert.deepEqual(L.stampTarget(db, 'end', now), { date: '2026-12-24', min: 75 });
});

test('週と月の境界', () => {
  assert.equal(L.mondayOf('2027-01-01'), '2026-12-28');
  assert.equal(L.mondayOf('2026-12-27'), '2026-12-21');
  assert.equal(L.monthDates('2028-02').length, 29);
  assert.equal(L.addMonths('2026-12', 1), '2027-01');
  assert.equal(L.addMonths('2027-01', -1), '2026-12');
});

test('行の引き継ぎは直近の週から、無効なオーダーは除く', () => {
  const db = sample();
  L.setWork(db, '2026-12-08', 'b/1', 60);
  L.setWork(db, '2026-12-08', 'a/1', 60);
  assert.deepEqual(L.previousRows(db, '2026-12-21'), ['a/1', 'b/1']);
  db.codes[1].active = false;
  assert.deepEqual(L.previousRows(db, '2026-12-21'), ['a/1']);
});

test('空になった日は残らない', () => {
  const db = sample();
  L.setWork(db, '2026-12-23', 'a/1', 60);
  assert.ok(L.isUsed(db, 'a/') && L.isUsed(db, 'a/1') && !L.isUsed(db, 'a/2'));
  L.setWork(db, '2026-12-23', 'a/1', null);
  assert.deepEqual(db.days, {});
});

test('月次集計とCSV', () => {
  const db = sample();
  L.setWork(db, '2026-12-01', 'a/1', 30);
  L.setWork(db, '2026-12-02', 'a/2', 90);
  L.setWork(db, '2026-12-02', 'b/1', 60);
  L.setWork(db, '2027-01-01', 'b/1', 60);
  const dates = L.monthDates('2026-12');
  assert.deepEqual(L.aggregate(db, dates).map((g) => [g.code.code, g.total]), [['AB12345678', 120], ['CD87654321', 60]]);
  assert.equal(L.totals(db, dates).incomplete, 2);
  const csv = L.workCsv(db, dates).split('\r\n');
  assert.equal(csv[1], '2026-12-01,火,AB12345678,案件A,TR,移動,0.5,,');
  assert.equal(csv[3], '2026-12-02,水,CD87654321,"案件,B",SN,作業,1,,');
  assert.equal(L.attendanceCsv(db, dates).trim().split('\r\n').length, 32);
});

test('バックアップの往復と不正データの拒否', () => {
  const db = sample();
  L.setField(db, '2026-12-23', 'start', 540);
  L.setWork(db, '2026-12-23', 'a/1', 60);
  db.weeks['2026-12-21'] = ['a/1'];
  assert.deepEqual(L.normalizeDb(JSON.parse(JSON.stringify(db))), db);
  for (const bad of [null, [], {}, { version: 2, codes: [], days: {} }, { version: 1, codes: [], days: { x: {} } },
    { version: 1, codes: [], days: { '2026-12-23': { start: '9:00' } } }, { version: 1, codes: [{ id: 'a' }], days: {} }])
    assert.throws(() => L.normalizeDb(bad));
});

test('超過の日があっても、ほかの日の未計上は相殺されない', () => {
  const db = sample();
  db.days['2026-12-21'] = { start: 540, end: 1080, break: 60, work: { 'a/2': 600 } };
  db.days['2026-12-22'] = { start: 540, end: 1080, break: 60, work: { 'a/2': 360 } };
  const t = L.totals(db, ['2026-12-21', '2026-12-22']);
  assert.equal(t.diff, 120);
  assert.equal(t.over, 1);
});

test('期間は開始日・終了日の当日を含み、外の実績と予定だけがエラー', () => {
  const db = sample();
  Object.assign(db.codes[0], { start: '2026-12-10', end: '2026-12-20' });
  for (const d of ['2026-12-09', '2026-12-10', '2026-12-20', '2026-12-21']) L.setWork(db, d, 'a/1', 60);
  L.setWork(db, '2026-12-21', 'a/', 30, 'plan');
  L.setWork(db, '2026-12-21', 'b/1', 30);
  assert.deepEqual(L.periodErrors(db, L.monthDates('2026-12')).map((e) => [e.date, e.key, e.kind]),
    [['2026-12-09', 'a/1', 'work'], ['2026-12-21', 'a/', 'plan'], ['2026-12-21', 'a/1', 'work']]);
  db.codes[0].end = null;
  assert.ok(L.inPeriod(db.codes[0], '2099-01-01') && !L.inPeriod(db.codes[0], '2026-12-09'));
});

test('期間が終わったオーダーの行は引き継がない', () => {
  const db = sample();
  db.codes[0].end = '2026-12-20';
  L.setWork(db, '2026-12-15', 'a/1', 60);
  L.setWork(db, '2026-12-15', 'b/', 60, 'plan');
  assert.deepEqual(L.previousRows(db, '2026-12-21'), ['b/1']);
});

test('予定は実績や未計上に混ざらない', () => {
  const db = sample();
  db.days['2026-12-21'] = { start: 540, end: 1080, break: 60 };
  L.setWork(db, '2026-12-21', 'a/', 480, 'plan');
  L.setWork(db, '2026-12-22', 'a/', 60, 'plan');
  const t = L.totals(db, L.monthDates('2026-12'));
  assert.deepEqual([t.plan, t.alloc, t.diff, t.incomplete], [540, 0, 480, 0]);
  const g = L.aggregate(db, L.monthDates('2026-12'))[0];
  assert.deepEqual([g.plan, g.total], [540, 0]);
  assert.ok(L.isUsed(db, 'a/') && !L.isUsed(db, 'a/2'));
  assert.deepEqual(L.normalizeDb(JSON.parse(JSON.stringify(db))), db);
});

test('期間のない以前のデータも読める', () => {
  const db = sample();
  db.codes.forEach((c) => { delete c.start; delete c.end; });
  assert.equal(L.normalizeDb(db).codes[0].start, null);
  db.codes[0].start = '2026-12-10';
  db.codes[0].end = '2026-12-01';
  assert.throws(() => L.normalizeDb(db));
});

test('月の予定を平日に15分単位で均等に割り振る', () => {
  const db = sample();
  L.setMonthTarget(db, '2026-12', 'a/', 40 * 60 + 10);
  assert.deepEqual(L.distribute(db, '2026-12', 'a/'), { placed: 2410, left: 0 });
  assert.equal(L.allocated(db, '2026-12', 'a/'), 2410);
  const v = L.monthDates('2026-12').map((d) => [d, L.getWork(db, d, 'a/', 'plan')]);
  assert.ok(v.every(([d, m]) => (L.isHoliday(db, d) ? !m : m > 0)));
  const mins = v.map((x) => x[1]).filter(Boolean);
  assert.ok(Math.max(...mins) - Math.min(...mins) <= 15);
  assert.deepEqual(L.distribute(db, '2026-12', 'a/'), { placed: 0, left: 0 }, '二度押しても増えない');
});

test('割り振りは手入力・期間・開始日・他の予定の空きを守る', () => {
  const db = sample();
  Object.assign(db.codes[0], { start: '2026-12-07', end: '2026-12-11' });
  L.setWork(db, '2026-12-07', 'a/', 120, 'plan');
  L.setWork(db, '2026-12-09', 'b/', 420, 'plan');
  L.setMonthTarget(db, '2026-12', 'a/', 40 * 60);
  const r = L.distribute(db, '2026-12', 'a/', '2026-12-08');
  const at = (n) => L.getWork(db, `2026-12-${n}`, 'a/', 'plan');
  assert.deepEqual(['04', '07', '08', '09', '10', '11', '14'].map(at), [undefined, 120, 480, 60, 480, 480, undefined]);
  assert.deepEqual(r, { placed: 1500, left: 780 });
});

test('全体予定の集計は月の予定と日の予定の大きいほうを使う', () => {
  const db = sample();
  db.codes[0].budget = 6000;
  L.setMonthTarget(db, '2026-12', 'a/', 1200);
  L.setWork(db, '2026-12-01', 'a/', 60, 'plan');
  L.setWork(db, '2027-01-05', 'a/', 90, 'plan');
  L.setWork(db, '2026-12-01', 'a/2', 300);
  L.setWork(db, '2026-12-01', 'b/1', 999);
  assert.deepEqual(L.budgetOf(db, db.codes[0]), { budget: 6000, planned: 1290, actual: 300, unplanned: 4710, rest: 5700 });
  assert.equal(L.budgetOf(db, db.codes[1]).rest, null);
});

test('月の行の追加・引き継ぎ・削除・往復', () => {
  const db = sample();
  L.setMonthTarget(db, '2026-12', 'a/', 0);
  assert.deepEqual(L.monthRows(db, '2026-12'), ['a/']);
  assert.ok(!L.isUsed(db, 'a/'));
  L.setMonthTarget(db, '2026-12', 'a/', 600);
  assert.ok(L.isUsed(db, 'a/'));
  assert.deepEqual(L.previousMonthRows(db, '2027-01'), ['a/']);
  assert.deepEqual(L.normalizeDb(JSON.parse(JSON.stringify(db))), db);
  L.setWork(db, '2026-12-01', 'a/', 60, 'plan');
  L.setWork(db, '2026-12-01', 'a/1', 30);
  L.removeMonthRow(db, '2026-12', 'a/');
  assert.deepEqual([L.monthRows(db, '2026-12'), L.getWork(db, '2026-12-01', 'a/1')], [[], 30]);
  assert.equal(L.parseHours('160:30', L.MAX_TOTAL), 9630);
  assert.equal(L.parseHours('160'), undefined);
  assert.throws(() => L.normalizeDb({ ...db, monthPlans: { '2026-13': {} } }));
});

test('まとめて割り振るときは期間の短いオーダーが先', () => {
  const db = sample();
  Object.assign(db.codes[1], { start: '2026-12-01', end: '2026-12-02' });
  assert.deepEqual(L.byFewestDays(db, '2026-12', ['a/', 'b/']), ['b/', 'a/']);
});

// 端末を模した小さな道具: 編集して時刻を付ける
function edit(db, now, fn) {
  const before = L.flatten(db);
  fn(db);
  L.stampChanges(before, db, now);
  return db;
}
const copy = (db) => L.normalizeDb(JSON.parse(L.canonical(db)));
const D = '2026-12-23';

test('統合: 別々の端末の入力が両方残り、順番によらず同じ結果になる', () => {
  const base = L.ensureStamps(sample());
  const a = edit(copy(base), 100, (d) => { L.setField(d, D, 'start', 540); L.setWork(d, D, 'a/1', 60); });
  const b = edit(copy(base), 200, (d) => { L.setWork(d, D, 'a/2', 90); L.setMonthTarget(d, '2026-12', 'b/', 600); });
  const m = L.mergeDb(a, b);
  assert.deepEqual(m.days[D], { start: 540, break: 60, work: { 'a/1': 60, 'a/2': 90 } });
  assert.equal(L.monthTarget(m, '2026-12', 'b/'), 600);
  assert.equal(L.canonical(m), L.canonical(L.mergeDb(b, a)));
  assert.equal(L.canonical(L.mergeDb(m, a)), L.canonical(m), '繰り返しても変わらない');
  assert.deepEqual(m.codes, base.codes);
});

test('統合: 同じ項目は新しいほう、削除も伝わる', () => {
  const base = edit(L.ensureStamps(sample()), 50, (d) => { L.setWork(d, D, 'a/1', 60); L.setWork(d, D, 'a/2', 60); });
  const a = edit(copy(base), 100, (d) => { L.setWork(d, D, 'a/1', 30); L.setWork(d, D, 'a/2', null); });
  const b = edit(copy(base), 200, (d) => L.setWork(d, D, 'a/1', 45));
  const m = L.mergeDb(a, b);
  assert.deepEqual(m.days[D].work, { 'a/1': 45 });
  assert.deepEqual(L.mergeDb(m, base).days[D].work, { 'a/1': 45 }, '古いファイルに戻されない');
});

test('統合: 時計が遅れた端末でも、見えている値への変更は勝つ', () => {
  const a = edit(L.ensureStamps(sample()), 1000, (d) => L.setWork(d, D, 'a/1', 60));
  const b = edit(copy(a), 10, (d) => L.setWork(d, D, 'a/1', 90));
  assert.equal(L.getWork(L.mergeDb(a, b), D, 'a/1'), 90);
});

test('統合: 新しい端末の初期値は、以前からの設定やデータを消さない', () => {
  const old = sample();
  old.settings.stdMinutes = 450;
  L.setWork(old, D, 'a/1', 60);
  const m = L.mergeDb(L.defaultDb(), L.ensureStamps(old));
  assert.equal(m.settings.stdMinutes, 450);
  assert.equal(L.getWork(m, D, 'a/1'), 60);
  assert.equal(m.codes.length, 2);
});

test('統合: 消したオーダーや工程に別の端末で工数が入っていたら復活する', () => {
  const base = L.ensureStamps(sample());
  const a = edit(copy(base), 200, (d) => { d.codes = d.codes.filter((c) => c.id !== 'b'); d.codes[0].procs.shift(); });
  const b = edit(copy(base), 100, (d) => { L.setWork(d, D, 'b/1', 60); L.setWork(d, D, 'a/1', 30); });
  const m = L.mergeDb(a, b);
  assert.equal(L.lookup(m, 'b/1').code.code, 'CD87654321');
  assert.equal(L.lookup(m, 'a/1').proc.code, 'TR');
  assert.equal(L.canonical(m), L.canonical(L.mergeDb(b, a)));
  assert.equal(L.canonical(L.mergeDb(m, a)), L.canonical(m));
});

test('予定はオーダー単位、実績は工程単位で集計・出力する', () => {
  const db = sample();
  L.setWork(db, D, 'a/', 480, 'plan');
  L.setWork(db, D, 'a/1', 60);
  L.setWork(db, D, 'a/2', 300);
  const g = L.aggregate(db, [D])[0];
  assert.deepEqual([g.plan, g.total, g.procs.map((p) => [p.proc.code, p.min])], [480, 360, [['TR', 60], ['SN', 300]]]);
  assert.deepEqual(L.workCsv(db, [D]).trim().split('\r\n').slice(1), [
    `${D},水,AB12345678,案件A,,,,8,`, `${D},水,AB12345678,案件A,TR,移動,1,,`, `${D},水,AB12345678,案件A,SN,作業,5,,`]);
  assert.deepEqual(L.weekRows(db, '2026-12-21'), ['a/1', 'a/2']);
});

test('予定のあるオーダーは、実績がなくても週に全工程が出る', () => {
  const db = sample();
  L.setWork(db, D, 'a/', 60, 'plan');
  assert.deepEqual(L.weekRows(db, '2026-12-21'), ['a/1', 'a/2']);
  assert.deepEqual(L.weekRows(db, '2026-12-14'), []);
});

test('工程ごとだった以前の予定は、オーダーごとの合計になる', () => {
  const old = L.ensureStamps(sample());
  old.days[D] = { plan: { 'a/1': 60, 'a/2': 120, 'b/1': 30 }, work: { 'a/1': 45 } };
  old.monthPlans['2026-12'] = { 'a/1': 600, 'a/2': 1200 };
  Object.assign(old.stamps, { [`days|${D}|plan|a/1`]: 50, [`days|${D}|plan|a/2`]: 70, [`days|${D}|work|a/1`]: 60, 'monthPlans|2026-12|a/2': 40 });
  const db = L.normalizeDb(JSON.parse(JSON.stringify(old)));
  assert.deepEqual(db.days[D], { plan: { 'a/': 180, 'b/': 30 }, work: { 'a/1': 45 } });
  assert.deepEqual(db.monthPlans['2026-12'], { 'a/': 1800 });
  assert.equal(db.stamps[`days|${D}|plan|a/`], 70);
  assert.equal(db.stamps[`days|${D}|plan|a/1`], undefined);
  assert.equal(db.stamps[`days|${D}|work|a/1`], 60);
  assert.deepEqual(L.normalizeDb(JSON.parse(JSON.stringify(db))), db, '二度目は変わらない');
  const newer = edit(copy(db), 100, (d) => L.setWork(d, D, 'a/', 240, 'plan'));
  assert.equal(L.getWork(L.mergeDb(newer, copy(old)), D, 'a/', 'plan'), 240, '古いファイルに戻されない');
});

test('統合: 消したオーダーに別の端末で予定が入っていたら復活する', () => {
  const base = L.ensureStamps(sample());
  const a = edit(copy(base), 200, (d) => { d.codes = d.codes.filter((c) => c.id !== 'b'); });
  const b = edit(copy(base), 100, (d) => L.setWork(d, D, 'b/', 60, 'plan'));
  const m = L.mergeDb(a, b);
  assert.deepEqual(L.lookup(m, 'b/1').code, base.codes[1]);
  assert.equal(L.canonical(m), L.canonical(L.mergeDb(b, a)));
});

test('勤務場所の保存・候補・CSV・統合', () => {
  const db = L.ensureStamps(sample());
  edit(db, 100, (d) => { L.setField(d, '2026-12-21', 'place', '在宅'); L.setField(d, '2026-12-22', 'place', '本社'); L.setField(d, D, 'place', '本社'); });
  assert.deepEqual(L.places(db), ['本社', '在宅']);
  assert.deepEqual(copy(db).days, db.days);
  assert.match(L.attendanceCsv(db, [D]), /勤務場所\r\n.*,本社\r\n/);
  assert.equal(L.totals(db, [D]).incomplete, 0);
  const b = edit(copy(db), 200, (d) => L.setField(d, D, 'place', null));
  assert.equal(L.mergeDb(db, b).days[D], undefined);
});

test('CSVの見出しはオーダー・オーダー名', () => {
  assert.match(L.workCsv(sample(), []), /^\ufeff日付,曜日,オーダー,オーダー名,工程,工程名,時間,予定時間,期間チェック\r\n$/);
});

test('data.js は script として読め、元のデータに戻る', () => {
  const db = L.ensureStamps(sample());
  edit(db, 100, (d) => L.setField(d, D, 'place', '"</script>\u2028`${1}'));
  const window = {};
  new Function('window', L.dataFileText(db))(window);
  assert.equal(L.canonical(L.normalizeDb(window.KosuData)), L.canonical(db));
});

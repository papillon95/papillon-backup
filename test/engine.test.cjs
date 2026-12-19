const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Job, checkPair, skipName, collapse, HIST, MARK, stampOf } = require('../lib/engine');

// 测试只在临时目录里建源 / 备份文件夹
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(process.env.BACKUP_TEST_DIR || os.tmpdir(), 'bk-unit-')));
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
function pair() {
  const dir = path.join(ROOT, 'case' + ++n);
  const src = path.join(dir, '源');
  const base = path.join(dir, '移动硬盘');
  fs.mkdirSync(src, { recursive: true });
  fs.mkdirSync(base, { recursive: true });
  return { dir, src, base };
}
const w = (p, s, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); if (t) fs.utimesSync(p, t / 1000, t / 1000); };
const r = (p) => fs.readFileSync(p, 'utf8');
function job(src, base, o = {}) {
  const c = checkPair(src, base);
  assert.ok(c.dest, c.error);
  return new Job({ id: 't' + n, src: c.src, base: c.base, dest: c.dest }, { debounceMs: 200, ...o });
}
async function once(j) { j.stopped = false; j.needFull = true; await j.run(); j.stop(); }
const hist = (j) => j.versions();
// 源文件夹的「指纹」：所有文件的路径 + 内容 + 修改时间
function snap(dir) {
  const out = {};
  const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) walk(f); else out[path.relative(dir, f)] = fs.readFileSync(f, 'base64') + '@' + fs.statSync(f).mtimeMs; } };
  walk(dir);
  return out;
}

test('第一次全量复制：子文件夹、空文件夹、中文名、修改时间都带过去，统计文件数和大小', async () => {
  const { src, base } = pair();
  w(path.join(src, '报告.docx'), 'hello');
  w(path.join(src, '照片', '2026', 'a.jpg'), 'x'.repeat(1000));
  fs.mkdirSync(path.join(src, '空文件夹'));
  const t = Date.now() - 86400e3;
  w(path.join(src, 'old.txt'), 'old', t);
  const before = snap(src);
  const j = job(src, base);
  await once(j);
  const d = j.t.dest;
  assert.strictEqual(d, path.join(base, '源'));
  assert.strictEqual(r(path.join(d, '报告.docx')), 'hello');
  assert.strictEqual(r(path.join(d, '照片', '2026', 'a.jpg')).length, 1000);
  assert.ok(fs.statSync(path.join(d, '空文件夹')).isDirectory());
  assert.ok(Math.abs(fs.statSync(path.join(d, 'old.txt')).mtimeMs - t) < 2000);
  assert.ok(fs.existsSync(path.join(d, MARK)));
  assert.strictEqual(j.t.files, 3);
  assert.strictEqual(j.t.bytes, 5 + 1000 + 3);
  assert.ok(j.t.lastSync > 0);
  assert.strictEqual(j.state, 'idle');
  assert.deepStrictEqual(snap(src), before, '源文件夹不能被改动');
  // 没有留下临时文件
  assert.ok(!fs.readdirSync(d).some((x) => x.endsWith('.tmp')));
  // 再跑一次没有任何变化，也不产生旧版本
  await once(j);
  assert.strictEqual((await hist(j)).length, 0);
});

test('大文件流式复制', async () => {
  const { src, base } = pair();
  const big = Buffer.alloc(12 * 1024 * 1024, 7);
  fs.writeFileSync(path.join(src, 'big.bin'), big);
  const j = job(src, base);
  await once(j);
  assert.ok(fs.readFileSync(path.join(j.t.dest, 'big.bin')).equals(big));
});

test('改过的文件：备份更新，旧内容进「旧版本」', async () => {
  const { src, base } = pair();
  w(path.join(src, 'doc', 'a.txt'), 'v1', Date.now() - 60e3);
  const j = job(src, base);
  await once(j);
  w(path.join(src, 'doc', 'a.txt'), 'v2-longer');
  await once(j);
  assert.strictEqual(r(path.join(j.t.dest, 'doc', 'a.txt')), 'v2-longer');
  const v = await hist(j);
  assert.strictEqual(v.length, 1);
  assert.strictEqual(v[0].rel, path.join('doc', 'a.txt'));
  assert.strictEqual(r(v[0].path), 'v1');
  assert.ok(v[0].path.startsWith(path.join(j.t.dest, HIST)));
  assert.strictEqual(v[0].gone, false);
  // 大小一样只改了时间也算改过
  w(path.join(src, 'doc', 'a.txt'), 'v3-longer', Date.now() + 10e3);
  await once(j);
  assert.strictEqual(r(path.join(j.t.dest, 'doc', 'a.txt')), 'v3-longer');
  assert.strictEqual((await hist(j)).length, 2);
});

test('删掉的文件 / 文件夹：从备份里消失，旧版本还在', async () => {
  const { src, base } = pair();
  w(path.join(src, 'a.txt'), 'A');
  w(path.join(src, '项目', 'x.txt'), 'X');
  w(path.join(src, '项目', '子', 'y.txt'), 'Y');
  const j = job(src, base);
  await once(j);
  assert.strictEqual(j.t.files, 3);
  fs.rmSync(path.join(src, 'a.txt'));
  fs.rmSync(path.join(src, '项目'), { recursive: true });
  await once(j);
  assert.ok(!fs.existsSync(path.join(j.t.dest, 'a.txt')));
  assert.ok(!fs.existsSync(path.join(j.t.dest, '项目')));
  const v = await hist(j);
  assert.deepStrictEqual(v.map((x) => x.rel).sort(), ['a.txt', path.join('项目', 'x.txt'), path.join('项目', '子', 'y.txt')].sort());
  assert.ok(v.every((x) => x.gone));
  assert.strictEqual(j.t.files, 0);
});

test('增量同步（文件监视发现的改动）也会把旧版本留下', async () => {
  const { src, base } = pair();
  w(path.join(src, 'a.txt'), 'A1', Date.now() - 60e3);
  w(path.join(src, 'b.txt'), 'B');
  const j = job(src, base);
  await once(j);
  w(path.join(src, 'a.txt'), 'A2!');
  fs.rmSync(path.join(src, 'b.txt'));
  w(path.join(src, 'new', 'c.txt'), 'C');
  j.stopped = false;
  await j.sync(collapse(['a.txt', 'b.txt', 'new', path.join('new', 'c.txt')]), false);
  j.stop();
  assert.strictEqual(r(path.join(j.t.dest, 'a.txt')), 'A2!');
  assert.ok(!fs.existsSync(path.join(j.t.dest, 'b.txt')));
  assert.strictEqual(r(path.join(j.t.dest, 'new', 'c.txt')), 'C');
  assert.strictEqual((await hist(j)).length, 2);
  assert.strictEqual(j.t.files, 2);
});

test('恢复：复制回原位置，原位置有文件时改名「(恢复)」，从不覆盖', async () => {
  const { src, base } = pair();
  w(path.join(src, '合同', '合同.docx'), 'v1', Date.now() - 60e3);
  const j = job(src, base);
  await once(j);
  w(path.join(src, '合同', '合同.docx'), 'v2 now');
  await once(j);
  fs.rmSync(path.join(src, '合同'), { recursive: true });
  await once(j);
  const v = await hist(j);
  assert.strictEqual(v.length, 2);
  // 原位置没有文件：直接放回去（连文件夹一起建）
  const newest = v[0];
  assert.strictEqual(r(newest.path), 'v2 now');
  const p1 = await j.restore(newest.path);
  assert.strictEqual(p1, path.join(src, '合同', '合同.docx'));
  assert.strictEqual(r(p1), 'v2 now');
  // 原位置已有文件：改名，不覆盖
  const older = v[1];
  const p2 = await j.restore(older.path);
  assert.strictEqual(p2, path.join(src, '合同', '合同 (恢复).docx'));
  assert.strictEqual(r(p2), 'v1');
  assert.strictEqual(r(p1), 'v2 now', '原文件没被覆盖');
  const p3 = await j.restore(older.path);
  assert.strictEqual(path.basename(p3), '合同 (恢复 2).docx');
  // 旧版本本身还在
  assert.ok(fs.existsSync(older.path));
  // 不是旧版本的文件不给恢复
  await assert.rejects(j.restore(path.join(src, '合同', '合同.docx')));
  await assert.rejects(j.restore(path.join(j.t.dest, '合同', '合同.docx')));
});

test('跳过规则：.DS_Store、Thumbs.db、~$ 临时文件、.tmp 不备份，备份里的这些也不动', async () => {
  for (const x of ['.DS_Store', 'Thumbs.db', 'thumbs.db', '~$报告.docx', 'a.tmp', 'B.TMP', HIST, MARK]) assert.ok(skipName(x), x);
  for (const x of ['报告.docx', 'tmp.txt', 'a.tmpl', '$a.txt', 'x~$.txt']) assert.ok(!skipName(x), x);
  const { src, base } = pair();
  for (const x of ['.DS_Store', 'Thumbs.db', '~$报告.docx', 'a.tmp', '报告.docx']) w(path.join(src, 'd', x), x);
  const j = job(src, base);
  await once(j);
  assert.deepStrictEqual(fs.readdirSync(path.join(j.t.dest, 'd')), ['报告.docx']);
  assert.strictEqual(j.t.files, 1);
  w(path.join(j.t.dest, 'd', '.DS_Store'), 'finder'); // 访达在备份盘里生成的
  await once(j);
  assert.ok(fs.existsSync(path.join(j.t.dest, 'd', '.DS_Store')));
  assert.strictEqual((await hist(j)).length, 0);
});

test('源 / 备份位置互相包含、和别的任务重叠都会被拒绝', () => {
  const { dir, src, base } = pair();
  fs.mkdirSync(path.join(src, '里面'));
  assert.match(checkPair(src, src).error, /备份位置不能在/);
  assert.match(checkPair(src, path.join(src, '里面')).error, /备份位置不能在/);
  assert.match(checkPair(src, dir).error, /要备份的文件夹在备份位置里面/);
  assert.match(checkPair(path.join(ROOT, 'nope'), base).error, /找不到要备份的文件夹/);
  assert.match(checkPair(src, path.join(ROOT, 'nope')).error, /找不到备份位置/);
  const ok = checkPair(src, base);
  assert.strictEqual(ok.dest, path.join(base, '源'));
  // 另一个任务已经备份到这里
  const src2 = path.join(dir, '源2');
  fs.mkdirSync(src2);
  fs.mkdirSync(ok.dest);
  assert.match(checkPair(src2, ok.dest, [{ src: ok.src, dest: ok.dest }]).error, /重了/);
  // 备份位置在另一个任务要备份的文件夹里
  const other = path.join(dir, '别的');
  fs.mkdirSync(path.join(other, 'x'), { recursive: true });
  assert.match(checkPair(src2, path.join(other, 'x'), [{ src: other, dest: path.join(ROOT, 'zz') }]).error, /重了/);
  // 备份位置里已有同名的别的文件夹：换个名字，不去动它
  fs.mkdirSync(path.join(base, '源2'));
  fs.writeFileSync(path.join(base, '源2', '别人的.txt'), '1');
  assert.strictEqual(checkPair(src2, base).dest, path.join(base, '源2 (2)'));
});

test('备份位置不在（硬盘没插）：等着，不往别处写；插上后自动继续', async () => {
  const { dir, src } = pair();
  const disk = path.join(dir, 'U盘');
  fs.mkdirSync(disk);
  w(path.join(src, 'a.txt'), 'A');
  const j = job(src, disk, { pollMs: 100 });
  fs.renameSync(disk, disk + '-拔掉'); // 拔掉
  j.start();
  await new Promise((r) => setTimeout(r, 300));
  assert.strictEqual(j.state, 'waiting');
  assert.ok(!fs.existsSync(disk), '不能自己把备份位置建出来');
  fs.renameSync(disk + '-拔掉', disk); // 插上
  for (let i = 0; i < 40 && !fs.existsSync(path.join(j.t.dest, 'a.txt')); i++) await new Promise((r) => setTimeout(r, 100));
  j.stop();
  assert.strictEqual(r(path.join(j.t.dest, 'a.txt')), 'A');
  assert.strictEqual(j.state, 'idle');
});

test('源文件夹不见了：等着，绝不把备份当成「全删了」挪走', async () => {
  const { src, base } = pair();
  w(path.join(src, 'a.txt'), 'A');
  const j = job(src, base);
  await once(j);
  fs.renameSync(src, src + '-x');
  await once(j);
  assert.strictEqual(j.state, 'nosrc');
  assert.ok(fs.existsSync(path.join(j.t.dest, 'a.txt')));
  assert.strictEqual((await hist(j)).length, 0);
  fs.renameSync(src + '-x', src);
});

test('文件监视：改动后几秒内自动同步', async () => {
  const { src, base } = pair();
  const j = job(src, base, { debounceMs: 300 });
  j.start();
  await new Promise((r) => setTimeout(r, 400));
  w(path.join(src, 'live.txt'), 'hi');
  for (let i = 0; i < 50 && !fs.existsSync(path.join(j.t.dest, 'live.txt')); i++) await new Promise((r) => setTimeout(r, 100));
  j.stop();
  assert.strictEqual(r(path.join(j.t.dest, 'live.txt')), 'hi');
});

test('旧版本到期清掉，永久保留时不清', async () => {
  const { src, base } = pair();
  let keep = 30;
  const j = job(src, base, { keepDays: () => keep });
  await once(j);
  const old = path.join(j.t.dest, HIST, stampOf(new Date(Date.now() - 40 * 86400e3)));
  const fresh = path.join(j.t.dest, HIST, stampOf(new Date(Date.now() - 5 * 86400e3)));
  w(path.join(old, 'a.txt'), '1');
  w(path.join(fresh, 'b.txt'), '2');
  keep = 0;
  assert.strictEqual(await j.prune(), 0);
  keep = 30;
  assert.strictEqual(await j.prune(), 1);
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(fresh));
});

test('暂停时不同步，继续后补上', async () => {
  const { src, base } = pair();
  const j = job(src, base);
  await once(j);
  j.stopped = false;
  j.setPaused(true);
  w(path.join(src, 'p.txt'), 'P');
  await j.run();
  assert.ok(!fs.existsSync(path.join(j.t.dest, 'p.txt')));
  j.setPaused(false);
  for (let i = 0; i < 30 && !fs.existsSync(path.join(j.t.dest, 'p.txt')); i++) await new Promise((r) => setTimeout(r, 50));
  j.stop();
  assert.strictEqual(r(path.join(j.t.dest, 'p.txt')), 'P');
});

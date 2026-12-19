// 自动备份的核心：把「要备份的文件夹」同步到「备份位置」，改过 / 删掉的旧文件挪进备份位置下的「.自动备份-旧版本」。
// 不依赖 Electron，方便单元测试。
// 铁律：源文件夹只读。所有写、改名、删除都经过 W.* 包装，包装里会检查目标路径一定在备份位置里面；
// 唯一会往源文件夹写东西的是用户手动点的「恢复」，而且只新建文件、从不覆盖。
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { pipeline } = require('stream/promises');

const HIST = '.自动备份-旧版本';
const MARK = '.自动备份.json';
const TMP_RE = /^\.bk-[0-9a-f]{12}\.tmp$/;
const CI = process.platform === 'win32' || process.platform === 'darwin'; // 文件名不分大小写的系统
const SYS = new Set(['.ds_store', 'thumbs.db', 'ehthumbs.db', '.spotlight-v100', '.trashes', '.fseventsd', '.temporaryitems', '$recycle.bin', 'system volume information', HIST.toLowerCase(), MARK.toLowerCase()]);
const BIG = 8 * 1024 * 1024;
const MTIME_SLACK = 2000; // U 盘常见的 FAT 格式修改时间只精确到 2 秒

/** 不备份的文件：系统垃圾、Office 打开时的 ~$ 临时文件、.tmp */
function skipName(n) {
  const l = n.toLowerCase();
  return SYS.has(l) || n.startsWith('~$') || l.endsWith('.tmp');
}
const key = (n) => (CI ? n.normalize('NFC').toLowerCase() : n.normalize('NFC'));

function real(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}
/** child 是否就是 parent 或在 parent 里面 */
function inside(child, parent) {
  const a = CI ? real(child).toLowerCase() : real(child);
  const b = CI ? real(parent).toLowerCase() : real(parent);
  const r = path.relative(b, a);
  return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r));
}
const overlap = (a, b) => inside(a, b) || inside(b, a);
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

function readMark(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, MARK), 'utf8')); } catch { return null; }
}
function sameSrc(m, src) { return m && m.src && (CI ? m.src.toLowerCase() === src.toLowerCase() : m.src === src); }

/** 备份放在「备份位置/源文件夹名」里，免得把备份位置里原来的东西当成多余文件挪走 */
function chooseDest(src, base) {
  if (sameSrc(readMark(base), src)) return base; // 选的就是以前的备份文件夹
  let name = path.basename(src).replace(/[<>:"/\\|?*]/g, '').trim();
  if (!name) name = (src.match(/^([a-z]):/i)?.[1]?.toUpperCase() || '') + '盘';
  for (let i = 1; i < 100; i++) {
    const d = path.join(base, i === 1 ? name : `${name} (${i})`);
    if (!fs.existsSync(d)) return d;
    if (!isDir(d)) continue;
    const m = readMark(d);
    if (sameSrc(m, src)) return d; // 以前备份过，接着用
    if (!m && fs.readdirSync(d).length === 0) return d; // 空文件夹
  }
  return path.join(base, `${name} (${Date.now()})`);
}

/**
 * 检查一对文件夹能不能用来备份。返回 { dest } 或 { error }。
 * others：已有任务 [{ src, dest }]
 */
function checkPair(src, base, others = []) {
  if (!src || !isDir(src)) return { error: '找不到要备份的文件夹' };
  if (!base || !isDir(base)) return { error: '找不到备份位置' };
  src = real(src);
  base = real(base);
  if (inside(base, src)) return { error: '备份位置不能在要备份的文件夹里面，换一个地方' };
  if (inside(src, base)) return { error: '要备份的文件夹在备份位置里面了，换一个备份位置' };
  const dest = chooseDest(src, base);
  for (const o of others) {
    if (o.dest && (overlap(dest, o.dest) || overlap(src, o.dest))) return { error: '和另一个备份任务的备份位置重了，换一个地方' };
    if (o.src && overlap(dest, o.src)) return { error: '备份位置和另一个任务要备份的文件夹重了，换一个地方' };
  }
  return { src, base, dest };
}

function stampOf(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}
function parseStamp(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d)-(\d\d)-(\d\d)/.exec(s);
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : NaN;
}

async function lst(p) {
  try { return await fsp.lstat(p); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
}
async function freeName(p, word) {
  // a.txt → a (恢复).txt → a (恢复 2).txt …
  const ext = path.extname(p);
  const stem = p.slice(0, p.length - ext.length);
  for (let i = 1; ; i++) {
    const c = word ? `${stem} (${word}${i > 1 ? ' ' + i : ''})${ext}` : i === 1 ? p : `${stem} (${i})${ext}`;
    if (!(await lst(c))) return c;
  }
}

class Job extends EventEmitter {
  /**
   * t：保存下来的任务 { id, src, base, dest, paused, lastSync, files, bytes }
   * o：{ keepDays: () => 天数（0 = 永久）, debounceMs, fullMs, pollMs }
   */
  constructor(t, o = {}) {
    super();
    this.t = { files: 0, bytes: 0, lastSync: 0, paused: false, ...t };
    this.o = { keepDays: () => 30, debounceMs: 3000, fullMs: 10 * 60e3, pollMs: 5000, ...o };
    this.histRoot = path.join(this.t.dest, HIST);
    this.state = 'idle'; // idle | syncing | waiting | nosrc
    this.dirty = new Set();
    this.needFull = true;
    this.running = false;
    this.prog = null; // { done, total }
    this.fails = 0; // 上一轮没备份上的文件数
    this.lastPrune = 0;
  }

  // ---------- 只允许写备份位置 ----------
  guard(p) {
    const under = (a, b) => { const r = path.relative(b, a); return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)); };
    if (!under(path.resolve(p), this.t.dest) || under(path.resolve(p), this.t.src)) throw new Error('refuse to write outside backup: ' + p);
    return p;
  }

  start() {
    this.stopped = false;
    this.timer = setInterval(() => { this.needFull = true; this.run(); }, this.o.fullMs);
    this.poll = setInterval(() => { if (this.state === 'waiting' || this.state === 'nosrc') this.run(); }, this.o.pollMs);
    this.run();
  }
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    clearInterval(this.poll);
    clearTimeout(this.deb);
    this.unwatch();
  }
  setPaused(on) {
    this.t.paused = !!on;
    if (on) { clearTimeout(this.deb); this.unwatch(); } else { this.needFull = true; this.run(); }
    this.changed(true);
  }
  syncNow() { this.needFull = true; this.run(); }

  info() {
    const { id, src, base, dest, paused, lastSync, files, bytes } = this.t;
    return { id, src, base, dest, name: path.basename(src) || src, paused, lastSync, files, bytes, state: this.state, prog: this.prog, fails: this.fails, failMsg: this.failMsg || '' };
  }
  changed(save) { this.emit('change', save); }

  // ---------- 监视源文件夹 ----------
  watch() {
    if (this.watcher || this.t.paused || this.stopped) return;
    try {
      this.watcher = fs.watch(this.t.src, { recursive: true }, (_ev, f) => this.touch(f ? String(f) : null));
      this.watcher.on('error', () => this.unwatch()); // 源文件夹被拔掉等：靠定时全量比对兜底，下次准备好时重新监视
    } catch { this.watcher = null; }
  }
  unwatch() { try { this.watcher?.close(); } catch {} this.watcher = null; }
  touch(rel) {
    if (this.t.paused || this.stopped) return;
    if (rel == null) this.needFull = true;
    else {
      rel = path.normalize(rel);
      if (rel.split(path.sep).some(skipName)) return;
      this.dirty.add(rel);
    }
    clearTimeout(this.deb);
    this.deb = setTimeout(() => this.run(), this.o.debounceMs);
  }

  // 源 / 备份位置都在吗
  async ready() {
    if (!isDir(this.t.src)) { this.unwatch(); return this.setState('nosrc'); }
    if (!isDir(this.t.dest)) {
      // 备份位置的上一级还在（硬盘插着）只是文件夹被删了：重建；上一级也不在 = 硬盘没插
      if (!isDir(this.t.base)) return this.setState('waiting');
      try { await fsp.mkdir(this.t.dest); } catch { return this.setState('waiting'); }
    }
    if (!fs.existsSync(path.join(this.t.dest, MARK))) {
      try { await fsp.writeFile(this.guard(path.join(this.t.dest, MARK)), JSON.stringify({ app: '自动备份', src: this.t.src, created: Date.now() }, null, 1)); } catch {}
    }
    this.watch();
    return true;
  }
  setState(s) {
    if (this.state !== s) { this.state = s; this.changed(); }
    return false;
  }

  async run() {
    if (this.running) { this.again = true; return; }
    if (this.t.paused || this.stopped) return;
    this.running = true;
    try {
      for (;;) {
        this.again = false;
        if (this.t.paused || this.stopped) break;
        if (!(await this.ready())) { this.needFull = true; break; } // 等插上 / 等源文件夹回来，poll 会再叫
        const full = this.needFull;
        const dirty = [...this.dirty];
        this.needFull = false;
        this.dirty.clear();
        if (!full && !dirty.length) { this.setState('idle'); break; }
        await this.sync(full ? [''] : collapse(dirty), full);
        if (!this.again && !this.needFull && !this.dirty.size) break;
      }
    } catch (e) {
      this.fails = Math.max(1, this.fails);
      this.failMsg = String(e.message || e);
      this.needFull = true;
    } finally {
      this.running = false;
      this.prog = null;
      if (this.state === 'syncing') this.state = 'idle';
      this.changed(true);
    }
  }

  // ---------- 比对 + 执行 ----------
  async sync(rels, full) {
    const ops = [];
    const acc = { files: 0, bytes: 0, errs: [] };
    for (const r of rels) await this.plan(r, ops, acc);
    const copies = ops.filter((o) => o.t === 'copy').length;
    this.prog = { done: 0, total: copies };
    if (ops.length) this.setState('syncing');
    let stamp = null;
    const st = () => {
      if (stamp) return stamp;
      const s = stampOf();
      for (let i = 1; ; i++) { stamp = i === 1 ? s : `${s} (${i})`; if (!fs.existsSync(path.join(this.histRoot, stamp))) return stamp; } // 同一秒里的两轮分开放
    };
    let last = 0;
    for (const op of ops) {
      if (this.stopped || this.t.paused) { this.needFull = true; break; }
      try {
        await this.exec(op, st);
      } catch (e) {
        if (!isDir(this.t.dest) || !isDir(this.t.src)) { this.needFull = true; this.prog = null; return; } // 中途拔掉了
        acc.errs.push(op.rel);
      }
      if (op.t === 'copy') {
        this.prog.done++;
        if (Date.now() - last > 250) { last = Date.now(); this.changed(); }
      }
    }
    this.fails = acc.errs.length;
    this.failMsg = acc.errs.length ? acc.errs.slice(0, 3).join('、') : '';
    if (full) {
      this.t.files = acc.files;
      this.t.bytes = acc.bytes;
      if (!acc.errs.length) this.t.lastSync = Date.now();
      if (Date.now() - this.lastPrune > 3600e3) await this.prune();
    } else {
      for (const op of ops) {
        if (op.dFiles) { this.t.files -= op.dFiles; this.t.bytes -= op.dBytes; }
        if (op.t === 'copy') { this.t.files += 1; this.t.bytes += op.size; }
      }
      this.t.files = Math.max(0, this.t.files);
      this.t.bytes = Math.max(0, this.t.bytes);
      if (!acc.errs.length) this.t.lastSync = Date.now();
    }
    if (acc.errs.length) this.needRetry();
    this.prog = null;
    this.setState('idle');
  }
  needRetry() {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => { this.needFull = true; this.run(); }, 60e3); // 被占用的文件一分钟后再试
  }

  async plan(rel, ops, acc) {
    const sp = path.join(this.t.src, rel);
    const dp = path.join(this.t.dest, rel);
    let s;
    try { s = await lst(sp); } catch { acc.errs.push(rel); return; } // 读不了：不当成删掉
    const d = await lst(dp).catch(() => null);
    const sOk = s && (s.isFile() || s.isDirectory());
    if (!sOk) {
      if (d && rel) ops.push(await this.histOp(rel, d));
      return;
    }
    if (s.isFile()) {
      acc.files++;
      acc.bytes += s.size;
      if (d && d.isFile() && d.size === s.size && Math.abs(d.mtimeMs - s.mtimeMs) <= MTIME_SLACK) return;
      const op = { t: 'copy', rel, size: s.size };
      if (d) { const h = await this.histOp(rel, d); op.dFiles = h.dFiles; op.dBytes = h.dBytes; op.dir = h.dir; }
      ops.push(op);
      return;
    }
    // 文件夹
    if (d && !d.isDirectory()) { ops.push(await this.histOp(rel, d)); }
    if (!d || !d.isDirectory()) ops.push({ t: 'mkdir', rel });
    let names;
    try { names = await fsp.readdir(sp); } catch { acc.errs.push(rel || '.'); return; }
    const have = new Set();
    for (const n of names) {
      have.add(key(n));
      if (!skipName(n)) await this.plan(path.join(rel, n), ops, acc);
    }
    if (!d || !d.isDirectory()) return;
    const dnames = await fsp.readdir(dp).catch(() => []);
    for (const n of dnames) {
      if (have.has(key(n))) continue;
      const r = path.join(rel, n);
      if (TMP_RE.test(n)) ops.push({ t: 'unlink', rel: r }); // 上次没写完的临时文件
      else if (!skipName(n)) { const x = await lst(path.join(this.t.dest, r)).catch(() => null); if (x) ops.push(await this.histOp(r, x)); }
    }
  }
  async histOp(rel, d) {
    const op = { t: 'hist', rel, dir: d.isDirectory(), dFiles: 1, dBytes: d.size };
    if (op.dir) {
      op.dFiles = 0; op.dBytes = 0;
      const walk = async (p) => {
        for (const e of await fsp.readdir(p, { withFileTypes: true }).catch(() => [])) {
          if (e.isDirectory()) await walk(path.join(p, e.name));
          else if (e.isFile() && !skipName(e.name)) { op.dFiles++; op.dBytes += (await lst(path.join(p, e.name)).catch(() => null))?.size || 0; }
        }
      };
      await walk(path.join(this.t.dest, rel));
    }
    return op;
  }

  async exec(op, st) {
    const dp = path.join(this.t.dest, op.rel);
    if (op.t === 'mkdir') return fsp.mkdir(this.guard(dp), { recursive: true });
    if (op.t === 'unlink') return fsp.unlink(this.guard(dp)).catch(() => {});
    if (op.t === 'hist') return this.toHist(op.rel, st());
    // copy：先写临时文件，写完再改名；原来的旧版本先挪进「旧版本」
    const sp = path.join(this.t.src, op.rel);
    await fsp.mkdir(this.guard(path.dirname(dp)), { recursive: true });
    const tmp = this.guard(path.join(path.dirname(dp), `.bk-${crypto.randomBytes(6).toString('hex')}.tmp`));
    try {
      const before = await fsp.stat(sp);
      // 小文件用系统的复制（快）；大文件流式复制，边读边写，不占内存
      if (before.size < BIG) await fsp.copyFile(sp, tmp, fs.constants.COPYFILE_EXCL);
      else await pipeline(fs.createReadStream(sp, { highWaterMark: 1 << 20 }), fs.createWriteStream(tmp, { flags: 'wx', highWaterMark: 1 << 20 }));
      await fsp.utimes(tmp, before.atime, before.mtime);
      const after = await fsp.stat(sp).catch(() => null);
      if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs) this.touch(op.rel); // 复制时又被改了：等会儿再来一次
      if (await lst(dp)) await this.toHist(op.rel, st());
      await fsp.rename(tmp, this.guard(dp));
    } catch (e) {
      await fsp.unlink(tmp).catch(() => {});
      throw e;
    }
  }
  async toHist(rel, stamp) {
    const to = await freeName(path.join(this.histRoot, stamp, rel));
    await fsp.mkdir(this.guard(path.dirname(to)), { recursive: true });
    await fsp.rename(this.guard(path.join(this.t.dest, rel)), this.guard(to));
  }

  // ---------- 旧版本 ----------
  async prune() {
    this.lastPrune = Date.now();
    const days = Number(this.o.keepDays()) || 0;
    if (!days) return 0;
    let n = 0;
    for (const s of await fsp.readdir(this.histRoot).catch(() => [])) {
      const t = parseStamp(s);
      if (t && Date.now() - t > days * 86400e3) {
        await fsp.rm(this.guard(path.join(this.histRoot, s)), { recursive: true, force: true }).catch(() => {});
        n++;
      }
    }
    return n;
  }
  /** 旧版本列表，新的在前：[{ path, rel, name, stamp, time, size, gone }] */
  async versions(limit = 3000) {
    const out = [];
    const stamps = (await fsp.readdir(this.histRoot).catch(() => [])).filter((s) => !isNaN(parseStamp(s))).sort().reverse();
    for (const s of stamps) {
      const root = path.join(this.histRoot, s);
      const walk = async (p) => {
        for (const e of await fsp.readdir(p, { withFileTypes: true }).catch(() => [])) {
          if (out.length >= limit) return;
          const f = path.join(p, e.name);
          if (e.isDirectory()) await walk(f);
          else if (e.isFile() && !skipName(e.name)) {
            const st = await lst(f).catch(() => null);
            const rel = path.relative(root, f);
            out.push({ path: f, rel, name: e.name, stamp: s, time: parseStamp(s), size: st?.size || 0, mtime: st?.mtimeMs || 0, gone: !(await lst(path.join(this.t.src, rel)).catch(() => 1)) });
          }
        }
      };
      await walk(root);
      if (out.length >= limit) break;
    }
    return out;
  }
  /** 把一个旧版本复制回源文件夹的原位置；原位置有文件时改名「xxx (恢复).ext」，绝不覆盖。返回恢复到的路径 */
  async restore(p) {
    if (!inside(p, this.histRoot) || inside(p, this.t.src)) throw new Error('不是这个任务的旧版本');
    const r = path.relative(this.histRoot, p).split(path.sep);
    if (r.length < 2 || isNaN(parseStamp(r[0]))) throw new Error('不是这个任务的旧版本');
    if (!isDir(this.t.src)) throw new Error('找不到要备份的文件夹，没法恢复');
    const target = path.join(this.t.src, ...r.slice(1));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    for (let i = 0; i < 5; i++) {
      const to = await freeName(target, (await lst(target)) ? '恢复' : '');
      try {
        await fsp.copyFile(p, to, fs.constants.COPYFILE_EXCL); // EXCL：万一同时冒出同名文件也不覆盖
        const st = await fsp.stat(p);
        await fsp.utimes(to, st.atime, st.mtime).catch(() => {});
        return to;
      } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    throw new Error('恢复失败，请再试一次');
  }
}

/** 去掉被上级目录包含的路径 */
function collapse(rels) {
  const sorted = [...new Set(rels)].sort((a, b) => a.length - b.length);
  const out = [];
  for (const r of sorted) if (!out.some((o) => o === '.' || r === o || r.startsWith(o + path.sep))) out.push(r);
  return out.map((r) => (r === '.' ? '' : r));
}

module.exports = { Job, checkPair, chooseDest, skipName, inside, stampOf, parseStamp, collapse, HIST, MARK };

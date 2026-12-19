// 自动备份界面：任务列表、添加备份、找回旧版本、设置
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmt = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB');
const num = (n) => Number(n || 0).toLocaleString('zh-CN');
const bk = window.bk;

const SVG = (d) => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const I = {
  history: SVG('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>'),
  folder: SVG('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  drive: SVG('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 14h.01M11 14h6"/>'),
  file: SVG('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
  arrow: SVG('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  plus: SVG('<path d="M12 5v14M5 12h14"/>'),
  check: SVG('<path d="M5 12.5 10 17l9-10"/>'),
  more: SVG('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'),
  x: SVG('<path d="M6 6l12 12M18 6 6 18"/>'),
  sync: SVG('<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 20v-4h-4"/>'),
  pause: SVG('<path d="M9 5v14M15 5v14"/>'),
  play: SVG('<path d="M7 5v14l11-7z"/>'),
  open: SVG('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/><path d="M3 7v10a2 2 0 0 0 2 2h12l4-8H8l-3 6"/>'),
  trash: SVG('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'),
};
const fillIcons = (root = document) => root.querySelectorAll('[data-i]').forEach((el) => { el.innerHTML = I[el.dataset.i] || ''; });

function toast(text, actions = [], ms = 5000) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span class="t">${esc(text)}</span>`;
  for (const a of actions) {
    const b = document.createElement('button');
    b.textContent = a.label;
    b.onclick = () => { a.fn(); el.remove(); };
    el.appendChild(b);
  }
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}
function ask(title, text, yes, opts = {}) {
  return new Promise((resolve) => {
    $('askTitle').textContent = title;
    $('askText').innerHTML = esc(text) + (opts.path ? `<span class="pathbox">${esc(opts.path)}</span>` : '');
    $('askYes').textContent = yes;
    $('askYes').className = 'btn' + (opts.danger ? ' danger' : '');
    $('askNo').hidden = !!opts.noCancel;
    $('askDlg').hidden = false;
    const done = (v) => { $('askDlg').hidden = true; resolve(v); };
    $('askYes').onclick = () => done(true);
    $('askNo').onclick = () => done(false);
  });
}

let S = await bk.settings();
let tasks = await bk.tasks();
const mac = S.platform === 'darwin';
const T = {
  finder: mac ? '访达' : '文件资源管理器',
  tray: mac ? '屏幕右上角的菜单栏' : '屏幕右下角的托盘（任务栏通知区域）',
};

// ---------------- 时间 ----------------
function ago(t) {
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 50) return '刚刚';
  if (s < 3600) return Math.round(s / 60) + ' 分钟前';
  const d = new Date(t);
  const today = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === today.toDateString()) return '今天 ' + hm;
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return '昨天 ' + hm;
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hm}`;
}

// ---------------- 任务列表 ----------------
function status(t) {
  if (t.paused) return { cls: 'paused', lab: '已暂停' };
  if (t.state === 'waiting') return { cls: 'wait', lab: '找不到备份位置，插上后自动继续' };
  if (t.state === 'nosrc') return { cls: 'wait', lab: '找不到要备份的文件夹，回来后自动继续' };
  if (t.state === 'syncing') {
    const left = t.prog ? t.prog.total - t.prog.done : 0;
    return { cls: 'syncing', lab: left > 0 ? `同步中，还剩 ${num(left)} 个文件` : '正在比对文件…' };
  }
  if (t.fails) return { cls: 'err', lab: `有 ${num(t.fails)} 个文件没备份上`, tip: '可能正被别的软件占用，一会儿自动再试' };
  if (!t.lastSync) return { cls: 'syncing', lab: '准备中…' };
  return { cls: '', lab: '已同步' };
}
function card(t) {
  const s = status(t);
  const meta = [t.lastSync ? '上次同步 ' + ago(t.lastSync) : '', t.lastSync || t.files ? `${num(t.files)} 个文件` : '', t.lastSync || t.bytes ? fmt(t.bytes) : ''].filter(Boolean);
  const metaS = [s.tip, ...meta].filter(Boolean).join(' · ');
  const prog = t.state === 'syncing' && t.prog && t.prog.total > 0 ? `<div class="bar-p"><i style="width:${(t.prog.done / t.prog.total) * 100}%"></i></div>` : '';
  return `<div class="card task ${t.paused ? 'off' : ''}" data-id="${esc(t.id)}">
    <div class="ti">${I.folder}</div>
    <div class="bd">
      <div class="nm" title="${esc(t.src)}">${esc(t.name)}</div>
      <div class="paths"><span class="p" data-open="${esc(t.src)}" title="在${T.finder}中打开：${esc(t.src)}">${esc(t.src)}</span>${I.arrow}<span class="p" data-open="${esc(t.dest)}" title="在${T.finder}中打开：${esc(t.dest)}">${esc(t.dest)}</span></div>
      <div class="st ${s.cls}"><span class="dot"></span><span class="lab">${esc(s.lab)}</span>${metaS ? `<span class="meta">${esc(metaS)}</span>` : ''}</div>
      ${prog}
    </div>
    <div class="acts">
      <button class="btn ghost sm" data-act="versions">${I.history}找回旧文件</button>
      <button class="btn ghost sm" data-act="sync" title="立即同步" ${t.state === 'syncing' && !t.paused ? 'disabled' : ''}>${I.sync}<span class="tx">立即同步</span></button>
      <button class="btn ghost sm" data-act="pause" title="${t.paused ? '继续' : '暂停'}">${t.paused ? I.play + '<span class="tx">继续</span>' : I.pause + '<span class="tx">暂停</span>'}</button>
      <button class="ibtn" data-act="more" title="更多">${I.more}</button>
    </div>
  </div>`;
}
function paint() {
  $('empty').hidden = tasks.length > 0;
  $('listView').hidden = !tasks.length;
  if (!tasks.length) return;
  const files = tasks.reduce((a, t) => a + (t.files || 0), 0);
  const bytes = tasks.reduce((a, t) => a + (t.bytes || 0), 0);
  $('sum').textContent = `${tasks.length} 个 · 共 ${num(files)} 个文件，${fmt(bytes)}`;
  const anyOn = tasks.some((t) => !t.paused);
  $('pauseAll').innerHTML = anyOn ? I.pause + '全部暂停' : I.play + '全部继续';
  $('pauseAll').hidden = tasks.length < 2;
  const sel = window.getSelection && String(window.getSelection());
  if (sel) return; // 用户在选文字时不重画
  $('list').innerHTML = tasks.map(card).join('');
}
function paintSettings() {
  $('keepDays').value = String(S.keepDays);
  $('atLogin').checked = !!S.atLogin;
  $('ver').textContent = 'v' + S.version;
  document.querySelectorAll('.points li')[0].lastChild.textContent = S.keepDays ? `误删、改坏的文件，旧版本会保留 ${S.keepDays} 天，一键找回` : '误删、改坏的文件，旧版本一直保留，一键找回';
}
bk.on('tasks', (t) => { tasks = t; paint(); if (verId) refreshVersionsSoon(); });
setInterval(paint, 30e3); // 「几分钟前」跟着走

// ---------------- 任务上的按钮 ----------------
$('list').addEventListener('click', async (e) => {
  const op = e.target.closest('[data-open]');
  if (op) { const r = await bk.open(op.dataset.open); if (r) toast(r); return; }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = b.closest('.task').dataset.id;
  const t = tasks.find((x) => x.id === id);
  if (!t) return;
  const act = b.dataset.act;
  if (act === 'sync') { tasks = await bk.syncNow(id); paint(); }
  if (act === 'pause') { tasks = await bk.pause(id, !t.paused); paint(); }
  if (act === 'versions') openVersions(t);
  if (act === 'more') showMenu(b, t);
});
function showMenu(anchor, t) {
  const m = $('menu');
  m.innerHTML = `<button data-m="src">${I.folder}打开要备份的文件夹</button><button data-m="dest">${I.open}打开备份文件夹</button><hr><button data-m="del" class="danger">${I.trash}删除这个备份任务</button>`;
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  m.style.top = Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8) + 'px';
  m.style.left = Math.max(8, r.right - m.offsetWidth) + 'px';
  m.onclick = async (e) => {
    const k = e.target.closest('[data-m]')?.dataset.m;
    if (!k) return;
    m.hidden = true;
    if (k === 'src' || k === 'dest') { const r2 = await bk.open(k === 'src' ? t.src : t.dest); if (r2) toast(k === 'dest' ? '找不到备份文件夹，备份盘可能没插上' : r2); }
    if (k === 'del') {
      const ok = await ask('删除这个备份任务？', `以后「${t.name}」不再自动备份。已经备份好的文件和旧版本都会留在下面这个文件夹里，不会删除。`, '删除任务', { danger: true, path: t.dest });
      if (ok) { tasks = await bk.remove(t.id); paint(); toast('已删除任务，备份文件还留着', [{ label: '打开备份文件夹', fn: () => bk.open(t.dest) }]); }
    }
  };
}
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#menu') && !e.target.closest('[data-act="more"]')) $('menu').hidden = true; });
window.addEventListener('blur', () => { $('menu').hidden = true; });
$('pauseAll').onclick = async () => { tasks = await bk.pauseAll(tasks.some((t) => !t.paused)); paint(); };

// ---------------- 添加备份 ----------------
let pick = { src: '', base: '' };
async function check() {
  const note = $('addNote');
  $('addOk').disabled = true;
  if (!pick.src || !pick.base) { note.hidden = true; return; }
  const r = await bk.check(pick.src, pick.base);
  note.hidden = false;
  if (r.error) { note.className = 'note bad'; note.textContent = r.error; return; }
  note.className = 'note';
  note.textContent = `会备份到「${r.dest}」。只在这个文件夹里放备份，备份位置里原有的东西不会动。`;
  $('addOk').disabled = false;
}
function setPick(k, p) {
  pick[k] = p || '';
  const box = k === 'src' ? $('pSrc') : $('pDest');
  box.classList.toggle('set', !!p);
  const name = p ? p.split(/[\\/]/).filter(Boolean).pop() || p : '';
  (k === 'src' ? $('tSrc') : $('tDest')).innerHTML = p ? `<b>${esc(name)}</b><small>${esc(p)}</small>` : k === 'src' ? '选择文件夹…' : '选择备份位置…';
  box.title = p || '';
  check();
}
function openAdd(src = '') {
  pick = { src: '', base: '' };
  setPick('src', src);
  setPick('base', '');
  $('addDlg').hidden = false;
}
$('addHero').onclick = () => openAdd();
$('addTop').onclick = () => openAdd();
$('addCancel').onclick = () => { $('addDlg').hidden = true; };
$('pSrc').onclick = async () => { const p = await bk.pickDir('src'); if (p) setPick('src', p); };
$('pDest').onclick = async () => { const p = await bk.pickDir('dest'); if (p) setPick('base', p); };
$('addOk').onclick = async () => {
  $('addOk').disabled = true;
  const r = await bk.add(pick.src, pick.base);
  if (r.error) { $('addNote').className = 'note bad'; $('addNote').textContent = r.error; $('addNote').hidden = false; return; }
  $('addDlg').hidden = true;
  tasks = r.tasks;
  paint();
  afterAdd(r);
};
async function afterAdd(r) {
  if (r.first) {
    await ask('备份会一直在后台进行', `关掉窗口后，自动备份会留在${T.tray}里继续工作，文件一有改动就备份。已经设成开机自动启动，不想要可以在窗口最下面关掉。`, '知道了', { noCancel: true });
  } else toast('开始备份了，第一次要把文件全部复制一遍，之后只备份改动');
}

// ---------------- 找回旧版本 ----------------
let verId = null;
let vers = [];
let verT = null;
async function openVersions(t) {
  verId = t.id;
  $('verTitle').textContent = `找回「${t.name}」里的旧文件`;
  $('verSub').textContent = `改过或删掉的文件，旧的会在这里保留${S.keepDays ? ' ' + S.keepDays + ' 天' : ''}。点「恢复」会放回原来的位置；那里已经有同名文件时会另存一份，不会覆盖。`;
  $('verQ').value = '';
  $('verList').innerHTML = '<p class="vempty">正在读取…</p>';
  $('verDlg').hidden = false;
  $('verQ').focus();
  await loadVersions();
}
async function loadVersions() {
  if (!verId) return;
  try { vers = await bk.versions(verId); } catch (e) { vers = []; $('verList').innerHTML = `<p class="vempty">${esc(e.message || e)}</p>`; return; }
  paintVersions();
}
function refreshVersionsSoon() { clearTimeout(verT); verT = setTimeout(loadVersions, 800); }
function dayLabel(t) {
  const d = new Date(t);
  const today = new Date();
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return '今天';
  if (d.toDateString() === y.toDateString()) return '昨天';
  return `${d.getFullYear() === today.getFullYear() ? '' : d.getFullYear() + ' 年 '}${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}
function paintVersions() {
  const q = $('verQ').value.trim().toLowerCase();
  const list = q ? vers.filter((v) => v.rel.toLowerCase().includes(q)) : vers;
  if (!vers.length) { $('verList').innerHTML = '<p class="vempty">还没有旧版本。<br>以后改过或删掉的文件，旧的会出现在这里。</p>'; return; }
  if (!list.length) { $('verList').innerHTML = '<p class="vempty">没有找到名字里带这个词的文件</p>'; return; }
  const sep = S.platform === 'win32' ? '\\' : '/';
  let html = '';
  let day = '';
  const shown = list.slice(0, 400);
  for (const v of shown) {
    const dl = dayLabel(v.time);
    if (dl !== day) { day = dl; html += `<div class="vday">${esc(dl)}</div>`; }
    const d = new Date(v.time);
    const dir = v.rel.includes(sep) ? v.rel.slice(0, v.rel.lastIndexOf(sep)) : '';
    html += `<div class="vrow"><span class="fi">${I.file}</span><span class="vn"><b title="${esc(v.rel)}">${esc(v.name)}</b><small>${esc(dir ? dir + ' · ' : '')}${fmt(v.size)}</small></span>
      <span class="tag ${v.gone ? 'del' : ''}">${v.gone ? '已删除' : '改动前'}</span>
      <span class="tm">${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 存下</span>
      <button class="link" data-vshow="${esc(v.path)}">查看</button>
      <button class="btn ghost sm" data-restore="${esc(v.path)}">恢复</button></div>`;
  }
  if (list.length > shown.length) html += `<p class="vempty">还有 ${num(list.length - shown.length)} 个，搜一下文件名能更快找到</p>`;
  $('verList').innerHTML = html;
}
$('verQ').oninput = paintVersions;
$('verClose').onclick = () => { $('verDlg').hidden = true; verId = null; };
$('verList').addEventListener('click', async (e) => {
  const s = e.target.closest('[data-vshow]');
  if (s) return bk.show(s.dataset.vshow);
  const b = e.target.closest('[data-restore]');
  if (!b) return;
  b.disabled = true;
  try {
    const to = await bk.restore(verId, b.dataset.restore);
    const name = to.split(/[\\/]/).pop();
    toast(`已恢复：${name}`, [{ label: `在${T.finder}中显示`, fn: () => bk.show(to) }], 7000);
    b.textContent = '已恢复';
  } catch (err) {
    toast('恢复失败：' + String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    b.disabled = false;
  }
});

// ---------------- 设置 ----------------
$('keepDays').onchange = async (e) => { S = await bk.setSettings({ keepDays: Number(e.target.value) }); paintSettings(); };
$('atLogin').onchange = async (e) => { S = await bk.setSettings({ atLogin: e.target.checked }); paintSettings(); toast(S.atLogin ? '开机后会自动在后台备份' : '开机不再自动启动，要记得手动打开才会备份'); };
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('menu').hidden) $('menu').hidden = true;
  else if (!$('askDlg').hidden) $('askNo').hidden || $('askNo').click();
  else if (!$('verDlg').hidden) $('verClose').click();
  else if (!$('addDlg').hidden) $('addCancel').click();
});

// 把文件夹拖进窗口 = 添加备份
let depth = 0;
document.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { depth++; document.body.classList.add('dragging'); } });
document.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  depth = 0;
  document.body.classList.remove('dragging');
  const f = e.dataTransfer.files[0];
  const p = f && bk.pathOf(f);
  if (!p) return;
  if (!$('addDlg').hidden && pick.src) setPick('base', p);
  else openAdd(p);
});

$('heroIco').innerHTML = I.history;
fillIcons();
window.__bk = { openAdd, setPick, openVersions, get tasks() { return tasks; } }; // 自动化测试用
paintSettings();
paint();

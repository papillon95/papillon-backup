// 自动备份界面（bk://ui/）用的本机功能
const { contextBridge, ipcRenderer, webUtils } = require('electron');

if (location.protocol === 'bk:' && location.host === 'ui') {
  const call = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
  document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add(process.platform === 'darwin' ? 'os-mac' : 'os-win'), { once: true });
  contextBridge.exposeInMainWorld('bk', {
    settings: () => call('settings'),
    setSettings: (p) => call('settings:set', p),
    tasks: () => call('tasks'),
    pickDir: (kind) => call('pickDir', kind),
    pathOf: (file) => webUtils.getPathForFile(file),
    check: (src, base) => call('check', src, base),
    add: (src, base) => call('add', src, base),
    remove: (id) => call('remove', id),
    pause: (id, on) => call('pause', id, on),
    pauseAll: (on) => call('pauseAll', on),
    syncNow: (id) => call('syncNow', id),
    versions: (id) => call('versions', id),
    restore: (id, p) => call('restore', id, p),
    show: (p) => call('show', p),
    open: (p) => call('open', p),
    testAdd: (src, base) => call('test:add', src, base),
    on: (ch, fn) => { if (ch === 'tasks') ipcRenderer.on(ch, (_e, d) => fn(d)); },
  });
}

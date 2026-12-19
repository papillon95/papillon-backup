// 把 Windows 用的界面字体（思源黑体 Noto Sans SC，开源 OFL 许可，和梭子同一个文件）放进 ui/fonts/。
// 字体 7.8MB，不进 git：先找本机梭子项目里的那份，没有再从 COS 下载；都核对 SHA-256。打 Windows 包前会自动跑。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONT = { name: 'NotoSansSC-VF.woff2', url: 'https://mamahug-1256157831.cos.ap-guangzhou.myqcloud.com/shuttle/fonts/NotoSansSC-VF.woff2', sha: 'b5a0c63d8ea2ad277712f1c88209604b5acf007c8e2d0bffa313e3f1ad8642f1' };
const out = path.join(root, 'ui', 'fonts', FONT.name);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
if (fs.existsSync(out) && sha(fs.readFileSync(out)) === FONT.sha) { console.log('字体已就绪'); process.exit(0); }
const local = path.join(root, '..', 'aidesk-desktop', 'fonts', FONT.name);
let buf = fs.existsSync(local) ? fs.readFileSync(local) : null;
if (!buf || sha(buf) !== FONT.sha) {
  const r = await fetch(FONT.url);
  if (!r.ok) throw new Error('下载字体失败：HTTP ' + r.status);
  buf = Buffer.from(await r.arrayBuffer());
}
if (sha(buf) !== FONT.sha) throw new Error('字体校验不通过');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, buf);
console.log('已放入字体 ui/fonts/' + FONT.name);

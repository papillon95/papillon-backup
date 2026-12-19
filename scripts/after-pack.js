// 打包后：关掉 Electron 里用不着的危险开关；Mac 上补 ad-hoc 签名（没有苹果开发者证书时，
// 不签的话 Apple 芯片的 Mac 会提示「已损坏」，签了以后可以在「隐私与安全性」里点「仍要打开」）
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function (context) {
  require('./flip-fuses').flipApp(context);
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
};

// 打包入口：先构建图标与渲染进程 bundle，再用 electron-builder 产出单文件 portable exe。
// 默认走国内镜像下载 Electron / NSIS 等二进制（GitHub Releases 在部分网络下不可达）。
// 若你的网络可直连官方源，设置环境变量 LMV_OFFICIAL_MIRROR=1 即可关闭镜像。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const env = { ...process.env };
if (!env.LMV_OFFICIAL_MIRROR) {
  env.ELECTRON_MIRROR = env.ELECTRON_MIRROR || 'https://cdn.npmmirror.com/binaries/electron/';
  env.ELECTRON_BUILDER_BINARIES_MIRROR =
    env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://cdn.npmmirror.com/binaries/electron-builder-binaries/';
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, env, stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
  });
}

await run(process.execPath, ['scripts/make-icon.mjs']);
await run(process.execPath, ['scripts/build-renderer.mjs']);
await run('npx', ['electron-builder', '--win', 'portable', '--x64']);

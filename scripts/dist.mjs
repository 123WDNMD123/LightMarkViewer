// 打包入口：生成图标与渲染进程 bundle → electron-builder 产出 win-unpacked 目录
// → 裁剪无关语言包 → 用自写 NSIS 启动器封装为「首次解压、后续复用」的单文件 exe。
//
// 为什么不用 electron-builder 的 portable 目标：
//   它的模板每次启动都会「清空缓存目录 → 解压约 359MB → 再整体复制一份 → 运行 → 退出删除」，
//   相当于每启动一次写三遍磁盘，实测冷/热启动都要约 17 秒。
//   scripts/launcher.nsi 改为首次解压到 %LOCALAPPDATA%、之后直接复用缓存，热启动约 0.4 秒。
//
// 归档如何进入 exe：
//   不用 NSIS 的 File 指令内嵌（内嵌 128MB 归档要先完整写进临时目录，实测这一步 17 秒），
//   而是把 7z 归档直接追加到编译好的启动器末尾。7za 能识别这种布局并按偏移原地读取
//   （它会报告 Type = 7z / Offset = …），因此运行时无需先落地一份归档副本。
//
// 默认走国内镜像下载 Electron / NSIS 等二进制（GitHub Releases 在部分网络下不可达）。
// 若网络可直连官方源，设置环境变量 LMV_OFFICIAL_MIRROR=1 即可关闭镜像。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const UNPACKED = path.join(DIST, 'win-unpacked');
const OUT_EXE = path.join(DIST, 'MarkdownViewer.exe');
const STAGE = path.join(DIST, '.stage');
const APP_ARCHIVE = path.join(STAGE, 'app.7z');
const LAUNCHER_EXE = path.join(STAGE, 'launcher.exe');

/** 只保留界面会用到的语言包，其余 52 个约 47MB 纯属冗余。 */
const KEEP_LOCALES = new Set(['zh-CN.pak', 'zh-TW.pak', 'en-US.pak']);

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: 'inherit', shell: false, ...options });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
  });
}

const env = { ...process.env };
if (!env.LMV_OFFICIAL_MIRROR) {
  env.ELECTRON_MIRROR = env.ELECTRON_MIRROR || 'https://cdn.npmmirror.com/binaries/electron/';
  env.ELECTRON_BUILDER_BINARIES_MIRROR =
    env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://cdn.npmmirror.com/binaries/electron-builder-binaries/';
}
// 本机若配置了指向本地端口的代理而该代理并未运行，electron-builder 会直接
// ECONNREFUSED 失败。镜像源本身可直连，这里统一清掉代理变量。
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
  delete env[name];
}

/** 在 electron-builder 缓存里找到需要的可执行文件。 */
async function findTool(patterns) {
  const base = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache');
  const hits = [];
  async function walk(dir, depth) {
    if (depth > 4) return;
    let items;
    try { items = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) await walk(full, depth + 1);
      else if (patterns.some((p) => p.test(item.name))) hits.push(full);
    }
  }
  await walk(base, 0);
  if (hits.length === 0) throw new Error(`未找到工具：${patterns.map(String).join(' | ')}`);
  return hits.sort((a, b) => a.length - b.length)[0];
}

async function dirSize(dir) {
  let total = 0;
  for (const name of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, name.name);
    if (name.isDirectory()) total += await dirSize(full);
    else total += (await stat(full)).size;
  }
  return total;
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// 1) 图标 + 渲染进程 bundle
await run(process.execPath, ['scripts/make-icon.mjs']);
await run(process.execPath, ['scripts/build-renderer.mjs']);

// 2) electron-builder 只产出 win-unpacked 目录（dir 目标，不做 portable 封装）
await run(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['electron-builder', '--win', 'dir', '--x64'],
  { env, shell: process.platform === 'win32' },
);

// 3) 裁剪语言包
const localeDir = path.join(UNPACKED, 'locales');
let removed = 0;
for (const name of await readdir(localeDir)) {
  if (!KEEP_LOCALES.has(name)) {
    await unlink(path.join(localeDir, name));
    removed += 1;
  }
}
console.log(`locales：保留 ${KEEP_LOCALES.size} 个，删除 ${removed} 个`);

// 4) 打成扁平 7z（cwd 指向应用目录本身，归档内不带多余目录层级）
const sevenZip = await findTool([/^7za\.exe$/i]);
await rm(STAGE, { recursive: true, force: true });
await mkdir(STAGE, { recursive: true });
const before = await dirSize(UNPACKED);
console.log(`应用目录：${(before / 1048576).toFixed(1)} MB，开始压缩…`);
await run(sevenZip, ['a', '-t7z', '-mx=1', APP_ARCHIVE, '*'], { cwd: UNPACKED, stdio: 'ignore' });
const archiveSize = (await stat(APP_ARCHIVE)).size;
console.log(`app.7z：${(archiveSize / 1048576).toFixed(1)} MB`);

// 5) 构建指纹：应用内容变化时自动让旧缓存失效并重新解压
const stamp = createHash('sha256')
  .update(await sha256(APP_ARCHIVE))
  .digest('hex')
  .slice(0, 16);

// 6) 编译启动器（不含应用归档），随后把归档追加到它末尾
const makensis = await findTool([/^makensis\.exe$/i]);
await run(
  makensis,
  [
    '-WX',
    '-INPUTCHARSET', 'UTF8',
    '-DOUT_FILE=' + LAUNCHER_EXE,
    '-DSTAMP=' + stamp,
    '-DSEVEN_ZIP=' + sevenZip,
    // 不显式嵌入的话启动器没有图标资源，资源管理器会显示成「未知程序」
    '-DAPP_ICON=' + path.join(ROOT, 'build', 'icon.ico'),
    '-V2',
    path.join(ROOT, 'scripts', 'launcher.nsi'),
  ],
  { stdio: 'ignore' },
);

const launcher = await readFile(LAUNCHER_EXE);
const archive = await readFile(APP_ARCHIVE);
await rm(OUT_EXE, { force: true });
await writeFile(OUT_EXE, Buffer.concat([launcher, archive]));

await rm(STAGE, { recursive: true, force: true });

const outSize = (await stat(OUT_EXE)).size;
console.log(`\n产物：${OUT_EXE}`);
console.log(`大小：${(outSize / 1048576).toFixed(1)} MB`);
console.log(`构建指纹：${stamp}`);

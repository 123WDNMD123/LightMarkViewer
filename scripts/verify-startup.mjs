// 启动性能与缓存失效实测：针对打包产物 dist/MarkdownViewer.exe。
// 计时口径：进程启动 → CDP 出现页面目标 → 文档渲染完成且窗口可见。
// 同时覆盖缓存失效场景：标记不匹配 / 主程序缺失 / 缓存目录被删，都必须重新解压。
import { spawn, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();
const EXE = path.join(ROOT, 'dist', 'MarkdownViewer.exe');
const CACHE = path.join(process.env.LOCALAPPDATA || '', 'LightMarkViewer');
const APP_DIR = path.join(CACHE, 'app');
const MAIN_EXE = path.join(APP_DIR, 'LightMarkViewer.exe');
const MARKER = path.join(APP_DIR, '.probe-marker');

const sandbox = mkdtempSync(path.join(tmpdir(), 'lmv-startup-'));
const sandboxExe = path.join(sandbox, 'MarkdownViewer.exe');
cpSync(EXE, sandboxExe);
const docPath = path.join(sandbox, 'startup.md');
writeFileSync(docPath, '# 启动测试\n\n正文段落。\n', 'utf8');

const results = [];
const timings = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

function killAll() {
  for (const image of ['MarkdownViewer.exe', 'LightMarkViewer.exe']) {
    try { execSync(`taskkill /F /IM ${image} /T`, { stdio: 'ignore' }); } catch { /* 已退出 */ }
  }
}

async function waitPage(port, deadline) {
  for (;;) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch { /* 启动中 */ }
    if (Date.now() > deadline) throw new Error('超时：未出现页面目标');
    await sleep(20);
  }
}

/** 启动一次并等到文档就绪，返回耗时（毫秒）。 */
async function launch(port) {
  killAll();
  await sleep(1200);
  const t0 = Date.now();
  const child = spawn(sandboxExe, [`--remote-debugging-port=${port}`, docPath], { cwd: sandbox, stdio: 'ignore', shell: false });
  let ws;
  try {
    const target = await waitPage(port, t0 + 300000);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    };
    const send = (method, params = {}) => new Promise((res) => {
      const id = ++seq;
      pending.set(id, res);
      ws.send(JSON.stringify({ id, method, params }));
    });
    await send('Runtime.enable');
    for (;;) {
      const r = await send('Runtime.evaluate', {
        expression: `({ doc: document.body && document.body.dataset.doc, vis: document.visibilityState })`,
        returnByValue: true,
      });
      const v = r.result?.result?.value;
      if (v && v.doc === 'ready' && v.vis === 'visible') return Date.now() - t0;
      if (Date.now() > t0 + 300000) throw new Error('超时：文档未就绪');
      await sleep(20);
    }
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    child.kill();
    killAll();
    await sleep(800);
  }
}

const stamps = () => (existsSync(APP_DIR) ? readdirSync(APP_DIR).filter((n) => n.startsWith('.stamp-')) : []);

try {
  /* ── 预热：让 Defender 先扫描这个新副本 exe，之后的计时才只反映缓存逻辑 ── */
  rmSync(CACHE, { recursive: true, force: true });
  const first = await launch(9381);
  timings.push(['首次运行（清缓存 + 新 exe 首扫）', first]);

  /* ── 冷启动：缓存已清空，exe 已被扫描过 ── */
  rmSync(CACHE, { recursive: true, force: true });
  const cold = await launch(9382);
  timings.push(['冷启动（清缓存）', cold]);
  check('冷启动会解压出完整应用', existsSync(MAIN_EXE) && stamps().length === 1, `耗时 ${cold}ms，标记 ${JSON.stringify(stamps())}`);

  /* ── 热启动：缓存有效 ── */
  writeFileSync(MARKER, 'keep', 'utf8');
  const warm = await launch(9383);
  timings.push(['热启动（缓存有效）', warm]);
  check('缓存有效时不重新解压', existsSync(MARKER), `耗时 ${warm}ms，探针文件${existsSync(MARKER) ? '保留' : '被清除'}`);
  check('热启动明显快于冷启动', warm < cold / 3, `热 ${warm}ms / 冷 ${cold}ms`);
  check('热启动在 3 秒内', warm < 3000, `${warm}ms`);

  /* ── 标记不匹配（模拟升级到新版本）── */
  for (const s of stamps()) renameSync(path.join(APP_DIR, s), path.join(APP_DIR, '.stamp-stale'));
  const afterUpgrade = await launch(9384);
  const newStamps = stamps();
  check('标记不匹配时重新解压', !existsSync(MARKER) && newStamps.length === 1 && newStamps[0] !== '.stamp-stale', `耗时 ${afterUpgrade}ms，标记 ${JSON.stringify(newStamps)}`);

  /* ── 主程序被删（标记仍在）── */
  writeFileSync(MARKER, 'keep', 'utf8');
  rmSync(MAIN_EXE, { force: true });
  const afterMissing = await launch(9385);
  check('主程序缺失时重新解压', !existsSync(MARKER) && existsSync(MAIN_EXE), `耗时 ${afterMissing}ms`);

  /* ── 缓存目录整体被删 ── */
  writeFileSync(MARKER, 'keep', 'utf8');
  rmSync(CACHE, { recursive: true, force: true });
  const afterWipe = await launch(9386);
  check('缓存被删后重新解压', existsSync(MAIN_EXE) && stamps().length === 1, `耗时 ${afterWipe}ms`);

  /* ── 解压产物可正常启动 ── */
  const ready = await launch(9387);
  timings.push(['解压后再次启动', ready]);
  check('解压产物可正常启动', ready < 3000, `${ready}ms`);
} finally {
  killAll();
  try { rmSync(sandbox, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log('\n启动耗时：');
for (const [label, ms] of timings) console.log(`  ${label.padEnd(28)} ${ms} ms`);

const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);

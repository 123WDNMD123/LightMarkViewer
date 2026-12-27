// 交付物验证：用打包出来的 portable exe 本身做真实冒烟测试。
// 做法：把 exe 复制到一个不含 Node/源码的干净目录启动，通过 CDP 检查窗口内容与安全行为。
import { spawn, execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, openSync, readSync, closeSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();
const EXE = path.join(ROOT, 'dist', 'MarkdownViewer.exe');
const OUT = path.join(ROOT, 'shots');

const sandbox = mkdtempSync(path.join(tmpdir(), 'lmv-verify-'));
cpSync(EXE, path.join(sandbox, 'MarkdownViewer.exe'));

const docPath = path.join(sandbox, 'verify.md');
writeFileSync(
  docPath,
  [
    '# 交付验证文档',
    '',
    '这是一个用于验证打包产物的文档，包含**粗体**、`代码` 与[外链](https://example.com/)。',
    '',
    '## 第一节',
    '',
    '正文内容，用于搜索命中测试。',
    '',
    '```js',
    'const answer = 42;',
    '```',
    '',
    '## 第二节',
    '',
    '| 列 A | 列 B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
  ].join('\n'),
  'utf8',
);

const xssPath = path.join(sandbox, 'xss.md');
writeFileSync(
  xssPath,
  [
    '# 恶意内容',
    '',
    '<script>window.__pwned = true;</script>',
    '',
    '<img src="x" onerror="window.__pwned = true">',
    '',
    '<a href="javascript:window.__pwned=true">伪协议</a>',
    '',
    '<iframe src="https://example.com"></iframe>',
    '',
    '<div onclick="window.__pwned=true">内联事件</div>',
    '',
    '正常文本',
    '',
  ].join('\n'),
  'utf8',
);

mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, pass, detail = '') => results.push({ name, pass: Boolean(pass), detail });

const countConhost = () => {
  try {
    const out = execSync('tasklist /FI "IMAGENAME eq conhost.exe" /FO CSV /NH', { encoding: 'utf8' });
    return out.split('\n').filter((line) => line.includes('conhost')).length;
  } catch {
    return -1;
  }
};

/** 读取 PE 头的 Subsystem 字段：2 = WINDOWS_GUI，3 = WINDOWS_CUI。 */
function readSubsystem(file) {
  const fd = openSync(file, 'r');
  try {
    const dos = Buffer.alloc(64);
    readSync(fd, dos, 0, 64, 0);
    const peOffset = dos.readUInt32LE(0x3c);
    const magic = Buffer.alloc(2);
    readSync(fd, magic, 0, 2, peOffset + 24);
    const isPe32Plus = magic.readUInt16LE(0) === 0x20b;
    const subsystem = Buffer.alloc(2);
    readSync(fd, subsystem, 0, 2, peOffset + 24 + (isPe32Plus ? 0x5c : 0x44));
    return subsystem.readUInt16LE(0);
  } finally {
    closeSync(fd);
  }
}

/** 启动 exe 并连上它的调试端口。sandbox 目录内没有 node_modules，验证「不需要 Node 环境」。 */
async function launch(port, doc) {
  const child = spawn(path.join(sandbox, 'MarkdownViewer.exe'), [`--remote-debugging-port=${port}`, doc], {
    cwd: sandbox,
    stdio: 'ignore',
  });

  let target = null;
  for (let i = 0; i < 80 && !target; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      target = list.find((t) => t.type === 'page') || null;
    } catch { /* 启动中 */ }
    if (!target) await sleep(250);
  }
  if (!target) {
    child.kill();
    throw new Error('exe did not expose a page target');
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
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
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) return { error: JSON.stringify(r.result.exceptionDetails).slice(0, 300) };
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await sleep(2500);

  return {
    send,
    evaluate,
    async close() {
      try { ws.close(); } catch { /* ignore */ }
      // portable 启动器（MarkdownViewer.exe）会派生真正的应用进程（LightMarkViewer.exe），
      // 两者都要结束，否则单实例锁会让下一轮启动直接退出。
      for (const image of ['MarkdownViewer.exe', 'LightMarkViewer.exe']) {
        try { execSync(`taskkill /F /IM ${image} /T`, { stdio: 'ignore' }); } catch { /* 已退出 */ }
      }
      await sleep(1200);
    },
  };
}

const conhostBefore = countConhost();

// 清理上一轮可能残留的进程，保证单实例锁是空闲的。
for (const image of ['MarkdownViewer.exe', 'LightMarkViewer.exe']) {
  try { execSync(`taskkill /F /IM ${image} /T`, { stdio: 'ignore' }); } catch { /* 无残留 */ }
}
await sleep(500);

try {
  /* ── 第一轮：正常文档 ─────────────────────────── */
  const app = await launch(9377, docPath);

  const info = await app.evaluate(`(() => ({
    title: document.title,
    doc: document.body.dataset.doc,
    theme: document.documentElement.dataset.theme,
    h1: document.querySelector('#content h1')?.textContent,
    toc: [...document.querySelectorAll('#toc-list .toc-link')].map((a) => a.textContent),
    code: document.querySelectorAll('.code-block').length,
    tables: document.querySelectorAll('.table-scroll').length,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    hasBridge: typeof window.lightmark === 'object',
    nodeLeak: typeof window.require !== 'undefined' || typeof window.process !== 'undefined',
  }))()`);

  check('exe 启动并进入阅读界面', info.doc === 'ready' && info.h1 === '交付验证文档', JSON.stringify(info).slice(0, 300));
  check('命令行参数直接打开文档', info.title.startsWith('verify.md'), info.title);
  check('渲染进程无 Node 能力', info.hasBridge && !info.nodeLeak, `bridge=${info.hasBridge} nodeLeak=${info.nodeLeak}`);
  check('目录 / 代码块 / 表格', info.toc.length === 3 && info.code === 1 && info.tables === 1, `${info.toc.length}/${info.code}/${info.tables}`);
  check('无横向滚动', info.overflow === 0, info.overflow);

  await app.evaluate(`document.getElementById('search-toggle').click()`);
  await sleep(300);
  await app.evaluate(`(() => { const i = document.getElementById('search-input'); i.value = '验证'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(500);
  const s = await app.evaluate(`({ count: document.getElementById('search-count').textContent, marks: document.querySelectorAll('mark.search-hit').length })`);
  check('搜索高亮', s.marks > 0 && /\d+ \/ \d+/.test(s.count), JSON.stringify(s));

  const before = await app.evaluate(`location.href`);
  await app.evaluate(`document.querySelector('#content a[data-kind="external"]').click()`);
  await sleep(600);
  const after = await app.evaluate(`location.href`);
  check('外链不在应用内导航', before === after, after);

  const shot = await app.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(OUT, '07-portable-exe.png'), Buffer.from(shot.result.data, 'base64'));

  const conhostAfter = countConhost();
  check('启动前后 conhost 数量不增加', conhostAfter <= conhostBefore, `${conhostBefore} -> ${conhostAfter}`);
  await app.close();

  /* ── 第二轮：恶意 Markdown ───────────────────── */
  const sec = await launch(9378, xssPath);
  const xss = await sec.evaluate(`(() => ({
    pwned: typeof window.__pwned !== 'undefined',
    scripts: document.querySelectorAll('#content script').length,
    iframes: document.querySelectorAll('#content iframe').length,
    inlineHandlers: [...document.querySelectorAll('#content *')].filter((el) =>
      [...el.attributes].some((a) => a.name.toLowerCase().startsWith('on'))).length,
    jsLinks: [...document.querySelectorAll('#content a')].filter((a) => (a.getAttribute('href') || '').toLowerCase().startsWith('javascript:')).length,
    hasText: document.getElementById('content').textContent.includes('正常文本'),
  }))()`);
  await sec.evaluate(`document.querySelector('#content a')?.click()`);
  await sleep(500);
  const pwnedAfterClick = await sec.evaluate(`typeof window.__pwned !== 'undefined'`);
  check(
    '恶意 HTML 不执行任何脚本',
    !xss.pwned && !pwnedAfterClick && xss.scripts === 0 && xss.iframes === 0 && xss.inlineHandlers === 0 && xss.jsLinks === 0 && xss.hasText,
    JSON.stringify(xss),
  );
  await sec.close();

  const subsystem = readSubsystem(EXE);
  check('PE 子系统为 GUI（无控制台）', subsystem === 2, `subsystem=${subsystem}`);
} finally {
  try { rmSync(sandbox, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);

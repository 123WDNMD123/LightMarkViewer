// 交付物验证：用打包出来的 portable exe 本身做真实冒烟测试。
// 做法：把 exe 复制到一个不含 Node/源码的干净目录启动，通过 CDP 检查窗口内容与安全行为。
import { spawn, execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, closeSync, rmSync, writeFileSync } from 'node:fs';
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

/** RVA → 文件偏移（按节表换算）。 */
function rvaToOffset(sections, rva) {
  for (const s of sections) {
    if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawSize)) return s.raw + (rva - s.va);
  }
  return -1;
}

/**
 * 读取 PE 资源目录里的图标资源。
 * 返回 { icons: [Buffer], group: {count, maxSize} }，用于断言 exe 真的嵌入了应用图标
 * （自写启动器曾经漏掉 Icon 指令，资源管理器里显示成默认未知程序图标）。
 */
function readIconResources(file) {
  const fd = openSync(file, 'r');
  const read = (length, position) => {
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, position);
    return buf;
  };
  try {
    const dos = read(64, 0);
    const pe = dos.readUInt32LE(0x3c);
    const coff = read(20, pe + 4);
    const sectionCount = coff.readUInt16LE(2);
    const optSize = coff.readUInt16LE(16);
    const opt = read(optSize, pe + 24);
    const isPe32Plus = opt.readUInt16LE(0) === 0x20b;
    const dirBase = isPe32Plus ? 112 : 96;
    const resRva = opt.readUInt32LE(dirBase + 2 * 8);
    const resSize = opt.readUInt32LE(dirBase + 2 * 8 + 4);
    if (!resRva || !resSize) return { icons: [], group: null };

    const sections = [];
    const table = read(sectionCount * 40, pe + 24 + optSize);
    for (let i = 0; i < sectionCount; i += 1) {
      const o = i * 40;
      sections.push({
        vsize: table.readUInt32LE(o + 8),
        va: table.readUInt32LE(o + 12),
        rawSize: table.readUInt32LE(o + 16),
        raw: table.readUInt32LE(o + 20),
      });
    }

    const resBase = rvaToOffset(sections, resRva);
    if (resBase < 0) return { icons: [], group: null };

    // 遍历资源目录树（类型 → 名称 → 语言），只关心 RT_ICON(3) 与 RT_GROUP_ICON(14)。
    const listIds = (dirOffset) => {
      const header = read(16, resBase + dirOffset);
      const named = header.readUInt16LE(12);
      const ids = header.readUInt16LE(14);
      const out = [];
      for (let i = 0; i < named + ids; i += 1) {
        const entry = read(8, resBase + dirOffset + 16 + i * 8);
        const name = entry.readUInt32LE(0);
        const offset = entry.readUInt32LE(4);
        out.push({ id: name & 0x7fffffff, named: (name & 0x80000000) !== 0, offset });
      }
      return out;
    };
    const dataEntry = (offset) => {
      const raw = read(16, resBase + (offset & 0x7fffffff));
      const rva = raw.readUInt32LE(0);
      const size = raw.readUInt32LE(4);
      const fileOffset = rvaToOffset(sections, rva);
      return fileOffset < 0 ? null : read(size, fileOffset);
    };
    const collect = (typeId) => {
      const type = listIds(0).find((e) => !e.named && e.id === typeId);
      if (!type || (type.offset & 0x80000000) === 0) return [];
      const blobs = [];
      for (const name of listIds(type.offset & 0x7fffffff)) {
        if ((name.offset & 0x80000000) === 0) continue;
        for (const lang of listIds(name.offset & 0x7fffffff)) {
          if (lang.offset & 0x80000000) continue;
          const blob = dataEntry(lang.offset);
          if (blob) blobs.push(blob);
        }
      }
      return blobs;
    };

    const icons = collect(3);
    const groupBlob = collect(14)[0] || null;
    let group = null;
    if (groupBlob && groupBlob.length >= 6) {
      const count = groupBlob.readUInt16LE(4);
      let maxSize = 0;
      for (let i = 0; i < count; i += 1) {
        const o = 6 + i * 14;
        if (o + 14 > groupBlob.length) break;
        const w = groupBlob[o] === 0 ? 256 : groupBlob[o];
        const h = groupBlob[o + 1] === 0 ? 256 : groupBlob[o + 1];
        maxSize = Math.max(maxSize, Math.min(w, h));
      }
      group = { count, maxSize };
    }
    return { icons, group };
  } finally {
    closeSync(fd);
  }
}

/** 从 build/icon.ico 里取出所有内嵌图像数据，用于比对 exe 中的图标字节。 */
function readIcoImages(file) {
  const buf = readFileSync(file);
  const count = buf.readUInt16LE(4);
  const blobs = [];
  for (let i = 0; i < count; i += 1) {
    const o = 6 + i * 16;
    const size = buf.readUInt32LE(o + 8);
    const offset = buf.readUInt32LE(o + 12);
    blobs.push(buf.subarray(offset, offset + size));
  }
  return blobs;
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

  /* ── 图标资源：自写启动器必须显式嵌入应用图标 ── */
  const { icons, group } = readIconResources(EXE);
  const expected = readIcoImages(path.join(ROOT, 'build', 'icon.ico'));
  const matched = expected.filter((img) => icons.some((res) => res.equals(img))).length;
  check(
    'exe 内嵌应用图标（非默认图标）',
    group !== null && group.count >= 1 && icons.length >= 1 && matched === expected.length,
    `group=${JSON.stringify(group)} icons=${icons.length} matched=${matched}/${expected.length}`,
  );
} finally {
  try { rmSync(sandbox, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);

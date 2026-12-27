// 交付物验证（二）：最近打开的跨重启持久化、文件被删除后的提示、长文档性能。
// 同样针对打包出来的 portable exe，文档放在一个不含 Node/源码的干净目录里。
import { spawn, execSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();
const EXE = path.join(ROOT, 'dist', 'MarkdownViewer.exe');
const sandbox = mkdtempSync(path.join(tmpdir(), 'lmv-state-'));
cpSync(EXE, path.join(sandbox, 'MarkdownViewer.exe'));

const docPath = path.join(sandbox, 'recent-check.md');
writeFileSync(docPath, '# 最近打开验证\n\n第一轮打开这份文档。\n', 'utf8');

const results = [];
const check = (name, pass, detail = '') => results.push({ name, pass: Boolean(pass), detail });

function killAll() {
  for (const image of ['MarkdownViewer.exe', 'LightMarkViewer.exe']) {
    try { execSync(`taskkill /F /IM ${image} /T`, { stdio: 'ignore' }); } catch { /* 无残留 */ }
  }
}

async function launch(port, args = []) {
  const child = spawn(path.join(sandbox, 'MarkdownViewer.exe'), [`--remote-debugging-port=${port}`, ...args], {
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
    killAll();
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
  await sleep(2200);
  return { evaluate, close: async () => { try { ws.close(); } catch { /* ignore */ } killAll(); await sleep(1000); } };
}

killAll();
await sleep(400);

try {
  /* ── 第一轮：打开文档，写入最近列表 ───────────── */
  const first = await launch(9381, [docPath]);
  const opened = await first.evaluate(`document.body.dataset.doc`);
  check('第一轮打开文档', opened === 'ready', opened);
  await first.close();

  /* ── 第二轮：不带参数启动，应看到空状态 + 最近列表 ── */
  const second = await launch(9382);
  const recent = await second.evaluate(`(() => ({
    doc: document.body.dataset.doc,
    items: [...document.querySelectorAll('#recent-list .recent-name')].map((e) => e.textContent),
    times: [...document.querySelectorAll('#recent-list .recent-time')].map((e) => e.textContent),
    emptyHidden: document.getElementById('recent-empty').hidden,
  }))()`);
  check('重启后仍保留最近打开', recent.doc === 'empty' && recent.items.includes('recent-check.md') && recent.emptyHidden, JSON.stringify(recent));
  check('最近列表带时间', recent.times.length > 0 && recent.times[0].length > 0, recent.times.join('|'));

  /* ── 文件被删除后点击：应给出明确提示并从列表移除 ── */
  unlinkSync(docPath);
  await second.evaluate(`document.querySelector('#recent-list [data-role="recent-open"]').click()`);
  await sleep(900);
  const afterDelete = await second.evaluate(`(() => ({
    doc: document.body.dataset.doc,
    toast: document.getElementById('toast').textContent,
    toastOpen: document.getElementById('toast').classList.contains('is-open'),
    items: [...document.querySelectorAll('#recent-list .recent-name')].map((e) => e.textContent),
  }))()`);
  check(
    '文件已删除时给出明确提示',
    afterDelete.doc === 'empty' && afterDelete.toastOpen && afterDelete.toast.includes('文件不存在或已被移动'),
    JSON.stringify(afterDelete),
  );
  check('失效条目从列表移除', !afterDelete.items.includes('recent-check.md'), afterDelete.items.join('|'));
  await second.close();

  /* ── 第三轮：长文档性能 ───────────────────────── */
  const longPath = path.join(sandbox, 'long.md');
  const block = (i) =>
    `## 第 ${i} 节\n\n` +
    `这是第 ${i} 节的正文段落，用于模拟长文档的滚动与搜索负载。Markdown 阅读器应当保持滚动顺滑。\n\n` +
    '```js\nconst value = ' + i + ';\n```\n\n' +
    '| 列 | 值 |\n| --- | --- |\n| a | 1 |\n| b | 2 |\n\n';
  writeFileSync(longPath, '# 长文档性能验证\n\n' + Array.from({ length: 900 }, (_, i) => block(i + 1)).join(''), 'utf8');

  const third = await launch(9383, [longPath]);
  const perf = await third.evaluate(`(async () => {
    const t0 = performance.now();
    const doc = document.getElementById('content');
    const chars = doc.textContent.length;
    const headings = document.querySelectorAll('#toc-list .toc-link').length;
    const renderMs = performance.now() - t0;

    // 滚动帧间隔：连续滚动 40 帧，统计平均与最大帧间隔。
    const frames = [];
    let last = performance.now();
    for (let i = 0; i < 40; i += 1) {
      window.scrollBy(0, 900);
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    const avg = frames.reduce((a, b) => a + b, 0) / frames.length;
    const max = Math.max(...frames);

    // 搜索 40 个命中以上的关键词，统计耗时。
    const s0 = performance.now();
    const input = document.getElementById('search-input');
    document.getElementById('search-toggle').click();
    await new Promise((r) => setTimeout(r, 250));
    input.value = '正文段落';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 900));
    const marks = document.querySelectorAll('mark.search-hit').length;
    const searchMs = performance.now() - s0;

    return { chars, headings, renderMs: Math.round(renderMs), avgFrameMs: Math.round(avg * 10) / 10, maxFrameMs: Math.round(max), marks, searchMs: Math.round(searchMs), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  })()`);
  check('5 万字以上文档可渲染', perf.chars > 50000 && perf.headings > 800, JSON.stringify(perf));
  check('长文档滚动流畅（平均帧间隔 < 24ms）', perf.avgFrameMs < 24, `${perf.avgFrameMs}ms avg / ${perf.maxFrameMs}ms max`);
  check('长文档搜索正常', perf.marks > 100, `${perf.marks} 处命中，耗时 ${perf.searchMs}ms`);
  check('长文档无横向滚动', perf.overflow === 0, perf.overflow);
  await third.close();
} finally {
  killAll();
  try { rmSync(sandbox, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);

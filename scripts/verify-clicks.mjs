// 实测打包产物：真实点击命中测试（elementFromPoint 与真实点击同一套命中逻辑）。
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();
const EXE = path.join(ROOT, 'dist', 'MarkdownViewer.exe');
const PORT = 9402;
// 真实鼠标点击与命中测试：确认隐藏浮层不会吞掉点击。

const sandbox = mkdtempSync(path.join(tmpdir(), 'lmv-click-'));
cpSync(EXE, path.join(sandbox, 'MarkdownViewer.exe'));
const docPath = path.join(sandbox, 'click.md');
writeFileSync(docPath, '# 点击测试\n\n正文段落。\n\n## 第二节\n\n更多正文。\n', 'utf8');

const child = spawn(path.join(sandbox, 'MarkdownViewer.exe'), [`--remote-debugging-port=${PORT}`, docPath], {
  cwd: sandbox,
  stdio: 'ignore',
});

async function findTarget() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch { /* 启动中 */ }
    await sleep(250);
  }
  throw new Error('no page target');
}

let ws;
const results = [];
const check = (name, pass, detail = '') => results.push({ name, pass: Boolean(pass), detail });
try {
  const target = await findTarget();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise((res) => {
    const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) return { error: JSON.stringify(r.result.exceptionDetails).slice(0, 300) };
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  await sleep(2500);

  const info = await evaluate(`(() => {
    const veil = document.getElementById('drop-veil');
    const backdrop = document.getElementById('toc-backdrop');
    const panel = document.getElementById('search-panel');
    const veilCs = getComputedStyle(veil);
    const hitAt = (x, y) => {
      const el = document.elementFromPoint(x, y);
      if (!el) return 'null';
      if (el === veil) return '#drop-veil';
      return el.closest('button')?.id || el.id || el.tagName.toLowerCase();
    };
    const theme = document.getElementById('theme-toggle').getBoundingClientRect();
    const toc = document.getElementById('toc-toggle').getBoundingClientRect();
    return {
      veilDisplay: veilCs.display,
      veilHidden: veil.hidden,
      backdropDisplay: getComputedStyle(backdrop).display,
      panelDisplay: getComputedStyle(panel).display,
      centerHit: hitAt(innerWidth / 2, innerHeight / 2),
      themeHit: hitAt(theme.x + theme.width / 2, theme.y + theme.height / 2),
      tocHit: hitAt(toc.x + toc.width / 2, toc.y + toc.height / 2),
      cornerHit: hitAt(12, 12),
    };
  })()`);

  check('拖拽浮层不拦截点击', info.veilDisplay === 'none' && info.veilHidden === true, `display=${info.veilDisplay}`);
  check('目录遮罩不拦截点击', info.backdropDisplay === 'none', `display=${info.backdropDisplay}`);
  check('搜索面板不拦截点击', info.panelDisplay === 'none', `display=${info.panelDisplay}`);
  check('窗口中心命中正文', info.centerHit === 'content' || info.centerHit === 'reader', info.centerHit);
  check('主题按钮可命中', info.themeHit === 'theme-toggle', info.themeHit);
  check('目录按钮可命中', info.tocHit === 'toc-toggle', info.tocHit);
  check('左上角不落入浮层', info.cornerHit !== '#drop-veil', info.cornerHit);

  // 真实鼠标事件：点击主题按钮应切换主题
  const before = await evaluate(`document.documentElement.dataset.theme`);
  const theme = await evaluate(`(() => { const r = document.getElementById('theme-toggle').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: theme[0], y: theme[1], button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: theme[0], y: theme[1], button: 'left', clickCount: 1 });
  await sleep(500);
  const after = await evaluate(`document.documentElement.dataset.theme`);
  check('真实鼠标点击主题按钮生效', before !== after, `${before} -> ${after}`);

  // 真实鼠标事件：点击目录按钮应收起目录
  const tocBefore = await evaluate(`document.body.dataset.toc`);
  const tocPos = await evaluate(`(() => { const r = document.getElementById('toc-toggle').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: tocPos[0], y: tocPos[1], button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tocPos[0], y: tocPos[1], button: 'left', clickCount: 1 });
  await sleep(500);
  const tocAfter = await evaluate(`document.body.dataset.toc`);
  check('真实鼠标点击目录按钮生效', tocBefore !== tocAfter, `${tocBefore} -> ${tocAfter}`);
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  child.kill();
  await sleep(1200);
  try { rmSync(sandbox, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);

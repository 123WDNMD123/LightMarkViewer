// 开发期自测脚本：启动应用 → 通过 CDP 断言渲染/安全/响应式 → 截图 → 关闭。
// 仅用于本地验证，不参与打包（electron-builder 的 files 白名单不包含 scripts/）。
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();
const PORT = 9345;
const OUT = path.join(ROOT, 'shots');
const exe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const docArg = process.argv[2] || path.join(ROOT, 'samples', 'README.md');

mkdirSync(OUT, { recursive: true });

const child = spawn(exe, ['.', `--remote-debugging-port=${PORT}`, docArg], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});
const logs = [];
child.stdout.on('data', (d) => logs.push(d.toString()));
child.stderr.on('data', (d) => logs.push(d.toString()));

async function findTarget() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch {
      // 还没起来
    }
    await sleep(250);
  }
  throw new Error('devtools endpoint not reachable\n' + logs.join(''));
}

const target = await findTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
};
const send = (method, params = {}) =>
  new Promise((res) => {
    const id = ++seq;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64'));
};
const resize = (width, height) =>
  send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

await send('Runtime.enable');
await send('Page.enable');
await sleep(2500);

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: Boolean(pass), detail });
};

const info = await evaluate(`(() => {
  const c = document.getElementById('content');
  return {
    title: document.title,
    doc: document.body.dataset.doc,
    theme: document.documentElement.dataset.theme,
    toc: [...document.querySelectorAll('#toc-list .toc-link')].map((a) => a.textContent),
    h1: c.querySelector('h1')?.textContent,
    codeLangs: [...c.querySelectorAll('.code-lang')].map((e) => e.textContent),
    tokens: c.querySelectorAll('.hljs-keyword').length,
    tables: c.querySelectorAll('.table-scroll').length,
    fallbacks: c.querySelectorAll('.image-fallback').length,
    links: [...c.querySelectorAll('a')].map((a) => a.dataset.kind + '|' + (a.getAttribute('href') || '').slice(0, 40)),
    anchors: c.querySelectorAll('.heading-anchor').length,
    tasks: c.querySelectorAll('li.task-list-item').length,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    proseWidth: Math.round(c.getBoundingClientRect().width),
  };
})()`);

check('文档已渲染', info.doc === 'ready' && info.h1.includes('LightMark'), info.h1);
check('标题文本不含锚点符号', !info.h1.startsWith('#'), info.h1);
check('目录已生成', info.toc.length >= 8, info.toc.join(' / '));
check('代码块语言标识', info.codeLangs.join(',') === 'js,python,text', info.codeLangs.join(','));
check('代码高亮生效', info.tokens > 0, `${info.tokens} tokens`);
check('表格有横向滚动容器', info.tables === 1, info.tables);
// 图片错误事件是异步的，轮询等待占位出现。
let fallbacks = info.fallbacks;
for (let i = 0; i < 20 && fallbacks === 0; i += 1) {
  await sleep(150);
  fallbacks = await evaluate(`document.querySelectorAll('.image-fallback').length`);
}
check('缺失图片降级为占位', fallbacks === 1, fallbacks);
check('标题锚点', info.anchors >= 8, info.anchors);
check('任务列表', info.tasks === 3, info.tasks);
check('链接分类', info.links.some((l) => l.startsWith('external|https://example.com')), info.links.join(' ; '));
check('1440px 无横向滚动', info.overflow === 0, `overflow=${info.overflow}`);
check('正文行宽 ≤ 760px', info.proseWidth <= 760 && info.proseWidth >= 600, `${info.proseWidth}px`);
await shot('01-light-1440.png');

// 搜索
await evaluate(`(() => { document.getElementById('search-toggle').click(); })()`);
await sleep(300);
await evaluate(`(() => {
  const i = document.getElementById('search-input');
  i.value = '列表';
  i.dispatchEvent(new Event('input', { bubbles: true }));
})()`);
await sleep(500);
const searchInfo = await evaluate(`(() => ({
  open: document.getElementById('search-panel').classList.contains('is-open'),
  count: document.getElementById('search-count').textContent,
  marks: document.querySelectorAll('mark.search-hit').length,
  current: document.querySelectorAll('mark.search-hit.is-current').length,
}))()`);
check('搜索高亮与计数', searchInfo.open && searchInfo.marks > 0 && searchInfo.current === 1, JSON.stringify(searchInfo));
await shot('02-search.png');
const before = searchInfo.count;
await evaluate(`document.getElementById('search-next').click()`);
await sleep(250);
const afterNext = await evaluate(`document.getElementById('search-count').textContent`);
check('搜索下一处跳转', afterNext !== before, `${before} -> ${afterNext}`);
// 循环：连续 next 回到起点
const loopCount = searchInfo.marks;
let seen = new Set([before, afterNext]);
for (let i = 0; i < loopCount; i += 1) {
  await evaluate(`document.getElementById('search-next').click()`);
  await sleep(60);
  seen.add(await evaluate(`document.getElementById('search-count').textContent`));
}
check('搜索循环跳转', seen.size === loopCount, `${seen.size}/${loopCount} 个位置`);
await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
await sleep(350);
const closed = await evaluate(`!document.getElementById('search-panel').classList.contains('is-open') && document.querySelectorAll('mark.search-hit').length === 0`);
check('Esc 关闭搜索并还原高亮', closed, closed);

// 目录跳转 + 高亮
await evaluate(`document.querySelector('#toc-list .toc-link[data-target$="-1"]')?.click()`);
await sleep(700);
const tocState = await evaluate(`(() => ({
  active: document.querySelector('#toc-list .toc-link.is-active')?.textContent,
  y: Math.round(window.scrollY),
}))()`);
check('目录跳转并高亮', Boolean(tocState.active) && tocState.y > 0, JSON.stringify(tocState));

// 主题切换（相对当前状态断言，兼容系统深色）
const startTheme = await evaluate(`document.documentElement.dataset.theme`);
await evaluate(`document.getElementById('theme-toggle').click()`);
await sleep(400);
const flipped = await evaluate(`document.documentElement.dataset.theme`);
const flippedBg = await evaluate(`getComputedStyle(document.body).backgroundColor`);
check('主题切换即时生效', flipped !== startTheme, `${startTheme} -> ${flipped} ${flippedBg}`);
if (flipped !== 'dark') {
  await evaluate(`document.getElementById('theme-toggle').click()`);
  await sleep(350);
}
await shot('03-dark-1440.png');
await evaluate(`document.getElementById('theme-toggle').click()`);
await sleep(300);

// 字号
await evaluate(`document.querySelector('.font-switch button[data-font="large"]').click()`);
await sleep(250);
const largeSize = await evaluate(`getComputedStyle(document.getElementById('content')).fontSize`);
await evaluate(`document.querySelector('.font-switch button[data-font="comfort"]').click()`);
await sleep(250);
const comfortSize = await evaluate(`getComputedStyle(document.getElementById('content')).fontSize`);
check('字号三档', largeSize === '19.5px' && comfortSize === '16px', `${comfortSize} / ${largeSize}`);

// 响应式：逐档缩窄
const widths = [1180, 900, 768, 767, 480, 375];
const overflows = [];
for (const w of widths) {
  await resize(w, 800);
  await sleep(350);
  const o = await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  overflows.push(`${w}:${o}`);
  if (w === 767) await shot('04-narrow-767.png');
  if (w === 375) await shot('05-narrow-375.png');
}
check('各宽度均无横向滚动', overflows.every((x) => x.endsWith(':0')), overflows.join(' '));

const drawer = await evaluate(`(() => {
  const toc = document.getElementById('toc').getBoundingClientRect();
  return { tocLeft: Math.round(toc.left), tocW: Math.round(toc.width), state: document.body.dataset.toc };
})()`);
check('窄屏目录为抽屉（默认收起）', drawer.state === 'closed' && drawer.tocLeft <= 0, JSON.stringify(drawer));
await evaluate(`document.getElementById('toc-toggle').click()`);
await sleep(400);
const drawerOpen = await evaluate(`Math.round(document.getElementById('toc').getBoundingClientRect().left)`);
check('窄屏抽屉可展开', drawerOpen === 0, drawerOpen);
await shot('06-narrow-drawer.png');
await evaluate(`document.getElementById('toc-toggle').click()`);
await sleep(300);
await resize(1180, 820);

console.log(JSON.stringify({ info, results }, null, 2));
ws.close();
child.kill();
await sleep(300);
const failed = results.filter((r) => !r.pass);
console.log(`\n=== ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length === 0 ? 0 : 1);

// 试验：CDP 的 Input.dispatchDragEvent 能否在 Electron 里产生带真实路径的 File。
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();
const exe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sandbox = mkdtempSync(path.join(tmpdir(), 'lmv-drag-'));
const docPath = path.join(sandbox, 'drag.md');
writeFileSync(docPath, '# 拖拽验证\n\n通过拖放打开的文档。\n', 'utf8');

const PORT = 9391;
const child = spawn(exe, ['.', `--remote-debugging-port=${PORT}`], { cwd: ROOT, stdio: 'ignore' });

let target = null;
for (let i = 0; i < 80 && !target; i += 1) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    target = list.find((t) => t.type === 'page') || null;
  } catch { /* wait */ }
  if (!target) await sleep(250);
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
  const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return { error: JSON.stringify(r.result.exceptionDetails).slice(0, 300) };
  return r.result?.result?.value;
};
await send('Runtime.enable');
await sleep(1800);

await evaluate(`(() => {
  window.__dropLog = [];
  window.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    window.__dropLog.push({
      types: e.dataTransfer ? [...e.dataTransfer.types] : [],
      hasFile: Boolean(f),
      name: f ? f.name : null,
      path: f ? window.lightmark.pathForFile(f) : null,
    });
  }, true);
})()`);

const dragData = { items: [{ mimeType: 'text/plain', data: docPath, title: 'drag.md' }], dragOperationsMask: 1 };
await send('Input.dispatchDragEvent', { type: 'dragEnter', x: 400, y: 400, data: dragData });
await send('Input.dispatchDragEvent', { type: 'dragOver', x: 400, y: 400, data: dragData });
await send('Input.dispatchDragEvent', { type: 'drop', x: 400, y: 400, data: dragData });
await sleep(1200);

console.log('dropLog:', JSON.stringify(await evaluate('window.__dropLog')));
console.log('state:', JSON.stringify(await evaluate(`({ doc: document.body.dataset.doc, h1: document.querySelector('#content h1')?.textContent, toast: document.getElementById('toast').textContent })`)));

ws.close();
child.kill();
await sleep(500);
try { rmSync(sandbox, { recursive: true, force: true }); } catch { /* ignore */ }
process.exit(0);

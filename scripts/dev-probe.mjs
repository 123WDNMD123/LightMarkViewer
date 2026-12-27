// 开发期调试：启动应用并按顺序执行一段表达式，打印每一步结果。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();
const PORT = 9346;
const exe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const docArg = process.argv[2];
const steps = JSON.parse(process.argv[3] || '[]');

const child = spawn(exe, ['.', `--remote-debugging-port=${PORT}`, docArg], { cwd: ROOT, stdio: 'ignore' });

async function findTarget() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch { /* wait */ }
    await sleep(250);
  }
  throw new Error('devtools not reachable');
}

const target = await findTarget();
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
  if (r.result?.exceptionDetails) return { error: JSON.stringify(r.result.exceptionDetails).slice(0, 400) };
  return r.result?.result?.value;
};
await send('Runtime.enable');
await sleep(1500);

for (const step of steps) {
  const out = await evaluate(step.expr);
  console.log(`[${step.name}]`, JSON.stringify(out));
  if (step.wait) await sleep(step.wait);
}

ws.close();
child.kill();
await sleep(200);
process.exit(0);

// 用 GitHub Git Data API 把本地 HEAD 同步到远端 main。
// 本机 git push / ls-remote 走 smart-HTTP 会被网络干扰（挂死或 "expected flush after ref listing"），
// 因此改用 api.github.com 逐个上传 blob 再组装 tree / commit。
// 注意：API 存储的提交消息末尾不带换行，所以远端 commit SHA 与本地不同，
// 这里只保证文件树逐条一致，不去改写本地历史。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const OWNER = '123WDNMD123';
const REPO = 'LightMarkViewer';
const BRANCH = 'main';
const TOKEN_FILE = 'C:\\Users\\lizic\\Documents\\小艺Work工作空间\\Tempo Web\\tempo-handover-20261225\\tempo\\.secrets\\github';
const TOKEN = readFileSync(TOKEN_FILE, 'utf8').replace(/[\r\n]+/g, '');

const API = `https://api.github.com/repos/${OWNER}/${REPO}`;
const HEADERS = {
  Authorization: `Bearer ${TOKEN}`,
  Accept: 'application/vnd.github+json',
  'Content-Type': 'application/json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'lmv-sync',
};

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }
  if (!res.ok) {
    throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 400)}`);
  }
  return json;
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
}

/** 本地 HEAD 的完整文件清单：mode / blob sha / 路径。 */
function localTree() {
  const out = git(['ls-tree', '-r', 'HEAD']);
  const entries = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const match = line.match(/^(\d+)\s+(\w+)\s+([0-9a-f]{40})\t(.*)$/);
    if (!match) throw new Error(`无法解析 ls-tree 行：${line}`);
    const [, mode, type, sha, filePath] = match;
    if (type !== 'blob') continue;
    entries.push({ mode, sha, path: filePath });
  }
  return entries;
}

async function blobContent(sha) {
  // 用 base64 无损传输原始字节。按 utf-8 传字符串会破坏含中文的文件（blob sha 对不上）。
  const buf = execFileSync('git', ['cat-file', 'blob', sha], { maxBuffer: 1 << 28 });
  return buf.toString('base64');
}

const tree = localTree();
console.log(`本地 HEAD 文件数：${tree.length}`);

const remoteRef = await api('GET', `${API}/git/ref/heads/${BRANCH}`);
const remoteHead = remoteRef.object.sha;
console.log(`远端 ${BRANCH} 当前：${remoteHead}`);

// 远端已有的 blob 直接复用，避免重复上传
const remoteCommit = await api('GET', `${API}/git/commits/${remoteHead}`);
const remoteTree = await api('GET', `${API}/git/trees/${remoteCommit.tree.sha}?recursive=1`);
const remoteShas = new Map();
for (const item of remoteTree.tree || []) {
  if (item.type === 'blob') remoteShas.set(item.path, item.sha);
}
console.log(`远端文件数：${remoteShas.size}`);

let uploaded = 0;
let reused = 0;
const treeItems = [];
for (const entry of tree) {
  if (remoteShas.get(entry.path) === entry.sha) {
    reused += 1;
  } else {
    const content = await blobContent(entry.sha);
    const result = await api('POST', `${API}/git/blobs`, { content, encoding: 'base64' });
    if (result.sha !== entry.sha) {
      throw new Error(`blob sha 不一致：${entry.path}\n本地 ${entry.sha}\n远端 ${result.sha}`);
    }
    uploaded += 1;
  }
  treeItems.push({ path: entry.path, mode: entry.mode, type: 'blob', sha: entry.sha });
}
console.log(`blob：复用 ${reused} 个，新上传 ${uploaded} 个`);

const newTree = await api('POST', `${API}/git/trees`, { tree: treeItems });
console.log(`新 tree：${newTree.sha}`);

const message = git(['log', '-1', '--format=%B', 'HEAD']).replace(/\n+$/, '');
const newCommit = await api('POST', `${API}/git/commits`, {
  message,
  tree: newTree.sha,
  parents: [remoteHead],
});
console.log(`新 commit：${newCommit.sha}`);

await api('PATCH', `${API}/git/refs/heads/${BRANCH}`, { sha: newCommit.sha, force: false });
console.log(`已更新 refs/heads/${BRANCH} → ${newCommit.sha}`);

// 核对：远端 tree 与本地逐条一致
const verifyCommit = await api('GET', `${API}/git/commits/${newCommit.sha}`);
const verifyTree = await api('GET', `${API}/git/trees/${verifyCommit.tree.sha}?recursive=1`);
const verifyMap = new Map();
for (const item of verifyTree.tree || []) {
  if (item.type === 'blob') verifyMap.set(item.path, item.sha);
}

let mismatch = 0;
for (const entry of tree) {
  const remoteSha = verifyMap.get(entry.path);
  if (remoteSha !== entry.sha) {
    mismatch += 1;
    console.log(`不一致：${entry.path}  本地 ${entry.sha}  远端 ${remoteSha}`);
  }
}
for (const p of verifyMap.keys()) {
  if (!tree.some((e) => e.path === p)) {
    mismatch += 1;
    console.log(`远端多出文件：${p}`);
  }
}

console.log(`\n核对结果：本地 ${tree.length} 个文件，远端 ${verifyMap.size} 个文件，不一致 ${mismatch} 处`);
if (mismatch > 0) process.exit(1);
console.log(`远端仓库：https://github.com/${OWNER}/${REPO}`);

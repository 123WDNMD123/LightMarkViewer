/**
 * 渲染进程入口：装配各模块（渲染 / 目录 / 搜索 / 主题 / 文件），绑定快捷键与浮层行为。
 * 不使用任何 UI 框架；所有 DOM 引用在启动时一次性获取。
 */

import { renderMarkdown } from './render.js';
import { createToc } from './toc.js';
import { createSearch } from './search.js';
import { createTheme } from './theme.js';
import { createFiles } from './files.js';
import { copyText, rafThrottle } from './util.js';

const api = window.lightmark;
const $ = (id) => document.getElementById(id);

const body = document.body;
const contentEl = $('content');
const emptyEl = $('empty');
const readerEl = $('reader');
const progressBar = $('progress-bar');
const docTitle = $('doc-title');
const docSub = $('doc-sub');
const tocToggle = $('toc-toggle');
const tocClose = $('toc-close');
const tocBackdrop = $('toc-backdrop');
const dropVeil = $('drop-veil');
const toastEl = $('toast');

const narrowQuery = window.matchMedia('(max-width: 767px)');

/* ── 轻提示 ─────────────────────────────────────── */
let toastTimer = 0;
function toast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  requestAnimationFrame(() => toastEl.classList.add('is-open'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('is-open');
    setTimeout(() => {
      if (!toastEl.classList.contains('is-open')) toastEl.hidden = true;
    }, 220);
  }, 3600);
}

/* ── 模块装配 ───────────────────────────────────── */
const theme = createTheme({
  buttonEl: $('theme-toggle'),
  fontButtons: [...document.querySelectorAll('.font-switch button')],
  api,
});

const toc = createToc({ listEl: $('toc-list'), scrollEl: window });

const search = createSearch({
  panelEl: $('search-panel'),
  inputEl: $('search-input'),
  countEl: $('search-count'),
  containerEl: contentEl,
  getScrollEl: () => window,
});

const files = createFiles({
  api,
  listEl: $('recent-list'),
  emptyEl: $('recent-empty'),
  clearBtn: $('recent-clear'),
  toast,
});

/* ── 目录开合（桌面端为栏，窄屏为抽屉） ─────────── */
let tocOpen = true;

function syncBackdrop() {
  const show = narrowQuery.matches && tocOpen;
  if (show) {
    tocBackdrop.hidden = false;
    requestAnimationFrame(() => tocBackdrop.classList.add('is-open'));
  } else {
    tocBackdrop.classList.remove('is-open');
    setTimeout(() => {
      if (!(narrowQuery.matches && tocOpen)) tocBackdrop.hidden = true;
    }, 200);
  }
}

function setToc(open) {
  tocOpen = open;
  body.dataset.toc = open ? 'open' : 'closed';
  tocToggle.setAttribute('aria-expanded', String(open));
  syncBackdrop();
  // 目录宽度变化后重新计算阅读进度与当前标题。
  requestAnimationFrame(onFrame);
}

function toggleToc() {
  setToc(!tocOpen);
}

narrowQuery.addEventListener('change', () => {
  setToc(!narrowQuery.matches);
  if (!narrowQuery.matches) tocBackdrop.hidden = true;
});

/* ── 文档呈现 ───────────────────────────────────── */
function describeDocument(doc, text) {
  const chars = text.replace(/\s+/g, '').length;
  const minutes = Math.max(1, Math.round(chars / 420));
  docTitle.textContent = doc.name;
  docSub.textContent = chars > 0 ? `约 ${chars.toLocaleString('zh-CN')} 字 · ${minutes} 分钟` : '';
  document.title = `${doc.name} — LightMark`;
}

function showDocument(doc) {
  search.close();
  search.reset();

  const { headings } = renderMarkdown(contentEl, doc.content, doc.path);
  toc.build(headings);

  emptyEl.hidden = true;
  contentEl.hidden = false;
  body.dataset.doc = 'ready';
  describeDocument(doc, contentEl.textContent || '');

  window.scrollTo({ top: 0, behavior: 'auto' });
  readerEl.focus({ preventScroll: true });
  onFrame();
}

function showEmpty() {
  search.close();
  search.reset();
  toc.clear();
  contentEl.replaceChildren();
  contentEl.hidden = true;
  emptyEl.hidden = false;
  body.dataset.doc = 'empty';
  docTitle.textContent = 'LightMark';
  docSub.textContent = '';
  document.title = 'LightMark';
  progressBar.style.transform = 'scaleX(0)';
}

async function openDocumentPath(target) {
  const result = await files.openPath(target);
  if (result.ok) showDocument(result.doc);
}

async function openViaDialog() {
  const result = await files.openDialog();
  if (result.ok) showDocument(result.doc);
}

/* ── 滚动：进度条 + 目录高亮 + 顶栏描边 ─────────── */
function onFrame() {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  const ratio = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
  progressBar.style.transform = `scaleX(${ratio})`;
  body.dataset.scrolled = window.scrollY > 4 ? 'true' : 'false';
  toc.update();
}

window.addEventListener('scroll', rafThrottle(onFrame), { passive: true });
window.addEventListener('resize', rafThrottle(onFrame));

/* ── 正文内的交互：复制代码、链接跳转 ───────────── */
function scrollToId(id) {
  if (!document.getElementById(id)) return false;
  if (toc.has(id)) {
    toc.scrollTo(id);
  } else {
    // 不在目录里的锚点（例如脚注）：直接滚动过去。
    const target = document.getElementById(id);
    window.scrollTo({ top: Math.max(0, target.offsetTop - 88), behavior: 'smooth' });
  }
  return true;
}

contentEl.addEventListener('click', async (event) => {
  const copy = event.target.closest('[data-role="code-copy"]');
  if (copy) {
    const code = copy.closest('.code-block')?.querySelector('pre code');
    if (!code) return;
    const ok = await copyText(code.textContent || '');
    copy.textContent = ok ? '已复制' : '复制失败';
    copy.dataset.state = ok ? 'done' : 'failed';
    setTimeout(() => {
      copy.textContent = '复制';
      delete copy.dataset.state;
    }, 1400);
    return;
  }

  const anchor = event.target.closest('a');
  if (!anchor) return;
  event.preventDefault();

  if (anchor.classList.contains('heading-anchor')) {
    scrollToId(anchor.getAttribute('href').slice(1));
    return;
  }

  const kind = anchor.dataset.kind;
  if (kind === 'external') {
    api.openExternal(anchor.href);
  } else if (kind === 'document') {
    openDocumentPath(anchor.dataset.path);
  } else if (kind === 'anchor') {
    let id = anchor.getAttribute('href').slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // 保持原样
    }
    if (!scrollToId(id)) toast('这个位置在当前文档中不存在');
  } else {
    toast('该链接未指向可打开的内容');
  }
});

/* ── 搜索面板 ───────────────────────────────────── */
function openSearch() {
  if (body.dataset.doc !== 'ready') {
    toast('先打开一份文档');
    return;
  }
  search.open();
}

$('search-toggle').addEventListener('click', () => {
  if (search.isOpen()) search.close();
  else openSearch();
});
$('search-close').addEventListener('click', () => search.close());
$('search-next').addEventListener('click', () => search.next());
$('search-prev').addEventListener('click', () => search.prev());
$('search-input').addEventListener('input', () => search.onInput());
$('search-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    if (event.shiftKey) search.prev();
    else search.next();
  }
});

/* ── 顶栏与空状态按钮 ───────────────────────────── */
$('open-file').addEventListener('click', openViaDialog);
$('empty-open').addEventListener('click', openViaDialog);
$('theme-toggle').addEventListener('click', () => theme.toggle());
document.querySelectorAll('.font-switch button').forEach((button) => {
  button.addEventListener('click', () => theme.setFont(button.dataset.font));
});
tocToggle.addEventListener('click', toggleToc);
tocClose.addEventListener('click', () => setToc(false));
tocBackdrop.addEventListener('click', () => setToc(false));

/* ── 快捷键 ─────────────────────────────────────── */
window.addEventListener('keydown', (event) => {
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();

  if (mod && key === 'o') {
    event.preventDefault();
    openViaDialog();
    return;
  }
  if (mod && key === 'f') {
    event.preventDefault();
    openSearch();
    return;
  }
  if (mod && key === 'b') {
    event.preventDefault();
    toggleToc();
    return;
  }

  if (event.key === 'Escape') {
    if (search.isOpen()) {
      event.preventDefault();
      search.close();
    } else if (narrowQuery.matches && tocOpen) {
      event.preventDefault();
      setToc(false);
    }
    return;
  }

  if (!search.isOpen()) return;

  const inField = event.target instanceof HTMLInputElement;
  if (event.key === 'ArrowDown' || (key === 'j' && !inField && !mod)) {
    event.preventDefault();
    search.next();
  } else if (event.key === 'ArrowUp' || (key === 'k' && !inField && !mod)) {
    event.preventDefault();
    search.prev();
  }
});

/* ── 拖拽打开 ───────────────────────────────────── */
files.bindDrop(body, {
  onOpen: showDocument,
  onHover: (active) => {
    if (active) {
      dropVeil.hidden = false;
      requestAnimationFrame(() => dropVeil.classList.add('is-open'));
    } else {
      dropVeil.classList.remove('is-open');
      setTimeout(() => {
        if (!dropVeil.classList.contains('is-open')) dropVeil.hidden = true;
      }, 220);
    }
  },
});

/* ── 启动 ───────────────────────────────────────── */
async function start() {
  body.dataset.doc = 'empty';
  body.dataset.toc = 'open';
  tocToggle.setAttribute('aria-expanded', 'true');

  api.onOpenRequest((target) => openDocumentPath(target));
  api.onSystemTheme(() => theme.onSystemChange());

  await theme.init();
  await files.refresh();

  if (narrowQuery.matches) setToc(false);
  onFrame();
}

start();

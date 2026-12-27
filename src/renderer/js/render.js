/**
 * 渲染：Markdown → 安全 HTML → DOM 装饰。
 *
 * 流程：marked 解析 → DOMPurify 白名单过滤 → 插入 DOM → 装饰（标题 id / 代码块 / 表格 / 图片 / 链接）。
 * 所有安全判断都集中在这里：不允许脚本、不允许内联样式、不允许伪协议链接。
 */

import { marked } from 'marked';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';

import { dirOf, fileUrlToPath, joinPath, slugify } from './util.js';

marked.setOptions({ gfm: true, breaks: false });

const SANITIZE_CONFIG = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'br', 'hr', 'blockquote',
    'strong', 'em', 'del', 's', 'ins', 'mark', 'code', 'pre', 'kbd', 'sup', 'sub', 'abbr',
    'ul', 'ol', 'li', 'input', 'dl', 'dt', 'dd',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
    'a', 'img', 'span', 'div', 'figure', 'figcaption', 'details', 'summary',
  ],
  ALLOWED_ATTR: [
    'href', 'src', 'alt', 'title', 'class', 'align', 'colspan', 'rowspan',
    'type', 'checked', 'disabled', 'start', 'reversed', 'width', 'height',
  ],
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'link', 'meta', 'base', 'svg', 'math'],
  FORBID_ATTR: ['style', 'srcset', 'formaction', 'xlink:href'],
};

const DOC_EXT = /\.(md|markdown|mdown|mkd|txt)$/i;
const HEADING_TAGS = 'h1,h2,h3,h4,h5,h6';

function textOf(el) {
  return (el.textContent || '').replace(/\s+/g, ' ').trim();
}

/** 标题：生成唯一 id，并挂一个仅悬停可见的锚点。 */
function decorateHeadings(container) {
  const used = new Set();
  const headings = [];
  container.querySelectorAll(HEADING_TAGS).forEach((el) => {
    const text = textOf(el);
    if (!text) return;
    const id = slugify(text, used);
    el.id = id;
    el.dataset.level = el.tagName.slice(1);

    // 锚点字形由 CSS ::before 绘制，不占用文本节点，避免污染搜索与字数统计。
    const anchor = document.createElement('a');
    anchor.className = 'heading-anchor';
    anchor.href = `#${id}`;
    anchor.setAttribute('aria-hidden', 'true');
    anchor.tabIndex = -1;
    el.prepend(anchor);

    headings.push({ id, text, level: Number(el.dataset.level), el });
  });
  return headings;
}

/** 代码块：语言标识 + 一键复制；高亮在 DOM 上做，文本始终走 textContent / hljs 转义输出。 */
function decorateCode(container) {
  container.querySelectorAll('pre > code').forEach((code) => {
    const pre = code.parentElement;
    const source = code.textContent || '';
    const langClass = [...code.classList].find((name) => /^(language|lang)-/.test(name));
    const language = langClass ? langClass.replace(/^(language|lang)-/, '').toLowerCase() : '';

    code.className = 'hljs';
    if (language && hljs.getLanguage(language)) {
      code.innerHTML = hljs.highlight(source, { language, ignoreIllegals: true }).value;
      code.classList.add(`language-${language}`);
    } else {
      code.textContent = source;
    }

    const block = document.createElement('div');
    block.className = 'code-block';

    const head = document.createElement('div');
    head.className = 'code-head';

    const label = document.createElement('span');
    label.className = 'code-lang';
    label.textContent = language || 'text';

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'code-copy';
    copy.textContent = '复制';
    copy.setAttribute('aria-label', '复制代码');
    copy.dataset.role = 'code-copy';

    head.append(label, copy);
    pre.replaceWith(block);
    block.append(head, pre);
  });
}

/** 表格：外层加横向滚动容器，窄窗口不撑破布局。 */
function decorateTables(container) {
  container.querySelectorAll('table').forEach((table) => {
    if (table.parentElement.classList.contains('table-scroll')) return;
    const scroller = document.createElement('div');
    scroller.className = 'table-scroll';
    table.replaceWith(scroller);
    scroller.append(table);
  });
}

function makeFallback(message) {
  const box = document.createElement('div');
  box.className = 'image-fallback';
  box.textContent = message;
  return box;
}

/** 图片：本地相对路径走 lmv-img 协议（主进程限制在文档目录内），远程仅允许 https。 */
function decorateImages(container, docDir) {
  container.querySelectorAll('img').forEach((img) => {
    const raw = img.getAttribute('src') || '';
    const alt = img.getAttribute('alt') || '';
    // 不使用 loading="lazy"：本地图片读取很快，延迟加载会让缺失图片的错误迟迟不触发。
    img.setAttribute('decoding', 'async');
    img.setAttribute('referrerpolicy', 'no-referrer');

    let resolved = '';
    if (/^https:\/\//i.test(raw)) {
      resolved = raw;
    } else if (/^data:image\//i.test(raw)) {
      resolved = raw;
    } else if (/^file:\/\//i.test(raw)) {
      const local = fileUrlToPath(raw);
      resolved = local ? `lmv-img://doc/${encodeURIComponent(local)}` : '';
    } else if (!/^[a-z][a-z0-9+.-]*:/i.test(raw) && docDir) {
      resolved = `lmv-img://doc/${encodeURIComponent(joinPath(docDir, decodeURIComponent(raw)))}`;
    }

    const fail = (message) => img.replaceWith(makeFallback(message));
    if (!resolved) {
      fail(alt ? `图片不可用：${alt}` : '图片不可用');
      return;
    }

    img.addEventListener('error', () => fail(alt ? `图片未能加载：${alt}` : '图片未能加载'), {
      once: true,
    });
    img.src = resolved;
  });
}

/**
 * 链接：统一在这里处理点击，应用内永不导航到外部页面。
 * 返回一个 click 处理器需要的分类结果。
 */
function classifyLink(anchor, docDir) {
  const href = anchor.getAttribute('href') || '';
  if (href.startsWith('#')) return { kind: 'anchor', href };
  if (/^(https?:|mailto:)/i.test(href)) return { kind: 'external', href };
  if (/^file:\/\//i.test(href)) {
    const local = fileUrlToPath(href);
    return DOC_EXT.test(local) ? { kind: 'document', path: local } : { kind: 'blocked' };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return { kind: 'blocked' };
  if (!docDir) return { kind: 'blocked' };

  const clean = href.split('#')[0];
  if (!clean) return { kind: 'blocked' };
  const target = joinPath(docDir, decodeURIComponent(clean));
  return DOC_EXT.test(target) ? { kind: 'document', path: target } : { kind: 'blocked' };
}

function decorateLinks(container, docDir) {
  container.querySelectorAll('a').forEach((anchor) => {
    if (anchor.classList.contains('heading-anchor')) return;
    const info = classifyLink(anchor, docDir);
    anchor.dataset.kind = info.kind;
    if (info.kind === 'external') {
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
    } else if (info.kind === 'document') {
      anchor.dataset.path = info.path;
    }
  });
}

/** 任务列表在阅读器里是只读的。 */
function decorateTaskList(container) {
  container.querySelectorAll('li > input[type="checkbox"]').forEach((box) => {
    box.disabled = true;
    box.parentElement.classList.add('task-list-item');
  });
}

/**
 * 渲染一份文档。
 * @returns {{headings: Array<{id:string,text:string,level:number,el:HTMLElement}>}}
 */
export function renderMarkdown(container, markdown, docPath) {
  const docDir = docPath ? dirOf(docPath) : '';
  const rawHtml = marked.parse(markdown);
  const safeHtml = DOMPurify.sanitize(rawHtml, SANITIZE_CONFIG);

  container.innerHTML = safeHtml;
  const headings = decorateHeadings(container);
  decorateCode(container);
  decorateTables(container);
  decorateImages(container, docDir);
  decorateLinks(container, docDir);
  decorateTaskList(container);

  return { headings };
}

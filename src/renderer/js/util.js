/** 通用小工具：节流、防抖、时间格式化、路径拼接。 */

/** 每帧最多执行一次（用于 scroll / resize 等高频事件）。 */
export function rafThrottle(fn) {
  let frame = 0;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      fn(...lastArgs);
    });
  };
}

/** 停止输入后 delay 毫秒再执行一次。 */
export function debounce(fn, delay) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/** 最近打开列表里的时间：今天 / 昨天 / 具体日期。 */
export function formatTime(ts) {
  const date = new Date(ts);
  const now = new Date();
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === now.toDateString()) return `今天 ${time}`;

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${time}`;

  const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}年`;
  return `${year}${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

/** 取文件所在目录（保留盘符，斜杠统一为 /）。 */
export function dirOf(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  const cut = normalized.lastIndexOf('/');
  return cut < 0 ? '' : normalized.slice(0, cut);
}

/**
 * 把文档内的相对路径拼成绝对路径，并就地消解 `.` 与 `..`。
 * 真正的安全校验仍由主进程完成（必须位于当前文档目录内）。
 */
export function joinPath(baseDir, ref) {
  const combined = `${baseDir.replace(/[\\/]+$/, '')}/${ref}`.replace(/\\/g, '/');
  const parts = combined.split('/');
  const root = parts.shift() || '';
  const stack = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return `${root}/${stack.join('/')}`;
}

/** 把 file:// URL 还原为本地路径；解析失败返回空串。 */
export function fileUrlToPath(href) {
  try {
    const url = new URL(href);
    let pathname = decodeURIComponent(url.pathname);
    if (/^\/[a-zA-Z]:/.test(pathname)) pathname = pathname.slice(1);
    return pathname;
  } catch {
    return '';
  }
}

/** 生成稳定的标题 id；used 集合保证不与文档中已有的 id 冲突。 */
export function slugify(text, used) {
  const base =
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '') || 'section';

  let id = base;
  let n = 2;
  while (used.has(id)) {
    id = `${base}-${n}`;
    n += 1;
  }
  used.add(id);
  return id;
}

export function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 复制文本到剪贴板；clipboard API 不可用时退回 execCommand。 */
export async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 继续走降级方案
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

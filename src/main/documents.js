'use strict';

/**
 * 文档读取与本地图片解析。
 * 所有文件访问都发生在主进程，渲染进程只拿到文本内容。
 */

const fs = require('node:fs');
const path = require('node:path');

const MAX_FILE_BYTES = 24 * 1024 * 1024;

const IMAGE_MIME = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'],
  ['.svg', 'image/svg+xml'],
]);

/**
 * 读取一个 Markdown 文档。
 * @returns {Promise<{ok: true, doc: object} | {ok: false, reason: string, path: string}>}
 */
async function readDocument(target) {
  const absPath = path.resolve(String(target));
  let stat;
  try {
    stat = await fs.promises.stat(absPath);
  } catch {
    return { ok: false, reason: 'not-found', path: absPath };
  }
  if (!stat.isFile()) return { ok: false, reason: 'not-file', path: absPath };
  if (stat.size > MAX_FILE_BYTES) return { ok: false, reason: 'too-large', path: absPath };

  let content;
  try {
    content = await fs.promises.readFile(absPath, 'utf8');
  } catch {
    return { ok: false, reason: 'unreadable', path: absPath };
  }

  return {
    ok: true,
    doc: {
      path: absPath,
      name: path.basename(absPath),
      content: content.replace(/^\uFEFF/, ''),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    },
  };
}

function isInside(dir, target) {
  const rel = path.relative(dir, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 把渲染进程请求的图片路径限制在「当前文档所在目录」内，
 * 且只允许常见图片扩展名，避免该协议被用作任意文件读取入口。
 */
function resolveImageFile(docDir, requested) {
  if (!docDir || typeof requested !== 'string' || requested.length === 0) return null;
  const absPath = path.resolve(requested);
  if (!isInside(docDir, absPath)) return null;
  const mime = IMAGE_MIME.get(path.extname(absPath).toLowerCase());
  if (!mime) return null;
  return { absPath, mime };
}

module.exports = { readDocument, resolveImageFile, IMAGE_MIME, MAX_FILE_BYTES };

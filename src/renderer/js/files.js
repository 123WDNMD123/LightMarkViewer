/**
 * 文件：打开对话框、拖拽打开、最近打开列表。
 * 所有磁盘访问都在主进程，这里只负责交互与提示。
 */

import { formatTime } from './util.js';

const REASON_TEXT = {
  'not-found': '文件不存在或已被移动',
  'not-file': '这不是一个文件',
  'too-large': '文件过大，无法打开',
  unreadable: '文件无法读取',
};

function reasonMessage(result) {
  const base = REASON_TEXT[result.reason] || '无法打开该文件';
  return result.path ? `${base}\n${result.path}` : base;
}

export function createFiles({ api, listEl, emptyEl, clearBtn, toast }) {
  function render(recent) {
    listEl.replaceChildren();
    emptyEl.hidden = recent.length > 0;
    clearBtn.hidden = recent.length === 0;

    const fragment = document.createDocumentFragment();
    recent.forEach((entry) => {
      const item = document.createElement('li');
      item.className = 'recent-item';

      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'recent-open';
      open.dataset.role = 'recent-open';
      open.dataset.path = entry.path;

      const name = document.createElement('span');
      name.className = 'recent-name';
      name.textContent = entry.name;

      const path = document.createElement('span');
      path.className = 'recent-path';
      path.textContent = entry.path;

      open.append(name, path);

      const time = document.createElement('span');
      time.className = 'recent-time';
      time.textContent = formatTime(entry.openedAt);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'recent-remove';
      remove.dataset.role = 'recent-remove';
      remove.dataset.path = entry.path;
      remove.setAttribute('aria-label', `从列表中移除 ${entry.name}`);
      remove.title = '移除';
      remove.innerHTML =
        '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15"/></svg>';

      item.append(open, time, remove);
      fragment.append(item);
    });
    listEl.append(fragment);
  }

  async function refresh() {
    try {
      render(await api.listRecent());
    } catch {
      render([]);
    }
  }

  listEl.addEventListener('click', async (event) => {
    const open = event.target.closest('[data-role="recent-open"]');
    if (open) {
      await openPath(open.dataset.path);
      return;
    }
    const remove = event.target.closest('[data-role="recent-remove"]');
    if (remove) {
      render(await api.removeRecent(remove.dataset.path));
    }
  });

  clearBtn.addEventListener('click', async () => {
    render(await api.clearRecent());
  });

  /** @returns {Promise<{ok:boolean, doc?:object}>} */
  async function openPath(target) {
    const result = await api.openPath(target);
    if (!result.ok) {
      if (result.reason !== 'canceled') toast(reasonMessage(result));
      await refresh();
      return result;
    }
    render(result.recent || []);
    return result;
  }

  async function openDialog() {
    const result = await api.openDialog();
    if (!result.ok) {
      if (result.reason !== 'canceled' && result.reason !== 'no-window') toast(reasonMessage(result));
      return result;
    }
    render(result.recent || []);
    return result;
  }

  /** 拖拽：只有第一个文件会被打开，且必须是受支持的文本类型。 */
  function bindDrop(target, { onOpen, onHover }) {
    let depth = 0;

    const hasFiles = (event) =>
      Array.from(event.dataTransfer?.types || []).includes('Files');

    target.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      onHover(true);
    });

    target.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });

    target.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) onHover(false);
    });

    target.addEventListener('drop', async (event) => {
      event.preventDefault();
      depth = 0;
      onHover(false);

      const file = event.dataTransfer?.files?.[0];
      if (!file) return;
      const absPath = api.pathForFile(file);
      if (!absPath) {
        toast('无法识别该文件，请使用「打开」选择本地文件');
        return;
      }
      if (!/\.(md|markdown|mdown|mkd|txt)$/i.test(absPath)) {
        toast('仅支持 .md / .markdown / .txt 文档');
        return;
      }
      const result = await openPath(absPath);
      if (result.ok) onOpen(result.doc);
    });
  }

  return { render, refresh, openPath, openDialog, bindDrop };
}

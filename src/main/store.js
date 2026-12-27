'use strict';

/**
 * 持久化存储：最近打开列表 + 阅读偏好。
 * 存储位置为 userData 目录下的单个 JSON 文件，写入采用「临时文件 + 重命名」保证原子性。
 */

const fs = require('node:fs');
const path = require('node:path');

const RECENT_LIMIT = 12;
const DEFAULT_PREFS = Object.freeze({ theme: 'system', font: 'comfort' });
const THEMES = new Set(['system', 'light', 'dark']);
const FONTS = new Set(['comfort', 'standard', 'large']);

function isValidEntry(entry) {
  return (
    entry &&
    typeof entry === 'object' &&
    typeof entry.path === 'string' &&
    entry.path.length > 0 &&
    typeof entry.name === 'string' &&
    Number.isFinite(entry.openedAt)
  );
}

function sanitizePrefs(raw) {
  const prefs = { ...DEFAULT_PREFS };
  if (raw && typeof raw === 'object') {
    if (THEMES.has(raw.theme)) prefs.theme = raw.theme;
    if (FONTS.has(raw.font)) prefs.font = raw.font;
  }
  return prefs;
}

function createStore(filePath) {
  let state = { recent: [], prefs: { ...DEFAULT_PREFS } };

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      const recent = Array.isArray(parsed.recent) ? parsed.recent.filter(isValidEntry) : [];
      state = { recent: recent.slice(0, RECENT_LIMIT), prefs: sanitizePrefs(parsed.prefs) };
    }
  } catch {
    // 首次启动或文件损坏：使用默认值，不向用户抛错。
  }

  function persist() {
    const tmp = `${filePath}.tmp`;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  }

  return {
    getPrefs() {
      return { ...state.prefs };
    },

    setPrefs(patch) {
      state.prefs = sanitizePrefs({ ...state.prefs, ...patch });
      persist();
      return { ...state.prefs };
    },

    listRecent() {
      return state.recent.map((entry) => ({ ...entry }));
    },

    /** 记录一次成功打开：已存在则更新时间为最新并置顶。 */
    touchRecent(absPath) {
      const name = path.basename(absPath);
      const rest = state.recent.filter(
        (entry) => entry.path.toLowerCase() !== absPath.toLowerCase(),
      );
      state.recent = [{ path: absPath, name, openedAt: Date.now() }, ...rest].slice(0, RECENT_LIMIT);
      persist();
    },

    removeRecent(target) {
      const before = state.recent.length;
      state.recent = state.recent.filter(
        (entry) => entry.path.toLowerCase() !== String(target).toLowerCase(),
      );
      if (state.recent.length !== before) persist();
    },

    clearRecent() {
      state.recent = [];
      persist();
    },
  };
}

module.exports = { createStore, RECENT_LIMIT };

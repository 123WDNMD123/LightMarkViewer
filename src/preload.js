'use strict';

/**
 * 预加载脚本：通过 contextBridge 只暴露渲染进程真正需要的最小 API。
 * 渲染进程拿不到 require / fs / ipcRenderer 本身。
 */

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const api = {
  /** 打开系统文件对话框，返回读取结果。 */
  openDialog: () => ipcRenderer.invoke('files:open-dialog'),

  /** 按路径打开文档（最近打开 / 拖拽 / 命令行）。 */
  openPath: (target) => ipcRenderer.invoke('files:open-path', target),

  /** 拖拽事件里的 File 对象 → 本地绝对路径。 */
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },

  listRecent: () => ipcRenderer.invoke('recent:list'),
  removeRecent: (target) => ipcRenderer.invoke('recent:remove', target),
  clearRecent: () => ipcRenderer.invoke('recent:clear'),

  getPrefs: () => ipcRenderer.invoke('app:prefs-get'),
  setPrefs: (patch) => ipcRenderer.invoke('app:prefs-set', patch),

  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),

  /** 主进程请求打开某个路径（命令行 / 二次启动）。 */
  onOpenRequest: (handler) => {
    const listener = (_event, target) => handler(target);
    ipcRenderer.on('files:open-request', listener);
    return () => ipcRenderer.removeListener('files:open-request', listener);
  },

  /** 系统外观变化（仅在「跟随系统」时生效）。 */
  onSystemTheme: (handler) => {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('theme:system-changed', listener);
    return () => ipcRenderer.removeListener('theme:system-changed', listener);
  },
};

contextBridge.exposeInMainWorld('lightmark', api);

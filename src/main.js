'use strict';

/**
 * 主进程：窗口、文件对话框、最近文件持久化、IPC 与安全边界。
 * 渲染进程不接触 Node 能力（nodeIntegration: false + contextIsolation: true）。
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const { createStore } = require('./main/store');
const { readDocument, resolveImageFile } = require('./main/documents');

const APP_NAME = 'LightMark';
const THEME_BG = { light: '#FAFAF8', dark: '#16181D' };
const DOC_EXTENSIONS = new Set(['.md', '.markdown', '.mdown', '.mkd', '.txt']);
const OPEN_DIALOG_FILTERS = [
  { name: 'Markdown 文档', extensions: ['md', 'markdown', 'mdown', 'mkd'] },
  { name: '纯文本', extensions: ['txt'] },
];

protocol.registerSchemesAsPrivileged([
  { scheme: 'lmv-img', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {ReturnType<typeof createStore> | null} */
let store = null;
/** 当前文档所在目录，用于限制本地图片的读取范围。 */
let currentDocDir = null;

function resolveBackground() {
  return nativeTheme.shouldUseDarkColors ? THEME_BG.dark : THEME_BG.light;
}

function setWindowTitle(docName) {
  if (!mainWindow) return;
  mainWindow.setTitle(docName ? `${docName} — ${APP_NAME}` : APP_NAME);
}

/** 把渲染进程返回的打开结果统一成 IPC 载荷。 */
function toPayload(result) {
  if (result.ok) {
    currentDocDir = path.dirname(result.doc.path);
    store.touchRecent(result.doc.path);
    setWindowTitle(result.doc.name);
    return { ok: true, doc: result.doc, recent: store.listRecent() };
  }
  return { ok: false, reason: result.reason, path: result.path };
}

async function openPath(target) {
  const result = await readDocument(target);
  // 只有「文件已不存在」才把它移出最近列表；过大 / 无权限等情况保留条目。
  if (!result.ok && result.reason === 'not-found') store.removeRecent(result.path);
  return toPayload(result);
}

function pickDocumentFromArgv(argv) {
  return argv
    .slice(1)
    .filter((arg) => !arg.startsWith('-'))
    .map((arg) => path.resolve(arg))
    .find((arg) => DOC_EXTENSIONS.has(path.extname(arg).toLowerCase()));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 360,
    minHeight: 320,
    show: false,
    backgroundColor: resolveBackground(),
    title: APP_NAME,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  Menu.setApplicationMenu(null);

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // 任何窗口内导航都视为不可信：外链交给系统浏览器，其余一律拒绝。
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    openExternalSafely(url);
  });
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.webContents.once('did-finish-load', () => {
    const initial = pickDocumentFromArgv(process.argv);
    if (initial) mainWindow.webContents.send('files:open-request', initial);
  });
}

function openExternalSafely(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return;
  }
  if (url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:') {
    shell.openExternal(url.href).catch(() => {});
  }
}

function registerIpc() {
  ipcMain.handle('app:prefs-get', () => store.getPrefs());

  ipcMain.handle('app:prefs-set', (_event, patch) => {
    const prefs = store.setPrefs(patch && typeof patch === 'object' ? patch : {});
    if (prefs.theme === 'dark') nativeTheme.themeSource = 'dark';
    else if (prefs.theme === 'light') nativeTheme.themeSource = 'light';
    else nativeTheme.themeSource = 'system';
    return prefs;
  });

  ipcMain.handle('files:open-dialog', async () => {
    if (!mainWindow) return { ok: false, reason: 'no-window', path: '' };
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: '打开 Markdown 文档',
      properties: ['openFile'],
      filters: OPEN_DIALOG_FILTERS,
    });
    if (canceled || filePaths.length === 0) return { ok: false, reason: 'canceled', path: '' };
    return openPath(filePaths[0]);
  });

  ipcMain.handle('files:open-path', async (_event, target) => {
    if (typeof target !== 'string' || target.length === 0) {
      return { ok: false, reason: 'not-found', path: '' };
    }
    return openPath(target);
  });

  ipcMain.handle('recent:list', () => store.listRecent());

  ipcMain.handle('recent:remove', (_event, target) => {
    store.removeRecent(target);
    return store.listRecent();
  });

  ipcMain.handle('recent:clear', () => {
    store.clearRecent();
    return store.listRecent();
  });

  ipcMain.handle('shell:open-external', (_event, url) => {
    openExternalSafely(url);
  });
}

function registerImageProtocol() {
  protocol.handle('lmv-img', async (request) => {
    let requested;
    try {
      const url = new URL(request.url);
      requested = decodeURIComponent(url.pathname.replace(/^\//, ''));
    } catch {
      return new Response('bad request', { status: 400 });
    }
    const resolved = resolveImageFile(currentDocDir, requested);
    if (!resolved) return new Response('forbidden', { status: 403 });
    try {
      const body = await fs.promises.readFile(resolved.absPath);
      return new Response(body, { headers: { 'content-type': resolved.mime } });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
}

function bootstrap() {
  store = createStore(path.join(app.getPath('userData'), 'lightmark-state.json'));
  const prefs = store.getPrefs();
  nativeTheme.themeSource = prefs.theme === 'system' ? 'system' : prefs.theme;

  registerIpc();
  registerImageProtocol();
  createWindow();

  nativeTheme.on('updated', () => {
    if (!mainWindow) return;
    mainWindow.setBackgroundColor(resolveBackground());
    mainWindow.webContents.send('theme:system-changed', {
      dark: nativeTheme.shouldUseDarkColors,
    });
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    const target = pickDocumentFromArgv(argv);
    if (target) mainWindow.webContents.send('files:open-request', target);
  });

  app.whenReady().then(bootstrap);

  app.on('window-all-closed', () => {
    app.quit();
  });
}

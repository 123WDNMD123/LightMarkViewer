# LightMarkViewer（LightMark）

极简 Markdown 阅读器。打开 `.md` → 舒服地读 → 找到内容。只读，不做编辑、导出、协作、登录、云同步、插件。

- 单文件 Windows 程序：双击 `MarkdownViewer.exe` 即可运行，免安装、无需 Node、无本地服务器、完全离线。
- Electron + 原生 HTML/CSS/JS（ES Modules），无 UI 框架；`marked` + `highlight.js` 由 npm 本地依赖打包进应用，不使用任何 CDN。

## 设计说明

视觉走 Typora / iA Writer / Linear 的克制路线：只有「纸面背景 + 文字 + 一个强调色」，浅色 `#FAFAF8`、深色 `#16181D`，正文行宽锁在 720px（65–72 字符）、行高 1.78。工具低对比、靠近才显形；动效只有淡入与位移，120–220ms，`cubic-bezier(0.2,0,0,1)`。技术上用 Electron 主进程承担文件读取与安全边界，渲染进程 `nodeIntegration:false` + `contextIsolation:true` + 沙箱 + CSP，Markdown 经 DOMPurify 白名单净化后才上屏，外链交系统浏览器打开。取舍：换来了单 exe 免安装与可离线交付，代价是体积约 119MB。

## 启动机制：首次解压、后续复用

`MarkdownViewer.exe` 是一个自解压启动器，应用本体（Electron 运行时，约 311MB）以 7z 归档形式追加在它末尾。

- **首次运行**（或升级到新版本后）：把应用解压到 `%LOCALAPPDATA%\LightMarkViewer\app`，写入带构建指纹的标记文件。本机实测 8.4 秒；若该 exe 从未被 Windows Defender 扫描过，还要再加约 14 秒首扫开销。
- **之后的每次启动**：标记文件与主程序都在就直接启动，不碰磁盘。本机实测 0.44 秒。
- 缓存目录可以随时删除，下次启动会自动重建。应用升级后指纹变化，旧缓存自动失效。

没有采用 electron-builder 自带的 portable 目标，因为它的模板每次启动都会「清空缓存目录 → 解压 → 再整体复制一份 → 退出时删除」，实测冷/热启动都是 17 秒左右。

## 功能

| 能力 | 说明 |
| --- | --- |
| 打开文件 | 原生文件对话框（`.md` / `.markdown` / `.mdown` / `.mkd` / `.txt`）、拖拽到窗口、命令行参数 |
| 最近打开 | 记录路径与时间（最多 12 条），点击重开，重启后保留；文件被删除/移动时给出明确提示并移除该条 |
| 渲染 | 标题、段落、粗体/斜体/删除线、行内代码、围栏代码块（语言标签 + 一键复制）、引用、无序/有序列表、任务列表、表格、分割线、图片、链接 |
| 窄窗口 | 代码块与表格在容器内横向滚动，页面本身不出现横向滚动条 |
| 目录 | 自动生成，点击跳转、当前章节高亮；窗口 < 768px 时收为抽屉 |
| 页内搜索 | 高亮全部命中、显示「第 n / N 个」、上一个/下一个循环跳转 |
| 外观 | 浅色/深色跟随系统，可手动切换（切换即时无闪烁）；三档字号：舒适 / 标准 / 大 |
| 阅读进度 | 顶部细线显示阅读进度 |
| 快捷键 | 见下表 |

### 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl/Cmd + O` | 打开文件 |
| `Ctrl/Cmd + F` | 打开页内搜索 |
| `Ctrl/Cmd + B` | 显示 / 隐藏目录 |
| `↑` / `↓` 或 `K` / `J` | 搜索打开时，上一个 / 下一个命中 |
| `Enter` / `Shift + Enter` | 搜索框内，下一个 / 上一个 |
| `Esc` | 关闭搜索面板；窄屏时关闭目录抽屉 |

## 构建

环境：Windows，Node.js ≥ 18，npm。

```bash
npm install          # 安装依赖（Electron 二进制走 .npmrc 中的国内镜像）
npm run build        # 生成图标 build/icon.ico 与渲染进程 bundle src/renderer/dist/app.js
npm start            # 开发运行（Electron 直接加载 src/）
npm run dist         # 打包 → dist/MarkdownViewer.exe
```

- 产物路径：`dist/MarkdownViewer.exe`（单文件，约 119MB，未做代码签名）。
- 若网络可直连 GitHub Releases，删除 `.npmrc` 或设置 `LMV_OFFICIAL_MIRROR=1` 即可改回官方源。
- npm 出于安全策略可能跳过依赖的安装脚本；若 `node_modules/electron/dist/electron.exe` 缺失，执行：
  `ELECTRON_MIRROR="https://cdn.npmmirror.com/binaries/electron/" node node_modules/electron/install.js`
- 打包脚本会自动清掉 `HTTP_PROXY` / `HTTPS_PROXY` 等代理环境变量：本机代理指向的端口若未在监听，electron-builder 会直接 `ECONNREFUSED` 失败，而镜像源本身可直连。
- 打包流程：electron-builder 产出 `dist/win-unpacked` 目录 → 裁剪到 3 个语言包（`zh-CN` / `zh-TW` / `en-US`，删掉其余 52 个约 47MB）→ 打成 7z → 用 `scripts/launcher.nsi` 编译启动器 → 把归档追加到启动器末尾。

## 使用

1. 双击 `MarkdownViewer.exe`（无控制台黑框）。首次运行会静默解压约 8 秒，之后每次启动约 0.4 秒。
2. 点「打开」或按 `Ctrl+O` 选择 `.md` 文件；也可直接把文件拖进窗口；或命令行 `MarkdownViewer.exe 路径\文件.md`。
3. 左侧目录跳转，`Ctrl+F` 搜索，右上角切换主题与字号。
4. 文件被删除或移动时，最近列表点击会提示「文件不存在或已被移动」。

## 目录结构

```
src/main.js                 主进程：窗口、对话框、IPC、安全边界、lmv-img 协议
src/main/documents.js       读取文档、解析本地图片路径（限制在当前文档目录内）
src/main/store.js           userData 下 lightmark-state.json：偏好与最近文件（原子写入）
src/preload.js              contextBridge 暴露的受控 API
src/renderer/index.html     页面骨架与 CSP
src/renderer/css/           tokens / app / prose / hljs 样式
src/renderer/js/            render、toc、search、theme、files、main、util 模块
scripts/launcher.nsi        单文件启动器：首次解压到 %LOCALAPPDATA%，之后复用缓存
scripts/dist.mjs            打包入口：dir 目标 → 裁剪语言包 → 7z → 封装启动器
scripts/                    其余构建与自动化验证脚本
samples/                    排版样张与恶意内容测试文档
```

## 验证脚本与实测结果

```bash
node scripts/dev-smoke.mjs       # 开发模式全量断言（22 项）
node scripts/verify-exe.mjs      # 在不含 node_modules 的临时目录实测打包产物（11 项）
node scripts/verify-state.mjs    # 最近文件持久化、已删除文件提示、长文档性能（9 项）
node scripts/verify-clicks.mjs   # 真实鼠标点击与命中测试（9 项）
node scripts/verify-startup.mjs  # 冷/热启动耗时与缓存失效（8 项）
```

实测结果（本机 Windows 11，Node 24）：

- `dev-smoke` 22/22 通过：渲染、目录、代码高亮、表格滚动、图片回退、搜索计数与循环跳转、目录高亮、主题即时切换、三档字号、1440→375px 全宽度无横向滚动、窄屏抽屉。
- `verify-exe` 11/11 通过：exe 启动进入阅读界面、命令行参数打开文档、渲染进程无 Node 能力、目录/代码块/表格、无横向滚动、搜索高亮、外链不在应用内导航、恶意 HTML 不执行任何脚本（无 script / iframe / 内联事件 / `javascript:` 链接）、PE 子系统为 GUI（无控制台）、启动前后 conhost 进程数不增加、exe 内嵌应用图标（RT_GROUP_ICON 6 帧、最大 256px，图标字节与 `build/icon.ico` 逐帧一致，避免资源管理器里显示成默认未知程序图标）。
- `verify-state` 9/9 通过：最近列表跨重启保留、已删除文件给出提示并移除、约 9.6 万字长文档平均帧间隔 16ms、900 处搜索命中约 1.2 秒完成。
- `verify-clicks` 9/9 通过：隐藏浮层不拦截点击、窗口中心与工具按钮命中正确元素、真实鼠标事件点击主题与目录按钮均生效。
- `verify-startup` 8/8 通过：冷启动 7.2 秒、热启动 0.36 秒；标记不匹配 / 主程序缺失 / 缓存目录被删三种情况都会正确重新解压。

已知限制：

- 首次运行（以及每次升级后的首次运行）需要静默解压 8 秒左右，期间没有任何界面反馈。尝试过 Banner 插件（静默模式下不显示）与 NSIS 原生安装窗口（会露出「Nullsoft Install System」标题和 Cancel 按钮，与极简阅读器的气质不符），最终选择保持全静默——实测冷启动期间桌面无黑框、无弹窗。
- 若该 exe 从未被 Windows Defender 扫描过，首次运行还要额外承担约 14 秒的扫描开销。
- 拖拽打开已实现并通过合成事件验证了提示与遮罩，但自动化无法注入真实系统拖放，未做端到端实测。
- exe 未签名，首次运行 Windows SmartScreen 可能提示未知发布者。

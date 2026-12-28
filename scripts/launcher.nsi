; LightMarkViewer 缓存启动器
;
; electron-builder 自带的 portable 模板每次启动都会：
;   RMDir /r 解包目录 → 解压约 359MB → 再整体 CopyFiles 一份 → 运行 → 退出时删除
; 相当于每次启动写三遍磁盘，实测冷/热启动都要约 17 秒。
;
; 本脚本改为「首次解压、后续复用」：
;   · 缓存目录里存在与当前构建指纹同名的标记文件、且主程序在位 → 直接启动，不碰磁盘
;   · 否则解压到 %LOCALAPPDATA%\LightMarkViewer\app 并写入标记
;   · 运行结束后保留缓存，不再删除
;   · 用锁目录避免并发启动时同时解压；锁超时视为陈旧锁并接管
;
; 冷启动期间的等待反馈：
;   尝试过 Banner 插件（静默模式下不显示）与 NSIS 原生安装窗口（会露出
;   「Nullsoft Install System」标题和 Cancel 按钮，与极简阅读器的气质不符，
;   也容易让人误以为在装软件）。最终保持全静默：实测冷启动期间桌面无黑框、
;   无弹窗（conhost 数量不变），代价是首次启动的数秒内没有任何界面反馈。
;
; 实现要点：
;   · 应用归档不通过 NSIS 的 File 指令内嵌，而是由打包脚本直接追加到本 exe 末尾。
;     NSIS 内嵌 128MB 归档要先把它完整写进临时目录，实测这一步就要 17 秒；
;     追加到末尾后 7za 能按偏移原地读取（Type = 7z / Offset = …），省掉整次写入。
;   · 解压用内嵌的 7za.exe 而不是 Nsis7z 插件：插件从大 exe 自身解压实测 55 秒，
;     独立 7za 进程首次约 41 秒、二次约 1.4 秒。
;   · 标记用「文件名」而不是「文件内容」比对，避开 NSIS Unicode 下 FileRead/FileWrite
;     文本编码不一致导致每次都判定缓存失效的坑。
;   · 含 $ 的路径一律在运行期用 StrCpy 组装，不写进 !define（编译期会被当变量展开）。

!include "FileFunc.nsh"

!ifndef OUT_FILE
  !error "缺少 OUT_FILE（输出 exe 路径）"
!endif
!ifndef STAMP
  !error "缺少 STAMP（构建指纹）"
!endif
!ifndef SEVEN_ZIP
  !error "缺少 SEVEN_ZIP（7za.exe 路径）"
!endif
!ifndef APP_ICON
  !error "缺少 APP_ICON（应用图标 .ico 路径）"
!endif

!define APP_EXE "LightMarkViewer.exe"

Unicode true

Name "LightMarkViewer"
OutFile "${OUT_FILE}"
RequestExecutionLevel user
SilentInstall silent
ShowInstDetails nevershow
CRCCheck off
; 只关掉安装窗口自身的图标，exe 文件图标仍需通过 Icon 指令嵌入，
; 否则资源管理器里会显示成「未知程序」的默认图标。
WindowIcon off
AutoCloseWindow true

; 嵌入应用图标作为 exe 的文件图标
Icon "${APP_ICON}"

; 运行期路径：$4 = 缓存根目录，$5 = 应用目录，$6 = 锁目录，$7 = 当前构建的标记文件
Function .onInit
  SetSilent silent
  InitPluginsDir
  StrCpy $4 "$LOCALAPPDATA\LightMarkViewer"
  StrCpy $5 "$4\app"
  StrCpy $6 "$4\.extract-lock"
  StrCpy $7 "$5\.stamp-${STAMP}"
FunctionEnd

; 缓存是否可直接使用：标记文件存在且主程序在位。结果写入 $3（1 = 可用）。
Function CheckCache
  StrCpy $3 "0"
  IfFileExists "$7" 0 Done
  IfFileExists "$5\${APP_EXE}" 0 Done
    StrCpy $3 "1"
  Done:
FunctionEnd

Section
  Call CheckCache
  StrCmp $3 "1" Run NeedExtract

  NeedExtract:
    ; 等待其它实例完成解压；目录已存在时 CreateDirectory 会置错误标志。
    ; 每轮间隔 500ms，40 轮约 20 秒后视为陈旧锁并接管。
    StrCpy $2 0
    LockWait:
      ClearErrors
      CreateDirectory "$6"
      IfErrors 0 LockAcquired
      Sleep 500
      IntOp $2 $2 + 1
      IntCmp $2 40 LockTimeout LockWait
    LockTimeout:
      RMDir /r "$6"
      CreateDirectory "$6"

    LockAcquired:
      ; 拿到锁后再确认一次：可能已被其它实例解压完成。
      Call CheckCache
      StrCmp $3 "1" ReleaseLock DoExtract

    DoExtract:
      File /oname=$PLUGINSDIR\7za.exe "${SEVEN_ZIP}"

      ; 旧版本缓存整体清掉，避免残留文件混用
      RMDir /r "$5"
      CreateDirectory "$5"

      ; 应用归档追加在本 exe 末尾，7za 会自动识别偏移并原地读取
      nsExec::ExecToLog '"$PLUGINSDIR\7za.exe" x -y "-o$5" "$EXEPATH"'
      Pop $0
      Delete "$PLUGINSDIR\7za.exe"

      ; 7za 返回非 0 说明有文件写入失败（常见于旧版本仍在运行、占用缓存目录里的 exe）。
      ; 此时绝不能写标记文件，否则会把残缺的缓存当成可用版本。
      StrCmp $0 "0" 0 ExtractFailed
      IfFileExists "$5\${APP_EXE}" 0 ExtractFailed
      ; 标记文件只需存在，内容留空
      FileOpen $0 "$7" w
      FileClose $0
      Goto ReleaseLock

    ExtractFailed:
      RMDir /r "$6"
      MessageBox MB_OK|MB_ICONEXCLAMATION "LightMarkViewer 首次启动解压失败。$\n若已有 LightMarkViewer 正在运行，请先关闭后重试。$\n$\n缓存目录：$5"
      Quit

    ReleaseLock:
      RMDir /r "$6"

  Run:
    SetOutPath "$TEMP"
    ${GetParameters} $R0
    ExecWait '"$5\${APP_EXE}" $R0' $0
    SetErrorLevel $0
SectionEnd

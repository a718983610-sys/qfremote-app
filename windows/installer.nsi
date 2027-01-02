; QFRemote v3.0.0 hand-built NSIS installer (payload = 7z archive, extracted with Nsis7z plugin,
; same mechanism electron-builder uses). Compiled on Linux with native makensis;
; S-017（第三份 P1-11）：全部构建输入走仓库内固定 staging（build/installer-work/，
; 由 windows/tools/build-installer.sh 复制插件／app.7z 到位），脚本不再依赖
; /dev/shm；版本由 BUILD_VERSION 注入统一（默认 3.0.0，与 package.json 一致），
; 输出统一到 dist/（OUT_DIR 可覆盖）。
; A1（2026-11-13，两段式内层）：本文件是内层 QFRSetupAdmin.exe（admin 级，
; 真正释放文件、装 LEA 服务）；外层见 installer-outer.nsi（user 级，只启动＋
; 报错，ExecShell runas 起本层）。本层不弹欢迎／目录／完成页（只留 INSTFILES
; 进度页），目录／语言／回执路径由外层经命令行参数交过来（/D=$INSTDIR
; 末位＋/QFRLANG=＋/QFRDONE="<唯一回执路径>"）；完成／失败时覆写回执
; 文件（ok／failed）供外层轮询。F-04（跨账号 UAC）：提权到另一管理员
; 账号时本层 HKCU／$TEMP 是管理员的，故参数优先，绝不先读管理员
; HKCU Software\QFRemote\Setup 或写管理员 $TEMP\QFRSetupAdmin.done；
; HKCU／固定回执路径仅作无参数时（直接双击本层、旧外层）的兼容回退。
; 首装服务安装：SEC_A1 调 QFRLEA.exe --install-service（C，见 lea_install.h），
; 不再走登录后 install-lea.ps1；PS1 只剩 -TasksOnly（USH 登录任务）。
Unicode true
SetCompress off
; S-017：staging 与输出目录、版本号均可由构建驱动 -D 注入；默认值即仓库内约定。
!ifndef STAGING_DIR
!define STAGING_DIR "build/installer-work"
!endif
!ifndef OUT_DIR
!define OUT_DIR "dist"
!endif
!ifndef BUILD_VERSION
!define BUILD_VERSION "3.0.0"
!endif
!addplugindir "${STAGING_DIR}/plugins"
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "StrFunc.nsh"
!include "WordFunc.nsh"
${Using:StrFunc} StrLoc
${Using:StrFunc} StrStr
${Using:StrFunc} UnStrStr ; S-019：卸载段用 UnStrStr 判 sc query 输出
${Using:StrFunc} StrRep

Name "QFRemote"
OutFile "${OUT_DIR}/QFRSetupAdmin.exe"
Icon "icon.ico"
InstallDir "$LOCALAPPDATA\Programs\QFRemote"
InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "InstallLocation"
RequestExecutionLevel admin
VIProductVersion "${BUILD_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "QFRemote"
VIAddVersionKey /LANG=2052 "FileDescription" "QFRemote 远程控制（控制端）"
VIAddVersionKey /LANG=2052 "FileVersion" "${BUILD_VERSION}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${BUILD_VERSION}"
VIAddVersionKey /LANG=1033 "ProductName" "QFRemote"
VIAddVersionKey /LANG=1033 "FileDescription" "QFRemote Remote Control (controller)"
VIAddVersionKey /LANG=1033 "FileVersion" "${BUILD_VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${BUILD_VERSION}"

; A1 内层：只留 INSTFILES 进度页（欢迎／目录／完成页由外层提供；
; 直接双击本层也能装，用默认目录＋默认语言）。
!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_ABORTWARNING
; 黑白灰去蓝：页面底/字/安装进度条不用 NSIS 默认蓝色高亮。
!define MUI_BGCOLOR "FFFFFF"
!define MUI_TEXTCOLOR "111111"
!define MUI_INSTFILESPAGE_COLORS "111111 FFFFFF"
!define MUI_INSTFILESPAGE_PROGRESSBAR "smooth"
; Gate6 实图修复：页眉黑白灰位图（原 NSIS 默认深蓝，违反黑白灰无蓝定版）。
!define MUI_WELCOMEFINISHPAGE_BITMAP "installer-welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "installer-welcome.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "installer-header.bmp"
!define MUI_HEADERIMAGE_UNBITMAP "installer-header.bmp"
!define MUI_CUSTOMFUNCTION_ABORT QFRUserAbort
!insertmacro MUI_PAGE_INSTFILES
!define MUI_UNCONFIRMPAGE_TEXT_TOP "卸载将彻底清除本机上的 QFRemote，包括登录信息、设置、服务、全部数据与残留文件。同时注销本设备在服务端的登记与绑定（付费密钥不受影响）。$\r$\nUninstalling will completely remove QFRemote from this computer, including login info, settings, services, all data and leftover files. This also deregisters this device on the server (paid keys are not affected)."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

; A1 内层状态（$R0–$R8 只在函数内临时用；跨段状态用 Var）。
Var A1OldLeaVersion
; 故障原状态回滚（第二门补缺）：安装前整目录+注册表+快捷方式快照，
; 任一阶段失败恢复到安装前原状态（不是卸载重装）；成功提交后才清快照。
; 快照在 $INSTDIR 同级（同卷，Rename 恢复）：<INSTDIR>.qfr-rollback（旧目录副本）
; 与 <INSTDIR>.qfr-rollback-meta（注册表导出/快捷方式副本/事务状态）。
Var QFRHadPrior
Var QFRSnapshotReady
Var QFRRollbackDone
Var QFRCommitted
Var QFRRollbackOk
Var QFRBackupDir
Var QFRMetaDir
Var QFRSvcWasRunning
Var QFRFailMsg
Var A1ClearFailed
Var A1DoneFile
Var QFRUserDesktop
Var QFRUserPrograms
Var QFRUserTemp

LangString WELCOME_TITLE ${LANG_SIMPCHINESE} "欢迎安装 QFRemote"
LangString WELCOME_TEXT ${LANG_SIMPCHINESE} "欢迎安装QFRemote。此版本尚未接入账号与设备服务，安装后不会显示你的设备。$\r$\n$\r$\n点击「下一步」继续安装。安装完成后，桌面会出现 QFRemote 图标，双击即可打开。"
LangString WELCOME_TITLE ${LANG_ENGLISH} "Welcome to QFRemote Setup"
LangString WELCOME_TEXT ${LANG_ENGLISH} "QFRemote is the desktop controller for the QFRemote service.$\r$\n$\r$\nClick Next to install. A QFRemote shortcut will be placed on your desktop."

Function .onInit
  ; 2.4.0 组装门实证修复：静默安装（/S，软件内更新路径）不走 GUI 初始化，
  ; $PLUGINSDIR 不会被 MUI 建出，File /oname=$PLUGINSDIR\app.7z 将塌陷到
  ; $INSTDIR 且 Nsis7z 对不存在路径静默不解压（装完零载荷、错误标志不置位）。
  ; 显式 InitPluginsDir 后静默与交互两路均已实测解压落地（Wine 复刻 A/B 对照）。
  InitPluginsDir
  ; F-04：先解析外层透传参数（GetParameters／GetOptions，FileFunc.nsh）。
  ${GetParameters} $R9
  ; 回执路径：/QFRDONE="<外层用户 $TEMP 下的唯一回执文件>" 优先；
  ; 无此参数（直接双击本层、旧外层）才回退本账号 $TEMP 固定路径。
  ClearErrors
  ${GetOptions} $R9 "/QFRDONE=" $A1DoneFile
  IfErrors 0 +2
    StrCpy $A1DoneFile "$TEMP\QFRSetupAdmin.done"
  StrCmp $A1DoneFile "" 0 +2
    StrCpy $A1DoneFile "$TEMP\QFRSetupAdmin.done"
  ; 安装目录：带 /D= 时 NSIS 已在 .onInit 前把 $INSTDIR 置为外层选定
  ; 目录（覆盖 InstallDir 与 InstallDirRegKey），此处绝不覆写——跨账号
  ; 时 HKCU 是管理员的，读它会装错账号目录。仅无 /D= 时走旧回退：
  ; HKCU Software\QFRemote\Setup 的 InstallDir（同账号旧外层），
  ; 再无则默认目录（直接双击本层）。
  ${StrStr} $R8 $R9 " /D="
  StrCmp $R8 "" 0 instDirDone
  StrCpy $R7 $R9 3
  StrCmp $R7 "/D=" instDirDone
  ClearErrors
  ReadRegStr $INSTDIR HKCU "Software\QFRemote\Setup" "InstallDir"
  IfErrors 0 +2
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\QFRemote"
instDirDone:
  ; 语言：/QFRLANG= 优先，无参数才回退 HKCU Setup 的 Lang（同上理由）。
  ClearErrors
  ${GetOptions} $R9 "/QFRLANG=" $R0
  IfErrors 0 langApply
  ClearErrors
  ReadRegStr $R0 HKCU "Software\QFRemote\Setup" "Lang"
langApply:
  StrCmp $R0 "1033" 0 +2
    StrCpy $LANGUAGE ${LANG_ENGLISH}
  StrCmp $R0 "2052" 0 +2
    StrCpy $LANGUAGE ${LANG_SIMPCHINESE}
  ; D1: outer user shell folders (cross-account UAC)
  ; 先解析再回填缺省值：GetOptions 在参数缺失时会把结果置空。
  ClearErrors
  ${GetOptions} $R9 "/QFRDESKTOP=" $QFRUserDesktop
  StrCmp $QFRUserDesktop "" 0 +2
    StrCpy $QFRUserDesktop $DESKTOP
  ClearErrors
  ${GetOptions} $R9 "/QFRPROGRAMS=" $QFRUserPrograms
  StrCmp $QFRUserPrograms "" 0 +2
    StrCpy $QFRUserPrograms $SMPROGRAMS
  ClearErrors
  ${GetOptions} $R9 "/QFRTEMP=" $QFRUserTemp
  StrCmp $QFRUserTemp "" 0 +2
    StrCpy $QFRUserTemp $TEMP
  ; D7 downgrade guard
  ClearErrors
  ReadRegStr $R0 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "DisplayVersion"
  IfErrors downgradeDone
  StrCmp $R0 "" downgradeDone
  ${VersionCompare} $R0 "${BUILD_VERSION}" $R1
  IntCmp $R1 1 0 downgradeDone downgradeDone
  ; 在 .onInit 里 Abort 会直接退出，不能等 .onInstFailed 补回执。
  MessageBox MB_ICONSTOP|MB_OK "已安装更新版本 $R0，不能降级安装 ${BUILD_VERSION}。" /SD IDOK
  Call QFRWriteFailedOutcome
  Abort
downgradeDone:
FunctionEnd

; A1：写 PendingRepair（HKLM\SOFTWARE\QFR\LEA\installState），供登录时
; main.js 健康检查识别；同时写完成标记文件供外层轮询。
Function A1WritePendingRepair
  WriteRegStr HKLM "SOFTWARE\QFR\LEA" "installState" "PendingRepair"
FunctionEnd
Function A1WriteDoneFile
  ; $R0 = ok／failed。写 .onInit 定下的回执路径（外层透传的唯一文件，
  ; 在外层用户 $TEMP 下；无参数时为本账号 $TEMP 固定路径兼容回退）。
  ; FileOpen "w" 覆写外层的空占位文件。
  StrCmp $A1DoneFile "" 0 +2
    StrCpy $A1DoneFile "$TEMP\QFRSetupAdmin.done"
  ClearErrors
  FileOpen $R1 "$A1DoneFile" w
  IfErrors 0 doneFileWrite
  Sleep 500
  ClearErrors
  FileOpen $R1 "$A1DoneFile" w
  IfErrors doneFileEnd
doneFileWrite:
  FileWrite $R1 "$R0"
  FileClose $R1
doneFileEnd:
FunctionEnd

; 内层只写结果。静默更新重开应用及完成页勾选均归原用户外层。
; S-019（2026-11-15）：machine-readable 安装报告 $TEMP\qf-install-report.json
; （双 manifest 之主程序半的报告面；LEA 半由 install-lea.ps1 写
; %ProgramData%\QFR\LEA\install-report.json）。
; $R0 = ok / failed（调用方先置好；A1WriteDoneFile 也读 $R0，不冲突）。
; 时间取 GetTime（FileFunc.nsh 已 include）当前本地时间，零补齐。
Function QFRWriteInstallReport
  ${GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
  ; $0=日 $1=月 $2=年 $3=星期 $4=时 $5=分 $6=秒
  ClearErrors
  FileOpen $R1 "$QFRUserTemp\qf-install-report.json" w
  IfErrors qfrReportEnd
  FileWrite $R1 '{"schema_version":1,"component":"main","status":"$R0","version":"${BUILD_VERSION}","installer":"QFRSetupAdmin","at":"$2-$1-$0 $4:$5:$6"}'
  FileClose $R1
qfrReportEnd:
FunctionEnd

Function .onInstSuccess
  ; 与失败路径一致，先尝试写本次报告，再发完成标记。
  StrCpy $R0 "ok"
  Call QFRWriteInstallReport
  Call A1WriteDoneFile
FunctionEnd

; 初始化拒绝、用户取消与安装失败都要覆盖上一次报告，再通知外层。
; 报告仍为 best-effort；即使写报告失败，也尝试完成唯一回执。
Function QFRWriteFailedOutcome
  StrCpy $R0 "failed"
  Call QFRWriteInstallReport
  Call A1WriteDoneFile
FunctionEnd
Function QFRUserAbort
  ; 用户取消且快照已就绪、未提交：先恢复原状态再写失败回执。
  Call QFRRollbackIfNeeded
  Call QFRWriteFailedOutcome
FunctionEnd
Function .onInstFailed
  ; Abort 路径已在 QFRFailWithRollback 内恢复（QFRRollbackDone 防重复）；
  ; 未走该路径的失败（如 File 失败）在此兜底恢复。
  Call QFRRollbackIfNeeded
  Call QFRWriteFailedOutcome
FunctionEnd

Function QFRInitRollbackPaths
  StrCpy $QFRBackupDir "$INSTDIR.qfr-rollback"
  StrCpy $QFRMetaDir "$INSTDIR.qfr-rollback-meta"
FunctionEnd

; 注册表快照/恢复：4 键（HKLM/HKCU 卸载键、HKLM SOFTWARE\QFR\LEA、
; HKCU Software\QFRemote\Setup）。导出文件不存在 = 原状态无此键，
; 恢复时删键即恢复"不存在"。reg.exe export/import（Wine 实测可用）。
Function QFRSnapshotRegistry
  nsExec::ExecToStack 'reg.exe export "HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "$QFRMetaDir\reg-hklm-uninstall.reg" /y'
  Pop $R0
  Pop $R1
  nsExec::ExecToStack 'reg.exe export "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "$QFRMetaDir\reg-hkcu-uninstall.reg" /y'
  Pop $R0
  Pop $R1
  nsExec::ExecToStack 'reg.exe export "HKLM\SOFTWARE\QFR\LEA" "$QFRMetaDir\reg-hklm-lea.reg" /y'
  Pop $R0
  Pop $R1
  nsExec::ExecToStack 'reg.exe export "HKCU\Software\QFRemote\Setup" "$QFRMetaDir\reg-hkcu-setup.reg" /y'
  Pop $R0
  Pop $R1
FunctionEnd

Function QFRRestoreRegistry
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote"
  DeleteRegKey HKLM "SOFTWARE\QFR\LEA"
  DeleteRegKey HKCU "Software\QFRemote\Setup"
  IfFileExists "$QFRMetaDir\reg-hklm-uninstall.reg" 0 +3
    nsExec::ExecToStack 'reg.exe import "$QFRMetaDir\reg-hklm-uninstall.reg"'
    Pop $R0
    Pop $R1
  IfFileExists "$QFRMetaDir\reg-hkcu-uninstall.reg" 0 +3
    nsExec::ExecToStack 'reg.exe import "$QFRMetaDir\reg-hkcu-uninstall.reg"'
    Pop $R0
    Pop $R1
  IfFileExists "$QFRMetaDir\reg-hklm-lea.reg" 0 +3
    nsExec::ExecToStack 'reg.exe import "$QFRMetaDir\reg-hklm-lea.reg"'
    Pop $R0
    Pop $R1
  IfFileExists "$QFRMetaDir\reg-hkcu-setup.reg" 0 +3
    nsExec::ExecToStack 'reg.exe import "$QFRMetaDir\reg-hkcu-setup.reg"'
    Pop $R0
    Pop $R1
FunctionEnd

Function QFRSnapshotShortcuts
  IfFileExists "$QFRUserDesktop\QFRemote.lnk" 0 +2
    CopyFiles /SILENT "$QFRUserDesktop\QFRemote.lnk" "$QFRMetaDir\lnk-desktop.lnk"
  IfFileExists "$QFRUserPrograms\QFRemote\QFRemote.lnk" 0 +2
    CopyFiles /SILENT "$QFRUserPrograms\QFRemote\QFRemote.lnk" "$QFRMetaDir\lnk-programs.lnk"
  IfFileExists "$QFRUserPrograms\QFRemote\卸载 QFRemote.lnk" 0 +2
    CopyFiles /SILENT "$QFRUserPrograms\QFRemote\卸载 QFRemote.lnk" "$QFRMetaDir\lnk-uninstall.lnk"
FunctionEnd

Function QFRRestoreShortcuts
  Delete "$QFRUserDesktop\QFRemote.lnk"
  IfFileExists "$QFRMetaDir\lnk-desktop.lnk" 0 +2
    CopyFiles /SILENT "$QFRMetaDir\lnk-desktop.lnk" "$QFRUserDesktop\QFRemote.lnk"
  Delete "$QFRUserPrograms\QFRemote\QFRemote.lnk"
  Delete "$QFRUserPrograms\QFRemote\卸载 QFRemote.lnk"
  IfFileExists "$QFRMetaDir\lnk-programs.lnk" 0 qfrLnkProgDone
    CreateDirectory "$QFRUserPrograms\QFRemote"
    CopyFiles /SILENT "$QFRMetaDir\lnk-programs.lnk" "$QFRUserPrograms\QFRemote\QFRemote.lnk"
qfrLnkProgDone:
  IfFileExists "$QFRMetaDir\lnk-uninstall.lnk" 0 qfrLnkUninstDone
    CreateDirectory "$QFRUserPrograms\QFRemote"
    CopyFiles /SILENT "$QFRMetaDir\lnk-uninstall.lnk" "$QFRUserPrograms\QFRemote\卸载 QFRemote.lnk"
qfrLnkUninstDone:
  ; 原状态无程序组目录时删空目录（非空则 RMDir 自动失败保留）。
  RMDir "$QFRUserPrograms\QFRemote"
FunctionEnd

; 安装前快照（停旧服务/进程之后、删任何旧文件之前调用）。
; 失败即 Abort 且旧版未动（快照是只读拷贝 + 注册表导出）。
Function QFRTakeSnapshot
  Call QFRInitRollbackPaths
  StrCpy $QFRSnapshotReady "0"
  StrCpy $QFRRollbackDone "0"
  StrCpy $QFRCommitted "0"
  StrCpy $QFRHadPrior "0"
  IfFileExists "$INSTDIR\QFRemote.exe" qfrSnapPrior
  IfFileExists "$INSTDIR\Uninstall QFRemote.exe" qfrSnapPrior
  Goto qfrSnapMeta
qfrSnapPrior:
  StrCpy $QFRHadPrior "1"
qfrSnapMeta:
  RMDir /r "$QFRMetaDir"
  CreateDirectory "$QFRMetaDir"
  IfFileExists "$QFRMetaDir" qfrSnapMetaOk
  DetailPrint "回滚快照目录创建失败：$QFRMetaDir"
  Goto qfrSnapFail
qfrSnapMetaOk:
  Call QFRSnapshotRegistry
  Call QFRSnapshotShortcuts
  ; LEA --install-service --repair 会重写 LEA\version.json 的 installed_at；
  ; 单独快照，回滚修复后覆回，保证文件树与原状态逐件一致。
  IfFileExists "$INSTDIR\LEA\version.json" 0 +2
    CopyFiles /SILENT "$INSTDIR\LEA\version.json" "$QFRMetaDir\lea-version.json"
  StrCmp $QFRHadPrior "1" 0 qfrSnapState
  DetailPrint "正在备份当前版本（故障时自动恢复原状态）…"
  RMDir /r "$QFRBackupDir"
  CreateDirectory "$QFRBackupDir"
  nsExec::ExecToStack 'cmd /c xcopy "$INSTDIR" "$QFRBackupDir" /E /I /Y /Q /H /K'
  Pop $R0
  Pop $R1
  StrCmp $R0 "0" 0 qfrSnapFail
  IfFileExists "$QFRBackupDir\QFRemote.exe" qfrSnapState
  IfFileExists "$INSTDIR\QFRemote.exe" qfrSnapFail qfrSnapState
qfrSnapState:
  ; 事务状态最后写：state.txt 存在 = 事务未提交（断电/强杀后下次启动先恢复）。
  ClearErrors
  FileOpen $R0 "$QFRMetaDir\state.txt" w
  IfErrors qfrSnapFail
  FileWrite $R0 "hadPrior=$QFRHadPrior$\r$\nversion=$A1OldLeaVersion$\r$\n"
  FileClose $R0
  StrCpy $QFRSnapshotReady "1"
  DetailPrint "原状态快照完成（hadPrior=$QFRHadPrior）。"
  Return
qfrSnapFail:
  RMDir /r "$QFRBackupDir"
  RMDir /r "$QFRMetaDir"
  Call QFRRestartOldService
  Abort "原状态备份失败，安装已中止，未修改旧版文件。请确认磁盘空间充足后重试。"
FunctionEnd

; 恢复原状态核心。$QFRRollbackOk=1 恢复成功（并清快照）；
; =0 恢复未完全成功（保留快照供人工恢复，调用方写 PendingRepair）。
Function QFRRollbackCore
  StrCpy $QFRRollbackOk "0"
  DetailPrint "正在恢复安装前原状态…"
  ; 先停新版服务/进程，释放文件锁。
  nsExec::ExecToStack 'sc stop QFRLEA'
  Pop $R0
  Pop $R1
  nsExec::ExecToStack 'taskkill /F /IM QFRemote.exe'
  Pop $R0
  Pop $R1
  nsExec::ExecToStack 'taskkill /F /IM QFUserHelper.exe'
  Pop $R0
  Pop $R1
  nsExec::ExecToStack 'taskkill /F /IM QFRLEA.exe'
  Pop $R0
  Pop $R1
  Sleep 1000
  SetOutPath "$TEMP"
  RMDir /r "$INSTDIR"
  RMDir "$INSTDIR"
  IfFileExists "$INSTDIR\QFRemote.exe" qfrRbFail
  StrCmp $QFRHadPrior "1" 0 qfrRbReg
  IfFileExists "$QFRBackupDir\QFRemote.exe" 0 qfrRbCheckUninst
  Goto qfrRbRename
qfrRbCheckUninst:
  IfFileExists "$QFRBackupDir\Uninstall QFRemote.exe" qfrRbRename qfrRbFail
qfrRbRename:
  ; 同卷 Rename 恢复（快）；失败回落 xcopy。
  ClearErrors
  Rename "$QFRBackupDir" "$INSTDIR"
  IfErrors 0 qfrRbVerify
  CreateDirectory "$INSTDIR"
  nsExec::ExecToStack 'cmd /c xcopy "$QFRBackupDir" "$INSTDIR" /E /I /Y /Q /H /K'
  Pop $R0
  Pop $R1
  StrCmp $R0 "0" 0 qfrRbFail
qfrRbVerify:
  IfFileExists "$INSTDIR\QFRemote.exe" qfrRbReg
  IfFileExists "$INSTDIR\Uninstall QFRemote.exe" qfrRbReg qfrRbFail
qfrRbReg:
  Call QFRRestoreRegistry
  Call QFRRestoreShortcuts
  StrCmp $QFRHadPrior "1" 0 qfrRbClean
  IfFileExists "$INSTDIR\LEA\QFRLEA.exe" 0 qfrRbClean
  ; 旧 LEA 服务按原文件修复重起（服务配置归 LEA 自身）。
  nsExec::ExecToStack '"$INSTDIR\LEA\QFRLEA.exe" --install-service --repair'
  Pop $R0
  Pop $R1
  IfFileExists "$QFRMetaDir\lea-version.json" 0 qfrRbVerJsonAbsent
    CopyFiles /SILENT "$QFRMetaDir\lea-version.json" "$INSTDIR\LEA\version.json"
    Goto qfrRbVerJsonDone
qfrRbVerJsonAbsent:
  Delete "$INSTDIR\LEA\version.json"
qfrRbVerJsonDone:
  StrCmp $R0 "0" qfrRbClean
  DetailPrint "旧版服务修复重起失败（exit=$R0），文件与注册表已恢复。"
  Goto qfrRbFailKeep
qfrRbClean:
  RMDir /r "$QFRBackupDir"
  RMDir /r "$QFRMetaDir"
  StrCpy $QFRRollbackOk "1"
  DetailPrint "已恢复安装前原状态。"
  Return
qfrRbFail:
  DetailPrint "原状态恢复未完成，快照保留在 $QFRBackupDir 与 $QFRMetaDir。"
qfrRbFailKeep:
  StrCpy $QFRRollbackOk "0"
FunctionEnd

Function QFRRollbackIfNeeded
  StrCmp $QFRSnapshotReady "1" 0 qfrRbIfDone
  StrCmp $QFRCommitted "1" qfrRbIfDone
  StrCmp $QFRRollbackDone "1" qfrRbIfDone
  StrCpy $QFRRollbackDone "1"
  Call QFRRollbackCore
  StrCmp $QFRRollbackOk "1" qfrRbIfDone
  Call A1WritePendingRepair
qfrRbIfDone:
FunctionEnd

; 失败统一出口：先恢复原状态，再 Abort（消息如实区分恢复成功/未成功）。
; 调用方先 StrCpy $QFRFailMsg "<原因>"。
Function QFRFailWithRollback
  Call QFRRollbackIfNeeded
  StrCmp $QFRRollbackOk "1" 0 qfrFailNotRestored
  Abort "$QFRFailMsg 安装已中止，已自动恢复到安装前原状态。请重新运行安装包重试。"
qfrFailNotRestored:
  Abort "$QFRFailMsg 安装未完成，原状态恢复未完全成功（快照保留在 $QFRBackupDir），已标记待修复。请重新运行安装包或联系支持。"
FunctionEnd

; 上次事务未提交（断电/强杀/崩溃）时，本次安装前先恢复原状态。
Function QFRRecoverStaleTransaction
  Call QFRInitRollbackPaths
  IfFileExists "$QFRMetaDir\state.txt" 0 qfrStaleDone
  IfFileExists "$QFRMetaDir\committed.txt" qfrStaleCleanup
  ; 快照目录已不在但旧版 exe 还在 = 上次已恢复/已提交、只剩 meta 清理中断。
  IfFileExists "$QFRBackupDir\QFRemote.exe" qfrStaleRestore
  IfFileExists "$QFRBackupDir\Uninstall QFRemote.exe" qfrStaleRestore
  IfFileExists "$INSTDIR\QFRemote.exe" qfrStaleCleanup
  ; hadPrior=0 的新鲜安装中断：备份目录本就不存在，仍须清半装状态。
  ClearErrors
  FileOpen $R0 "$QFRMetaDir\state.txt" r
  IfErrors qfrStaleDone
  FileRead $R0 $R1
  FileClose $R0
  StrCpy $R2 $R1 10
  StrCmp $R2 "hadPrior=0" 0 qfrStaleDone
  IfFileExists "$INSTDIR\QFRemote.exe" qfrStaleRestore
  IfFileExists "$INSTDIR\file-manifest.txt" qfrStaleRestore qfrStaleCleanup
qfrStaleRestore:
  DetailPrint "检测到上次安装未完成，正在先恢复原状态…"
  StrCpy $QFRHadPrior "0"
  ClearErrors
  FileOpen $R0 "$QFRMetaDir\state.txt" r
  IfErrors qfrStaleHadDone
  FileRead $R0 $R1
  FileClose $R0
  StrCpy $R2 $R1 10
  StrCmp $R2 "hadPrior=1" 0 qfrStaleHadDone
  StrCpy $QFRHadPrior "1"
qfrStaleHadDone:
  StrCpy $QFRSnapshotReady "1"
  StrCpy $QFRRollbackDone "0"
  StrCpy $QFRCommitted "0"
  Call QFRRollbackIfNeeded
  StrCmp $QFRRollbackOk "1" qfrStaleDone
  Abort "上次安装中断且原状态恢复未完全成功（快照保留在 $QFRBackupDir），本次安装已中止。"
qfrStaleCleanup:
  RMDir /r "$QFRBackupDir"
  RMDir /r "$QFRMetaDir"
qfrStaleDone:
FunctionEnd

; 提交：全部校验与服务安装成功后才清快照；旧全机 LEA 残留也到此才删
; （此前删了故障时无法恢复，违反原状态回滚）。
Function QFRCommitInstall
  IfFileExists "$PROGRAMFILES\QFR\LEA\qf-lea-client.exe" 0 qfrCommitClean
  DetailPrint "正在清理旧版全机安装残留（$PROGRAMFILES\QFR\LEA）…"
  RMDir /r "$PROGRAMFILES\QFR\LEA"
  IfFileExists "$PROGRAMFILES\QFR\LEA\qf-lea-client.exe" 0 qfrCommitClean
  StrCpy $QFRFailMsg "旧版全机 LEA 目录无法删除（可能仍被占用）。"
  Call QFRFailWithRollback
qfrCommitClean:
  ; 先写 committed 标记再清快照：清理中断时下次启动只清残留、不误恢复旧版。
  ClearErrors
  FileOpen $R0 "$QFRMetaDir\committed.txt" w
  IfErrors +3
  FileWrite $R0 "committed"
  FileClose $R0
  StrCpy $QFRCommitted "1"
  RMDir /r "$QFRBackupDir"
  RMDir /r "$QFRMetaDir"
  RMDir /r "$TEMP\QFR-LEA-backup"
  DetailPrint "安装提交完成，原状态快照已清理。"
FunctionEnd

; 停服前记录旧服务是否在跑；快照前中止时把旧服务重起（原状态含服务运行）。
Function QFRNoteServiceState
  StrCpy $QFRSvcWasRunning "0"
  nsExec::ExecToStack 'sc query QFRLEA'
  Pop $R0
  Pop $R1
  StrCmp $R0 "0" 0 qfrSvcNoteDone
  ${StrStr} $R2 $R1 "RUNNING"
  StrCmp $R2 "" qfrSvcNoteDone
  StrCpy $QFRSvcWasRunning "1"
qfrSvcNoteDone:
FunctionEnd

Function QFRRestartOldService
  StrCmp $QFRSvcWasRunning "1" 0 qfrSvcRestartDone
  nsExec::ExecToStack 'sc start QFRLEA'
  Pop $R0
  Pop $R1
qfrSvcRestartDone:
FunctionEnd

Section "QFRemote" SEC_MAIN
  ; 上次事务未提交（断电/强杀）先恢复原状态，再走正常校验与安装。
  Call QFRRecoverStaleTransaction
  SetOutPath "$INSTDIR"
  ; P0（2026-12-13 真机线）：目录校验必须在停旧服务/杀旧进程之前。
  ; 全新安装目录（不存在或为空）放行；已有旧版 exe/卸载器放行（升级）；
  ; 非空且无旧版标记的外来目录中止——此时旧版进程与文件均未动。
  StrCmp $INSTDIR "" unDirBad
  StrCpy $R0 $INSTDIR 3
  StrCmp $INSTDIR $R0 unDirBad
  IfFileExists "$INSTDIR\QFRemote.exe" unDirOk
  IfFileExists "$INSTDIR\Uninstall QFRemote.exe" unDirOk
  FindFirst $R3 $R4 "$INSTDIR\*.*"
  StrCmp $R4 "" unDirFresh
unDirScan:
  StrCmp $R4 "." unDirNext
  StrCmp $R4 ".." unDirNext
  FindClose $R3
  Goto unDirBad
unDirNext:
  FindNext $R3 $R4
  StrCmp $R4 "" unDirFreshClose
  Goto unDirScan
unDirFreshClose:
  FindClose $R3
unDirFresh:
  DetailPrint "全新安装目录，继续安装。"
  Goto unDirOk
unDirBad:
  Abort "安装目录校验失败：所选目录非空且不是 QFRemote 旧版目录，已中止，未修改任何文件。"
unDirOk:
  ; D2 相 C 修复 D3（2026-11-15，大肥鱼 Q-A 共决：a 为主＋b 有界兜底）：
  ; 解压前先停旧 QFRLEA 服务、等旧进程退出；超时 Abort，不许带锁继续。
  ; 顺序：① sc stop QFRLEA，等 STOPPED 最多 15 秒（服务不存在即已停）；
  ; ② 等 QFRemote.exe 优雅退出最多 15 秒；③ 超时后仅对白名单目标
  ; taskkill /F（QFRemote.exe、QFUserHelper.exe），再等 10 秒复核；
  ; 复核仍有进程或服务非 STOPPED 即 Abort。硬上限约 40 秒。
  ; （取代 W-27“等 10 秒、等不到也继续”；停服只在卸载段是 D3 缺陷本身。）
  ; （2026-11-15 协调人裁决：本块移到 LEA 备份之前执行，使备份拷到静止文件，
  ; 避免备份撕裂；停服失败 Abort 时旧版未动，备份尚未开始。）
  DetailPrint "正在停止旧版本服务与进程…"
  Call QFRNoteServiceState
  nsExec::ExecToStack 'sc stop QFRLEA'
  Pop $R0
  Pop $R1
  StrCpy $R8 15
waitSvcStopped:
  nsExec::ExecToStack 'sc query QFRLEA'
  Pop $R0
  Pop $R1
  StrCmp $R0 "0" +2
    Goto svcStopped
  ${StrStr} $R2 $R1 "STOPPED"
  StrCmp $R2 "" 0 svcStopped
  IntOp $R8 $R8 - 1
  IntCmp $R8 0 waitSvcTimeout waitSvcSleep waitSvcSleep
waitSvcSleep:
  Sleep 1000
  Goto waitSvcStopped
waitSvcTimeout:
  Call QFRRestartOldService
  Abort "旧服务停止超时，安装已中止，未修改任何文件。请重启后重试。"

svcStopped:
  StrCpy $R8 15
waitOldProc:
  nsExec::ExecToStack 'tasklist /FI "IMAGENAME eq QFRemote.exe" /NH'
  Pop $R0
  Pop $R1
  ${StrStr} $R2 $R1 "QFRemote.exe"
  StrCmp $R2 "" waitOldProcDone
  IntOp $R8 $R8 - 1
  IntCmp $R8 0 waitOldProcTimeout waitOldProcSleep waitOldProcSleep
waitOldProcSleep:
  Sleep 1000
  Goto waitOldProc
waitOldProcTimeout:
  ; 有界兜底：仅白名单强杀，再等 10 秒复核；复核不过即 Abort。
  DetailPrint "旧版本仍在运行，正在强制结束旧进程…"
  nsExec::ExecToStack 'taskkill /F /IM QFRemote.exe'
  Pop $R0
  Pop $R1
  nsExec::ExecToStack 'taskkill /F /IM QFUserHelper.exe'
  Pop $R0
  Pop $R1
  nsExec::ExecToStack 'taskkill /F /IM QFRLEA.exe'
  Pop $R0
  Pop $R1
  StrCpy $R8 10
waitKillVerify:
  nsExec::ExecToStack 'tasklist /FI "IMAGENAME eq QFRemote.exe" /NH'
  Pop $R0
  Pop $R1
  ${StrStr} $R2 $R1 "QFRemote.exe"
  StrCmp $R2 "" killVerifySvc
  IntOp $R8 $R8 - 1
  IntCmp $R8 0 killVerifyFail waitKillSleep waitKillSleep
waitKillSleep:
  Sleep 1000
  Goto waitKillVerify
killVerifySvc:
  nsExec::ExecToStack 'sc query QFRLEA'
  Pop $R0
  Pop $R1
  StrCmp $R0 "0" +2
    Goto waitOldProcDone
  ${StrStr} $R2 $R1 "STOPPED"
  StrCmp $R2 "" 0 waitOldProcDone
  Goto killVerifyFail
killVerifyFail:
  Call QFRRestartOldService
  Abort "旧版本服务或进程未能停止，安装已中止，未修改任何文件。请先退出旧版 QFRemote 后重新运行安装包。"
waitOldProcDone:
  ; 故障原状态回滚：删任何旧文件之前整状态快照（整个 $INSTDIR +
  ; 注册表 4 键 + 快捷方式）。此后任一阶段失败恢复到此刻原状态；
  ; 全部成功提交后才清快照。快照失败即中止、旧版未动。
  StrCpy $A1OldLeaVersion ""
  ClearErrors
  ReadRegStr $A1OldLeaVersion HKLM "SOFTWARE\QFR\LEA" "version"
  IfErrors 0 +2
    StrCpy $A1OldLeaVersion ""
  Call QFRTakeSnapshot
  ; D-01（2026-11-15，全进 3.0，安装器升级铁律第四条，照抄 OBS
  ; CPACK_NSIS_ENABLE_UNINSTALL_BEFORE_INSTALL）：解压前先跑旧版卸载段——
  ; 停服务／等进程退出（上文 D3 块）→ 按旧 file-manifest.txt 逐件删旧文件
  ; （复用 A1ClearVerifyResidue，只删清单内文件，绝不整目录删），再解压。
  ; 不要在带锁／带旧文件的目录上反复解压重试。
  ; 注意：这里跑的是“卸载段”（停服＋清旧文件），不是整段卸载器——
  ; Section "Uninstall"
  ; 目录校验已前置到 SEC_MAIN 起始（停服/杀进程之前），此处不再重复。
  ; Section "Uninstall" 绝不在此跑：它会注销服务端设备登记、清全部数据
  ; 与注册表，升级时跑它等于把用户数据全删了。
  ; 全新安装时无旧清单，函数静默跳过；旧文件删不掉（可能已删一部分）
  ; 即走原状态回滚，不留撕裂的旧版。
  Call A1ClearVerifyResidue
  StrCmp $A1ClearFailed "1" 0 a1ClearOk
    StrCpy $QFRFailMsg "旧版文件无法删除（可能仍被占用）。"
    Call QFRFailWithRollback
a1ClearOk:
  ; H1 旧全机 LEA 残留（%ProgramFiles%\QFR\LEA）删除推迟到提交时
  ; （QFRCommitInstall）：此处删了、后面故障就无法恢复原状态。
  DetailPrint "正在解压程序文件，请稍候…"
  File "/oname=$PLUGINSDIR\app.7z" "${STAGING_DIR}/app.7z"
  Nsis7z::Extract "$PLUGINSDIR\app.7z"
  IfErrors 0 qfrExtractOk
    StrCpy $QFRFailMsg "程序文件解压失败。"
    Call QFRFailWithRollback
qfrExtractOk:
!ifdef QFR_FAULT_INJECT_EXTRACT
  ; 仅 CI 故障见证包（编译期开关，正式包无此代码）：解压后删主程序
  ; 并毁掉重放源 app.7z，模拟解压不完整且无法重放，校验应失败并回滚。
  ; （只删主程序会被校验重试重放自愈，本地实测不构成故障。）
  Delete "$INSTDIR\QFRemote.exe"
  Delete "$PLUGINSDIR\app.7z"
!endif
  ; D-04/D-05：写安装方式标记 install-mode.txt=installed，供更新逻辑
  ; （update.js detectInstallMode）按安装方式分流更新策略。便携 ZIP 里
  ; 同名文件为 portable；老版本无此文件时更新逻辑默认按安装版处理。
  ClearErrors
  FileOpen $R0 "$INSTDIR\install-mode.txt" w
  IfErrors +3
  FileWrite $R0 "installed"
  FileClose $R0
  ; A1：app.7z 暂不删——SEC_A1 清单校验失败时要从它重放（最多 3 次），
  ; 校验通过后由 SEC_A1 删除。
  ; S-019（2026-11-15）：主程序 manifest（双 manifest 之主程序半）。
  ; 含版本号与构建时间戳；LEA 半由 install-lea.ps1 写 lea-manifest.json。
  ; 单引号字符串内双引号原样输出（NSIS 规则），无需转义。
  ClearErrors
  FileOpen $R0 "$INSTDIR\app-manifest.json" w
  IfErrors appManifestEnd
  FileWrite $R0 '{"schema_version":1,"app":"QFRemote","version":"${BUILD_VERSION}","installer":"QFRSetupAdmin","build_date":"${__DATE__} ${__TIME__}"}'
  FileClose $R0
appManifestEnd:

  CreateShortcut "$QFRUserDesktop\QFRemote.lnk" "$INSTDIR\QFRemote.exe" "" "$INSTDIR\QFRemote.exe" 0
  CreateDirectory "$QFRUserPrograms\QFRemote"
  CreateShortcut "$QFRUserPrograms\QFRemote\QFRemote.lnk" "$INSTDIR\QFRemote.exe" "" "$INSTDIR\QFRemote.exe" 0
  CreateShortcut "$QFRUserPrograms\QFRemote\卸载 QFRemote.lnk" "$INSTDIR\Uninstall QFRemote.exe"

  WriteUninstaller "$INSTDIR\Uninstall QFRemote.exe"

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "EstimatedSize" "$0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "DisplayName" "QFRemote ${BUILD_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "DisplayVersion" "${BUILD_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "DisplayIcon" "$INSTDIR\QFRemote.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "UninstallString" "$INSTDIR\Uninstall QFRemote.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "Publisher" "QFRemote"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "DisplayName" "QFRemote ${BUILD_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "DisplayVersion" "${BUILD_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "DisplayIcon" "$INSTDIR\QFRemote.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "UninstallString" "$INSTDIR\Uninstall QFRemote.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "Publisher" "QFRemote"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "InstallLocation" "$INSTDIR"

  ; QFCore installer does not change the older Mesh agent or its configuration.
SectionEnd

Section "隐私锁组件" SEC_LOCK
  SectionIn RO
  SetOutPath "$INSTDIR\Lock"
  File "privacy-lock\install.ps1"
  File "privacy-lock\uninstall.ps1"
  File "privacy-lock\install-upgrade.ps1"
  File "privacy-lock\install-manifest.template.json"
  File "privacy-lock\README.md"
  SetOutPath "$INSTDIR\Lock\app"
  File "privacy-lock\app\QFLockService.exe"
  File "privacy-lock\app\QFLockUI.exe"
  File "privacy-lock\app\qf-lockctl.exe"
  File "privacy-lock\app\qf-lockupdater.exe"
  IfErrors 0 qfrLockOk
    StrCpy $QFRFailMsg "隐私锁组件文件释放失败。"
    Call QFRFailWithRollback
qfrLockOk:
  DetailPrint "隐私锁组件 v2.0.3 已安装（$INSTDIR\Lock）"
SectionEnd

Section "LEA 本地代理" SEC_LEA
  SectionIn RO
  ; LEA 服务端/安装器线（Stage 1 MVP，DESIGN.md §10.1）：lea/ 与 ush/
  ; 产物由另一线交付；关键产物一律 fatal（H19：缺失即出包错，绝不出残包；
  ; 与 SEC_LOCK 一致）。显式逐文件列出（不打包源码）：
  ; 服务本体 QFRLEA.exe、客户端 qf-lea-client.exe（lea 线）、
  ; USH QFUserHelper.exe（ush 线 build.sh 产物）；对方新增产物须在此加一行。
  ; A1（2026-11-13）：本层即 admin 层，服务安装不在登录后做——
  ; SEC_A1 在本段后直接调 QFRLEA.exe --install-service 装服务；
  ; install-lea.ps1 只剩 -TasksOnly（USH 登录任务），不再是首装主路径。
  SetOutPath "$INSTDIR\LEA"
  File "install-lea.ps1"
  File "lea\QFRLEA.exe"
  File "lea\qf-lea-client.exe"
  File "lea\version.txt"
  File "ush\QFUserHelper.exe"
  IfErrors 0 qfrLeaOk
    StrCpy $QFRFailMsg "LEA 组件文件释放失败。"
    Call QFRFailWithRollback
qfrLeaOk:
  DetailPrint "LEA 本地代理组件已安装（$INSTDIR\LEA）"
SectionEnd

; D2 相 C 修复 D1（2026-11-15，大肥鱼 Q-C 共决：选 A＋按清单清残留）：
; 重试前按 file-manifest.txt 逐件删 $INSTDIR 下的旧文件／半成品
; （只删清单内文件，绝不整目录删）；再由调用方显式 SetOutPath
; "$INSTDIR" 后重解。任一清单文件在但删不掉即 $A1ClearFailed="1"，
; 调用方本次重试记失败、不继续解压。
; D-01（2026-11-15，全进 3.0）：SEC_MAIN 解压前的旧版卸载段复用本函数
; （同一份清单、同一删除语义）；调用方删不掉时 Abort、不解压。
; 行格式 "<64 位 sha256>  <相对路径>"（两空格、'/' 分隔），相对路径
; 自偏移 66 起；$R8（重试计数）不在此函数内动，用栈保存调用方寄存器。
Function A1ClearVerifyResidue
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  StrCpy $A1ClearFailed "0"
  ClearErrors
  FileOpen $R0 "$INSTDIR\file-manifest.txt" r
  IfErrors clearResidueDone
clearResidueLoop:
  ClearErrors
  FileRead $R0 $R1
  IfErrors clearResidueClose
  StrLen $R2 $R1
  IntCmp $R2 67 clearResidueParse clearResidueNext clearResidueParse
clearResidueParse:
  StrCpy $R3 $R1 "" 66
  ; 去行尾换行（D-01 Wine 实证 2026-11-15）：NSIS FileRead 会保留行尾
  ; 换行（\n 文件留 \n，\r\n 文件留 \r\n）；旧代码只去末尾 \r，末尾
  ; 是 \n 时不触发，路径带换行导致 IfFileExists 恒为假、什么都删不掉
  ; （D2 重试清残留与 D-01 卸载段同病）。\r 与 \n 都循环去掉。
stripTrailLoop:
  StrLen $R2 $R3
  IntCmp $R2 0 stripTrailDone stripTrailCheck stripTrailCheck
stripTrailCheck:
  IntOp $R2 $R2 - 1
  StrCpy $R4 $R3 1 $R2
  StrCmp $R4 "$\n" 0 stripTrailCr
  StrCpy $R3 $R3 $R2
  Goto stripTrailLoop
stripTrailCr:
  StrCmp $R4 "$\r" 0 stripTrailDone
  StrCpy $R3 $R3 $R2
  Goto stripTrailLoop
stripTrailDone:
  ${StrRep} $R4 $R3 "/" "\"
  IfFileExists "$INSTDIR\$R4" 0 clearResidueNext
  ClearErrors
  Delete "$INSTDIR\$R4"
  IfErrors 0 clearResidueNext
  StrCpy $A1ClearFailed "1"
clearResidueNext:
  Goto clearResidueLoop
clearResidueClose:
  FileClose $R0
clearResidueDone:
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; D2 相 C 修复 D2（2026-11-15）：失败时把 %TEMP%\qfr-verify.log 里的
; 坏文件名逐行打到安装详情（最多 10 行），让安装器／执行人不用另找
; 日志就能定位坏文件；日志缺失即跳过（best-effort，不影响失败流程）。
Function A1PrintVerifyBadFiles
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $R3 0
  ClearErrors
  FileOpen $R0 "$TEMP\qfr-verify.log" r
  IfErrors badFilesDone
badFilesLoop:
  ClearErrors
  FileRead $R0 $R1
  IfErrors badFilesClose
  ${StrStr} $R2 $R1 "HASH-MISMATCH"
  StrCmp $R2 "" 0 badFilesPrint
  ${StrStr} $R2 $R1 "MISSING/UNREADABLE"
  StrCmp $R2 "" 0 badFilesPrint
  Goto badFilesLoop
badFilesPrint:
  DetailPrint "校验失败：$R1"
  IntOp $R3 $R3 + 1
  IntCmp $R3 10 badFilesClose badFilesLoop badFilesLoop
badFilesClose:
  FileClose $R0
badFilesDone:
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

Section "A1 首装：文件校验与 LEA 服务安装" SEC_A1
  SectionIn RO
  ; ① 内置清单逐文件 SHA-256 校验（file-manifest.txt 随 app.7z 进包，
  ;    见 windows/tools/gen_file_manifest.py）；失败从安装包重放并重试，
  ;    3 次仍失败进错误页（Abort）＋PendingRepair。
  ; ② QFRLEA.exe --install-service 装服务（C，服务名／binPath／依赖／
  ;    恢复策略／ACL／版本记录全在 C 里）；升级失败自动恢复旧 LEA 文件
  ;    并 --repair 重起旧服务，仍失败进错误页＋PendingRepair。
  ; ③ install-lea.ps1 -TasksOnly 注册 USH 登录任务（best-effort，
  ;    失败只记 ushTasksState=failed，不阻塞安装；修复时补注册）。
  DetailPrint "正在校验程序文件完整性…"
  StrCpy $R8 0
a1VerifyLoop:
  IntOp $R8 $R8 + 1
!ifdef QFR_FAULT_INJECT_VERIFY
  ; 仅 CI 故障见证包：每轮校验前损坏主程序，模拟校验恒失败。
  ClearErrors
  FileOpen $R0 "$INSTDIR\QFRemote.exe" a
  IfErrors +3
  FileWrite $R0 "QFR-FAULT-INJECT"
  FileClose $R0
!endif
  IfFileExists "$INSTDIR\file-manifest.txt" 0 a1VerifyNoManifest
  ; D2（2026-11-15，大肥鱼 Q-B 共决）：本机 makensis 3.09 插件集无
  ; ExecDos（①不可用），③改 C 代价大未选；用 ②：nsExec 调 cmd /c，
  ; 把 stdout＋stderr 合并重定向落盘 %TEMP%\qfr-verify.log。
  ; 引号构造：cmd /c ""exe" 参数 > "日志" 2>&1"（外层双引号对，
  ; 内层路径加引号）；退出码由 cmd 透传校验程序的退出码。
  ; 先删旧日志，避免把上一次的输出误当本次的；失败时日志保留。
  Delete "$TEMP\qfr-verify.log"
  ClearErrors
  nsExec::ExecToStack 'cmd /c ""$INSTDIR\LEA\QFRLEA.exe" --verify-manifest "$INSTDIR" "$INSTDIR\file-manifest.txt" > "$TEMP\qfr-verify.log" 2>&1"'
  Pop $R0
  Pop $R1
  StrCmp $R0 "0" a1VerifyOk
  Call A1PrintVerifyBadFiles
  DetailPrint "文件校验未通过（第 $R8 次），正在从安装包重放…（详见 $TEMP\qfr-verify.log）"
  IntCmp $R8 3 a1VerifyFail a1VerifyRetry a1VerifyRetry
a1VerifyRetry:
  ; D1（2026-11-15，大肥鱼 Q-C 共决：选 A＋按清单清残留）：
  ; 每次重试前都执行——先按清单清残留，再显式 SetOutPath "$INSTDIR"
  ; （绝对路径），再重解；清理失败则本次重试记失败、不继续解压。
  Call A1ClearVerifyResidue
  StrCmp $A1ClearFailed "1" a1VerifyFail
  SetOutPath "$INSTDIR"
  Nsis7z::Extract "$PLUGINSDIR\app.7z"
  IfErrors 0 a1VerifyLoop
  Goto a1VerifyFail
a1VerifyNoManifest:
  DetailPrint "安装清单缺失（打包缺陷），无法校验。"
  Goto a1VerifyFail
a1VerifyFail:
  Delete "$PLUGINSDIR\app.7z"
  StrCpy $QFRFailMsg "程序文件校验未通过（校验日志：$TEMP\qfr-verify.log）。"
  Call QFRFailWithRollback
a1VerifyOk:
  DetailPrint "程序文件校验通过。"
  Delete "$PLUGINSDIR\app.7z"

  DetailPrint "正在安装本地代理服务（无需再登录应用）…"
!ifdef QFR_FAULT_INJECT_SERVICE
  ; 仅 CI 故障见证包：强制服务安装失败，验证原状态回滚。
  StrCpy $R0 "1"
  StrCpy $R1 "fault-inject-service"
!else
  ClearErrors
  nsExec::ExecToStack '"$INSTDIR\LEA\QFRLEA.exe" --install-service'
  Pop $R0
  Pop $R1
!endif
  StrCmp $R0 "0" a1SvcOk
  DetailPrint "新版服务安装失败（exit=$R0），正在恢复原状态…"
  StrCpy $QFRFailMsg "新版本地代理服务安装失败。"
  Call QFRFailWithRollback
a1SvcOk:
  DetailPrint "本地代理服务已安装并正在运行。"

  DetailPrint "正在注册用户助手登录任务…"
  ClearErrors
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\LEA\install-lea.ps1" -LeaDir "$INSTDIR\LEA" -TasksOnly'
  Pop $R0
  Pop $R1
  StrCmp $R0 "0" a1TasksOk
  DetailPrint "用户助手登录任务注册失败（不影响本次安装，可在修复时补注册）。"
  Goto a1TasksDone
a1TasksOk:
  DetailPrint "用户助手登录任务已注册。"
a1TasksDone:
  ; 提交点：校验+服务全过才清快照、删旧全机残留。此前任何失败都已回滚。
  Call QFRCommitInstall
SectionEnd

Section "Uninstall"
  ; 卸载全清（3.0.0）：0) 服务端注销→1) 停进程→锁组件清数据→停删服务→
  ; 删任务→删本产品文件/目录/注册表→延迟自删。
  ; 逐项 best-effort：单项失败不阻塞卸载。不写卸载日志文件
  ; （日志本身就是残留）；验收靠直接核查（服务/目录/注册表）。
  ; 0) 服务端注销（2026-11-14 站长亲定：卸载时一起删服务端记录）：
  ;    调 QFUserHelper.exe --deregister（复用 CNG 设备私钥签名，调
  ;    POST /api/lea/v1/devices/{device_id}/deregister 删设备登记＋绑定；
  ;    付费 LEA 密钥绝不删）。必须在停进程、删任何本地文件之前——
  ;    签名要读 %ProgramData%\QFR\LEA\ush-credential.json 与用户 CNG 密钥库。
  ;    约 10 秒短超时；无绑定／离线／接口失败均静默继续本地全清，绝不阻断卸载。
  IfFileExists "$INSTDIR\LEA\QFUserHelper.exe" 0 deregDone
  nsExec::ExecToStack '"$INSTDIR\LEA\QFUserHelper.exe" --deregister'
  Pop $R0
  Pop $R1
deregDone:
  ; 1) 停进程：QFRemote 先优雅关（WM_CLOSE），等 3 秒，再强制；
  ;    助手/锁 UI/锁更新直接强制。best-effort。
  nsExec::ExecToStack 'taskkill /IM QFRemote.exe'
  Sleep 3000
  nsExec::ExecToStack 'taskkill /F /IM QFRemote.exe'
  nsExec::ExecToStack 'taskkill /F /IM QFUserHelper.exe'
  nsExec::ExecToStack 'taskkill /F /IM QFLockUI.exe'
  nsExec::ExecToStack 'taskkill /F /IM qf-lockupdater.exe'
  ; 2) 锁组件：调 $INSTDIR\Lock\uninstall.ps1 -PurgeData（先写卸载
  ;    审计记录，再停删 QFLockSvc、删 %ProgramFiles%\QFRemote\Lock、
  ;    删 %ProgramData%\QFRemote\Lock）。脚本不在时回落 sc。
  IfFileExists "$INSTDIR\Lock\uninstall.ps1" 0 lockFallback
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\Lock\uninstall.ps1" -PurgeData'
  Pop $R0
  Pop $R1
  Goto lockDone
lockFallback:
  nsExec::ExecToStack 'sc stop QFLockSvc'
  nsExec::ExecToStack 'sc delete QFLockSvc'
lockDone:
  nsExec::ExecToStack 'sc stop QFSysHelper'
  nsExec::ExecToStack 'sc delete QFSysHelper'
  ; 3) LEA：停/删 QFRLEA 服务与 USH 计划任务（best-effort）；
  ;    %ProgramData%\QFR\LEA 本次一并删除（见第 5 步）。
  ;    优先调 QFRLEA.exe --uninstall-service（停服务＋删服务＋
  ;    清 HKLM\SOFTWARE\QFR\LEA）；二进制已不在时回落 sc 命令。
  ; S-019：记下 QFRLEA 停删结果（$R8），卸载尾写进 $TEMP\qf-uninstall-report.json；
  ; 停删失败只记报告、不阻塞卸载（全清令）。
  StrCpy $R8 "not-attempted"
  IfFileExists "$INSTDIR\LEA\QFRLEA.exe" 0 leaScFallback
  nsExec::ExecToStack '"$INSTDIR\LEA\QFRLEA.exe" --uninstall-service'
  Pop $R0
  Pop $R1
  StrCmp $R0 "0" leaUninstOk leaUninstBad
leaUninstBad:
  StrCpy $R8 "failed-exit-$R0"
  Goto leaUninstDone
leaUninstOk:
  StrCpy $R8 "ok"
  Goto leaUninstDone
leaScFallback:
  nsExec::ExecToStack 'sc stop QFRLEA'
  nsExec::ExecToStack 'sc delete QFRLEA'
  ; sc 回落无退出码可取：再查一次，输出含 1060（服务不存在）即算停删成功。
  ; 卸载段用 UnStrStr（StrFunc 的卸载版；安装器版 ${StrStr} 在卸载段不可用）。
  nsExec::ExecToStack 'sc query QFRLEA'
  Pop $R0
  Pop $R1
  ${UnStrStr} $R2 $R1 "1060"
  StrCmp $R2 "" leaScStillThere leaScGone
leaScGone:
  StrCpy $R8 "ok-sc-fallback"
  Goto leaUninstDone
leaScStillThere:
  StrCpy $R8 "failed-sc-fallback"
leaUninstDone:
  nsExec::ExecToStack 'schtasks /Delete /TN "QFRLEA User Helper" /F'
  ; r13（查因 ①）：后缀任务（QFRLEA User Helper - <DOMAIN_user>）只由
  ; install-lea.ps1 的枚举循环注册，卸载段过去只删主任务名时会残留；
  ; 一并清理（best-effort，删不到也不阻塞卸载；$$ 转义 NSIS 的 $）。
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "Get-ScheduledTask -TaskName ''QFRLEA User Helper - *'' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$$false"'
  ; 4) Leave external legacy agent configuration and backups unchanged.
  ; 5) 删文件/目录：安装目录、Program Files、两处 ProgramData、
  ;    AppData、%TEMP% 残留、Downloads 下的安装包。
  RMDir /r "$INSTDIR"
  RMDir /r "$PROGRAMFILES\QFRemote"
  ClearErrors
  ReadEnvStr $R0 "ProgramData"
  IfErrors programDataDone
  RMDir /r "$R0\QFR\LEA"
  RMDir "$R0\QFR"
  RMDir /r "$R0\QFRemote\Lock"
  RMDir "$R0\QFRemote"
programDataDone:
  ClearErrors
  RMDir /r "$APPDATA\QFRemote"
  Delete "$TEMP\QFRSetupAdmin.done"
  Delete "$TEMP\qfr-verify.log" ; F-WIN-10（2026-11-15）：卸载全清含校验日志
  Delete "$TEMP\qf-system-install.log"
  Delete "$TEMP\qf-lea-install.log"
  Delete "$TEMP\qfremote-boot.log"
  RMDir /r "$TEMP\QFR-LEA-backup"
  RMDir /r "$INSTDIR.qfr-rollback"
  RMDir /r "$INSTDIR.qfr-rollback-meta"
  ; Downloads：先读 Shell Folders 的 Downloads GUID，读不到回落
  ; $PROFILE\Downloads；只删 QFRemote-Setup*.exe，用户截图不动。
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders" "{374DE290-123F-4565-9164-39C4925E467B}"
  IfErrors 0 +2
    StrCpy $R0 "$PROFILE\Downloads"
  ClearErrors
  Delete "$R0\QFRemote-Setup*.exe"
  ; 6) 清注册表：卸载键、Setup 键、Run 自启动值、HKLM 两键
  ;    （QFR 键 C 端已清，此处再删一次是兜底）。
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote"
  DeleteRegKey HKCU "Software\QFRemote\Setup"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "QFRemote"
  DeleteRegKey HKLM "SOFTWARE\QFRemote\LEA"
  DeleteRegKey HKLM "SOFTWARE\QFR\LEA"
  DeleteRegKey /ifempty HKLM "SOFTWARE\QFR"
  DeleteRegKey /ifempty HKCU "Software\QFRemote"
  ; 7) 删快捷方式。
  Delete "$DESKTOP\QFRemote.lnk"
  RMDir /r "$SMPROGRAMS\QFRemote"
  ; 8) 延迟自删 $INSTDIR：运行中的卸载器自身 RMDir 删不掉，起一个
  ;    不等待的 cmd，约 3 秒后（卸载器已退出）把目录连同卸载器
  ;    exe 一并清掉。
  ExecShell "" "cmd.exe" '/c ping 127.0.0.1 -n 4 > nul & rd /s /q "$INSTDIR"'
  ; S-019：卸载报告（machine-readable）。写在最后，前面删 $TEMP 残留的
  ; 步骤删不到它；文件在系统临时目录，不算程序残留（本段“不写卸载日志”
  ; 指的是不留程序日志文件）。卸载段用 un.GetTime（FileFunc.nsh）。
  ${un.GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
  ClearErrors
  FileOpen $R0 "$TEMP\qf-uninstall-report.json" w
  IfErrors unReportEnd
  FileWrite $R0 '{"schema_version":1,"component":"main","status":"ok","version":"${BUILD_VERSION}","lea_service_stop":"$R8","at":"$2-$1-$0 $4:$5:$6"}'
  FileClose $R0
unReportEnd:
SectionEnd

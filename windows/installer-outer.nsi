; QFRemote 安装器外层 QFRSetup.exe（A1，2026-11-13，两段式外层）
; ============================================================
; user 级，只启动＋报错，不释放任何程序文件：
;   - 已是管理员：直接 ExecWait 起内层 QFRSetupAdmin.exe（不弹 UAC）。
;   - 非管理员：ExecShell runas 起内层（一次标准安装 UAC）。
;   - 用户拒绝 UAC：明确提示、不静默成功、不留半装状态（内层根本没跑）。
;   - 内层完成／失败靠回执文件标记（ok／failed）判定；超时（900 秒）
;     未见 ok／failed 即报错。回执路径由本层在本用户 $TEMP 下以
;     GetTempFileName 唯一生成（空占位文件），经 /QFRDONE= 参数透传内层。
; 目录与语言由本层的欢迎／目录页定，经命令行参数交给内层：/D=$INSTDIR
; （NSIS 原生、必须末位）＋/QFRLANG=＋/QFRDONE=（回执，见上）。
; F-04（跨账号 UAC）：标准用户输入另一管理员账号凭据提权时，内层的
; HKCU／$TEMP／$LOCALAPPDATA 全是管理员账号的——旧路经 HKCU
; Software\QFRemote\Setup 交目录、靠管理员 $TEMP\QFRSetupAdmin.done
; 回执，会装错账号目录且本层在自己 $TEMP 永远等不到回执（假超时）。
; 参数透传不依赖账号；HKCU 写入保留仅作同账号／旧内层兼容回退。
; 静默安装（/S，软件内更新路径）：本层不弹页，内层同样 /S，本层收到
; 成功回执后以原用户身份重开应用。
; 本层不含 app.7z——7z 与全部程序文件都在内层 exe 里（见 installer.nsi）。
Unicode true
SetCompress off
; S-017：与内层同款约定（STAGING_DIR／OUT_DIR／BUILD_VERSION，见 installer.nsi）。
!ifndef STAGING_DIR
!define STAGING_DIR "build/installer-work"
!endif
!ifndef OUT_DIR
!define OUT_DIR "dist"
!endif
!ifndef BUILD_VERSION
!define BUILD_VERSION "3.0.0"
!endif
!include "MUI2.nsh"

Name "QFRemote"
OutFile "${OUT_DIR}/QFRemote-Setup-v${BUILD_VERSION}.exe"
Icon "icon.ico"
InstallDir "$LOCALAPPDATA\Programs\QFRemote"
InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote" "InstallLocation"
RequestExecutionLevel user
VIProductVersion "${BUILD_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "QFRemote"
VIAddVersionKey /LANG=2052 "FileDescription" "QFRemote 远程控制（控制端）"
VIAddVersionKey /LANG=2052 "FileVersion" "${BUILD_VERSION}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${BUILD_VERSION}"
VIAddVersionKey /LANG=1033 "ProductName" "QFRemote"
VIAddVersionKey /LANG=1033 "FileDescription" "QFRemote Remote Control (controller)"
VIAddVersionKey /LANG=1033 "FileVersion" "${BUILD_VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${BUILD_VERSION}"

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_ABORTWARNING
; 黑白灰去蓝：页面底/字/安装进度条不用 NSIS 默认蓝色高亮。
!define MUI_BGCOLOR "FFFFFF"
!define MUI_TEXTCOLOR "111111"
!define MUI_INSTFILESPAGE_COLORS "111111 FFFFFF"
!define MUI_INSTFILESPAGE_PROGRESSBAR "smooth"
; Gate6 实图修复：黑白灰欢迎/页眉位图（原 NSIS 默认深蓝位图违反黑白灰无蓝定版）；
; 自定义欢迎文案此前只定义 LangString 未接 MUI 宏，实图显示的是 MUI 默认文案，一并接上。
!define MUI_WELCOMEFINISHPAGE_BITMAP "installer-welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "installer-welcome.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "installer-header.bmp"
!define MUI_HEADERIMAGE_UNBITMAP "installer-header.bmp"
!define MUI_WELCOMEPAGE_TITLE "$(WELCOME_TITLE)"
!define MUI_WELCOMEPAGE_TEXT "$(WELCOME_TEXT)"
!define MUI_FINISHPAGE_RUN "$INSTDIR\QFRemote.exe"
!define MUI_FINISHPAGE_RUN_TEXT "启动 QFRemote"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

; F-04：本次安装唯一的回执文件路径（本用户 $TEMP 下，参数透传内层）。
Var DoneFile

LangString WELCOME_TITLE ${LANG_SIMPCHINESE} "欢迎安装 QFRemote"
LangString WELCOME_TEXT ${LANG_SIMPCHINESE} "欢迎安装QFRemote。此版本尚未接入账号与设备服务，安装后不会显示你的设备。$\r$\n$\r$\n点击「下一步」继续安装。安装完成后，桌面会出现 QFRemote 图标，双击即可打开。"
LangString WELCOME_TITLE ${LANG_ENGLISH} "Welcome to QFRemote Setup"
LangString WELCOME_TEXT ${LANG_ENGLISH} "QFRemote is the desktop controller for the QFRemote service.$\r$\n$\r$\nClick Next to install. Setup needs one administrator approval (a standard system prompt), then no further manual steps and no restart. A QFRemote shortcut will be placed on your desktop."

Function .onInit
  InitPluginsDir
  !insertmacro MUI_LANGDLL_DISPLAY
  ; 删掉上次残留的旧版固定完成标记（兼容旧内层；新路用唯一回执文件，
  ; 在 Section 里生成，此处先置旧路径作兜底默认值）。
  Delete "$TEMP\QFRSetupAdmin.done"
  StrCpy $DoneFile "$TEMP\QFRSetupAdmin.done"
FunctionEnd

; 兼容回退：目录与语言仍写 HKCU（同账号旧内层读它）；新内层优先读
; 命令行 /D=／/QFRLANG=／/QFRDONE=，跨账号时不依赖管理员 HKCU。
Function PassSettingsToAdmin
  WriteRegStr HKCU "Software\QFRemote\Setup" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\QFRemote\Setup" "Lang" "$LANGUAGE"
FunctionEnd

; 等内层完成回执：$DoneFile 为本用户 $TEMP 下的唯一回执文件（起内层前
; 以 GetTempFileName 建的空占位，内层成功／失败时覆写 ok／failed）。
; $R8=剩余秒数（900），每秒查一次；结果进 $R9："ok"／"failed"／"timeout"。
; 空内容／读不到（占位未写、内层正写）不判失败，继续等到超时为止。
Function WaitAdminDone
  StrCpy $R8 900
  StrCpy $R9 "timeout"
waitLoop:
  IfFileExists "$DoneFile" waitRead waitTick
waitRead:
  ClearErrors
  FileOpen $R0 "$DoneFile" r
  IfErrors waitTick
  FileRead $R0 $R9
  FileClose $R0
  ; 回执只写 ok／failed 两个词、无换行；按前缀比对是纵深防御
  ;（万一将来写了换行也不误判）。
  StrCpy $R1 $R9 2
  StrCmp $R1 "ok" waitOk
  StrCpy $R1 $R9 6
  StrCmp $R1 "failed" waitFailed
  Goto waitTick
waitOk:
  StrCpy $R9 "ok"
  Return
waitFailed:
  StrCpy $R9 "failed"
  Return
waitTick:
  IntOp $R8 $R8 - 1
  IntCmp $R8 0 waitTimeout waitSleep waitSleep
waitSleep:
  Sleep 1000
  Goto waitLoop
waitTimeout:
  StrCpy $R9 "timeout"
FunctionEnd

Section "QFRemote" SEC_MAIN
  SetOutPath "$PLUGINSDIR"
  Call PassSettingsToAdmin
  ; 内层 exe 随本层下发（$PLUGINSDIR，仅约 150MB，不进 $INSTDIR）。
  File "/oname=$PLUGINSDIR\QFRSetupAdmin.exe" "${STAGING_DIR}/QFRSetupAdmin.exe"
  IfFileExists "$PLUGINSDIR\QFRSetupAdmin.exe" 0 adminMissing
  DetailPrint "正在启动安装程序（需要一次管理员授权）…"
  ; 静默安装（/S）时把 /S 透传给内层（内层同样静默，成功后由本层重开应用）。
  StrCpy $R2 ""
  IfSilent 0 +2
    StrCpy $R2 "/S"
  ; F-04：唯一回执文件建在本用户 $TEMP（跨账号提权后内层按参数路径
  ; 覆写它，本层轮询同一路径；管理员自己的 $TEMP 与此无关）。
  ; GetTempFileName 建空占位文件并保证名字唯一，不与并发／残留回执撞。
  ClearErrors
  GetTempFileName $DoneFile $TEMP
  IfErrors receiptUnavailable
  StrCmp $DoneFile "" receiptUnavailable
  ; 参数顺序钉死：[/S] /QFRDONE="<回执>" /QFRLANG=<语言> /D=$INSTDIR
  ; ——/D= 必须末位且路径不加引号（NSIS 口径，含空格的目录靠「末位取
  ; 余下整段」成立）；回执路径可含空格，故加引号，内层 GetOptions 解。
  StrCpy $R3 '$R2 /QFRDONE="$DoneFile" /QFRDESKTOP="$DESKTOP" /QFRPROGRAMS="$SMPROGRAMS" /QFRTEMP="$TEMP" /QFRLANG=$LANGUAGE /D=$INSTDIR'
  ; 已是管理员直接跑（不弹 UAC）；否则 runas（一次标准 UAC）。
  UserInfo::GetAccountType
  Pop $R0
  StrCmp $R0 "Admin" runDirect runElevated
runDirect:
  ClearErrors
  ExecWait '"$PLUGINSDIR\QFRSetupAdmin.exe" $R3' $R1
  IfErrors execFailed waitDoneDirect
execFailed:
  Delete "$DoneFile"
  MessageBox MB_ICONSTOP|MB_OK "安装程序启动失败，请重新运行安装包。" /SD IDOK
  Abort "内层启动失败。"
; ExecWait 指定了输出变量，非零退出不等于 IfErrors。进程已退出时
; 立即报告失败，不让用户再等 15 分钟；零退出仍须取到 ok 回执。
waitDoneDirect:
  StrCmp $R1 "0" waitDone
  Delete "$DoneFile"
  Goto installFailed
runElevated:
  ClearErrors
  ExecShell "runas" "$PLUGINSDIR\QFRSetupAdmin.exe" "$R3" SW_SHOWNORMAL
  IfErrors uacDenied
  Goto waitDone
uacDenied:
  ; 用户拒绝 UAC（或提权失败）：内层根本没跑，不留半装状态。
  Delete "$DoneFile"
  MessageBox MB_ICONSTOP|MB_OK "您拒绝了管理员授权，安装未完成。$\r$\n$\r$\nQFRemote 未安装程序文件。请重新运行安装包，并在系统提示时点「是」。" /SD IDOK
  Abort "用户拒绝管理员授权，安装未完成。"
waitDone:
  Call WaitAdminDone
  ; 回执已读（或已超时）：删唯一回执文件，不在用户 $TEMP 留残留；
  ; 超时后内层若迟写会重建该文件，内容仅 ok／failed，无害。
  Delete "$DoneFile"
  StrCmp $R9 "ok" installOk
  StrCmp $R9 "failed" installFailed installTimeout
installFailed:
  ; F-WIN-10②（2026-11-15）：QFRSetupAdmin.done 只含 failed 一词、无诊断
  ; 内容；真正有用的是校验日志 qfr-verify.log。
  MessageBox MB_ICONSTOP|MB_OK "安装未完成或已取消。$\r$\n$\r$\n升级失败时安装器会自动恢复到安装前原状态（全新安装失败会清掉半装状态）；恢复未完全成功时快照会保留并标记待修复。请查看本次安装提示；需要帮助时，可检查本次 %TEMP%\qf-install-report.json 和安装账号下的 qfr-verify.log（如有）。" /SD IDOK
  Abort "内层安装失败。"
installTimeout:
  MessageBox MB_ICONSTOP|MB_OK "安装超时（15 分钟内未完成）。$\r$\n$\r$\n安装程序可能仍在运行或已被中断。请确认安装程序已退出并核对当前版本后再重试。" /SD IDOK
  Abort "内层安装超时。"
receiptUnavailable:
  MessageBox MB_ICONSTOP|MB_OK "无法创建安装回执。请检查临时目录是否可写、空间是否充足。尚未开始替换文件。" /SD IDOK
  Abort "无法创建安装回执。"
adminMissing:
  MessageBox MB_ICONSTOP|MB_OK "安装包损坏：缺少安装程序组件。请重新下载安装包。" /SD IDOK
  Abort "内层安装程序缺失。"
installOk:
  DetailPrint "安装完成。"
  Delete "$PLUGINSDIR\QFRSetupAdmin.exe"
  IfSilent 0 outerDone
    Exec "$INSTDIR\QFRemote.exe"
  outerDone:
SectionEnd

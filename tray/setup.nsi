Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

Name "AI Usage Tray"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\AI Usage Tray"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "AI Usage Tray"
Icon "${APP_ICON}"
UninstallIcon "${APP_ICON}"
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "AI Usage Tray"
VIAddVersionKey /LANG=1033 "FileDescription" "AI Usage Tray Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Copyright (c) 2026 hoyo870 and AI Usage Tray contributors"

!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AIUsageTray"
!define RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define EXECUTABLE "AI Usage Tray.exe"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXECUTABLE}"
!define MUI_FINISHPAGE_RUN_TEXT "$(RunAfterInstall)"

Var StartOnLogin
Var StartCheckbox

!insertmacro MUI_PAGE_WELCOME
Page custom StartupOptions ReadStartupOptions
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"
!insertmacro MUI_LANGUAGE "English"

LangString RunAfterInstall ${LANG_KOREAN} "설치 후 AI Usage Tray 실행"
LangString RunAfterInstall ${LANG_ENGLISH} "Run AI Usage Tray after setup"
LangString StartupTitle ${LANG_KOREAN} "시작 설정"
LangString StartupTitle ${LANG_ENGLISH} "Startup settings"
LangString StartupDetail ${LANG_KOREAN} "Windows 로그인 시 앱을 자동으로 열 수 있습니다."
LangString StartupDetail ${LANG_ENGLISH} "Choose whether to open the app when you sign in to Windows."
LangString StartupLabel ${LANG_KOREAN} "Windows 로그인 시 자동 실행"
LangString StartupLabel ${LANG_ENGLISH} "Launch at Windows sign-in"
LangString InstallLocationLabel ${LANG_KOREAN} "설치 위치"
LangString InstallLocationLabel ${LANG_ENGLISH} "Installation folder"
LangString CloseAppFirst ${LANG_KOREAN} "트레이 메뉴에서 AI Usage Tray를 종료한 뒤 다시 시도해 주세요."
LangString CloseAppFirst ${LANG_ENGLISH} "Quit AI Usage Tray from its tray menu, then try again."
LangString InstallationFailed ${LANG_KOREAN} "일부 설치 파일을 저장하지 못했습니다. 설치 폴더 접근 권한을 확인한 뒤 다시 시도해 주세요."
LangString InstallationFailed ${LANG_ENGLISH} "Some files could not be installed. Check access to the installation folder and try again."
LangString RemovalFailed ${LANG_KOREAN} "일부 파일을 제거하지 못했습니다. 앱을 닫고 다시 제거해 주세요."
LangString RemovalFailed ${LANG_ENGLISH} "Some files could not be removed. Close the app and try uninstalling again."

!macro CheckFileUnlocked ENTRY
  StrCpy $5 "$INSTDIR\${ENTRY}"
  ${If} ${FileExists} "$5"
    ; OPEN_EXISTING probes whether the running image prevents write access. No bytes are written.
    System::Call 'kernel32::CreateFileW(w r5, i 0x40000000, i 7, p 0, i 3, i 0x80, p 0) p.r6'
    ${If} $6 == -1
      SetErrorLevel 2
      IfSilent +2
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(CloseAppFirst)"
      Abort
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r6)'
  ${EndIf}
!macroend

!macro CheckAppClosed
  !insertmacro CheckFileUnlocked "${EXECUTABLE}"
  !insertmacro CheckFileUnlocked "resources\python\python.exe"
!macroend

!macro DeleteOwnedFile PATH
  ClearErrors
  Delete "${PATH}"
  IfErrors remove_failed
!macroend

Function .onInit
  SetShellVarContext current
  StrCpy $StartOnLogin ${BST_CHECKED}
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $0 != ""
    StrCpy $INSTDIR $0
    StrCpy $StartOnLogin ${BST_UNCHECKED}
  ${EndIf}
  !insertmacro CheckAppClosed
  ReadRegStr $0 HKCU "${RUN}" "AI Usage Tray"
  ${If} $0 == '$\"$INSTDIR\${EXECUTABLE}$\"'
    StrCpy $StartOnLogin ${BST_CHECKED}
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/AUTOSTART" $1
  ${IfNot} ${Errors}
    StrCpy $StartOnLogin ${BST_CHECKED}
  ${EndIf}
  ClearErrors
  ${GetOptions} $0 "/NOAUTOSTART" $1
  ${IfNot} ${Errors}
    StrCpy $StartOnLogin ${BST_UNCHECKED}
  ${EndIf}
FunctionEnd

Function StartupOptions
  !insertmacro MUI_HEADER_TEXT "$(StartupTitle)" "$(StartupDetail)"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateCheckbox} 0 10u 100% 15u "$(StartupLabel)"
  Pop $StartCheckbox
  ${NSD_SetState} $StartCheckbox $StartOnLogin
  ${NSD_CreateLabel} 0 33u 100% 25u "$(InstallLocationLabel): $INSTDIR"
  Pop $0
  nsDialogs::Show
FunctionEnd

Function ReadStartupOptions
  ${NSD_GetState} $StartCheckbox $StartOnLogin
FunctionEnd

Section "AI Usage Tray"
  !insertmacro CheckAppClosed
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  ClearErrors
  ; Remove previous app/dashboard/python payload files so deleted files do not linger across upgrades.
  RMDir /r "$INSTDIR\resources\app"
  RMDir /r "$INSTDIR\resources\dashboard"
  RMDir /r "$INSTDIR\resources\python"
  File /r "${BUNDLE}\*"
  IfErrors install_failed
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors install_failed
  CreateShortcut "$SMPROGRAMS\AI Usage Tray.lnk" "$INSTDIR\${EXECUTABLE}"
  WriteRegStr HKCU "${KEY}" "DisplayName" "AI Usage Tray"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\${EXECUTABLE}"
  WriteRegStr HKCU "${KEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  IfErrors install_failed
  ${If} $StartOnLogin == ${BST_CHECKED}
    WriteRegStr HKCU "${RUN}" "AI Usage Tray" '$\"$INSTDIR\${EXECUTABLE}$\"'
    IfErrors install_failed
  ${Else}
    ReadRegStr $0 HKCU "${RUN}" "AI Usage Tray"
    ${If} $0 == '$\"$INSTDIR\${EXECUTABLE}$\"'
      DeleteRegValue HKCU "${RUN}" "AI Usage Tray"
      IfErrors install_failed
    ${EndIf}
  ${EndIf}
  Goto install_done
  install_failed:
    SetErrorLevel 3
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(InstallationFailed)"
    Abort
  install_done:
SectionEnd

Function un.onInit
  !insertmacro CheckAppClosed
FunctionEnd

Section "Uninstall"
  !insertmacro CheckAppClosed
  SetShellVarContext current
  !include "${FILES_TO_REMOVE}"
  !insertmacro DeleteOwnedFile "$INSTDIR\Uninstall.exe"
  ReadRegStr $0 HKCU "${RUN}" "AI Usage Tray"
  ${If} $0 == '$\"$INSTDIR\${EXECUTABLE}$\"'
    DeleteRegValue HKCU "${RUN}" "AI Usage Tray"
  ${EndIf}
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $0 == $INSTDIR
    Delete "$SMPROGRAMS\AI Usage Tray.lnk"
    DeleteRegKey HKCU "${KEY}"
  ${EndIf}
  RMDir "$INSTDIR"
  Goto remove_done
  remove_failed:
    SetErrorLevel 3
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(RemovalFailed)"
    Abort
  remove_done:
SectionEnd

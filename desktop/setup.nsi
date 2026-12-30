Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
Var UpdatePID
Var Staging
Var Previous
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\BazaarDesktop"
Name "Bazaar"
OutFile "out\make\Bazaar-${VERSION}-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Bazaar"
RequestExecutionLevel user
AllowSkipFiles off
Icon "assets\Bazaar.ico"
!define MUI_ICON "assets\Bazaar.ico"
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Bazaar"
VIAddVersionKey "FileDescription" "Bazaar Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Bazaar"
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipForUpdate
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipForUpdate
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"
Function .onInit
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/BAZAARUPDATE=" $UpdatePID
  IfErrors regular
  IntOp $UpdatePID $UpdatePID + 0
  IntCmp $UpdatePID 0 regular regular wait
wait:
  ; Wait for the specific process that requested the upgrade. Never kill it.
  System::Call 'kernel32::OpenProcess(i 0x00100000, i 0, i $UpdatePID) p.r1'
  StrCmp $1 0 done
  System::Call 'kernel32::WaitForSingleObject(p r1, i 60000) i.r2'
  System::Call 'kernel32::CloseHandle(p r1)'
  StrCmp $2 0 done
  MessageBox MB_ICONSTOP "Close Bazaar before updating."
  Abort
regular:
  StrCpy $UpdatePID ""
done:
FunctionEnd

Function SkipForUpdate
  StrCmp $UpdatePID "" +2
  Abort
FunctionEnd

Section
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Bazaar"
  CreateDirectory "$LOCALAPPDATA\Programs"
  ; Stage the complete tree before replacing the old installation.
  GetTempFileName $Staging "$LOCALAPPDATA\Programs"
  IfErrors failed
  Delete "$Staging"
  SetOutPath "$Staging"
  IfErrors failed
  File /r "out\Bazaar-win32-x64\*"
  WriteUninstaller "$Staging\Uninstall.exe"
  IfErrors discard
  SetOutPath "$LOCALAPPDATA\Programs"
  StrCpy $Previous ""
  IfFileExists "$INSTDIR\Bazaar.exe" 0 activate
  GetTempFileName $Previous "$LOCALAPPDATA\Programs"
  IfErrors discard
  Delete "$Previous"
  ClearErrors
  Rename "$INSTDIR" "$Previous"
  IfErrors discard
activate:
  ClearErrors
  Rename "$Staging" "$INSTDIR"
  IfErrors rollback
  StrCmp $Previous "" installed
  StrCpy $INSTDIR "$Previous"
  !include "out\files.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Bazaar"
installed:
  SetOutPath "$INSTDIR"
  CreateShortcut "$SMPROGRAMS\Bazaar.lnk" "$INSTDIR\Bazaar.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "Bazaar"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Bazaar.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  StrCmp $UpdatePID "" finish
  Exec '"$INSTDIR\Bazaar.exe"'
  Goto finish
rollback:
  StrCmp $Previous "" discard
  Rename "$Previous" "$INSTDIR"
discard:
  SetOutPath "$LOCALAPPDATA\Programs"
  StrCpy $INSTDIR "$Staging"
  !include "out\files.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
failed:
  MessageBox MB_ICONSTOP "Could not install Bazaar. Close Bazaar and retry."
  Abort
finish:
SectionEnd
Section "Uninstall"
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Bazaar"
  !include "out\files.nsh"
  Delete "$SMPROGRAMS\Bazaar.lnk"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd

Unicode true
!include "MUI2.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\BazaarDesktop"
Name "Bazaar"
OutFile "out\make\Bazaar-${VERSION}-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Bazaar"
RequestExecutionLevel user
Icon "assets\Bazaar.ico"
!define MUI_ICON "assets\Bazaar.ico"
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Bazaar"
VIAddVersionKey "FileDescription" "Bazaar Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Bazaar"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"
Section
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Bazaar"
  SetOutPath "$INSTDIR"
  IfFileExists "$INSTDIR\Bazaar.exe" 0 copy
  ClearErrors
  Rename "$INSTDIR\Bazaar.exe" "$INSTDIR\Bazaar.prev"
  IfErrors busy
  Rename "$INSTDIR\Bazaar.prev" "$INSTDIR\Bazaar.exe"
  Goto copy
busy:
  MessageBox MB_ICONSTOP "Close Bazaar before updating."
  Abort
copy:
  File /r "out\Bazaar-win32-x64\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Bazaar.lnk" "$INSTDIR\Bazaar.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "Bazaar"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Bazaar.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Section "Uninstall"
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Bazaar"
  !include "out\files.nsh"
  Delete "$SMPROGRAMS\Bazaar.lnk"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd

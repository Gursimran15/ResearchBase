; Uninstalling removes the whole folder of the application (electron-builder's uninstaller.nsh). So it must never be the
; folder of a library, nor one that holds anything else. The installer offers no choice of folder; the rules here are for
; one that is given on the command line (/D=...), to the installer or to the uninstaller (reviews M46-B03, M46-B06).
; `npm run installer` tries them in a small program of its own that installs nothing (installerGuard.mjs).

!macro rbRefuse text
  MessageBox MB_OK|MB_ICONSTOP "${text}$\r$\n$\r$\n$INSTDIR" /SD IDOK
  SetErrorLevel 2
  Quit
!macroend

!macro rbNotALibrary
  ${If} $INSTDIR == "$LOCALAPPDATA\ResearchBase"
  ${OrIf} $INSTDIR == "$LOCALAPPDATA\ResearchBase\"
  ${OrIf} ${FileExists} "$INSTDIR\data\*.*"
    !insertmacro rbRefuse "This is the folder of a library. ResearchBase is never installed there or removed from there: that would delete the library."
  ${EndIf}
!macroend

; The page that asks for whom to install is left out: it is always for the person who runs it.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customInit
  ${If} ${isForAllUsers}
    !insertmacro rbRefuse "ResearchBase is installed for one person. Start the installer without /allusers."
  ${EndIf}
  !insertmacro rbNotALibrary
  ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${AndIfNot} $INSTDIR == "$LOCALAPPDATA\Programs\${APP_FILENAME}"
    ; electron-builder creates the folder before it asks here, so an empty one is a new one.
    Push $R8
    Push $R9
    FindFirst $R8 $R9 "$INSTDIR\*.*"
    ${Do}
      ${If} $R9 != "."
      ${AndIf} $R9 != ".."
        ${ExitDo}
      ${EndIf}
      FindNext $R8 $R9
    ${Loop}
    FindClose $R8
    ${If} $R9 != ""
      !insertmacro rbRefuse "There is something else in this folder. Uninstalling would delete it. Give a new or an empty folder."
    ${EndIf}
    Pop $R9
    Pop $R8
  ${EndIf}
!macroend

!macro customUnInit
  !insertmacro rbNotALibrary
  ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${AndIfNot} $INSTDIR == "$LOCALAPPDATA\Programs\${APP_FILENAME}"
    !insertmacro rbRefuse "ResearchBase is not in this folder. Nothing was removed."
  ${EndIf}
!macroend

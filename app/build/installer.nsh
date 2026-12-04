!include "getProcessInfo.nsh"
Var pid

; An update never closes a Cascade that is open. The stock check force-closes every Cascade.exe, and a second
; window may be in the middle of a paid generation. This waits for the one being updated to be gone, and leaves
; the update for another time if another one stays open.
!macro customCheckAppRunning
  ${If} ${isUpdated}
    StrCpy $R1 0
    ${Do}
      !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 != 0
        ${ExitDo}
      ${EndIf}
      ${If} $R1 >= 40
        Quit
      ${EndIf}
      Sleep 500
      IntOp $R1 $R1 + 1
    ${Loop}
  ${Else}
    !insertmacro _CHECK_APP_RUNNING
  ${EndIf}
!macroend

!macro customInstall
  ${IfNot} ${isUpdated}
    DetailPrint "Checking for FFmpeg dependency..."
    nsExec::ExecToLog 'cmd.exe /C where ffmpeg'
    Pop $0
    ${If} $0 != 0
      DetailPrint "FFmpeg not detected. Installing Gyan.FFmpeg via winget..."
      nsExec::ExecToLog 'cmd.exe /C winget install Gyan.FFmpeg --accept-package-agreements --accept-source-agreements --silent'
      Pop $0
      ${If} $0 == 0
        DetailPrint "FFmpeg installed successfully."
      ${Else}
        DetailPrint "Note: Optional FFmpeg auto-install skipped or requires elevation ($0)."
      ${EndIf}
    ${Else}
      DetailPrint "FFmpeg is already installed."
    ${EndIf}
  ${EndIf}
!macroend

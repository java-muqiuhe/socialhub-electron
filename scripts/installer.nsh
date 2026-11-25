!macro killAppProcesses
  DetailPrint "Closing ${PRODUCT_NAME}..."
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  Sleep 500
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
  Pop $0
  Sleep 800
!macroend

!macro customInit
  ; per-machine 安装会提权后启动内层安装器，内层会跳过默认的运行中检查。
  ${if} ${UAC_IsInnerInstance}
    !insertmacro killAppProcesses
  ${endif}
!macroend

!macro customCheckAppRunning
  !insertmacro killAppProcesses
!macroend

!macro customInstall
  DetailPrint "Granting sandbox read access..."
  nsExec::Exec `"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-1:(OI)(CI)(RX)" "*S-1-15-2-2:(OI)(CI)(RX)" /T /C /Q`
  Pop $0
!macroend

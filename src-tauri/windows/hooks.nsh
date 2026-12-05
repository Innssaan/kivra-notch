; Uninstall: remove the "Start with Windows" value KIVRA wrote (autostart.rs).
!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KIVRA"
!macroend

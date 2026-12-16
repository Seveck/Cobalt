; Cobalt's hooks for the Tauri NSIS installer (bundle.windows.nsis.installerHooks).

; Removing the program from Windows "Installed apps" (not an update, which also runs the old
; uninstaller with /UPDATE): take Cobalt out of every AI first, so no AI is left calling a
; program that no longer exists. Memories stay in the user's .cobalt folder.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    nsExec::Exec '"$INSTDIR\${MAINBINARYNAME}.exe" --remove-integrations'
    Pop $0
  ${EndIf}
!macroend

; Custom finish page: the usual "Run OBS Map Privacy" box plus a
; "Start with Windows" box. The app's own checkbox writes the same Run value,
; so either place can turn it on or off.

!define MAP_PRIVACY_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define MAP_PRIVACY_RUN_NAME "OBS Map Privacy"

!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  ; Required by MUI for the second checkbox. The real work is in the leave
  ; function so that unticking it removes an existing entry too.
  Function StartupNoop
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "Start OBS Map Privacy with Windows"
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION "StartupNoop"
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW FinishShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE FinishLeave
  !insertmacro MUI_PAGE_FINISH

  ; Defined after the page so $mui.FinishPage.ShowReadme is declared.
  ; Tick the box if startup is already on (reinstall or update).
  Function FinishShow
    ReadRegStr $0 HKCU "${MAP_PRIVACY_RUN_KEY}" "${MAP_PRIVACY_RUN_NAME}"
    ${if} $0 != ""
      SendMessage $mui.FinishPage.ShowReadme ${BM_SETCHECK} ${BST_CHECKED} 0
    ${else}
      SendMessage $mui.FinishPage.ShowReadme ${BM_SETCHECK} ${BST_UNCHECKED} 0
    ${endif}
  FunctionEnd

  Function FinishLeave
    ${NSD_GetState} $mui.FinishPage.ShowReadme $0
    ${if} $0 == ${BST_CHECKED}
      WriteRegStr HKCU "${MAP_PRIVACY_RUN_KEY}" "${MAP_PRIVACY_RUN_NAME}" '"$appExe" --minimized'
    ${else}
      DeleteRegValue HKCU "${MAP_PRIVACY_RUN_KEY}" "${MAP_PRIVACY_RUN_NAME}"
    ${endif}
  FunctionEnd
!macroend

; Keep the entry through updates (the old uninstaller runs first), but remove
; it on a real uninstall so Windows doesn't try to launch a missing exe.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "${MAP_PRIVACY_RUN_KEY}" "${MAP_PRIVACY_RUN_NAME}"
  ${endif}
!macroend

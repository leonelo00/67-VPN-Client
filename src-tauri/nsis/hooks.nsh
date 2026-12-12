!macro NSIS_HOOK_POSTINSTALL
  nsExec::ExecToLog 'icacls "$INSTDIR" /grant *S-1-5-32-545:(OI)(CI)M /T /C /Q'
!macroend

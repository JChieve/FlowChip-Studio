!macro customHeader
  ; Provide a compile-time InstallDir without trailing backslash so NSIS Browse
  ; automatically appends "\FlowChip Studio" on any drive or directory (D:\, E:\Apps, etc.).
  InstallDir "$LOCALAPPDATA\Programs\FlowChip Studio"
!macroend

Set shell = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command ""$ports=@(7860,3000); $pids=Get-NetTCPConnection -LocalPort $ports -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; foreach($p in $pids){if($p -gt 0){Stop-Process -Id $p -Force -ErrorAction SilentlyContinue}}"""
shell.Run cmd, 0, True
MsgBox "Delights Voice Clone stopped and GPU VRAM released.", 64, "Delights Voice Clone"
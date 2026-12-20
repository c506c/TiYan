from pathlib import Path
import os
import winreg
root = Path(__file__).resolve().parent
command = f'"{os.environ["WINDIR"]}\\System32\\wscript.exe" "{root / "start-guardian.vbs"}" /background'
with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_SET_VALUE) as key:
    winreg.SetValueEx(key, "TiYanServiceGuard", 0, winreg.REG_SZ, command)
print("TiYan sign-in startup entry updated.")

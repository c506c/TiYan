from pathlib import Path
import subprocess
root = Path(__file__).resolve().parent
p = subprocess.Popen([str(root / "runtime" / "node.exe"), str(root / "guardian.mjs")], cwd=root, creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP, close_fds=True)
print("TiYan guardian started, pid:", p.pid)

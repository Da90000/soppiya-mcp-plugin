"""Build and stage the three distributable client packages, with no user state."""
from hashlib import sha256
from pathlib import Path
import shutil
import subprocess
import sys
from zipfile import ZipFile

repo = Path(__file__).resolve().parents[1]
server = repo / "soppiya-mcp-server"
output = repo / "downloads"
names = ("Soppiya-Windows.zip", "Soppiya-Desktop-Plugin.zip", "Soppiya-Store-Connect.mcpb")
if __name__ == "__main__":
    subprocess.run(["node", "packaging/build.mjs"], cwd=server, check=True)
    subprocess.run([sys.executable, "packaging/archive.py"], cwd=server, check=True)
    output.mkdir(exist_ok=True)
    hashes = []
    for name in names:
        source = server / "releases" / name
        with ZipFile(source) as package:
            if package.testzip() is not None:
                raise ValueError(f"Corrupt archive {name}")
        shutil.copyfile(source, output / name)
        hashes.append(f"{sha256(source.read_bytes()).hexdigest()}  {name}")
    (output / "SHA256SUMS.txt").write_bytes(("\n".join(hashes) + "\n").encode("ascii"))

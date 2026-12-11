"""Build the Chrome ZIP and its detached Ed25519 signature (publisher only)."""
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
output = Path(sys.argv[1]).resolve()
output.mkdir(parents=True, exist_ok=True)
key = Path(os.environ.get("SENTINEL_RELEASE_KEY", "~/.config/ozon-price-sentinel/release-signing.pem")).expanduser()
if subprocess.check_output(["openssl", "pkey", "-in", key, "-pubout"]) != (root/"updater/release-public.pem").read_bytes():
    sys.exit("Signing key does not match updater/release-public.pem")
bins = root / "updater/bin"
bins.mkdir(exist_ok=True)

def build(pair):
    system, arch = pair
    target = bins / (f"updater-{system}-{arch}" + (".exe" if system=="windows" else ""))
    subprocess.run(["go","build","-trimpath","-ldflags=-s -w","-o",target,"main.go"],
                   cwd=root/"updater", env={**os.environ,"GOOS":system,"GOARCH":arch,"CGO_ENABLED":"0"},check=True)

with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    list(pool.map(build, [(system,arch) for system in ("darwin","windows") for arch in ("amd64","arm64")]))
version = json.loads((root/"manifest.json").read_text())["version"]
archive = output/f"Ozon-Price-Sentinel-{version}.zip"
with ZipFile(archive, "w", compression=ZIP_DEFLATED) as z:
    for name in ("manifest.json","dashboard.html","options.html","popup.html","src","icons","vendor","helper","updater"):
        p=root/name
        for file in sorted(p.rglob("*")) if p.is_dir() else [p]:
            if file.is_file() and not any(part.startswith(".") or part in {"node_modules","__pycache__"} for part in file.relative_to(root).parts):
                z.write(file,file.relative_to(root))
# OpenSSL's one-shot Ed25519 implementation requires a seekable input.
import tempfile
with tempfile.TemporaryDirectory() as tmp:
    digest=Path(tmp)/"digest"
    digest.write_bytes(hashlib.sha256(archive.read_bytes()).digest())
    subprocess.run(["openssl","pkeyutl","-sign","-rawin","-inkey",key,"-in",digest,"-out",str(archive)+".sig"],check=True)
print(archive)

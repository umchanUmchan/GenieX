"""Packs llama.cpp's model converter into src-tauri/bridge/gguf-converter.zip.

Usage: python scripts/pack_gguf_converter.py <llama.cpp checkout>

The same commit always gives the same file. See src-tauri/bridge/gguf-converter.md for when and how
to take a newer one.
"""

import ast
import subprocess
import sys
import zipfile
from pathlib import Path

BRIDGE = Path(__file__).resolve().parent.parent / "src-tauri" / "bridge"


def main():
    repo = Path(sys.argv[1]).resolve()
    commit = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
    files = [repo / "LICENSE"]
    files += sorted((repo / "conversion").glob("*.py"))
    files += [p for p in sorted((repo / "gguf-py" / "gguf").glob("*.py"))]
    with zipfile.ZipFile(BRIDGE / "gguf-converter.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for path in files:
            info = zipfile.ZipInfo(path.relative_to(repo).as_posix(), (1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, path.read_bytes().replace(b"\r\n", b"\n"))

    # The model types it knows, so the app can say no before anything is downloaded.
    tree = ast.parse((repo / "conversion" / "__init__.py").read_text(encoding="utf-8"))
    names = next(
        ast.literal_eval(n.value)
        for n in tree.body
        if isinstance(n, ast.AnnAssign) and getattr(n.target, "id", "") == "TEXT_MODEL_MAP"
    )
    (BRIDGE / "gguf-converter-models.txt").write_text("\n".join(sorted(names)) + "\n", encoding="utf-8", newline="\n")
    print(f"llama.cpp {commit}: {len(files)} files, {len(names)} model types")


if __name__ == "__main__":
    main()

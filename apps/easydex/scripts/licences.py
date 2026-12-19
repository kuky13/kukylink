"""Writes android/app/src/main/assets/licences.txt, the text of the in-app licences screen.

Run from anywhere, after `gradlew checkLicences`. Commit the result.
"""

import json
import pathlib
import subprocess

root = pathlib.Path(__file__).resolve().parent.parent
rust = root / "rust"
out = []


def section(title, text):
    out.append(f"{title}\n\n{text.strip()}")


def read(path):
    return path.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n")


section("EasyDex", read(root / "LICENSE"))
apache = read(root / "third_party/scrcpy-server/LICENSE")
section("scrcpy-server 5.1 (Genymobile, Romain Vimont), Apache-2.0", apache)
section("Bricolage Grotesque (font), OFL-1.1", read(root / "third_party/bricolage/OFL.txt"))

libraries = read(root / "android/app/build/reports/licences.txt").split("\n")
names = "\n".join(line.split("  ")[0] for line in libraries if line)
section("Android libraries, Apache-2.0 (full text above, under scrcpy-server)", names)

tree = subprocess.run(
    ["cargo", "tree", "-p", "easydex-ffi", "-e", "normal", "--target", "aarch64-linux-android", "--prefix", "none", "--format", "{p}"],
    cwd=rust, check=True, capture_output=True, text=True,
).stdout
used = {tuple(line.split()[:2]) for line in tree.splitlines() if line}
meta = json.loads(subprocess.run(
    ["cargo", "metadata", "--format-version", "1", "--locked"], cwd=rust, check=True, capture_output=True, text=True, encoding="utf-8",
).stdout)

texts = {}
for p in meta["packages"]:
    if not p["source"] or (p["name"], "v" + p["version"]) not in used:
        continue
    folder = pathlib.Path(p["manifest_path"]).parent
    files = sorted(f for f in folder.iterdir() if f.is_file() and f.name.lower().startswith(("license", "licence", "copying", "unlicense")))
    # Where the crate offers a choice, MIT is the one taken.
    mit = [f for f in files if "mit" in f.name.lower()]
    if mit and "AND" not in p["license"]:
        files = mit
    if not files:
        assert "Apache-2.0" in p["license"] or "MIT" in p["license"], p["name"]
        text = f"No licence file in the package. Declared as {p['license']}, by {', '.join(p['authors']) or 'the authors'}."
    else:
        # The Apache text is already above.
        text = "\n\n".join("Apache-2.0, full text above." if "Apache License" in read(f)[:400] else read(f).strip() for f in files)
    texts.setdefault(text, []).append(f"{p['name']} {p['version']} ({p['license']})")

for text, crates in sorted(texts.items(), key=lambda t: t[1]):
    section("\n".join(crates), text)

target = root / "android/app/src/main/assets/licences.txt"
target.write_text("\n\n\n".join(out) + "\n", encoding="utf-8", newline="\n")
print(f"{sum(map(len, texts.values()))} crates, {target.stat().st_size} bytes")

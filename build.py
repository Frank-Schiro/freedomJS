#!/usr/bin/env python3
import json
import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
DIST = ROOT / "dist"
BASE_MANIFEST = json.loads((ROOT / "manifest.base.json").read_text())


def build_target(name: str, manifest_patch: dict) -> Path:
    out_dir = DIST / name
    if out_dir.exists():
        shutil.rmtree(out_dir)
    shutil.copytree(SRC, out_dir)

    manifest = {**BASE_MANIFEST, **manifest_patch}
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")

    zip_path = DIST / f"freedomjs-{name}.zip"
    if zip_path.exists():
        zip_path.unlink()

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(out_dir.rglob("*")):
            if file_path.is_file():
                zf.write(file_path, file_path.relative_to(out_dir))

    return zip_path


def main():
    DIST.mkdir(exist_ok=True)

    chrome_zip = build_target(
        "chrome",
        {
            "background": {
                "service_worker": "background.js"
            }
        },
    )

    firefox_gecko_base = {
        "strict_min_version": "113.0",
        "data_collection_permissions": {
            "required": ["none"]
        }
    }

    firefox_zip = build_target(
        "firefox",
        {
            "permissions": [*BASE_MANIFEST["permissions"], "webRequestBlocking"],
            "background": {
                "scripts": ["background.js"]
            },
            "browser_specific_settings": {
                "gecko": {
                    "id": "freedomjs@freedomjs.ext",
                    **firefox_gecko_base,
                }
            }
        },
    )

    firefox_unlisted_zip = build_target(
        "firefox-unlisted",
        {
            "permissions": [*BASE_MANIFEST["permissions"], "webRequestBlocking"],
            "background": {
                "scripts": ["background.js"]
            },
            "browser_specific_settings": {
                "gecko": {
                    "id": "freedomjs-direct@freedomjs.ext",
                    "update_url": "https://frank-schiro.github.io/freedomJS/updates.json",
                    **firefox_gecko_base,
                }
            }
        },
    )

    # Keep GitHub Pages Contact Congress demo synced with examples/
    docs_dir = ROOT / "docs"
    for name in ("contact-congress.html", "congress-questions.js"):
        src_file = ROOT / "examples" / name
        if src_file.exists():
            shutil.copy2(src_file, docs_dir / name)

    print(f"Built Chrome package:           {chrome_zip}")
    print(f"Built Firefox package:          {firefox_zip}")
    print(f"Built Firefox unlisted package: {firefox_unlisted_zip}")


if __name__ == "__main__":
    main()

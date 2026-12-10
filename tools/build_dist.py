#!/usr/bin/env python3
"""Build a Vercel-ready static snapshot of Infinite Archive.

Copies the site plus the local mirror's public assets (manifest + images).
Never copies .env, server.mjs, tools, tests, or the SQLite database.
"""
import argparse
import shutil
from pathlib import Path

SITE_FILES = ["index.html"]
SITE_DIRS = ["css", "js"]


def build(source_root, output_dir):
    source_root = Path(source_root)
    output_dir = Path(output_dir)
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True)

    for name in SITE_FILES:
        src = source_root / name
        if src.exists():
            shutil.copy2(src, output_dir / name)
    for name in SITE_DIRS:
        src = source_root / name
        if src.exists():
            shutil.copytree(src, output_dir / name)

    stats = {"manifest_files": 0, "images": 0, "bytes": 0}
    mirror = source_root / "cosmos-mirror"
    for sub in ("manifest", "images"):
        src = mirror / sub
        if not src.exists():
            continue
        dest = output_dir / "cosmos-mirror" / sub
        shutil.copytree(src, dest)
        for file in dest.rglob("*"):
            if file.is_file():
                stats["bytes"] += file.stat().st_size
                if sub == "manifest":
                    stats["manifest_files"] += 1
                else:
                    stats["images"] += 1
    return stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", default=str(Path(__file__).resolve().parent.parent))
    parser.add_argument("--output", default=str(Path(__file__).resolve().parent.parent / "dist"))
    args = parser.parse_args()
    stats = build(args.source, args.output)
    print(
        f"built {args.output}: {stats['manifest_files']} manifest files, "
        f"{stats['images']} images, {stats['bytes'] / 1_000_000:.1f} MB"
    )


if __name__ == "__main__":
    main()

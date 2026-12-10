import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import build_dist


class BuildDistTests(unittest.TestCase):
    def test_copies_site_and_mirror_assets_but_not_secrets_or_db(self):
        with tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as out:
            src = Path(src)
            out = Path(out) / "dist"
            (src / "css").mkdir()
            (src / "js").mkdir()
            (src / "tools").mkdir()
            (src / "test").mkdir()
            (src / "cosmos-mirror" / "manifest").mkdir(parents=True)
            (src / "cosmos-mirror" / "images").mkdir(parents=True)
            (src / "index.html").write_text("<html>site</html>")
            (src / "css" / "styles.css").write_text("css")
            (src / "js" / "app.js").write_text("js")
            (src / "server.mjs").write_text("secret server")
            (src / ".env").write_text("SECRET=1")
            (src / "tools" / "crawler.py").write_text("crawler")
            (src / "test" / "x.txt").write_text("test")
            (src / "cosmos-mirror" / "mirror.db").write_text("private db")
            (src / "cosmos-mirror" / "manifest" / "index.json").write_text("{}")
            (src / "cosmos-mirror" / "images" / "a.webp").write_bytes(b"img")

            stats = build_dist.build(src, out)

            self.assertTrue((out / "index.html").exists())
            self.assertTrue((out / "css" / "styles.css").exists())
            self.assertTrue((out / "js" / "app.js").exists())
            self.assertTrue((out / "cosmos-mirror" / "manifest" / "index.json").exists())
            self.assertTrue((out / "cosmos-mirror" / "images" / "a.webp").exists())
            self.assertFalse((out / "server.mjs").exists())
            self.assertFalse((out / ".env").exists())
            self.assertFalse((out / "tools").exists())
            self.assertFalse((out / "test").exists())
            self.assertFalse((out / "cosmos-mirror" / "mirror.db").exists())
            self.assertEqual(stats["images"], 1)
            self.assertEqual(stats["manifest_files"], 1)

    def test_build_without_mirror_still_copies_site(self):
        with tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as out:
            src = Path(src)
            out = Path(out) / "dist"
            (src / "index.html").write_text("<html>site</html>")
            stats = build_dist.build(src, out)
            self.assertTrue((out / "index.html").exists())
            self.assertFalse((out / "cosmos-mirror").exists())
            self.assertEqual(stats["images"], 0)


if __name__ == "__main__":
    unittest.main()

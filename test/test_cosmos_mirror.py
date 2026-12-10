import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import cosmos_mirror as cm


def raw_item(media_id="11111111-1111-4111-8111-111111111111", caption="A <n>blue</n> &amp; green"):
    return {
        "id": 123,
        "__typename": "MediaElementTile",
        "createdAt": "2024-01-02T03:04:05Z",
        "shareUrl": "https://www.cosmos.so/e/123",
        "ownerId": 7,
        "owner": {"username": "alice"},
        "generatedCaption": {"text": caption},
        "source": {
            "url": "https://images.metmuseum.org/example.jpg",
            "title": "",
            "isPublicDomain": True,
            "author": None,
        },
        "media": {
            "__typename": "StaticImage",
            "mediaId": media_id,
            "url": f"https://cdn.cosmos.so/{media_id}",
            "width": 100,
            "height": 200,
        },
    }


class FakeClient:
    def __init__(self, search_result=None, cluster_result=None):
        self.search_result = search_result or {"items": [], "meta": {}}
        self.cluster_result = cluster_result or {"items": [], "meta": {}}
        self.requests = 0
        self.calls = []
        self.downloads = []

    def search_elements(self, term, filters, cursor, page_size):
        self.requests += 1
        self.calls.append(("search", term, filters, cursor, page_size))
        return self.search_result

    def search_clusters(self, term, cursor, page_size):
        self.calls.append(("clusters", term, cursor, page_size))
        return self.cluster_result

    def download(self, url, dest):
        self.requests += 1
        self.downloads.append((url, str(dest)))
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b"fake-image")
        return True


class CleanTextTests(unittest.TestCase):
    def test_decodes_escapes_and_strips_tags(self):
        self.assertEqual(
            cm.clean_text(r"A \u003cn\u003eblue\u003c/n\u003e &amp; green"),
            "A blue & green",
        )

    def test_handles_none(self):
        self.assertEqual(cm.clean_text(None), "")


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = cm.MirrorStore(Path(self.tmp.name) / "mirror.db")

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_upsert_dedupes_preserves_image_and_public_domain(self):
        item = cm.normalize_item(raw_item(), True, "pw_search:blue")
        item["image_file"] = "images/a.webp"
        self.assertTrue(self.store.upsert_item(item))
        self.assertFalse(self.store.upsert_item(item))
        general = cm.normalize_item(raw_item(), False, "general_search:blue")
        general["image_file"] = None
        self.store.upsert_item(general)
        row = self.store.con.execute("SELECT * FROM items").fetchone()
        self.assertEqual(row["public_domain"], 1)
        self.assertEqual(row["image_file"], "images/a.webp")
        self.assertEqual(row["caption"], "A blue & green")
        self.assertEqual(row["institution"], "The Metropolitan Museum of Art")

    def test_task_priority_dedupe_and_recovery(self):
        self.assertTrue(self.store.enqueue("general_search", {"term": "x"}, priority=5))
        self.assertFalse(self.store.enqueue("general_search", {"term": "x"}, priority=5))
        self.store.enqueue("image", {"media_id": "x"}, priority=2)
        self.store.enqueue("seed", {"file": "x"}, priority=0)
        self.assertEqual(self.store.next_task()["kind"], "seed")
        self.assertEqual(self.store.next_task()["kind"], "image")
        self.store.recover()
        self.assertEqual(self.store.next_task()["kind"], "seed")

    def test_export_manifest_shards_and_stale_cleanup(self):
        data_dir = Path(self.tmp.name)
        (data_dir / "images").mkdir()
        (data_dir / "images" / "a.webp").write_bytes(b"x")
        (data_dir / "manifest").mkdir()
        (data_dir / "manifest" / "shard-99999.json").write_text("{}")
        a = cm.normalize_item(raw_item(), True, "pw")
        a["image_file"] = "images/a.webp"
        b = cm.normalize_item(raw_item("22222222-2222-4222-8222-222222222222"), False, "general")
        self.store.upsert_item(a)
        self.store.upsert_item(b)
        index = cm.export_manifest(self.store, data_dir, shard_size=1)
        self.assertEqual(index["total"], 2)
        self.assertEqual(index["withLocalImages"], 1)
        self.assertEqual(len(index["shards"]), 2)
        self.assertFalse((data_dir / "manifest" / "shard-99999.json").exists())
        shard = json.loads((data_dir / "manifest" / "shard-00000.json").read_text())
        self.assertEqual(shard["items"][0]["media_id"], a["media_id"])
        self.assertTrue(shard["items"][0]["public_domain"])


class ProcessTaskTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmp.name)
        self.store = cm.MirrorStore(self.data_dir / "mirror.db")
        self.cfg = {
            "data_dir": str(self.data_dir),
            "images": True,
            "image_width": 960,
            "page_size": 120,
            "max_pages": 2,
            "expand_users": False,
            "shard_size": 500,
        }

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_public_work_search_stores_items_and_enqueues_next_page_and_images(self):
        client = FakeClient({
            "items": [raw_item()],
            "meta": {"nextPageCursor": "next", "count": 1},
        })
        task = {"id": 1, "kind": "pw_search", "payload": json.dumps({"term": "blue", "page": 1})}
        cm.process_task(self.store, client, task, self.cfg)
        row = self.store.con.execute("SELECT * FROM items").fetchone()
        self.assertEqual(row["public_domain"], 1)
        self.assertEqual(row["caption"], "A blue & green")
        kinds = [r["kind"] for r in self.store.con.execute("SELECT kind FROM tasks ORDER BY id")]
        self.assertIn("pw_search", kinds)
        self.assertIn("image", kinds)
        self.assertEqual(client.calls[0][2], {"contentType": "IMAGE", "publicDomain": True})

    def test_general_search_marks_non_public_domain(self):
        client = FakeClient({"items": [raw_item()], "meta": {}})
        task = {"id": 1, "kind": "general_search", "payload": json.dumps({"term": "blue", "page": 1})}
        cm.process_task(self.store, client, task, self.cfg)
        row = self.store.con.execute("SELECT * FROM items").fetchone()
        self.assertEqual(row["public_domain"], 0)
        self.assertEqual(client.calls[0][2], {"contentType": "IMAGE"})

    def test_image_task_downloads_and_records_local_path(self):
        item = cm.normalize_item(raw_item(), True, "pw")
        self.store.upsert_item(item)
        client = FakeClient()
        task = {"id": 1, "kind": "image", "payload": json.dumps({
            "media_id": item["media_id"], "image_url": item["image_url"],
        })}
        cm.process_task(self.store, client, task, self.cfg)
        row = self.store.con.execute("SELECT image_file FROM items").fetchone()
        self.assertEqual(row["image_file"], f"images/{item['media_id']}.webp")
        self.assertTrue((self.data_dir / row["image_file"]).exists())
        self.assertIn("format=webp&w=960", client.downloads[0][0])

    def test_image_filename_is_sanitized(self):
        self.assertEqual(cm.safe_media_filename("../../evil/id"), ".._.._evil_id")

    def test_cluster_search_enqueues_cluster_elements(self):
        client = FakeClient(cluster_result={
            "items": [{"id": 42, "name": "Brutalist", "slug": "brutalist"}],
            "meta": {},
        })
        task = {"id": 1, "kind": "cluster_search", "payload": json.dumps({"term": "brutalist", "page": 1})}
        cm.process_task(self.store, client, task, self.cfg)
        row = self.store.con.execute("SELECT * FROM tasks WHERE kind='cluster_elements'").fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(json.loads(row["payload"])["cluster_id"], 42)


class ExploreParserTests(unittest.TestCase):
    def test_extracts_media_caption_source_and_decodes_escapes(self):
        html = (
            '{"__typename":"MediaElementTile","id":1,"createdAt":"2024-01-01",'
            '"shareUrl":"https://www.cosmos.so/e/1",'
            '"generatedCaption":{"__typename":"ElementCaption","text":"A \\u003cn\\u003eblue\\u003c/n\\u003e bird"},'
            '"source":{"__typename":"ElementSource","url":"https://example.org/bird"},'
            '"media":{"__typename":"StaticImage","mediaId":"11111111-1111-4111-8111-111111111111",'
            '"url":"https://cdn.cosmos.so/11111111-1111-4111-8111-111111111111","width":10,"height":20}}'
        )
        items = cm.parse_explore(html, "art")
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual(item["caption"], "A blue bird")
        self.assertEqual(item["source_url"], "https://example.org/bird")
        self.assertEqual(item["width"], 10)
        self.assertEqual(item["height"], 20)
        self.assertEqual(item["element_id"], "1")

    def test_merges_duplicate_media_records_preferring_richer_fields(self):
        first = (
            '{"__typename":"MediaElementTile","id":1,"generatedCaption":null,'
            '"source":null,"media":{"__typename":"StaticImage",'
            '"mediaId":"11111111-1111-4111-8111-111111111111",'
            '"url":"https://cdn.cosmos.so/11111111-1111-4111-8111-111111111111"}}'
        )
        second = (
            '{"__typename":"MediaElementTile","id":2,"generatedCaption":{"text":"A bird"},'
            '"source":{"__typename":"ElementSource","url":"https://example.org/bird"},'
            '"media":{"__typename":"StaticImage",'
            '"mediaId":"11111111-1111-4111-8111-111111111111",'
            '"url":"https://cdn.cosmos.so/11111111-1111-4111-8111-111111111111"}}'
        )
        items = cm.parse_explore(first + second, "art")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["caption"], "A bird")
        self.assertEqual(items[0]["source_url"], "https://example.org/bird")


class RunModeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmp.name)
        self.store = cm.MirrorStore(self.data_dir / "mirror.db")
        self.cfg = {
            "data_dir": str(self.data_dir),
            "images": True,
            "image_width": 960,
            "page_size": 120,
            "max_pages": 2,
            "expand_users": False,
            "shard_size": 500,
        }
        item = cm.normalize_item(raw_item(), True, "pw")
        self.store.upsert_item(item)
        self.store.enqueue("image", {"media_id": item["media_id"], "image_url": item["image_url"]}, priority=2)
        self.store.enqueue("general_search", {"term": "blue", "page": 1}, priority=5)

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_only_api_leaves_image_tasks_pending_and_only_images_finishes_them(self):
        client = FakeClient()
        cm.run(self.store, client, self.cfg, max_requests=10, only="api")
        image_task = self.store.con.execute("SELECT status FROM tasks WHERE kind='image'").fetchone()
        self.assertEqual(image_task["status"], "pending")
        self.assertEqual(self.store.con.execute("SELECT COUNT(*) c FROM items WHERE image_file IS NOT NULL").fetchone()["c"], 0)

        client2 = FakeClient()
        cm.run(self.store, client2, self.cfg, max_requests=10, only="images")
        image_task = self.store.con.execute("SELECT status FROM tasks WHERE kind='image'").fetchone()
        self.assertEqual(image_task["status"], "done")
        self.assertEqual(self.store.con.execute("SELECT COUNT(*) c FROM items WHERE image_file IS NOT NULL").fetchone()["c"], 1)


if __name__ == "__main__":
    unittest.main()

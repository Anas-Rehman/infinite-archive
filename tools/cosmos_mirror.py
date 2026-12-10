#!/usr/bin/env python3
"""Polite, resumable local mirror of Cosmos public surfaces.

Stores metadata in SQLite and images on disk, then exports a sharded JSON
manifest that Infinite Archive reads through the `cosmos-local` adapter.

No credentials, no auth bypass, no concurrency. One request at a time with a
configurable delay; HTTP 429/5xx responses back off. The mirror is local-only.
"""
import argparse
import html
import json
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA = ROOT / "cosmos-mirror"
TERMS_FILE = Path(__file__).with_name("cosmos_terms.txt")
SEEDS_FILE = Path(__file__).with_name("public_work_seeds.json")
API = "https://api.cosmos.so/graphql"
UA = "InfiniteArchivePrivateMirror/1.0 (+local personal artboard)"

ELEMENT_FRAGMENT = """
fragment MirrorElement on ElementTile {
  id
  __typename
  createdAt
  shareUrl
  ownerId
  owner { username }
  generatedCaption { text }
  source { url title isPublicDomain author { username fullName } }
  ... on MediaElementTile {
    media {
      __typename
      mediaId
      url
      width
      height
    }
  }
}
"""

SEARCH_QUERY = """
query MirrorSearch($searchTerm: String!, $filters: SearchElementListFilters, $pageCursor: String, $pageSize: Int!) {
  searchElements(searchTerm: $searchTerm, filters: $filters, meta: { pageCursor: $pageCursor, pageSize: $pageSize }) {
    items { ...MirrorElement }
    meta { nextPageCursor count }
  }
}
""" + ELEMENT_FRAGMENT

CLUSTER_SEARCH_QUERY = """
query MirrorClusterSearch($searchTerm: String!, $pageCursor: String, $pageSize: Int!) {
  searchClusters(searchTerm: $searchTerm, meta: { pageCursor: $pageCursor, pageSize: $pageSize }) {
    items { id name slug numberOfElements owner { username } }
    meta { nextPageCursor count }
  }
}
"""

CLUSTER_ELEMENTS_QUERY = """
query MirrorClusterElements($clusterId: ClusterId!, $pageCursor: String, $pageSize: Int!) {
  clusterConnections(clusterId: $clusterId, meta: { pageCursor: $pageCursor, pageSize: $pageSize }) {
    items { element { ...MirrorElement } }
    meta { nextPageCursor count }
  }
}
""" + ELEMENT_FRAGMENT

CATEGORIES_QUERY = """
query MirrorCategories($pageCursor: String, $pageSize: Int!) {
  categories(meta: { pageCursor: $pageCursor, pageSize: $pageSize }) {
    items { id name slug type }
    meta { nextPageCursor count }
  }
}
"""

CATEGORY_ELEMENTS_QUERY = """
query MirrorCategoryElements($categoryId: CategoryId!, $pageCursor: String, $pageSize: Int!) {
  categoryElements(categoryId: $categoryId, meta: { pageCursor: $pageCursor, pageSize: $pageSize }) {
    items { ...MirrorElement }
    meta { nextPageCursor count }
  }
}
""" + ELEMENT_FRAGMENT

USER_ELEMENTS_QUERY = """
query MirrorUserElements($userId: UserId!, $pageCursor: String, $pageSize: Int!) {
  userPublicElements(userId: $userId, meta: { pageCursor: $pageCursor, pageSize: $pageSize }) {
    items { ...MirrorElement }
    meta { nextPageCursor count }
  }
}
""" + ELEMENT_FRAGMENT

SCHEMA = """
CREATE TABLE IF NOT EXISTS items (
  media_id TEXT PRIMARY KEY,
  element_id TEXT,
  source_url TEXT,
  source_title TEXT,
  caption TEXT,
  owner TEXT,
  owner_id TEXT,
  share_url TEXT,
  created_at TEXT,
  width INTEGER,
  height INTEGER,
  image_url TEXT,
  image_file TEXT,
  public_domain INTEGER NOT NULL DEFAULT 0,
  institution TEXT,
  origin TEXT,
  discovered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  priority INTEGER NOT NULL DEFAULT 5,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(kind, payload)
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, priority, id);
CREATE INDEX IF NOT EXISTS idx_items_public_domain ON items(public_domain);
"""

STOPWORDS = set(
    "the a an and or of in on at to for from with by is are was were be been being this that these those "
    "his her its their our your my as no not unknown untitled artist maker museum collection gift image photo "
    "photograph portrait view art artwork work works a an the of and or in on at to for from with by is are was "
    "were be been being this that these those it its as at from into over under after before between through "
    "about against during without within upon out up down off again further then once here there when where why "
    "how all any both each few more most other some such only own same so than too very can will just should now"
    .split()
)

INSTITUTIONS = {
    "the-public-domain-review.imgix.net": "The Public Domain Review",
    "publicdomainreview.org": "The Public Domain Review",
    "images.metmuseum.org": "The Metropolitan Museum of Art",
    "metmuseum.org": "The Metropolitan Museum of Art",
    "www.artic.edu": "Art Institute of Chicago",
    "artic.edu": "Art Institute of Chicago",
    "images.nypl.org": "New York Public Library",
    "digitalcollections.nypl.org": "New York Public Library",
}


def utcnow():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def clean_text(value):
    if value is None:
        return ""
    s = str(value)
    s = re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m.group(1), 16)), s)
    s = html.unescape(s)
    s = re.sub(r"<[^>]*>", "", s)
    return re.sub(r"\s+", " ", s).strip()


def institution_for(url):
    if not url:
        return ""
    m = re.match(r"https?://([^/]+)", url)
    if not m:
        return ""
    host = m.group(1).lower()
    if host in INSTITUTIONS:
        return INSTITUTIONS[host]
    return host[4:] if host.startswith("www.") else host


def add_image_params(url, width):
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}format=webp&w={int(width)}"


def safe_media_filename(media_id):
    safe = re.sub(r"[^A-Za-z0-9_.-]", "_", str(media_id))[:120]
    return safe or "unknown"


def normalize_item(raw, public_domain, origin):
    media = raw.get("media") or {}
    media_id = media.get("mediaId")
    image_url = media.get("url")
    if not media_id or not image_url:
        return None
    if media.get("__typename") == "Video":
        return None
    source = raw.get("source") or {}
    author = source.get("author") or {}
    owner = raw.get("owner") or {}
    source_url = source.get("url") or ""
    institution = institution_for(source_url)
    caption = clean_text((raw.get("generatedCaption") or {}).get("text") or source.get("title") or "")
    return {
        "media_id": str(media_id),
        "element_id": str(raw.get("id") or ""),
        "source_url": source_url,
        "source_title": clean_text(source.get("title") or ""),
        "caption": caption,
        "owner": owner.get("username") or author.get("username") or "",
        "owner_id": str(raw.get("ownerId") or ""),
        "share_url": raw.get("shareUrl") or "",
        "created_at": raw.get("createdAt") or "",
        "width": int(media.get("width") or 0),
        "height": int(media.get("height") or 0),
        "image_url": image_url,
        "image_file": None,
        "public_domain": 1 if public_domain else 0,
        "institution": institution,
        "origin": origin,
    }


class MirrorStore:
    def __init__(self, db_path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.con = sqlite3.connect(self.db_path)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SCHEMA)
        self.con.commit()

    def close(self):
        self.con.close()

    def upsert_item(self, item):
        if not item or not item.get("media_id"):
            return False
        existing = self.con.execute(
            "SELECT media_id, image_file FROM items WHERE media_id = ?", (item["media_id"],)
        ).fetchone()
        if existing and not item.get("image_file"):
            item["image_file"] = existing["image_file"]
        cols = [
            "media_id", "element_id", "source_url", "source_title", "caption", "owner",
            "owner_id", "share_url", "created_at", "width", "height", "image_url",
            "image_file", "public_domain", "institution", "origin",
        ]
        values = [item.get(c) for c in cols]
        updates_list = []
        for c in cols:
            if c == "media_id":
                continue
            if c == "public_domain":
                updates_list.append("public_domain=MAX(items.public_domain, excluded.public_domain)")
            elif c == "image_file":
                updates_list.append("image_file=COALESCE(NULLIF(excluded.image_file, ''), items.image_file)")
            else:
                updates_list.append(f"{c}=COALESCE(NULLIF(excluded.{c}, ''), items.{c})")
        updates = ", ".join(updates_list)
        self.con.execute(
            f"INSERT INTO items ({','.join(cols)}) VALUES ({','.join('?' * len(cols))}) "
            f"ON CONFLICT(media_id) DO UPDATE SET {updates}, updated_at=CURRENT_TIMESTAMP",
            values,
        )
        self.con.commit()
        return existing is None

    def set_image_file(self, media_id, relative_path):
        self.con.execute(
            "UPDATE items SET image_file=?, updated_at=CURRENT_TIMESTAMP WHERE media_id=?",
            (relative_path, media_id),
        )
        self.con.commit()

    def enqueue(self, kind, payload, priority=5):
        text = json.dumps(payload or {}, sort_keys=True, separators=(",", ":"))
        cur = self.con.execute(
            "INSERT OR IGNORE INTO tasks(kind, payload, priority) VALUES (?, ?, ?)",
            (kind, text, int(priority)),
        )
        self.con.commit()
        return cur.rowcount > 0

    def next_task(self, only_kind=None, exclude_kind=None):
        sql = "SELECT * FROM tasks WHERE status='pending'"
        params = []
        if only_kind:
            sql += " AND kind=?"
            params.append(only_kind)
        if exclude_kind:
            sql += " AND kind!=?"
            params.append(exclude_kind)
        sql += " ORDER BY priority, id LIMIT 1"
        row = self.con.execute(sql, params).fetchone()
        if not row:
            return None
        self.con.execute(
            "UPDATE tasks SET status='running', attempts=attempts+1, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (row["id"],),
        )
        self.con.commit()
        return dict(row)

    def complete_task(self, task_id):
        self.con.execute(
            "UPDATE tasks SET status='done', updated_at=CURRENT_TIMESTAMP WHERE id=?", (task_id,)
        )
        self.con.commit()

    def fail_task(self, task_id, message, max_attempts=3):
        row = self.con.execute("SELECT attempts FROM tasks WHERE id=?", (task_id,)).fetchone()
        attempts = row["attempts"] if row else max_attempts
        status = "failed" if attempts >= max_attempts else "pending"
        self.con.execute(
            "UPDATE tasks SET status=?, last_error=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (status, str(message)[:500], task_id),
        )
        self.con.commit()

    def recover(self):
        self.con.execute("UPDATE tasks SET status='pending' WHERE status='running'")
        self.con.commit()

    def stats(self):
        items = self.con.execute("SELECT COUNT(*) c FROM items").fetchone()["c"]
        images = self.con.execute(
            "SELECT COUNT(*) c FROM items WHERE image_file IS NOT NULL AND image_file != ''"
        ).fetchone()["c"]
        public_domain_count = self.con.execute(
            "SELECT COUNT(*) c FROM items WHERE public_domain=1"
        ).fetchone()["c"]
        tasks = {
            r["status"]: r["c"]
            for r in self.con.execute("SELECT status, COUNT(*) c FROM tasks GROUP BY status")
        }
        return {"items": items, "public_domain": public_domain_count,
                "general": items - public_domain_count, "local_images": images, "tasks": tasks}

    def iter_items(self):
        yield from self.con.execute("SELECT * FROM items ORDER BY public_domain DESC, media_id")

    def caption_terms(self, limit=200):
        counts = Counter()
        for row in self.con.execute("SELECT caption, source_title FROM items"):
            text = f"{row['caption'] or ''} {row['source_title'] or ''}".lower()
            for word in re.findall(r"[a-z][a-z-]{3,21}", text):
                if word not in STOPWORDS:
                    counts[word] += 1
        return [word for word, _ in counts.most_common(limit)]


def export_manifest(store, data_dir, shard_size=500):
    data_dir = Path(data_dir)
    manifest_dir = data_dir / "manifest"
    manifest_dir.mkdir(parents=True, exist_ok=True)
    records = []
    local_images = 0
    for row in store.iter_items():
        image_file = row["image_file"] or ""
        if image_file and (data_dir / image_file).exists():
            local_images += 1
        else:
            image_file = ""
        records.append({
            "media_id": row["media_id"],
            "element_id": row["element_id"] or "",
            "caption": row["caption"] or "",
            "source_url": row["source_url"] or "",
            "source_title": row["source_title"] or "",
            "owner": row["owner"] or "",
            "share_url": row["share_url"] or "",
            "created_at": row["created_at"] or "",
            "width": row["width"] or 0,
            "height": row["height"] or 0,
            "image_url": row["image_url"] or "",
            "image": image_file,
            "public_domain": bool(row["public_domain"]),
            "institution": row["institution"] or "",
            "origin": row["origin"] or "",
        })
    shards = []
    for i in range(0, len(records), shard_size):
        chunk = records[i:i + shard_size]
        name = f"shard-{i // shard_size:05d}.json"
        tmp = manifest_dir / (name + ".tmp")
        tmp.write_text(json.dumps({"items": chunk}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(manifest_dir / name)
        shards.append({"file": name, "count": len(chunk)})
    keep = {s["file"] for s in shards}
    for old in manifest_dir.glob("shard-*.json"):
        if old.name not in keep:
            old.unlink()
    index = {
        "version": 1,
        "generatedAt": utcnow(),
        "total": len(records),
        "publicDomain": sum(1 for r in records if r["public_domain"]),
        "general": sum(1 for r in records if not r["public_domain"]),
        "withLocalImages": local_images,
        "shards": shards,
    }
    tmp = manifest_dir / "index.json.tmp"
    tmp.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(manifest_dir / "index.json")
    return index


class CosmosClient:
    def __init__(self, delay=1.5, timeout=30, retries=4):
        self.delay = max(0.2, float(delay))
        self.timeout = timeout
        self.retries = retries
        self.requests = 0
        self._last = 0.0

    def _throttle(self):
        wait = self.delay - (time.monotonic() - self._last)
        if wait > 0:
            time.sleep(wait)

    def _open(self, req):
        last_error = None
        for attempt in range(self.retries):
            self._throttle()
            try:
                self.requests += 1
                self._last = time.monotonic()
                with urllib.request.urlopen(req, timeout=self.timeout) as res:
                    return res.read()
            except urllib.error.HTTPError as exc:
                body = exc.read()
                last_error = exc
                if exc.code == 429:
                    retry = 2.0
                    try:
                        payload = json.loads(body.decode("utf-8", "ignore"))
                        retry = float(payload["errors"][0]["extensions"].get("retryAfterSeconds", retry))
                    except Exception:
                        pass
                    retry = min(60.0, max(0.0, retry))
                    time.sleep(retry + 0.5)
                    continue
                if 500 <= exc.code < 600 and attempt + 1 < self.retries:
                    time.sleep(2 ** attempt)
                    continue
                raise RuntimeError(f"HTTP {exc.code}: {body[:200]!r}") from exc
            except (urllib.error.URLError, TimeoutError) as exc:
                last_error = exc
                if attempt + 1 < self.retries:
                    time.sleep(2 ** attempt)
                    continue
                raise RuntimeError(f"network error: {exc}") from exc
        raise RuntimeError(f"request failed: {last_error}")

    def get_bytes(self, url):
        req = urllib.request.Request(url, headers={"user-agent": UA})
        return self._open(req)

    def get_text(self, url):
        return self.get_bytes(url).decode("utf-8", "ignore")

    def graphql(self, query, variables):
        body = json.dumps({"query": query, "variables": variables}).encode("utf-8")
        req = urllib.request.Request(
            API + "?q=Mirror",
            data=body,
            headers={
                "content-type": "application/json",
                "x-client-name": "cosmos-web",
                "origin": "https://www.cosmos.so",
                "referer": "https://www.cosmos.so/",
                "user-agent": UA,
            },
        )
        payload = json.loads(self._open(req).decode("utf-8", "ignore"))
        if payload.get("errors"):
            raise RuntimeError(json.dumps(payload["errors"])[:400])
        return payload.get("data") or {}

    def search_elements(self, term, filters, cursor, page_size):
        return self.graphql(SEARCH_QUERY, {
            "searchTerm": term, "filters": filters, "pageCursor": cursor,
            "pageSize": int(page_size),
        }).get("searchElements") or {}

    def search_clusters(self, term, cursor, page_size):
        return self.graphql(CLUSTER_SEARCH_QUERY, {
            "searchTerm": term, "pageCursor": cursor, "pageSize": int(page_size),
        }).get("searchClusters") or {}

    def cluster_elements(self, cluster_id, cursor, page_size):
        return self.graphql(CLUSTER_ELEMENTS_QUERY, {
            "clusterId": int(cluster_id), "pageCursor": cursor, "pageSize": int(page_size),
        }).get("clusterConnections") or {}

    def categories(self, cursor, page_size):
        return self.graphql(CATEGORIES_QUERY, {
            "pageCursor": cursor, "pageSize": int(page_size),
        }).get("categories") or {}

    def category_elements(self, category_id, cursor, page_size):
        return self.graphql(CATEGORY_ELEMENTS_QUERY, {
            "categoryId": int(category_id), "pageCursor": cursor, "pageSize": int(page_size),
        }).get("categoryElements") or {}

    def user_elements(self, user_id, cursor, page_size):
        return self.graphql(USER_ELEMENTS_QUERY, {
            "userId": int(user_id), "pageCursor": cursor, "pageSize": int(page_size),
        }).get("userPublicElements") or {}

    def download(self, url, dest):
        dest = Path(dest)
        if dest.exists() and dest.stat().st_size > 0:
            return False
        data = self.get_bytes(url)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(dest)
        return True


def parse_explore(html_text, slug):
    """Best-effort extraction from a public /explore/<slug> page.

    The page embeds plain JSON objects for MediaElementTile records. We anchor on
    each mediaId, walk back to the start of its MediaElementTile object, and read
    the caption/source/media fields from that object only.
    """
    found = {}
    media_re = re.compile(r'mediaId["\']?\s*:\s*["\']([0-9a-f-]{36})')
    for match in media_re.finditer(html_text):
        media_id = match.group(1)
        # Only accept mediaId when it is inside a media:{...} object; the same
        # UUID can appear earlier as a cover image or in another context.
        context = html_text[max(0, match.start() - 400): match.end() + 2]
        if not re.search(r'"media":\{[^{}]*"mediaId":"' + re.escape(media_id) + r'"', context):
            continue
        obj_start = html_text.rfind('{"__typename":"MediaElementTile"', 0, match.start())
        if obj_start < 0 or match.start() - obj_start > 12000:
            obj_start = max(0, match.start() - 2500)
        obj = html_text[obj_start: match.start() + 700]
        after = html_text[match.start(): match.start() + 700]

        url_match = re.search(r'"url":"(https://cdn\.cosmos\.so/[^"\\]+)"', after)
        image_url = url_match.group(1).split("?")[0] if url_match else f"https://cdn.cosmos.so/{media_id}"
        width = re.search(r'"width":(\d+)', after)
        height = re.search(r'"height":(\d+)', after)
        source = re.search(
            r'"source":\{[^{}]*"url":"((?:[^"\\]|\\.)*)"', obj
        )
        caption = re.search(r'"generatedCaption":\{[^{}]*"text":"((?:[^"\\]|\\.)*)"', obj)
        owner = re.search(r'"owner":\{"__typename":"UserPublicProfile"[^}]*?"username":"([^"]+)"', obj)
        share = re.search(r'"shareUrl":"([^"]+)"', obj)
        element_id = re.search(r'"id":(\d+)', obj)
        created = re.search(r'"createdAt":"([^"]+)"', obj)

        source_url = clean_text(source.group(1)) if source else ""
        if "cdn.cosmos.so" in source_url:
            source_url = ""
        record = {
            "media_id": media_id,
            "element_id": element_id.group(1) if element_id else "",
            "source_url": source_url,
            "source_title": "",
            "caption": clean_text(caption.group(1)) if caption else "",
            "owner": owner.group(1) if owner else "",
            "owner_id": "",
            "share_url": share.group(1) if share else "",
            "created_at": created.group(1) if created else "",
            "width": int(width.group(1)) if width else 0,
            "height": int(height.group(1)) if height else 0,
            "image_url": image_url,
            "image_file": None,
            "public_domain": 0,
            "institution": institution_for(source_url),
            "origin": f"explore:{slug}",
        }
        if media_id in found:
            existing = found[media_id]
            for key, value in record.items():
                if value and not existing.get(key):
                    existing[key] = value
        else:
            found[media_id] = record
    return list(found.values())


def load_terms(path):
    terms = []
    for raw in Path(path).read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line and not line.startswith("#"):
            terms.append(line)
    return terms


def init_queue(store, terms_file=TERMS_FILE, seeds_file=SEEDS_FILE, explore=True):
    terms = load_terms(terms_file)
    if seeds_file and Path(seeds_file).exists():
        store.enqueue("seed", {"file": str(seeds_file)}, priority=0)
    store.enqueue("categories", {"page": 1}, priority=1)
    if explore:
        store.enqueue("sitemap", {}, priority=1)
    for term in terms:
        store.enqueue("pw_search", {"term": term, "page": 1}, priority=5)
        store.enqueue("general_search", {"term": term, "page": 1}, priority=5)
        store.enqueue("cluster_search", {"term": term, "page": 1}, priority=6)
    return len(terms)


def store_discovered_item(store, item, cfg):
    """Upsert one normalized item and queue its image download."""
    store.upsert_item(item)
    if cfg["images"]:
        store.enqueue(
            "image",
            {"media_id": item["media_id"], "image_url": item["image_url"]},
            priority=2,
        )
    return item


def enqueue_next(store, kind, payload, next_cursor, page, cfg):
    """Queue the next page of a listing when one exists and budget remains."""
    if next_cursor and page < cfg["max_pages"]:
        body = dict(payload)
        body["cursor"] = next_cursor
        body["page"] = page + 1
        store.enqueue(kind, body)


def process_task(store, client, task, cfg):
    kind = task["kind"]
    payload = json.loads(task["payload"] or "{}")
    page = int(payload.get("page") or 1)

    if kind == "seed":
        data = json.loads(Path(payload["file"]).read_text(encoding="utf-8"))
        for raw in data.get("items", []):
            source_url = raw.get("source_url") or ""
            slug = source_url.rstrip("/").split("/")[-1].replace("-", " ")
            item = {
                "media_id": raw["media_id"],
                "element_id": str(raw.get("id") or ""),
                "source_url": source_url,
                "source_title": slug,
                "caption": "",
                "owner": "",
                "owner_id": "",
                "share_url": "",
                "created_at": "",
                "width": int(raw.get("width") or 0),
                "height": int(raw.get("height") or 0),
                "image_url": f"https://cdn.cosmos.so/{raw['media_id']}",
                "image_file": None,
                "public_domain": 1,
                "institution": institution_for(source_url),
                "origin": "pw_home_seed",
            }
            store_discovered_item(store, item, cfg)
        return

    if kind == "sitemap":
        xml = client.get_text("https://www.cosmos.so/sitemap.xml")
        slugs = sorted(set(re.findall(r"https://www\.cosmos\.so/explore/([a-z0-9-]+)", xml)))
        for slug in slugs:
            store.enqueue("explore", {"slug": slug})
        return

    if kind == "explore":
        slug = payload.get("slug") or ""
        text = client.get_text("https://www.cosmos.so/explore" + (f"/{slug}" if slug else ""))
        for item in parse_explore(text, slug):
            store_discovered_item(store, item, cfg)
        return

    if kind in ("pw_search", "general_search"):
        public_domain = kind == "pw_search"
        filters = {"contentType": "IMAGE"}
        if public_domain:
            filters["publicDomain"] = True
        data = client.search_elements(payload["term"], filters, payload.get("cursor"), cfg["page_size"])
        for raw in data.get("items") or []:
            item = normalize_item(raw, public_domain, f"{kind}:{payload['term']}")
            if not item:
                continue
            store_discovered_item(store, item, cfg)
            if cfg["expand_users"] and item["owner_id"]:
                store.enqueue("user_elements", {"user_id": item["owner_id"], "page": 1})
        next_cursor = (data.get("meta") or {}).get("nextPageCursor")
        enqueue_next(store, kind, {"term": payload["term"]}, next_cursor, page, cfg)
        return

    if kind == "pw_similar":
        data = client.search_elements("", {
            "publicDomain": True,
            "elementIds": [int(payload["element_id"])],
        }, payload.get("cursor"), cfg["page_size"])
        for raw in data.get("items") or []:
            item = normalize_item(raw, True, f"pw_similar:{payload['element_id']}")
            if item:
                store_discovered_item(store, item, cfg)
        next_cursor = (data.get("meta") or {}).get("nextPageCursor")
        enqueue_next(store, kind, {"element_id": payload["element_id"]}, next_cursor, page, cfg)
        return

    if kind == "cluster_search":
        data = client.search_clusters(payload["term"], payload.get("cursor"), 50)
        for cluster in data.get("items") or []:
            if cluster.get("id"):
                store.enqueue("cluster_elements", {
                    "cluster_id": cluster["id"],
                    "name": cluster.get("name") or "",
                    "page": 1,
                })
        next_cursor = (data.get("meta") or {}).get("nextPageCursor")
        enqueue_next(store, kind, {"term": payload["term"]}, next_cursor, page, cfg)
        return

    if kind == "cluster_elements":
        data = client.cluster_elements(payload["cluster_id"], payload.get("cursor"), cfg["page_size"])
        for wrapper in data.get("items") or []:
            raw = wrapper.get("element") or {}
            item = normalize_item(raw, False, f"cluster:{payload.get('name') or payload['cluster_id']}")
            if item:
                store_discovered_item(store, item, cfg)
        next_cursor = (data.get("meta") or {}).get("nextPageCursor")
        enqueue_next(store, kind, {
            "cluster_id": payload["cluster_id"],
            "name": payload.get("name") or "",
        }, next_cursor, page, cfg)
        return

    if kind == "categories":
        data = client.categories(payload.get("cursor"), 100)
        for category in data.get("items") or []:
            if category.get("id"):
                store.enqueue("category_elements", {
                    "category_id": category["id"],
                    "name": category.get("name") or "",
                    "page": 1,
                })
        next_cursor = (data.get("meta") or {}).get("nextPageCursor")
        enqueue_next(store, kind, {}, next_cursor, page, cfg)
        return

    if kind == "category_elements":
        data = client.category_elements(payload["category_id"], payload.get("cursor"), cfg["page_size"])
        for raw in data.get("items") or []:
            item = normalize_item(raw, False, f"category:{payload.get('name') or payload['category_id']}")
            if item:
                store_discovered_item(store, item, cfg)
        next_cursor = (data.get("meta") or {}).get("nextPageCursor")
        enqueue_next(store, kind, {
            "category_id": payload["category_id"],
            "name": payload.get("name") or "",
        }, next_cursor, page, cfg)
        return

    if kind == "user_elements":
        data = client.user_elements(payload["user_id"], payload.get("cursor"), cfg["page_size"])
        for raw in data.get("items") or []:
            item = normalize_item(raw, False, f"user:{payload['user_id']}")
            if item:
                store_discovered_item(store, item, cfg)
        next_cursor = (data.get("meta") or {}).get("nextPageCursor")
        enqueue_next(store, kind, {"user_id": payload["user_id"]}, next_cursor, page, cfg)
        return

    if kind == "image":
        if not cfg["images"]:
            return
        media_id = payload["media_id"]
        relative = f"images/{safe_media_filename(media_id)}.webp"
        dest = Path(cfg["data_dir"]) / relative
        if dest.exists() and dest.stat().st_size > 0:
            store.set_image_file(media_id, relative)
            return
        url = add_image_params(payload["image_url"], cfg["image_width"])
        if client.download(url, dest):
            store.set_image_file(media_id, relative)
        return

    raise ValueError(f"unknown task kind: {kind}")


def run(store, client, cfg, max_requests, max_tasks=0, only=None):
    store.recover()
    processed = 0
    if only == "images" and not cfg["images"]:
        raise ValueError("--only images cannot be combined with --no-images")
    only_kind = "image" if only == "images" else None
    exclude_kind = "image" if only == "api" or not cfg["images"] else None
    try:
        while client.requests < max_requests:
            if max_tasks and processed >= max_tasks:
                break
            task = store.next_task(only_kind=only_kind, exclude_kind=exclude_kind)
            if not task:
                break
            try:
                process_task(store, client, task, cfg)
            except Exception as exc:  # keep the queue moving; failures are retried next run
                store.fail_task(task["id"], exc)
                print(f"  task {task['id']} {task['kind']} failed: {exc}", file=sys.stderr)
            else:
                store.complete_task(task["id"])
            processed += 1
            if processed % 25 == 0:
                export_manifest(store, cfg["data_dir"], cfg["shard_size"])
                print(f"  …{processed} tasks, {client.requests} requests, {store.stats()}")
    except KeyboardInterrupt:
        print("interrupted; state is saved", file=sys.stderr)
    index = export_manifest(store, cfg["data_dir"], cfg["shard_size"])
    return processed, index


def main():
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--data-dir", default=str(DEFAULT_DATA))
    common.add_argument("--shard-size", type=int, default=500)
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_init = sub.add_parser("init", parents=[common], help="create the DB and seed the task queue")
    p_init.add_argument("--terms-file", default=str(TERMS_FILE))
    p_init.add_argument("--seeds-file", default=str(SEEDS_FILE))
    p_init.add_argument("--no-explore", action="store_true")

    p_run = sub.add_parser("run", parents=[common], help="process queued work")
    p_run.add_argument("--max-requests", type=int, default=200)
    p_run.add_argument("--max-tasks", type=int, default=0)
    p_run.add_argument("--delay", type=float, default=1.5)
    p_run.add_argument("--page-size", type=int, default=120)
    p_run.add_argument("--max-pages", type=int, default=5)
    p_run.add_argument("--image-width", type=int, default=960)
    p_run.add_argument("--no-images", action="store_true")
    p_run.add_argument("--only", choices=["api", "images"], default=None,
                       help="process only API tasks or only image downloads")
    p_run.add_argument("--expand-similar", action="store_true")
    p_run.add_argument("--expand-users", action="store_true")

    sub.add_parser("export", parents=[common], help="rewrite the manifest from the DB")
    sub.add_parser("stats", parents=[common], help="print mirror counts")

    p_expand = sub.add_parser("expand", parents=[common], help="enqueue new terms/similarity/user work")
    p_expand.add_argument("--terms", type=int, default=150)
    p_expand.add_argument("--similar", action="store_true")
    p_expand.add_argument("--users", action="store_true")

    args = parser.parse_args()
    data_dir = Path(args.data_dir)
    store = MirrorStore(data_dir / "mirror.db")

    if args.cmd == "init":
        count = init_queue(store, args.terms_file, args.seeds_file, explore=not args.no_explore)
        print(f"queued {count} terms across Public Work + general surfaces")
        print(store.stats())
    elif args.cmd == "stats":
        print(json.dumps(store.stats(), indent=2))
    elif args.cmd == "export":
        print(json.dumps(export_manifest(store, data_dir, args.shard_size), indent=2))
    elif args.cmd == "expand":
        added = 0
        for term in store.caption_terms(args.terms):
            added += store.enqueue("pw_search", {"term": term, "page": 1})
            added += store.enqueue("general_search", {"term": term, "page": 1})
            added += store.enqueue("cluster_search", {"term": term, "page": 1})
        if args.similar:
            for row in store.con.execute("SELECT element_id FROM items WHERE public_domain=1 AND element_id != ''"):
                added += store.enqueue("pw_similar", {"element_id": row["element_id"], "page": 1})
        if args.users:
            for row in store.con.execute("SELECT DISTINCT owner_id FROM items WHERE owner_id != ''"):
                added += store.enqueue("user_elements", {"user_id": row["owner_id"], "page": 1})
        print(f"enqueued {added} new tasks")
        print(store.stats())
    elif args.cmd == "run":
        cfg = {
            "data_dir": str(data_dir),
            "images": not args.no_images,
            "image_width": args.image_width,
            "page_size": args.page_size,
            "max_pages": args.max_pages,
            "expand_users": args.expand_users,
            "shard_size": args.shard_size,
        }
        if args.expand_similar:
            for row in store.con.execute("SELECT element_id FROM items WHERE public_domain=1 AND element_id != ''"):
                store.enqueue("pw_similar", {"element_id": row["element_id"], "page": 1})
        client = CosmosClient(delay=args.delay)
        processed, index = run(store, client, cfg, args.max_requests, args.max_tasks, only=args.only)
        print(f"processed {processed} tasks, {client.requests} requests")
        print(json.dumps(index, indent=2))
    store.close()


if __name__ == "__main__":
    main()

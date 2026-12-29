#!/usr/bin/env python3
"""
그로비트 GROVIT 네이버 블로그 자동 연동 스크립트 (RSS + 전체 글 목록 백필 지원)

동작 모드:
- 기본(review 모드): 신규 주차장 글을 data/pending-review.json에 저장
- --auto-publish 모드: 신규 주차장 글(목적지 + 후보 주차장)을 data/parking-lots.json에
  verified: false, autoSynced: true로 즉시 추가해 라이브 계산기에 자동 반영
  (검토용 원문 발췌도 data/pending-review.json에 함께 기록)
- --backfill 옵션: RSS(최근 50건)뿐 아니라 블로그 전체 글 목록(PostTitleListAsync)까지 조회
"""

from __future__ import annotations

import argparse
import datetime as dt
import email.utils
import html
import json
import logging
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from parser import parse_parking_post_bundle  # noqa: E402

DEFAULT_BLOG_ID = "spaec04"
DEFAULT_RSS_URL = f"https://rss.blog.naver.com/{DEFAULT_BLOG_ID}.xml"
DEFAULT_LOTS_PATH = PROJECT_ROOT / "data" / "parking-lots.json"
DEFAULT_PENDING_PATH = PROJECT_ROOT / "data" / "pending-review.json"

PARKING_TITLE_PATTERNS = (
    r"주차장",
    r"주차\s*요금",
    r"주차비",
    r"무료\s*주차",
    r"주차\s*할인",
    r"주차\s*꿀팁",
    r"발렛\s*파킹",
    r"공영\s*주차",
)

NON_PARKING_TITLE_EXCLUSIONS = (
    "점프스타터",
    "공기압",
    "블랙박스",
    "와이퍼",
    "엔진오일",
    "타이어",
    "세차",
    "과태료",
    "눈 맞은 차",
    "사이드브레이크",
    "P단 먼저",
    "미션 수명",
)

APP_PUBLIC_URL_FRAGMENT = "juns1k.github.io/grovit-parking-calculator"

INTRO_POST_TITLE_PATTERNS = (
    r"(?:주차장|주차비|주차).*(?:계산기|추천기|추천\s*웹?앱|웹\s*앱|미니\s*앱|장소\s*요청|추가\s*요청|무료\s*툴)",
    r"(?:계산기|추천기|웹\s*앱|미니\s*앱).*(?:주차장|주차비|주차|그로비트|GROVIT)",
)

HTTP_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
    ),
    "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.7,en;q=0.5",
}

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("sync_blog")


def normalize_naver_blog_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        return ""

    parsed = urllib.parse.urlparse(url)
    host = parsed.netloc.lower()
    path = parsed.path.strip("/")
    qs = urllib.parse.parse_qs(parsed.query)

    if "blog.naver.com" in host:
        blog_id = (qs.get("blogId") or [""])[0]
        log_no = (qs.get("logNo") or [""])[0]
        if blog_id and log_no:
            return f"https://blog.naver.com/{blog_id}/{log_no}"

        parts = [p for p in path.split("/") if p]
        if len(parts) >= 2 and parts[1].isdigit():
            return f"https://blog.naver.com/{parts[0]}/{parts[1]}"
        if len(parts) == 1:
            return f"https://blog.naver.com/{parts[0]}"

    return urllib.parse.urlunparse((parsed.scheme or "https", host, parsed.path.rstrip("/"), "", "", ""))


def to_mobile_naver_url(blog_url: str) -> str:
    normalized = normalize_naver_blog_url(blog_url)
    return normalized.replace("https://blog.naver.com/", "https://m.blog.naver.com/", 1)


def parse_rss_pubdate(pub_date_str: str) -> str:
    if not pub_date_str:
        return dt.date.today().isoformat()
    try:
        parsed_dt = email.utils.parsedate_to_datetime(pub_date_str)
        return parsed_dt.date().isoformat()
    except Exception:  # noqa: BLE001
        return dt.date.today().isoformat()


def is_intro_request_post(title: str, description: str = "") -> bool:
    """블로그 주차장 계산기 소개글·장소 추가 요청 공지글 여부 판별"""
    title_norm = (title or "").strip()
    if any(re.search(pat, title_norm, re.IGNORECASE) for pat in INTRO_POST_TITLE_PATTERNS):
        return True
    if APP_PUBLIC_URL_FRAGMENT in (description or "") and re.search(
        r"계산기|추천기|웹\s*앱|미니\s*앱|소개|오픈|출시|만들|요청",
        title_norm,
        re.IGNORECASE,
    ):
        return True
    return False


def is_parking_post(title: str, description: str = "", category: str = "") -> bool:
    """제목(우선) 및 카테고리 기준 주차장 요금·비교 글 여부 판별 (소개글·일반 차량 팁 제외)"""
    title_norm = (title or "").strip()
    if is_intro_request_post(title_norm, description):
        return False
    if any(ex in title_norm for ex in NON_PARKING_TITLE_EXCLUSIONS):
        return False
    if any(re.search(pat, title_norm) for pat in PARKING_TITLE_PATTERNS):
        return True
    if "주차" in (category or ""):
        return True
    return False


def parse_rss_xml(xml_bytes: bytes) -> list[dict[str, str]]:
    root = ET.fromstring(xml_bytes)
    items: list[dict[str, str]] = []

    for item in root.findall(".//item"):
        title = (item.findtext("title") or "").strip()
        raw_link = (item.findtext("link") or "").strip()
        pub_date = (item.findtext("pubDate") or "").strip()
        description = (item.findtext("description") or "").strip()
        category = (item.findtext("category") or "").strip()

        if not title or not raw_link:
            continue

        items.append({
            "title": html.unescape(title),
            "rawLink": raw_link,
            "blogUrl": normalize_naver_blog_url(raw_link),
            "publishedDate": parse_rss_pubdate(pub_date),
            "description": html.unescape(re.sub(r"<[^>]+>", " ", description)).strip(),
            "category": html.unescape(category),
        })
    return items


def fetch_url_bytes(url: str, timeout: int = 15) -> bytes:
    req = urllib.request.Request(url, headers=HTTP_HEADERS, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_blog_archive_posts(blog_id: str = DEFAULT_BLOG_ID, max_pages: int = 20) -> list[dict[str, str]]:
    """네이버 블로그 공개 목록 API(PostTitleListAsync)로 과거 글까지 페이지네이션 수집"""
    items: list[dict[str, str]] = []
    seen_log_nos: set[str] = set()

    for page in range(1, max_pages + 1):
        url = (
            "https://blog.naver.com/PostTitleListAsync.naver"
            f"?blogId={urllib.parse.quote(blog_id)}&viewdate=&currentPage={page}"
            "&categoryNo=0&parentCategoryNo=0&countPerPage=30"
        )
        try:
            raw = fetch_url_bytes(url, timeout=15).decode("utf-8", errors="replace").replace("\\'", "'")
            data = json.loads(raw)
        except Exception as exc:  # noqa: BLE001
            logger.warning("블로그 전체 목록 %d페이지 조회 실패(%s) — 중단합니다.", page, exc)
            break

        post_list = data.get("postList") or []
        if not post_list:
            break

        new_count = 0
        for p in post_list:
            log_no = str(p.get("logNo") or "").strip()
            if not log_no or log_no in seen_log_nos:
                continue
            seen_log_nos.add(log_no)
            new_count += 1
            title = html.unescape(urllib.parse.unquote_plus(str(p.get("title") or "")))
            add_date = str(p.get("addDate") or "")
            m_dt = re.match(r"(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})", add_date)
            iso_date = f"{m_dt.group(1)}-{int(m_dt.group(2)):02d}-{int(m_dt.group(3)):02d}" if m_dt else dt.date.today().isoformat()
            blog_url = f"https://blog.naver.com/{blog_id}/{log_no}"
            items.append({
                "title": title,
                "rawLink": blog_url,
                "blogUrl": blog_url,
                "publishedDate": iso_date,
                "description": "",
                "category": "",
            })

        total_count = int(data.get("totalCount") or 0)
        if len(items) >= total_count or new_count == 0:
            break

    return items


class _NaverMobileTextExtractor(HTMLParser):
    BLOCK_TAGS = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "td", "th"}
    SKIP_TAGS = {"script", "style", "noscript", "svg", "iframe", "button"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_main = False
        self._main_depth = 0
        self.main_chunks: list[str] = []
        self.fallback_chunks: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_l = tag.lower()
        if tag_l in self.SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return

        attr_map = {k.lower(): (v or "") for k, v in attrs}
        cls = attr_map.get("class", "")
        el_id = attr_map.get("id", "")

        if not self._in_main and (
            "se-main-container" in cls
            or "post_ct" in cls
            or el_id in {"postViewArea", "_postViewArea"}
        ):
            self._in_main = True
            self._main_depth = 1
        elif self._in_main:
            self._main_depth += 1

        if tag_l in self.BLOCK_TAGS:
            if self._in_main:
                self.main_chunks.append("\n")
            self.fallback_chunks.append("\n")

    def handle_endtag(self, tag: str) -> None:
        tag_l = tag.lower()
        if tag_l in self.SKIP_TAGS:
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if self._skip_depth > 0:
            return

        if self._in_main:
            self._main_depth -= 1
            if self._main_depth <= 0:
                self._in_main = False
                self._main_depth = 0

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        cleaned = data.replace("\u200b", "").replace("\xa0", " ")
        if self._in_main:
            self.main_chunks.append(cleaned)
        self.fallback_chunks.append(cleaned)

    def get_text(self) -> str:
        raw = "".join(self.main_chunks) if self.main_chunks else "".join(self.fallback_chunks)
        lines = [re.sub(r"[ \t]+", " ", line).strip() for line in raw.splitlines()]
        return "\n".join(line for line in lines if line)


def extract_mobile_post_text(html_content: str) -> str:
    extractor = _NaverMobileTextExtractor()
    extractor.feed(html_content)
    extractor.close()
    return extractor.get_text()


def fetch_mobile_post_text(blog_url: str, timeout: int = 15) -> str | None:
    """모바일 네이버 블로그 본문 안전 추출 (네트워크/차단 실패 시 예외 전파 없이 로그만 남김)"""
    mobile_url = to_mobile_naver_url(blog_url)
    try:
        raw_bytes = fetch_url_bytes(mobile_url, timeout=timeout)
        html_text = raw_bytes.decode("utf-8", errors="replace")
        body_text = extract_mobile_post_text(html_text)
        if len(body_text) < 30:
            logger.warning("본문 텍스트가 지나치게 짧거나 차단 페이지일 수 있습니다 (%d자): %s", len(body_text), mobile_url)
            return None
        return body_text
    except urllib.error.HTTPError as exc:
        logger.warning("모바일 본문 HTTP 오류(%s) — 건너뜁니다: %s", exc.code, mobile_url)
        return None
    except (urllib.error.URLError, TimeoutError) as exc:
        logger.warning("모바일 본문 네트워크/타임아웃 오류(%s) — 건너뜁니다: %s", exc, mobile_url)
        return None
    except Exception as exc:  # noqa: BLE001
        logger.warning("모바일 본문 추출 예기치 않은 오류(%s) — 건너뜁니다: %s", exc, mobile_url)
        return None


def load_json_file(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    if not path.exists():
        return json.loads(json.dumps(default))
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def save_json_file(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")


def _strip_review_meta(record: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in record.items() if k != "_review"}


def run_sync(
    rss_url: str = DEFAULT_RSS_URL,
    lots_path: Path = DEFAULT_LOTS_PATH,
    pending_path: Path = DEFAULT_PENDING_PATH,
    limit: int = 10,
    all_posts: bool = False,
    dry_run: bool = False,
    auto_publish: bool = False,
    backfill: bool = False,
    blog_id: str = DEFAULT_BLOG_ID,
    request_post_url: str = "",
    rss_xml_override: bytes | None = None,
    post_fetcher=fetch_mobile_post_text,
) -> dict[str, Any]:
    """RSS(및 선택적 전체 글 목록) 동기화 메인 파이프라인"""
    lots_data = load_json_file(
        lots_path,
        {
            "schemaVersion": "2.1.0",
            "sourceBlog": {
                "name": "그로비트 GROVIT",
                "url": f"https://blog.naver.com/{blog_id}",
                "rssUrl": rss_url,
                "requestPostUrl": "",
            },
            "destinations": [],
            "lots": [],
        },
    )
    lots_data.setdefault(
        "sourceBlog",
        {
            "name": "그로비트 GROVIT",
            "url": f"https://blog.naver.com/{blog_id}",
            "rssUrl": rss_url,
            "requestPostUrl": "",
        },
    )
    pending_data = load_json_file(
        pending_path,
        {"schemaVersion": "2.1.0", "lastSyncedAt": None, "pending": []},
    )

    existing_urls = {
        normalize_naver_blog_url(item.get("blogUrl", ""))
        for item in lots_data.get("lots", [])
        if item.get("blogUrl") and not item.get("isSample")
    }
    pending_urls = {
        normalize_naver_blog_url(item.get("blogUrl", ""))
        for item in pending_data.get("pending", [])
        if item.get("blogUrl")
    }
    known_urls = existing_urls if auto_publish else (existing_urls | pending_urls)

    # 1. RSS 수집 (+ backfill 시 전체 글 목록 병합)
    try:
        xml_bytes = rss_xml_override if rss_xml_override is not None else fetch_url_bytes(rss_url, timeout=15)
        rss_items = parse_rss_xml(xml_bytes)
        logger.info("RSS 피드에서 %d개의 최신 글을 확인했습니다.", len(rss_items))
    except Exception as exc:  # noqa: BLE001
        logger.error("RSS 피드 수집/파싱 실패(%s): %s", rss_url, exc)
        return {"ok": False, "added": 0, "skipped": 0, "failed": 0, "error": str(exc)}

    combined_items = list(rss_items)
    if backfill and rss_xml_override is None:
        archive_items = fetch_blog_archive_posts(blog_id=blog_id)
        seen_urls = {it["blogUrl"] for it in combined_items}
        for arch in archive_items:
            if arch["blogUrl"] not in seen_urls:
                combined_items.append(arch)
                seen_urls.add(arch["blogUrl"])
        logger.info("전체 목록 백필 병합 후 총 %d개 글을 확인했습니다.", len(combined_items))

    # 2. 블로그 소개·댓글 요청 공지글 자동 감지 (또는 명시적 URL 지정 반영)
    detected_request_url = normalize_naver_blog_url(request_post_url) if request_post_url.strip() else ""
    if not detected_request_url:
        for item in combined_items:
            if is_intro_request_post(item["title"], item.get("description", "")):
                detected_request_url = item["blogUrl"]
                logger.info("계산기 소개·장소 요청 글 자동 감지: %s (%s)", item["title"], detected_request_url)
                break

    current_request_url = normalize_naver_blog_url(lots_data["sourceBlog"].get("requestPostUrl", ""))
    request_url_changed = bool(detected_request_url and detected_request_url != current_request_url)
    should_apply_request_url = request_url_changed and (auto_publish or bool(request_post_url.strip()))

    # 3. 신규 주차장 글 필터링
    candidates: list[dict[str, str]] = []
    for item in combined_items:
        url = item["blogUrl"]
        if url in known_urls:
            continue
        if is_intro_request_post(item["title"], item.get("description", "")):
            continue
        if not all_posts and not is_parking_post(item["title"], item["description"], item["category"]):
            continue
        candidates.append(item)

    if limit > 0:
        candidates = candidates[:limit]

    logger.info("신규 주차장 후보 글: %d건", len(candidates))

    added_lots: list[dict[str, Any]] = []
    added_destinations: list[dict[str, Any]] = []
    failed_count = 0

    for item in candidates:
        logger.info("본문 수집 시도: %s (%s)", item["title"], item["blogUrl"])
        body_text = post_fetcher(item["blogUrl"])
        if not body_text:
            failed_count += 1
            continue

        bundle = parse_parking_post_bundle(
            title=item["title"],
            body_text=body_text,
            blog_url=item["blogUrl"],
            last_updated=item["publishedDate"],
        )
        dest = bundle["destination"]
        lots = bundle["lots"]
        added_destinations.append(dest)
        added_lots.extend(lots)
        logger.info(
            "파싱 완료 [%s]: 목적지=%s / 추출 주차장=%d곳",
            lots[0]["_review"]["extractionMethod"],
            dest["name"],
            len(lots),
        )

    lots_dirty = False

    if added_lots and not dry_run:
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")

        # 검토용 pending-review.json 기록 (중복 id 제외)
        existing_pending_ids = {p.get("id") for p in pending_data.get("pending", [])}
        new_pending = [rec for rec in added_lots if rec["id"] not in existing_pending_ids]
        if new_pending:
            pending_data["pending"] = list(pending_data.get("pending", [])) + new_pending
            pending_data["lastSyncedAt"] = now_iso
            save_json_file(pending_path, pending_data)
            logger.info("%s에 신규 초안 %d건을 기록했습니다.", pending_path, len(new_pending))

        # auto_publish=True이면 parking-lots.json에도 즉시 추가 (라이브 앱 자동 업데이트)
        if auto_publish:
            dest_list = list(lots_data.get("destinations", []))
            existing_dest_names = {d.get("name") for d in dest_list}
            for dest in added_destinations:
                if dest["name"] not in existing_dest_names:
                    dest_list.insert(0, dest)
                    existing_dest_names.add(dest["name"])

            live_lots = list(lots_data.get("lots", []))
            existing_lot_ids = {l.get("id") for l in live_lots}
            for rec in added_lots:
                if rec["id"] not in existing_lot_ids:
                    live_lots.insert(0, _strip_review_meta(rec))
                    existing_lot_ids.add(rec["id"])

            lots_data["destinations"] = dest_list
            lots_data["lots"] = live_lots
            lots_dirty = True
            logger.info(
                "[AUTO-PUBLISH] %s에 신규 목적지 %d곳 · 주차장 %d곳을 자동 반영했습니다.",
                lots_path,
                len(added_destinations),
                len(added_lots),
            )

    if should_apply_request_url and not dry_run:
        lots_data["sourceBlog"]["requestPostUrl"] = detected_request_url
        lots_dirty = True
        logger.info("블로그 소개·장소 요청 글 링크를 연결했습니다: %s", detected_request_url)

    if lots_dirty and not dry_run:
        lots_data["updatedAt"] = dt.date.today().isoformat()
        save_json_file(lots_path, lots_data)
    elif dry_run:
        logger.info(
            "[DRY-RUN] 파일 저장을 건너뜁니다. (신규 파싱 %d곳, 요청글 변경=%s)",
            len(added_lots),
            should_apply_request_url,
        )
    elif not added_lots and not should_apply_request_url:
        logger.info("새로 추가된 주차장 글이 없습니다.")

    return {
        "ok": True,
        "totalRss": len(combined_items),
        "candidates": len(candidates),
        "added": len(added_lots),
        "addedDestinations": len(added_destinations),
        "failed": failed_count,
        "requestPostUrlUpdated": should_apply_request_url,
        "requestPostUrl": lots_data["sourceBlog"].get("requestPostUrl", ""),
        "records": added_lots,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="그로비트 GROVIT 네이버 블로그 주차장 자동 동기화")
    ap.add_argument("--rss-url", default=os.environ.get("BLOG_RSS_URL", DEFAULT_RSS_URL), help="네이버 블로그 RSS URL")
    ap.add_argument("--blog-id", default=os.environ.get("BLOG_ID", DEFAULT_BLOG_ID), help="네이버 블로그 ID")
    ap.add_argument("--limit", type=int, default=10, help="1회 실행당 최대 처리 글 수")
    ap.add_argument("--all-posts", action="store_true", help="주차 키워드 필터 없이 모든 새 글 처리")
    ap.add_argument("--backfill", action="store_true", help="RSS 외 전체 블로그 글 목록까지 백필 조회")
    ap.add_argument("--auto-publish", action="store_true", help="신규 추출 주차장을 data/parking-lots.json에 즉시 반영")
    ap.add_argument("--set-request-url", default="", help="블로그 소개·장소 요청 글 URL을 sourceBlog.requestPostUrl에 직접 연결")
    ap.add_argument("--dry-run", action="store_true", help="파일에 쓰지 않고 콘솔 미리보기만 실행")
    args = ap.parse_args()

    result = run_sync(
        rss_url=args.rss_url,
        blog_id=args.blog_id,
        limit=args.limit,
        all_posts=args.all_posts,
        backfill=args.backfill,
        auto_publish=args.auto_publish,
        request_post_url=args.set_request_url,
        dry_run=args.dry_run,
    )
    if args.dry_run and result.get("records"):
        print(json.dumps(result["records"], ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())

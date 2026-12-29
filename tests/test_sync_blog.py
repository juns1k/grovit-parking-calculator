import json
import sys
import tempfile
import unittest
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "scripts"))

import parser as parking_parser  # noqa: E402
import sync_blog  # noqa: E402


SAMPLE_RSS_XML = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>그로비트 GROVIT</title>
    <item>
      <title><![CDATA[서울대공원 주차장 요금 할인 총정리 (무료 주차 꿀팁)]]></title>
      <link>https://blog.naver.com/spaec04/2249990001?fromRss=true&amp;trackingCode=rss</link>
      <pubDate>Fri, 25 Dec 2026 09:00:00 +0900</pubDate>
      <description><![CDATA[경기 과천시 서울대공원 주차비 및 경차·저공해·다자녀 할인 정보]]></description>
      <category><![CDATA[주차정보]]></category>
    </item>
    <item>
      <title><![CDATA[잠깐 세웠는데 과태료 날아오는 주차 구역 4곳]]></title>
      <link>https://blog.naver.com/spaec04/2249990002?fromRss=true</link>
      <pubDate>Thu, 24 Dec 2026 09:00:00 +0900</pubDate>
      <description><![CDATA[불법 주정차 과태료 주의]]></description>
      <category><![CDATA[자동차]]></category>
    </item>
    <item>
      <title><![CDATA[이미 등록된 올림픽공원 주차장 요금]]></title>
      <link>https://blog.naver.com/spaec04/2231110000?fromRss=true</link>
      <pubDate>Tue, 22 Dec 2026 09:00:00 +0900</pubDate>
      <description><![CDATA[올림픽공원 주차장 안내]]></description>
    </item>
  </channel>
</rss>
""".encode("utf-8")

SAMPLE_MOBILE_HTML = """
<!doctype html>
<html lang="ko">
<head><title>서울대공원 주차</title><script>var ignore = "100원";</script></head>
<body>
  <header>네이버 블로그 헤더</header>
  <div class="se-main-container">
    <p>경기 과천시 서울대공원 주차장 최신 요금 안내입니다.</p>
    <p>무료 회차 15분 이내 출차 시 무료입니다.</p>
    <p>기본 2시간 4,000원, 추가 30분당 1,500원이며 일 최대 1만원입니다.</p>
    <p>경차 50% 할인, 저공해 1·2종 50% 할인, 다자녀 50% 감면이 가능하며 중복 할인은 불가합니다.</p>
    <p>꿀팁: 카카오T 모바일 정산 시 사전 할인 혜택을 받을 수 있습니다.</p>
  </div>
</body>
</html>
"""


class TestSyncBlogPipeline(unittest.TestCase):
    def test_url_normalization(self):
        self.assertEqual(
            sync_blog.normalize_naver_blog_url("https://blog.naver.com/spaec04/2249990001?fromRss=true&trackingCode=rss"),
            "https://blog.naver.com/spaec04/2249990001",
        )
        self.assertEqual(
            sync_blog.normalize_naver_blog_url("https://m.blog.naver.com/PostView.naver?blogId=spaec04&logNo=2249990001"),
            "https://blog.naver.com/spaec04/2249990001",
        )

    def test_mobile_html_extraction_and_bundle_parser(self):
        body_text = sync_blog.extract_mobile_post_text(SAMPLE_MOBILE_HTML)
        self.assertNotIn("var ignore", body_text)

        bundle = parking_parser.parse_parking_post_bundle(
            title="서울대공원 주차장 요금 할인 총정리",
            body_text=body_text,
            blog_url="https://blog.naver.com/spaec04/2249990001",
            last_updated="2026-12-25",
            gemini_api_key="",
        )
        self.assertEqual(bundle["destination"]["name"], "서울대공원")
        self.assertEqual(bundle["destination"]["category"], "레저·테마파크")
        self.assertEqual(bundle["destination"]["region"], "경기 과천시")
        record = bundle["lots"][0]
        self.assertEqual(record["destinations"], ["서울대공원"])
        self.assertEqual(record["freeMinutes"], 15)
        self.assertEqual(record["rates"]["weekday"]["baseMinutes"], 120)
        self.assertEqual(record["rates"]["weekday"]["baseFee"], 4000)
        self.assertEqual(record["rates"]["weekday"]["unitMinutes"], 30)
        self.assertEqual(record["rates"]["weekday"]["unitFee"], 1500)
        self.assertEqual(record["rates"]["weekday"]["dailyMax"], 10000)

    def test_auto_publish_updates_parking_lots_and_destinations(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            lots_path = tmp_dir / "parking-lots.json"
            pending_path = tmp_dir / "pending-review.json"

            lots_path.write_text(
                json.dumps({
                    "schemaVersion": "2.0.0",
                    "destinations": [{"id": "olympic", "name": "올림픽공원", "category": "공원", "region": "서울 송파구", "aliases": []}],
                    "lots": [
                        {
                            "id": "olympic-park",
                            "name": "올림픽공원",
                            "destinations": ["올림픽공원"],
                            "blogUrl": "https://blog.naver.com/spaec04/2231110000",
                            "isSample": False,
                            "verified": True,
                        }
                    ],
                }, ensure_ascii=False),
                encoding="utf-8",
            )
            pending_path.write_text(
                json.dumps({"schemaVersion": "2.0.0", "lastSyncedAt": None, "pending": []}),
                encoding="utf-8",
            )

            def fake_fetcher(_url: str) -> str:
                return sync_blog.extract_mobile_post_text(SAMPLE_MOBILE_HTML)

            summary = sync_blog.run_sync(
                lots_path=lots_path,
                pending_path=pending_path,
                auto_publish=True,
                rss_xml_override=SAMPLE_RSS_XML,
                post_fetcher=fake_fetcher,
            )
            self.assertTrue(summary["ok"])
            self.assertEqual(summary["candidates"], 1)  # 과태료 글 + 기등록 글 제외
            self.assertEqual(summary["added"], 1)

            live = json.loads(lots_path.read_text(encoding="utf-8"))
            self.assertEqual(len(live["destinations"]), 2)
            self.assertEqual(live["destinations"][0]["name"], "서울대공원")
            self.assertEqual(len(live["lots"]), 2)
            self.assertEqual(live["lots"][0]["autoSynced"], True)
            self.assertNotIn("_review", live["lots"][0])

            # 재실행 시 이미 parking-lots.json에 반영되었으므로 0건
            summary2 = sync_blog.run_sync(
                lots_path=lots_path,
                pending_path=pending_path,
                auto_publish=True,
                rss_xml_override=SAMPLE_RSS_XML,
                post_fetcher=fake_fetcher,
            )
            self.assertEqual(summary2["added"], 0)

    def test_non_parking_car_tips_filtered_out(self):
        for non_guide in [
            "겨울철 배터리 방전 대비 점프스타터·공기압 주입기 고르는 법",
            "잠깐 세웠는데 과태료 날아오는 주차 구역 4곳",
            "눈 맞은 차 지하주차장 넣기 전, 딱 3가지만",
            "주차할 때 'P단 먼저' vs '사이드브레이크 먼저'?",
        ]:
            self.assertFalse(sync_blog.is_parking_post(title=non_guide, category="자동차"))

        for guide in [
            "서울대공원 주차장 요금 총정리 2026",
            "에버랜드 주차장 무료 꿀팁·셔틀 대안 비교",
            "지산스키장 주차비 할인 정리",
        ]:
            self.assertTrue(sync_blog.is_parking_post(title=guide, category="자동차"))

    def test_intro_post_auto_links_request_url_without_parsing_as_lot(self):
        intro_rss = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>그로비트 GROVIT</title>
    <item>
      <title><![CDATA[그로비트 주차장 요금·할인 계산기 무료 공개! 추가 원하는 장소 댓글로 요청하세요]]></title>
      <link>https://blog.naver.com/spaec04/2249998888?fromRss=true</link>
      <pubDate>Tue, 29 Dec 2026 14:00:00 +0900</pubDate>
      <description><![CDATA[https://juns1k.github.io/grovit-parking-calculator/ 에서 1·2·3순위 주차장을 비교해 보세요.]]></description>
      <category><![CDATA[공지]]></category>
    </item>
    <item>
      <title><![CDATA[지산스키장 주차장 요금 총정리 2026]]></title>
      <link>https://blog.naver.com/spaec04/2249997777?fromRss=true</link>
      <pubDate>Tue, 29 Dec 2026 12:00:00 +0900</pubDate>
      <description><![CDATA[지산스키장 주차비 안내 (계산기: https://juns1k.github.io/grovit-parking-calculator/)]]></description>
      <category><![CDATA[주차정보]]></category>
    </item>
  </channel>
</rss>
""".encode("utf-8")

        self.assertTrue(
            sync_blog.is_intro_request_post(
                "그로비트 주차장 요금·할인 계산기 무료 공개! 추가 원하는 장소 댓글로 요청하세요"
            )
        )
        self.assertFalse(
            sync_blog.is_parking_post(
                "그로비트 주차장 요금·할인 계산기 무료 공개! 추가 원하는 장소 댓글로 요청하세요",
                category="주차정보",
            )
        )
        # 일반 주차장 글 하단에 계산기 URL이 있어도 소개글로 오인하지 않고 정상 주차장 글로 인식
        self.assertFalse(
            sync_blog.is_intro_request_post(
                "지산스키장 주차장 요금 총정리 2026",
                "지산스키장 주차비 안내 (계산기: https://juns1k.github.io/grovit-parking-calculator/)",
            )
        )
        self.assertTrue(sync_blog.is_parking_post("지산스키장 주차장 요금 총정리 2026", category="주차정보"))

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            lots_path = tmp_dir / "parking-lots.json"
            pending_path = tmp_dir / "pending-review.json"
            lots_path.write_text(
                json.dumps({
                    "schemaVersion": "2.1.0",
                    "sourceBlog": {
                        "name": "그로비트 GROVIT",
                        "url": "https://blog.naver.com/spaec04",
                        "rssUrl": "https://rss.blog.naver.com/spaec04.xml",
                        "requestPostUrl": "",
                    },
                    "destinations": [],
                    "lots": [],
                }, ensure_ascii=False),
                encoding="utf-8",
            )
            pending_path.write_text(
                json.dumps({"schemaVersion": "2.1.0", "lastSyncedAt": None, "pending": []}),
                encoding="utf-8",
            )

            summary = sync_blog.run_sync(
                lots_path=lots_path,
                pending_path=pending_path,
                auto_publish=True,
                rss_xml_override=intro_rss,
                post_fetcher=lambda _u: sync_blog.extract_mobile_post_text(SAMPLE_MOBILE_HTML),
            )
            self.assertTrue(summary["ok"])
            self.assertTrue(summary["requestPostUrlUpdated"])
            self.assertEqual(summary["requestPostUrl"], "https://blog.naver.com/spaec04/2249998888")
            self.assertEqual(summary["candidates"], 1)  # 소개글 제외, 지산스키장 1건만 주차장 파싱

            live = json.loads(lots_path.read_text(encoding="utf-8"))
            self.assertEqual(live["sourceBlog"]["requestPostUrl"], "https://blog.naver.com/spaec04/2249998888")
            self.assertEqual(len(live["lots"]), 1)

            # 명시적 --set-request-url 테스트
            summary_manual = sync_blog.run_sync(
                lots_path=lots_path,
                pending_path=pending_path,
                auto_publish=False,
                request_post_url="https://m.blog.naver.com/spaec04/2249999999?fromRss=true",
                rss_xml_override=intro_rss,
                post_fetcher=lambda _u: sync_blog.extract_mobile_post_text(SAMPLE_MOBILE_HTML),
            )
            self.assertTrue(summary_manual["requestPostUrlUpdated"])
            self.assertEqual(summary_manual["requestPostUrl"], "https://blog.naver.com/spaec04/2249999999")


if __name__ == "__main__":
    unittest.main()

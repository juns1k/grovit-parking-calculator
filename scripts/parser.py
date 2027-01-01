#!/usr/bin/env python3
"""
네이버 블로그 본문 텍스트 -> parking-lots.json 스키마(목적지 + 다중 후보 주차장) 변환 파서 모듈

1) GEMINI_API_KEY가 설정된 경우:
   공식 Gemini Interactions API (기본 모델: gemini-helium)의 Structured Output을 호출해
   블로그 글 1편에 소개된 '목적지 메타데이터'와 '메인 + 인근 공영·대안 주차장 목록(최대 5곳)'을
   1·2·3순위 비교 가능한 구조로 한 번에 추출합니다.
2) GEMINI_API_KEY가 없거나 API 호출이 실패한 경우:
   정규식(Regex) 기반 추출기로 메인 주차장 정보와 원문 발췌(rawExcerpt)를 안전하게 생성합니다.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import os
import re
import urllib.request
from typing import Any

logger = logging.getLogger(__name__)

VALID_CATEGORIES = ("쇼핑몰", "도심·명소", "공항", "기차역", "공영·환승", "병원", "컨벤션", "공연·전시", "공원", "레저·테마파크", "기타")
VALID_DISCOUNT_TYPES = ("percent", "freeMinutes", "fixed", "flatCap", "freeThenPercent")
VALID_POLICIES = ("highest_only", "stackable")
VALID_ROLES = ("main", "public", "alt")
VALID_BENEFIT_TAGS = (
    "compact",
    "low_emission_12",
    "low_emission_3",
    "ev_charge",
    "multichild_2",
    "multichild_3",
    "disabled",
    "veteran",
    "pregnant",
    "medical_visit",
    "inpatient_caregiver",
    "movie_culture",
    "shop_30k",
    "shop_100k",
    "shop_150k",
    "dept_app",
    "train_ticket",
    "transit_transfer",
    "parking_app",
)

# Gemini Interactions API Structured Output용 멀티-주차장 번들 JSON Schema
PARKING_BUNDLE_RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "destination": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "대표 방문 장소명 (예: 서울대공원, 에버랜드, 지산스키장, 삼성서울병원)"},
                "category": {"type": "string", "enum": list(VALID_CATEGORIES)},
                "region": {"type": "string", "description": "시/구 단위 지역명 (예: 경기 과천시, 경기 용인시)"},
                "aliases": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "사용자가 검색할 만한 연관 키워드/별칭 2~5개",
                },
            },
            "required": ["name", "category", "region", "aliases"],
        },
        "lots": {
            "type": "array",
            "description": "글에 비교 소개된 메인 주차장 및 인근 공영·대안 주차장 목록 (1~5곳)",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "주차장 공식 명칭"},
                    "role": {"type": "string", "enum": list(VALID_ROLES), "description": "main=대표/본관, public=공영, alt=대안/민영"},
                    "walkMinutes": {"type": "integer", "description": "목적지까지 예상 도보/이동 시간(분), 직결이면 0"},
                    "distanceNote": {"type": "string", "description": "거리·동선 한 줄 요약"},
                    "address": {"type": "string", "description": "도로명/지번 주소 (없으면 빈 문자열)"},
                    "caution": {"type": "string", "description": "높이제한·폐쇄·운영시간 등 주의사항 (없으면 빈 문자열)"},
                    "heightLimitMeters": {"type": "number", "description": "차량 높이 제한(m). 명시 없으면 0"},
                    "freeMinutes": {"type": "integer", "description": "무료 회차 시간(분)"},
                    "rates": {
                        "type": "object",
                        "properties": {
                            "weekday": {
                                "type": "object",
                                "properties": {
                                    "baseMinutes": {"type": "integer"},
                                    "baseFee": {"type": "integer"},
                                    "unitMinutes": {"type": "integer"},
                                    "unitFee": {"type": "integer"},
                                    "dailyMax": {"type": "integer"},
                                },
                                "required": ["baseMinutes", "baseFee", "unitMinutes", "unitFee", "dailyMax"],
                            },
                            "weekend": {
                                "type": "object",
                                "properties": {
                                    "baseMinutes": {"type": "integer"},
                                    "baseFee": {"type": "integer"},
                                    "unitMinutes": {"type": "integer"},
                                    "unitFee": {"type": "integer"},
                                    "dailyMax": {"type": "integer"},
                                },
                                "required": ["baseMinutes", "baseFee", "unitMinutes", "unitFee", "dailyMax"],
                            },
                        },
                        "required": ["weekday", "weekend"],
                    },
                    "discounts": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "code": {"type": "string"},
                                "label": {"type": "string"},
                                "type": {"type": "string", "enum": list(VALID_DISCOUNT_TYPES)},
                                "value": {"type": "integer"},
                                "capMinutes": {"type": "integer", "description": "flatCap일 때 적용 시간(분), 1일권은 1440"},
                                "freeMinutes": {"type": "integer", "description": "freeThenPercent일 때 선행 무료 시간(분)"},
                                "benefitTag": {"type": "string", "enum": list(VALID_BENEFIT_TAGS)},
                                "note": {"type": "string"},
                            },
                            "required": ["code", "label", "type", "value", "benefitTag", "note"],
                        },
                    },
                    "discountPolicy": {"type": "string", "enum": list(VALID_POLICIES)},
                    "tips": {"type": "array", "items": {"type": "string"}},
                },
                "required": [
                    "name",
                    "role",
                    "walkMinutes",
                    "distanceNote",
                    "freeMinutes",
                    "rates",
                    "discounts",
                    "discountPolicy",
                    "tips",
                ],
            },
        },
    },
    "required": ["destination", "lots"],
}

SYSTEM_INSTRUCTION = (
    "당신은 한국 주차장 요금·비교 안내 블로그 글을 정형 JSON으로 추출하는 데이터 분석가입니다. "
    "글에 소개된 메인 주차장뿐 아니라 비교 표나 본문에 등장하는 인근 공영주차장·대안 주차장(최대 5곳)을 "
    "모두 별도 lot 객체로 추출해 사용자가 1·2·3순위를 비교할 수 있게 만들어 주세요. "
    "본문에 없는 요금이나 할인을 임의로 지어내지 말고, 평일/주말 구분이 없으면 weekday와 weekend를 동일하게 채우세요. "
    "정액권(예: 3시간 4,000원, 앱 종일권 10,000원)은 type='flatCap'과 capMinutes를 사용하세요."
)


def make_lot_id(name: str, blog_url: str, suffix: int = 0) -> str:
    log_match = re.search(r"/(\d{8,})(?:[/?#]|$)", blog_url or "")
    ascii_part = re.sub(r"[^a-z0-9]+", "-", (name or "").lower()).strip("-")
    base = f"{ascii_part}-{log_match.group(1)}" if (ascii_part and log_match) else (
        f"grovit-{log_match.group(1)}" if log_match else (
            f"{ascii_part}-{hashlib.sha1(f'{name}|{blog_url}'.encode('utf-8')).hexdigest()[:8]}"
            if ascii_part
            else f"grovit-{hashlib.sha1(f'{name}|{blog_url}'.encode('utf-8')).hexdigest()[:8]}"
        )
    )
    return f"{base}-{suffix}" if suffix > 0 else base


def parse_korean_money(raw: str) -> int:
    if not raw:
        return 0
    s = raw.replace(",", "").replace(" ", "").strip()
    m_mix = re.search(r"(\d+(?:\.\d+)?)만(?:(\d+)천|(\d+))?", s)
    if m_mix:
        total = int(round(float(m_mix.group(1)) * 10000))
        if m_mix.group(2):
            total += int(m_mix.group(2)) * 1000
        elif m_mix.group(3):
            total += int(m_mix.group(3))
        return total
    m_cheon = re.search(r"(\d+(?:\.\d+)?)천", s)
    if m_cheon:
        return int(round(float(m_cheon.group(1)) * 1000))
    m_num = re.search(r"(\d+)", s)
    return int(m_num.group(1)) if m_num else 0


def parse_duration_to_minutes(amount_str: str, unit_str: str) -> int:
    try:
        val = float(amount_str)
    except ValueError:
        return 0
    return int(round(val * 60)) if "시간" in unit_str else int(round(val))


def infer_category(title: str, body: str) -> str:
    combined = f"{title} {body[:400]}"
    rules = [
        ("병원", r"병원|의료원|클리닉|의원|메디컬|서울아산|삼성서울|세브란스|서울대병원"),
        ("공항", r"공항|여객터미널|김포공항|인천공항|김해공항|제주공항"),
        ("기차역", r"KTX|SRT|용산역|수서역|서울역|광명역|기차역"),
        ("레저·테마파크", r"에버랜드|롯데월드|서울대공원|스키장|지산|곤지암|비발디|워터파크|리조트|동물원|놀이공원"),
        ("쇼핑몰", r"스타필드|백화점|아울렛|쇼핑몰|롯데몰|더현대|타임스퀘어|코엑스|이케아|마트"),
        ("공연·전시", r"아레나|체육관|예술의전당|미술관|콘서트|공연장|블루스퀘어|박물관"),
        ("컨벤션", r"컨벤션|킨텍스|벡스코|세텍|SETEC|aT센터|전시장|엑스코|송도컨벤시아"),
        ("공원", r"공원|수목원|한강|서울숲|올림픽공원|어린이대공원|식물원"),
        ("도심·명소", r"성수동|연남동|홍대|한남동|익선동|인사동|광화문|서촌|강남역|명동|여의도|DDP"),
    ]
    for category, pattern in rules:
        if re.search(pattern, combined, re.IGNORECASE):
            return category
    return "기타"


def infer_region(title: str, body: str) -> str:
    combined = f"{title}\n{body[:800]}"
    m_full = re.search(
        r"(서울|경기|인천|부산|대구|대전|광주|울산|세종|제주|강원|충북|충남|전북|전남|경북|경남)"
        r"(?:특별시|광역시|특별자치시|특별자치도|도)?\s*([가-힣]{1,6}(?:시|구|군))",
        combined,
    )
    if m_full:
        return f"{m_full.group(1)} {m_full.group(2)}"

    region_hints = {
        "송도": "인천 연수구",
        "김포공항": "서울 강서구",
        "인천공항": "인천 중구",
        "아산병원": "서울 송파구",
        "삼성서울병원": "서울 강남구",
        "올림픽공원": "서울 송파구",
        "스타필드 수원": "경기 수원시",
        "서울대공원": "경기 과천시",
        "에버랜드": "경기 용인시",
        "지산": "경기 이천시",
        "곤지암": "경기 광주시",
        "코엑스": "서울 강남구",
        "킨텍스": "경기 고양시",
        "성수": "서울 성동구",
    }
    for key, region in region_hints.items():
        if key in combined:
            return region
    return ""


def infer_parking_name(title: str) -> str:
    cleaned = re.sub(r"\[[^\]]*\]|\([^\)]*\)", " ", title or "")
    cleaned = re.sub(
        r"(?:20\d{2}년?|주차장|주차\s*요금|주차비|할인|무료\s*주차|꿀팁|총정리|정리|가이드|위치|입구|완벽|최신|방법).*",
        "",
        cleaned,
    )
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" -|:·,｜")
    return cleaned if len(cleaned) >= 2 else (title or "신규 주차장").strip()


def strip_related_posts_section(text: str) -> str:
    cut_patterns = [
        r"\n\s*(?:함께\s*(?:읽으면|보면)\s*좋은\s*글|관련\s*글|추천\s*글|이\s*블로그의\s*다른\s*글|이전\s*글\s*보기)\b",
        r"\n\s*#\S+\s+#\S+",
    ]
    cleaned = text
    for pat in cut_patterns:
        m = re.search(pat, cleaned)
        if m and m.start() > 120:
            cleaned = cleaned[:m.start()]
    return cleaned


def _extract_rate_from_text(text: str) -> tuple[int, dict[str, int], list[str]]:
    warnings: list[str] = []
    compact = re.sub(r"\s+", " ", text)

    free_minutes = 0
    for pat in [
        r"(?:회차|무료\s*회차)[^0-9]{0,12}(\d+)\s*(시간|분)",
        r"입차\s*후\s*(\d+)\s*(시간|분)\s*(?:이내|미만)?\s*무료",
        r"(\d+)\s*(시간|분)\s*이내\s*(?:출차\s*시\s*)?(?:회차\s*)?무료",
    ]:
        m = re.search(pat, compact)
        if m:
            free_minutes = parse_duration_to_minutes(m.group(1), m.group(2))
            break

    base_minutes = 30
    base_fee = 0
    found_base = False

    m_base_free = re.search(r"(?:최초|기본|입차\s*후)\s*(\d+(?:\.\d+)?)\s*(시간|분)\s*무료", compact)
    m_base_paid = re.search(
        r"(?:기본|최초)\s*(?:요금\s*)?(\d+(?:\.\d+)?)\s*(시간|분)\s*(?:당|기준|이내)?\s*[:\-]?\s*(\d[\d,.]*(?:\s*만(?:\s*\d+천)?|\s*천)?\s*원)",
        compact,
    )
    if m_base_paid:
        base_minutes = parse_duration_to_minutes(m_base_paid.group(1), m_base_paid.group(2))
        base_fee = parse_korean_money(m_base_paid.group(3))
        found_base = True
    elif m_base_free:
        base_minutes = parse_duration_to_minutes(m_base_free.group(1), m_base_free.group(2))
        base_fee = 0
        found_base = True

    if not found_base:
        warnings.append("기본 시간/기본 요금을 자동 확신하지 못했습니다. 원문을 보고 확인해 주세요.")

    unit_minutes = 10
    unit_fee = 0
    found_unit = False

    for pat in [
        r"(?:추가|이후|초과)\s*(?:요금\s*)?(\d+)\s*(시간|분)\s*(?:당|마다)\s*[:\-]?\s*(\d[\d,.]*(?:\s*만|\s*천)?\s*원)",
        r"(\d+)\s*(분)\s*(?:당|마다)\s*[:\-]?\s*(\d[\d,.]*(?:\s*만|\s*천)?\s*원)",
    ]:
        m = re.search(pat, compact)
        if m:
            unit_minutes = parse_duration_to_minutes(m.group(1), m.group(2))
            unit_fee = parse_korean_money(m.group(3))
            found_unit = True
            break

    if not found_unit:
        warnings.append("추가 단위 시간/요금을 자동 확신하지 못했습니다. 원문을 보고 확인해 주세요.")

    daily_max = 0
    for pat in [
        r"(?:1일|일|하루)\s*최대\s*(?:요금)?\s*[:\-]?\s*(\d[\d,.]*(?:\s*만(?:\s*\d+천)?|\s*천)?\s*원)",
        r"최대\s*(?:요금)?\s*(?:1일|하루)\s*[:\-]?\s*(\d[\d,.]*(?:\s*만(?:\s*\d+천)?|\s*천)?\s*원)",
        r"종일\s*(?:주차)?\s*최대\s*[:\-]?\s*(\d[\d,.]*(?:\s*만(?:\s*\d+천)?|\s*천)?\s*원)",
    ]:
        m = re.search(pat, compact)
        if m:
            daily_max = parse_korean_money(m.group(1))
            break

    rate = {
        "baseMinutes": max(0, base_minutes),
        "baseFee": max(0, base_fee),
        "unitMinutes": max(1, unit_minutes),
        "unitFee": max(0, unit_fee),
        "dailyMax": max(0, daily_max),
    }
    return free_minutes, rate, warnings


def _extract_discounts_from_text(text: str) -> list[dict[str, Any]]:
    discounts: list[dict[str, Any]] = []
    seen_codes: set[str] = set()

    positive_lines = [
        line for line in text.splitlines()
        if not re.search(r"별도\s*기재가\s*없|미기재|해당\s*없|할인\s*없|미적용|지원하지\s*않", line)
    ]
    filtered_text = "\n".join(positive_lines)

    def add_discount(code: str, label: str, dtype: str, value: int, benefit_tag: str, note: str) -> None:
        if code in seen_codes or value <= 0:
            return
        seen_codes.add(code)
        discounts.append({
            "code": code,
            "label": label,
            "type": dtype,
            "value": value,
            "benefitTag": benefit_tag,
            "note": note,
        })

    percent_patterns = [
        ("compact", "경차", "compact", r"경차[^\n.]{0,30}?(\d{2})\s*%"),
        ("low_emission_12", "저공해 1·2종", "low_emission_12", r"저공해\s*(?:차량\s*)?(?:1[·,ㆍ/]?2종)?[^\n.]{0,30}?(\d{2})\s*%"),
        ("low_emission_3", "저공해 3종", "low_emission_3", r"저공해\s*3종[^\n.]{0,30}?(\d{2})\s*%"),
        ("multichild", "다자녀 가구", "multichild_2", r"다자녀[^\n.]{0,30}?(\d{2})\s*%"),
        ("disabled", "장애인·국가유공자", "disabled", r"(?:장애인|국가유공자)[^\n.]{0,30}?(\d{2})\s*%"),
    ]
    for code, label, tag, pat in percent_patterns:
        m = re.search(pat, filtered_text)
        if m:
            pct = int(m.group(1))
            if 5 <= pct <= 100:
                add_discount(code, label, "percent", pct, tag, f"본문 자동 추출 ({pct}% 감면 — 확인 필요)")

    free_patterns = [
        ("outpatient", "외래 진료·검사", "medical_visit", r"(?:외래|진료|검사)[^\n.]{0,25}?(\d+(?:\.\d+)?)\s*(시간|분)\s*무료"),
        ("movie", "영화·전시 관람", "movie_culture", r"(?:영화|메가박스|CGV|롯데시네마|전시)[^\n.]{0,25}?(\d+(?:\.\d+)?)\s*(시간|분)\s*무료"),
        ("receipt", "매장 구매 영수증", "shop_30k", r"(?:영수증|구매|이용객)[^\n.]{0,25}?(\d+(?:\.\d+)?)\s*(시간|분)\s*무료"),
    ]
    for code, label, tag, pat in free_patterns:
        m = re.search(pat, filtered_text)
        if m:
            mins = parse_duration_to_minutes(m.group(1), m.group(2))
            if mins > 0:
                add_discount(code, label, "freeMinutes", mins, tag, f"본문 자동 추출 ({mins}분 무료 — 확인 필요)")

    return discounts


def _extract_tips_from_text(text: str) -> list[str]:
    tips: list[str] = []
    for raw_line in text.splitlines():
        line = re.sub(r"^[\-\*•·\d.)\s]+", "", raw_line).strip()
        if len(line) < 12 or len(line) > 140:
            continue
        if re.search(r"꿀팁|팁|무료|추천|입구|사전\s*정산|주의|할인", line):
            if line not in tips:
                tips.append(line)
        if len(tips) >= 3:
            break
    return tips


def _call_gemini_bundle(title: str, body_text: str, api_key: str) -> dict[str, Any]:
    """공식 Gemini Interactions API(Structured Output)로 목적지 + 후보 주차장 목록 추출"""
    model_name = os.environ.get("GEMINI_MODEL", "gemini-helium").strip() or "gemini-helium"
    prompt = (
        f"블로그 글 제목: {title}\n\n"
        f"블로그 본문 (최대 10,000자):\n{body_text[:10000]}\n\n"
        "위 글에서 방문 목적지(destination)와 비교 소개된 주차장들(lots, 1~5곳)을 지정된 JSON 스키마로 정확히 추출하세요."
    )

    try:
        from google import genai  # type: ignore

        client = genai.Client(api_key=api_key)
        interaction = client.interactions.create(
            model=model_name,
            system_instruction=SYSTEM_INSTRUCTION,
            input=prompt,
            store=False,
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": PARKING_BUNDLE_RESPONSE_SCHEMA,
            },
        )
        output_text = getattr(interaction, "output_text", None)
        if not output_text:
            raise ValueError("Gemini SDK 응답에 output_text가 비어 있습니다.")
        return json.loads(output_text)
    except ImportError:
        logger.info("google-genai SDK 미설치로 공식 Interactions REST API(urllib)로 호출합니다.")

    endpoint = "https://generativelanguage.googleapis.com/v1/interactions"
    payload = {
        "model": model_name,
        "system_instruction": SYSTEM_INSTRUCTION,
        "input": prompt,
        "store": False,
        "response_format": {
            "type": "text",
            "mime_type": "application/json",
            "schema": PARKING_BUNDLE_RESPONSE_SCHEMA,
        },
    }
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=35) as resp:
        resp_data = json.loads(resp.read().decode("utf-8"))

    text_chunks: list[str] = []
    for step in resp_data.get("steps", []):
        if step.get("type") == "model_output":
            for part in step.get("content", []):
                if part.get("type") == "text" and part.get("text"):
                    text_chunks.append(part["text"])

    if not text_chunks:
        raise ValueError("Gemini REST 응답에서 model_output text를 찾지 못했습니다.")
    return json.loads("".join(text_chunks))


def _sanitize_rate(rate: Any) -> dict[str, int]:
    r = rate if isinstance(rate, dict) else {}
    return {
        "baseMinutes": max(0, int(r.get("baseMinutes") or 0)),
        "baseFee": max(0, int(r.get("baseFee") or 0)),
        "unitMinutes": max(1, int(r.get("unitMinutes") or 10)),
        "unitFee": max(0, int(r.get("unitFee") or 0)),
        "dailyMax": max(0, int(r.get("dailyMax") or 0)),
    }


def _normalize_lot_record(
    raw: dict[str, Any],
    destination_name: str,
    category: str,
    region: str,
    title: str,
    body_text: str,
    blog_url: str,
    last_updated: str,
    extraction_method: str,
    warnings: list[str],
    suffix: int = 0,
) -> dict[str, Any]:
    name = str(raw.get("name") or "").strip() or destination_name
    cat = str(raw.get("category") or category or "기타").strip()
    if cat not in VALID_CATEGORIES:
        cat = infer_category(title, body_text)

    role = str(raw.get("role") or ("main" if suffix == 0 else "alt")).strip()
    if role not in VALID_ROLES:
        role = "main" if suffix == 0 else "alt"

    rates_raw = raw.get("rates") if isinstance(raw.get("rates"), dict) else {}
    weekday = _sanitize_rate(rates_raw.get("weekday"))
    weekend = _sanitize_rate(rates_raw.get("weekend") or weekday)

    discounts_clean: list[dict[str, Any]] = []
    seen_codes: set[str] = set()
    for idx, item in enumerate(raw.get("discounts") or []):
        if not isinstance(item, dict):
            continue
        dtype = str(item.get("type") or "").strip()
        if dtype not in VALID_DISCOUNT_TYPES:
            continue
        code = re.sub(r"[^a-z0-9_]+", "_", str(item.get("code") or f"discount_{idx + 1}").lower()).strip("_")
        if not code or code in seen_codes:
            code = f"discount_{idx + 1}"
        seen_codes.add(code)

        d_obj: dict[str, Any] = {
            "code": code,
            "label": str(item.get("label") or code).strip(),
            "type": dtype,
            "value": max(0, int(item.get("value") or 0)),
            "note": str(item.get("note") or "").strip(),
        }
        btag = str(item.get("benefitTag") or "").strip()
        if btag in VALID_BENEFIT_TAGS:
            d_obj["benefitTag"] = btag
        if dtype == "flatCap":
            d_obj["capMinutes"] = max(30, int(item.get("capMinutes") or 1440))
        if dtype == "freeThenPercent":
            d_obj["freeMinutes"] = max(0, int(item.get("freeMinutes") or 60))
        discounts_clean.append(d_obj)

    policy = str(raw.get("discountPolicy") or "highest_only").strip()
    if policy not in VALID_POLICIES:
        policy = "highest_only"

    tips_clean = [str(t).strip() for t in (raw.get("tips") or []) if str(t).strip()][:5]

    record: dict[str, Any] = {
        "id": make_lot_id(name, blog_url, suffix=suffix),
        "name": name,
        "destinations": [destination_name],
        "category": cat,
        "region": str(raw.get("region") or region or "").strip(),
        "role": role,
        "walkMinutes": max(0, int(raw.get("walkMinutes") or (0 if role == "main" else 8))),
        "distanceNote": str(raw.get("distanceNote") or ("목적지 인근" if role != "main" else "대표 주차장")).strip(),
        "address": str(raw.get("address") or "").strip(),
        "caution": str(raw.get("caution") or "").strip(),
        "blogUrl": blog_url,
        "lastUpdated": last_updated,
        "verified": False,
        "isSample": False,
        "autoSynced": True,
        "freeMinutes": max(0, int(raw.get("freeMinutes") or 0)),
        "rates": {"weekday": weekday, "weekend": weekend},
        "discounts": discounts_clean,
        "discountPolicy": policy,
        "tips": tips_clean,
        "_review": {
            "extractionMethod": extraction_method,
            "sourceTitle": title,
            "extractedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            "warnings": warnings,
            "rawExcerpt": re.sub(r"\n{3,}", "\n\n", body_text).strip()[:1500],
        },
    }

    height_limit = float(raw.get("heightLimitMeters") or 0)
    if height_limit > 0:
        record["heightLimitMeters"] = height_limit
    return record


def parse_with_regex(
    title: str,
    body_text: str,
    blog_url: str,
    last_updated: str,
) -> dict[str, Any]:
    """정규식 기반 단일 주차장 추출기 (하위 호환 + 목적지 메타 포함)"""
    core_text = strip_related_posts_section(body_text)
    free_minutes, weekday_rate, warnings = _extract_rate_from_text(core_text)
    weekend_rate = dict(weekday_rate)

    m_weekend_max = re.search(
        r"(?:주말|공휴일|금[~\-]일)[^\n]{0,25}?(?:일\s*최대|1일\s*최대|최대)\s*[:\-]?\s*(\d[\d,.]*(?:\s*만(?:\s*\d+천)?|\s*천)?\s*원)",
        core_text,
    )
    if m_weekend_max:
        weekend_rate["dailyMax"] = parse_korean_money(m_weekend_max.group(1))

    discounts = _extract_discounts_from_text(core_text)
    if not discounts:
        warnings.append("할인 조건이 자동 추출되지 않았습니다. 필요 시 discounts 배열을 보완해 주세요.")

    policy = "stackable" if re.search(r"중복\s*(?:할인|적용)?\s*(?:가능|합산)", core_text) else "highest_only"
    name = infer_parking_name(title)
    category = infer_category(title, core_text)
    region = infer_region(title, core_text)
    tips = _extract_tips_from_text(core_text)

    return _normalize_lot_record(
        raw={
            "name": name,
            "category": category,
            "region": region,
            "role": "main",
            "walkMinutes": 0,
            "distanceNote": "대표 주차장 (블로그 자동 추출)",
            "freeMinutes": free_minutes,
            "rates": {"weekday": weekday_rate, "weekend": weekend_rate},
            "discounts": discounts,
            "discountPolicy": policy,
            "tips": tips,
        },
        destination_name=name,
        category=category,
        region=region,
        title=title,
        body_text=body_text,
        blog_url=blog_url,
        last_updated=last_updated,
        extraction_method="regex",
        warnings=warnings,
    )


def parse_parking_post_bundle(
    title: str,
    body_text: str,
    blog_url: str,
    last_updated: str,
    gemini_api_key: str | None = None,
) -> dict[str, Any]:
    """
    블로그 글 1편을 '목적지 메타 + 후보 주차장 목록(1~5곳)' 번들로 반환합니다.
    Returns: { "destination": {...}, "lots": [...] }
    """
    api_key = (gemini_api_key if gemini_api_key is not None else os.environ.get("GEMINI_API_KEY", "")).strip()

    if api_key:
        try:
            llm_bundle = _call_gemini_bundle(title=title, body_text=body_text, api_key=api_key)
            dest_raw = llm_bundle.get("destination") or {}
            dest_name = str(dest_raw.get("name") or "").strip() or infer_parking_name(title)
            dest_cat = str(dest_raw.get("category") or "").strip()
            if dest_cat not in VALID_CATEGORIES:
                dest_cat = infer_category(title, body_text)
            dest_region = str(dest_raw.get("region") or "").strip() or infer_region(title, body_text)
            dest_aliases = [str(a).strip() for a in (dest_raw.get("aliases") or []) if str(a).strip()][:6]

            destination = {
                "id": make_lot_id(dest_name, blog_url),
                "name": dest_name,
                "category": dest_cat,
                "region": dest_region,
                "aliases": dest_aliases,
            }

            raw_lots = llm_bundle.get("lots") or []
            if raw_lots:
                normalized_lots = [
                    _normalize_lot_record(
                        raw=lot_raw,
                        destination_name=dest_name,
                        category=dest_cat,
                        region=dest_region,
                        title=title,
                        body_text=body_text,
                        blog_url=blog_url,
                        last_updated=last_updated,
                        extraction_method="gemini",
                        warnings=["AI가 블로그 신규 글에서 자동 추출한 초안입니다."],
                        suffix=idx,
                    )
                    for idx, lot_raw in enumerate(raw_lots[:5])
                    if isinstance(lot_raw, dict)
                ]
                if normalized_lots:
                    logger.info("Gemini API 멀티 추출 성공: %s (%d개 주차장)", dest_name, len(normalized_lots))
                    return {"destination": destination, "lots": normalized_lots}
        except Exception as exc:  # noqa: BLE001
            logger.warning("Gemini API 추출 실패(%s) — 정규식 폴백으로 전환합니다: %s", type(exc).__name__, exc)

    single = parse_with_regex(title=title, body_text=body_text, blog_url=blog_url, last_updated=last_updated)
    destination = {
        "id": single["id"],
        "name": single["name"],
        "category": single["category"],
        "region": single["region"],
        "aliases": [title],
    }
    return {"destination": destination, "lots": [single]}


def parse_parking_post(
    title: str,
    body_text: str,
    blog_url: str,
    last_updated: str,
    gemini_api_key: str | None = None,
) -> dict[str, Any]:
    """단일 주차장 레코드 반환용 호환 래퍼"""
    bundle = parse_parking_post_bundle(
        title=title,
        body_text=body_text,
        blog_url=blog_url,
        last_updated=last_updated,
        gemini_api_key=gemini_api_key,
    )
    return bundle["lots"][0]

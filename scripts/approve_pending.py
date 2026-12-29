#!/usr/bin/env python3
"""
검토 대기 파일(data/pending-review.json)의 항목을 10초 검토 후
data/parking-lots.json으로 안전하게 승인·병합하는 헬퍼 CLI

사용 예시:
  python scripts/approve_pending.py --list
  python scripts/approve_pending.py --id grovit-2234567890
  python scripts/approve_pending.py --all
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
LOTS_PATH = PROJECT_ROOT / "data" / "parking-lots.json"
PENDING_PATH = PROJECT_ROOT / "data" / "pending-review.json"


def load_json(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path, data: dict[str, Any]) -> None:
    with path.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def promote_record(record: dict[str, Any]) -> dict[str, Any]:
    cleaned = {k: v for k, v in record.items() if k != "_review"}
    cleaned["verified"] = True
    cleaned["isSample"] = False
    return cleaned


def main() -> int:
    ap = argparse.ArgumentParser(description="pending-review.json 항목을 parking-lots.json으로 승인 병합")
    ap.add_argument("--list", action="store_true", help="현재 검토 대기 목록 확인")
    ap.add_argument("--id", dest="target_id", help="승인할 특정 주차장 id")
    ap.add_argument("--all", action="store_true", help="모든 검토 대기 항목 승인")
    ap.add_argument("--drop-samples", action="store_true", help="승인 시 기존 isSample: true 예시 데이터 제거")
    args = ap.parse_args()

    pending_data = load_json(PENDING_PATH)
    pending_list: list[dict[str, Any]] = pending_data.get("pending", [])

    if args.list or (not args.target_id and not args.all):
        if not pending_list:
            print("검토 대기 중인 주차장 항목이 없습니다.")
            return 0
        print(f"검토 대기 항목 ({len(pending_list)}건):")
        for item in pending_list:
            wd = item.get("rates", {}).get("weekday", {})
            method = item.get("_review", {}).get("extractionMethod", "-")
            print(
                f"- id={item.get('id')} | {item.get('name')} ({item.get('category')}) | "
                f"회차 {item.get('freeMinutes', 0)}분, 기본 {wd.get('baseMinutes', 0)}분 {wd.get('baseFee', 0)}원, "
                f"추가 {wd.get('unitMinutes', 0)}분당 {wd.get('unitFee', 0)}원, 일최대 {wd.get('dailyMax', 0)}원 | "
                f"추출={method}"
            )
        return 0

    lots_data = load_json(LOTS_PATH)
    existing_lots: list[dict[str, Any]] = lots_data.get("lots", [])
    if args.drop_samples:
        existing_lots = [l for l in existing_lots if not l.get("isSample")]

    remaining_pending: list[dict[str, Any]] = []
    promoted_count = 0

    for item in pending_list:
        should_promote = args.all or (item.get("id") == args.target_id)
        if not should_promote:
            remaining_pending.append(item)
            continue

        promoted = promote_record(item)
        # 동일 id 또는 blogUrl이 이미 있으면 교체, 아니면 추가
        existing_lots = [
            l for l in existing_lots
            if l.get("id") != promoted["id"] and l.get("blogUrl") != promoted["blogUrl"]
        ]
        existing_lots.append(promoted)
        promoted_count += 1

    if promoted_count == 0:
        print(f"일치하는 검토 대기 항목을 찾지 못했습니다: {args.target_id}")
        return 1

    lots_data["lots"] = existing_lots
    lots_data["updatedAt"] = dt.date.today().isoformat()
    pending_data["pending"] = remaining_pending

    save_json(LOTS_PATH, lots_data)
    save_json(PENDING_PATH, pending_data)
    print(f"{promoted_count}건 승인 완료 → data/parking-lots.json 반영됨 (남은 대기: {len(remaining_pending)}건)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

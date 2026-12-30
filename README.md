# 그로비트 GROVIT 최적 주차장 1·2·3순위 추천·요금 계산기

네이버 블로그 **그로비트 GROVIT** (`https://blog.naver.com/spaec04`)에서 다룬 **전체 31편의 주차장 가이드(29개 목적지 · 103개 검증 주차장)**를 단일 데이터(`data/parking-lots.json`)로 통합하고, 앞으로 새 글을 작성할 때마다 자동으로 업데이트되는 모바일 퍼스트 정적 웹 앱입니다.

- 라이브 웹 앱: https://juns1k.github.io/grovit-parking-calculator/

---

## 1. 핵심 기능

1. **장소별 1·2·3순위 자동 추천 (기본 탭 · 심플 1화면 UX)**
   - 검색창과 한 줄 빠른 선택 바(29개 목적지·103개 검증 주차장)로 첫 화면에서 바로 🥇 1순위 추천을 확인합니다.
   - **입차 시각 기반 주간·야간 분할 계산 & 마감 경고**: 입차 시각을 지정하면 롯데월드몰(20시~ 10분 200원), DDP(21시~ 50% 할인), 연남3/위례성길/송파구청 야간 무료 등이 자동 계산되며, 한성백제박물관(22시 마감) 등 마감 초과 시 경고와 함께 후순위로 내려줍니다.
   - **내 차량·법정 감면 자동 저장**: 경차·저공해·다자녀·장애인·유공자·임산부·대형 SUV(높이 1.8m+)·5등급 차량(12~3월 50% 할증) 조건을 기기에 자동 저장해 매번 다시 고를 필요가 없습니다.
   - **현장 상황 필터**: `실내만`, `24시간`, `대형` 원터치 필터로 날씨·혼잡도에 딱 맞는 주차장만 걸러냅니다.
   - **현장 실전 도구**: `주소 복사`, `네이버 지도·카카오맵·티맵` 원터치 길찾기, 출차 전 실수 방지 체크리스트, **실시간 주차 타이머(입차 기록 → 경과 시간·현재 예상 요금·다음 요금 구간 카운트다운)**, **추천 결과 + 딥링크 공유**를 지원합니다.
2. **블로그 글 연동용 딥링크 URL & 추후 소개글 댓글 요청 연결**
   - 블로그 각 글에 아래처럼 딥링크를 걸어두면 독자가 해당 장소가 미리 선택된 화면으로 바로 진입합니다.
     - 예: `https://<배포URL>/?dest=코엑스&hours=4&day=weekend`
     - 예: `https://<배포URL>/?dest=잠실&hours=2&start=20:00`
   - **추후 소개글 작성 후 댓글 요청 링크 자동 연결**:
     - 네이버 블로그에 계산기 소개글(예: 제목에 `주차장`과 `계산기`·`추천기`·`요청` 등 포함)을 발행하면, 6시간 주기 자동 동기화가 이를 감지해 주차장 목록에 오인 등록하지 않고 `data/parking-lots.json`의 `"requestPostUrl"`에 **자동 연결**합니다.
     - 또는 GitHub Actions `Sync Naver Blog Parking Posts → Run workflow`의 `request_post_url` 입력란에 주소를 넣어 1클릭으로 즉시 연결할 수도 있습니다.
3. **상세 계산 & 직접 비교(단독 / A vs B 두 곳 비교) 탭**
   - 개별 주차장 정밀 계산(입출차 일시 입력)과 블로그 미등록 장소(서울대공원·에버랜드·지산스키장 등)를 위한 **A vs B 두 곳 비교 계산기**를 제공합니다.
4. **지하주차장 오프라인 지원 (PWA)**
   - Service Worker(`sw.js`)가 최신 `parking-lots.json`과 앱을 자동 캐싱해 통신이 약한 지하주차장에서도 즉시 열립니다.
5. **블로그 신규 글 자동 업데이트 파이프라인**
   - GitHub Actions가 **6시간마다** 블로그 RSS(`https://rss.blog.naver.com/spaec04.xml`)를 확인해 새로 올라온 주차장 글에서 목적지·후보 주차장(최대 5곳)을 자동 추출하고 `data/parking-lots.json`에 반영한 뒤 GitHub Pages를 자동 재배포합니다.

---

## 2. 현재 탑재된 블로그 전체 목적지 (29곳 · 103개 검증 주차장)

| 카테고리 | 등록된 목적지 (후보 주차장 수) |
|---|---|
| **쇼핑몰** | 스타필드 수원(3), 여의도 더현대·IFC몰(4), 명동 신세계 본점(5), 잠실·롯데월드몰·석촌호수(6), 코엑스(4) |
| **병원** | 삼성서울병원(3), 서울아산병원(4) |
| **공항·역** | 인천공항(3), 김포공항(5), 서울역 KTX(5), 용산역 KTX(3), 수서역 SRT(3) |
| **도심·명소** | DDP(3), 강남역(4), 서촌·경복궁(5), 연남동·홍대(2), 한남동·블루스퀘어(4), 익선동·인사동(3), 광화문(4), 성수동·서울숲(4) |
| **컨벤션** | 송도컨벤시아(4), 킨텍스(4), 세텍 SETEC(4) |
| **공연·전시·레저·공원** | 고척스카이돔(5), 에버랜드(3), 인스파이어 아레나(2), 장충체육관(4), 예술의전당(2), 올림픽공원(4) |

---

## 3. 폴더 구조

```text
grovit-parking-calculator/
├── index.html                        # 모바일 퍼스트 3-탭 웹 앱 (1·2·3순위 추천 / 개별 계산 / 직접 입력)
├── manifest.json                     # PWA 라이트 메타데이터
├── package.json                      # npm run dev / npm test / npm run sync:blog
├── data/
│   ├── parking-lots.json             # 단일 데이터 소스 (25개 목적지 · 87개 검증 주차장)
│   └── pending-review.json           # 자동 추출 신규 글 검토용 기록(rawExcerpt 포함)
├── src/
│   ├── styles.css                    # 모바일 퍼스트 스타일
│   ├── calculator.js                 # 순수 계산 엔진 (무료회차·올림과금·일최대캡·flatCap·freeThenPercent)
│   ├── recommender.js                # 목적지별 1·2·3순위 추천·혜택 매칭·SUV 높이제한 순수 엔진
│   └── app.js                        # 3-탭 UI 상태·인터랙션·localStorage 저장
├── scripts/
│   ├── requirements.txt              # 선택 의존성 (google-genai>=3.8.0)
│   ├── parser.py                     # 멀티 주차장 파서 (Gemini Interactions API + 정규식 폴백)
│   ├── sync_blog.py                  # RSS + 전체 글 백필 동기화 (--auto-publish / --backfill 지원)
│   └── approve_pending.py            # pending-review.json 항목을 verified: true로 승인 병합
├── tests/
│   ├── calculator.test.mjs           # Node.js 단위 테스트 (11개 케이스)
│   ├── calculator.test.html          # 브라우저 내장 단위 테스트 (실제 JSON 87개 데이터 검증 포함)
│   └── test_sync_blog.py             # Python unittest (URL 정규화·필터·번들 추출·자동 반영)
└── .github/workflows/
    ├── sync-blog.yml                 # 6시간마다 신규 블로그 글 자동 추출·커밋 (PR 모드 선택 가능)
    └── deploy-pages.yml              # push 및 sync-blog 완료 시 자동 테스트 후 GitHub Pages 배포
```

---

## 4. 로컬 실행 및 테스트

```powershell
# 1) 로컬 정적 서버 실행 (Python 3만으로 바로 실행)
python -m http.server 8000
# -> 메인 앱: http://localhost:8000
# -> 브라우저 단위 테스트(11개): http://localhost:8000/tests/calculator.test.html

# 2) Python 동기화/파서 단위 테스트
python -m unittest discover -s tests -p "test_*.py" -v

# 3) 신규 블로그 글 수동 동기화 테스트 (미리보기 / 즉시 반영)
python scripts/sync_blog.py --dry-run
python scripts/sync_blog.py --auto-publish
# (과거 전체 글까지 백필 확인 시 --backfill 추가)
```

*(Node.js 18+ 환경에서는 `npm run dev` 및 `npm test`도 동일하게 동작합니다.)*

---

## 5. GitHub Actions 자동 업데이트 & 무료 배포 설정

1. **GitHub 저장소에 코드 푸시 (`main` 브랜치)**
2. **GitHub Pages 활성화**:
   - 저장소 `Settings` → `Pages` → Source를 **`GitHub Actions`**로 선택합니다.
3. **자동 커밋/PR 권한 허용**:
   - 저장소 `Settings` → `Actions` → `General` → `Workflow permissions` → **`Read and write permissions`** 선택 및 **`Allow GitHub Actions to create and approve pull requests`** 체크.
4. **AI 멀티 주차장 정밀 추출 (강력 추천)**:
   - 저장소 `Settings` → `Secrets and variables` → `Actions` → `New repository secret`
   - Name: `GEMINI_API_KEY` / Value: Google AI Studio API 키
   - 키를 등록하면 새 블로그 글 1편을 올릴 때마다 **메인 주차장 + 본문에 비교한 인근 공영·대안 주차장 최대 5곳**을 자동으로 추출해 바로 1·2·3순위 추천에 반영합니다. *(키가 없어도 정규식 파서로 자동 반영됩니다.)*
5. **운영 방식 선택 (Variables 탭, 선택 사항)**:
   - 기본값(`SYNC_MODE` 미설정 또는 `auto`): 6시간마다 새 글을 감지하면 `data/parking-lots.json`에 즉시 자동 반영(`신규 자동반영` 배지) 후 GitHub Pages가 자동 재배포됩니다.
   - 검토 후 머지 방식을 원하면 Repository Variable에 `SYNC_MODE=pr`을 추가하면 PR 생성 모드로 동작합니다.

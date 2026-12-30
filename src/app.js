import {
  calculateDurationFromTimes,
  calculateFeeCore,
  calculateParkingLotFee,
  formatClockHour,
  formatDiscountBadge,
  formatDuration,
  formatWon,
  parseTimeToHourFloat,
} from './calculator.js';
import {
  USER_BENEFIT_CATALOG,
  expandUserBenefits,
  getLotsForDestination,
  getRelevantVisitBenefits,
  matchDiscountsForLot,
  recommendParkingLots,
  searchDestinations,
} from './recommender.js';

const DATA_URL = './data/parking-lots.json';
const VEHICLE_PREF_KEY = 'grovit_parking_vehicle_benefits_v1';
const ACTIVE_TIMER_KEY = 'grovit_parking_active_timer_v1';
const BASE_CATEGORIES = ['전체', '쇼핑몰', '도심·명소', '공항·역', '공항', '병원', '컨벤션', '공연·전시', '레저·테마파크', '공원'];
const POPULAR_DEST_ORDER = [
  '인천공항 (제1·2터미널)',
  '코엑스 (삼성역)',
  '에버랜드 (캐리비안 베이)',
  '김포공항',
  '서울역 (KTX)',
  '고척스카이돔',
  '삼성서울병원',
  '스타필드 수원',
];

function isWeekendToday() {
  const d = new Date().getDay();
  return d === 0 || d === 6;
}

function loadJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJsonStorage(key, val) {
  try {
    if (val === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore private browsing quota errors
  }
}

function saveVehicleBenefits(tagSet) {
  const vehicleTagIds = new Set(USER_BENEFIT_CATALOG.vehicle.map((b) => b.tag));
  saveJsonStorage(VEHICLE_PREF_KEY, [...tagSet].filter((t) => vehicleTagIds.has(t)));
}

const state = {
  mode: 'recommend',
  sourceBlog: { url: 'https://blog.naver.com/spaec04', requestPostUrl: '' },
  destinations: [],
  lots: [],
  activeTimer: loadJsonStorage(ACTIVE_TIMER_KEY, null),
  timerIntervalId: null,
  toastTimerId: null,

  rec: {
    searchQuery: '',
    category: '전체',
    selectedDestination: null,
    allDestsOpen: false,
    timeDrawerOpen: false,
    vehicleDrawerOpen: false,
    dayType: isWeekendToday() ? 'weekend' : 'weekday',
    durationMinutes: 240,
    entryTimeStr: '', // "" | "HH:MM"
    priority: 'balanced',
    filters: { indoorOnly: false, is24hOnly: false, largeOnly: false },
    selectedBenefits: new Set(loadJsonStorage(VEHICLE_PREF_KEY, [])),
    lastResult: null,
  },

  blog: {
    searchQuery: '',
    selectedCategory: '전체',
    selectedLotId: null,
    dayType: isWeekendToday() ? 'weekend' : 'weekday',
    timeMode: 'duration',
    durationMinutes: 120,
    entryDatetime: '',
    exitDatetime: '',
    selectedDiscounts: new Set(),
  },

  custom: {
    view: 'single', // 'single' | 'compare'
    freeMinutes: 15,
    baseMinutes: 30,
    baseFee: 1500,
    unitMinutes: 10,
    unitFee: 500,
    dailyMax: 15000,
    durationMinutes: 120,
    discountPolicy: 'highest_only',
    discountPct: 0,
    discountFreeMinutes: 0,
    discountFixed: 0,
    compareDuration: 240,
    cmpA: { name: 'A 주차장 (본관)', baseMinutes: 30, baseFee: 3000, unitMinutes: 10, unitFee: 1000, dailyMax: 30000, pct: 0 },
    cmpB: { name: 'B 주차장 (공영)', baseMinutes: 30, baseFee: 1000, unitMinutes: 10, unitFee: 300, dailyMax: 12000, pct: 50 },
  },
};

function toDatetimeLocalString(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getCurrentHHMM() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(state.toastTimerId);
  state.toastTimerId = setTimeout(() => el.classList.add('hidden'), 2400);
}

async function copyToClipboard(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(successMsg);
  }
}

function deriveDestinationsFromLots(lots, explicitDestinations) {
  const map = new Map();
  for (const d of explicitDestinations || []) map.set(d.name, { ...d });
  for (const lot of lots) {
    const names = Array.isArray(lot.destinations) && lot.destinations.length > 0
      ? lot.destinations
      : [lot.destination || lot.name];
    for (const dn of names) {
      if (!map.has(dn)) {
        map.set(dn, { id: lot.id, name: dn, category: lot.category || '기타', region: lot.region || '', aliases: [lot.name] });
      }
    }
  }
  return [...map.values()];
}

function summarizeLotRate(lot) {
  const r = lot.rates?.weekday || lot.rates?.weekend;
  if (!r) return '';
  const baseText = r.baseMinutes > 0
    ? (r.baseFee === 0 ? `기본 ${formatDuration(r.baseMinutes)} 무료` : `기본 ${formatDuration(r.baseMinutes)} ${formatWon(r.baseFee)}`)
    : '';
  const unitText = r.unitMinutes > 0 ? `${r.unitMinutes}분당 ${formatWon(r.unitFee)}` : '';
  const maxText = r.dailyMax > 0 ? `일 최대 ${formatWon(r.dailyMax)}` : '';
  return [baseText, unitText, maxText].filter(Boolean).join(' · ');
}

function renderBreakdownMarkup(items) {
  return items.map((item) => `
    <div class="breakdown-row tone-${escapeHtml(item.tone || 'neutral')}">
      <div class="breakdown-top">
        <dt>${escapeHtml(item.label)}</dt>
        <dd>${escapeHtml(item.value)}</dd>
      </div>
      ${item.detail ? `<p class="breakdown-detail">${escapeHtml(item.detail)}</p>` : ''}
    </div>
  `).join('');
}

/* ================= 딥링크 URL 처리 ================= */
function applyUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const destQuery = params.get('dest');
  if (destQuery) {
    const matched = searchDestinations(destQuery, state.destinations, state.lots);
    if (matched.length > 0) {
      state.rec.selectedDestination = matched[0].name;
    } else {
      state.rec.searchQuery = destQuery;
      els.recDestSearch.value = destQuery;
      els.recDestClear.classList.remove('hidden');
      state.rec.allDestsOpen = true;
    }
  }

  const hoursParam = Number(params.get('hours'));
  if (Number.isFinite(hoursParam) && hoursParam > 0 && hoursParam <= 720) {
    state.rec.durationMinutes = Math.round(hoursParam * 60);
  }

  const dayParam = params.get('day');
  if (dayParam === 'weekday' || dayParam === 'weekend') {
    state.rec.dayType = dayParam;
  }

  const startParam = params.get('start');
  if (startParam && parseTimeToHourFloat(startParam) !== null) {
    state.rec.entryTimeStr = startParam;
  }
}

function buildDeepLinkUrl() {
  const url = new URL(window.location.href);
  url.search = '';
  if (state.rec.selectedDestination) url.searchParams.set('dest', state.rec.selectedDestination);
  url.searchParams.set('hours', String(Number((state.rec.durationMinutes / 60).toFixed(1))));
  url.searchParams.set('day', state.rec.dayType);
  if (state.rec.entryTimeStr) url.searchParams.set('start', state.rec.entryTimeStr);
  return url.toString();
}

function getRequestPlaceUrl() {
  return state.sourceBlog.requestPostUrl || state.sourceBlog.url || 'https://blog.naver.com/spaec04';
}

/* ================= DOM 참조 ================= */
const els = {
  headerStatsBadge: document.getElementById('header-stats-badge'),
  loadErrorBanner: document.getElementById('load-error-banner'),
  activeTimerCard: document.getElementById('active-timer-card'),
  timerLotName: document.getElementById('timer-lot-name'),
  timerElapsed: document.getElementById('timer-elapsed'),
  timerCurrentFee: document.getElementById('timer-current-fee'),
  timerNextHint: document.getElementById('timer-next-hint'),
  btnStopTimer: document.getElementById('btn-stop-timer'),

  tabBtnRecommend: document.getElementById('tab-btn-recommend'),
  tabBtnBlog: document.getElementById('tab-btn-blog'),
  tabBtnCustom: document.getElementById('tab-btn-custom'),
  panelRecommend: document.getElementById('panel-recommend'),
  panelBlog: document.getElementById('panel-blog'),
  panelCustom: document.getElementById('panel-custom'),

  // 탭 1
  recDestSearch: document.getElementById('rec-dest-search'),
  recDestClear: document.getElementById('rec-dest-clear'),
  recQuickDests: document.getElementById('rec-quick-dests'),
  btnToggleAllDests: document.getElementById('btn-toggle-all-dests'),
  recAllDestsDrawer: document.getElementById('rec-all-dests-drawer'),
  recCategoryChips: document.getElementById('rec-category-chips'),
  recDestList: document.getElementById('rec-dest-list'),

  recDayToggle: document.getElementById('rec-day-toggle'),
  recPresetChips: document.getElementById('rec-preset-chips'),
  btnToggleTimeDetail: document.getElementById('btn-toggle-time-detail'),
  recTimeSummaryText: document.getElementById('rec-time-summary-text'),
  recTimeDrawer: document.getElementById('rec-time-drawer'),
  recMinus30: document.getElementById('rec-minus-30'),
  recPlus30: document.getElementById('rec-plus-30'),
  recDurationLabel: document.getElementById('rec-duration-label'),
  recDurationSub: document.getElementById('rec-duration-sub'),
  recDurationSlider: document.getElementById('rec-duration-slider'),
  recExitPreview: document.getElementById('rec-exit-preview'),
  recEntryPresets: document.getElementById('rec-entry-presets'),
  recEntryTime: document.getElementById('rec-entry-time'),

  btnToggleVehicle: document.getElementById('btn-toggle-vehicle'),
  recVehicleSummaryText: document.getElementById('rec-vehicle-summary-text'),
  recVehicleDrawer: document.getElementById('rec-vehicle-drawer'),
  recVehicleBenefits: document.getElementById('rec-vehicle-benefits'),
  recClearVehicle: document.getElementById('rec-clear-vehicle'),
  recVisitGroup: document.getElementById('rec-visit-group'),
  recVisitGroupTitle: document.getElementById('rec-visit-group-title'),
  recVisitBenefits: document.getElementById('rec-visit-benefits'),
  recClearBenefits: document.getElementById('rec-clear-benefits'),

  recResultTitle: document.getElementById('rec-result-title'),
  recResultMeta: document.getElementById('rec-result-meta'),
  btnShareRec: document.getElementById('btn-share-rec'),
  recPriorityToggle: document.getElementById('rec-priority-toggle'),
  recSituationFilters: document.getElementById('rec-situation-filters'),
  recRankingList: document.getElementById('rec-ranking-list'),
  btnRequestPlace: document.getElementById('btn-request-place'),

  // 탭 2
  lotCountBadge: document.getElementById('lot-count-badge'),
  lotSearch: document.getElementById('lot-search'),
  lotSearchClear: document.getElementById('lot-search-clear'),
  categoryChips: document.getElementById('category-chips'),
  lotList: document.getElementById('lot-list'),
  sampleNoticeBanner: document.getElementById('sample-notice-banner'),
  dayTypeToggle: document.getElementById('day-type-toggle'),
  rateDiffHint: document.getElementById('rate-diff-hint'),
  timeModeDuration: document.getElementById('time-mode-duration'),
  timeModeClock: document.getElementById('time-mode-clock'),
  durationLabel: document.getElementById('duration-label'),
  durationMinutesSub: document.getElementById('duration-minutes-sub'),
  durationSlider: document.getElementById('duration-slider'),
  btnMinus10: document.getElementById('btn-minus-10'),
  btnPlus10: document.getElementById('btn-plus-10'),
  presetChips: document.getElementById('preset-chips'),
  inputHours: document.getElementById('input-hours'),
  inputMins: document.getElementById('input-mins'),
  entryDatetime: document.getElementById('entry-datetime'),
  exitDatetime: document.getElementById('exit-datetime'),
  clockDurationSummary: document.getElementById('clock-duration-summary'),
  discountPolicyBadge: document.getElementById('discount-policy-badge'),
  discountPolicyDesc: document.getElementById('discount-policy-desc'),
  discountList: document.getElementById('discount-list'),
  btnClearDiscounts: document.getElementById('btn-clear-discounts'),
  resultLotMeta: document.getElementById('result-lot-meta'),
  resultStatusPill: document.getElementById('result-status-pill'),
  resultOriginalRow: document.getElementById('result-original-row'),
  resultOriginalFee: document.getElementById('result-original-fee'),
  resultSavedBadge: document.getElementById('result-saved-badge'),
  resultFinalFee: document.getElementById('result-final-fee'),
  resultBreakdown: document.getElementById('result-breakdown'),
  tipsBox: document.getElementById('tips-box'),
  tipsList: document.getElementById('tips-list'),
  btnStartTimerDetail: document.getElementById('btn-start-timer-detail'),
  btnBlogCta: document.getElementById('btn-blog-cta'),
  resultLastUpdated: document.getElementById('result-last-updated'),

  // 탭 3
  customSingleView: document.getElementById('custom-single-view'),
  customCompareView: document.getElementById('custom-compare-view'),
  customFreeMin: document.getElementById('custom-free-min'),
  customDailyMax: document.getElementById('custom-daily-max'),
  customBaseMin: document.getElementById('custom-base-min'),
  customBaseFee: document.getElementById('custom-base-fee'),
  customUnitMin: document.getElementById('custom-unit-min'),
  customUnitFee: document.getElementById('custom-unit-fee'),
  customDurationBadge: document.getElementById('custom-duration-badge'),
  customPresetChips: document.getElementById('custom-preset-chips'),
  customHours: document.getElementById('custom-hours'),
  customMins: document.getElementById('custom-mins'),
  customPolicyToggle: document.getElementById('custom-policy-toggle'),
  customDiscountPct: document.getElementById('custom-discount-pct'),
  customDiscountFree: document.getElementById('custom-discount-free'),
  customDiscountFixed: document.getElementById('custom-discount-fixed'),
  customStatusPill: document.getElementById('custom-status-pill'),
  customOriginalRow: document.getElementById('custom-original-row'),
  customOriginalFee: document.getElementById('custom-original-fee'),
  customSavedBadge: document.getElementById('custom-saved-badge'),
  customFinalFee: document.getElementById('custom-final-fee'),
  customBreakdown: document.getElementById('custom-breakdown'),

  cmpDurationBadge: document.getElementById('cmp-duration-badge'),
  cmpPresetChips: document.getElementById('cmp-preset-chips'),
  cmpWinnerBanner: document.getElementById('cmp-winner-banner'),
  cmpCardA: document.getElementById('cmp-card-a'),
  cmpCardB: document.getElementById('cmp-card-b'),
  cmpAName: document.getElementById('cmp-a-name'),
  cmpAFee: document.getElementById('cmp-a-fee'),
  cmpABmin: document.getElementById('cmp-a-bmin'),
  cmpABfee: document.getElementById('cmp-a-bfee'),
  cmpAUmin: document.getElementById('cmp-a-umin'),
  cmpAUfee: document.getElementById('cmp-a-ufee'),
  cmpAMax: document.getElementById('cmp-a-max'),
  cmpAPct: document.getElementById('cmp-a-pct'),
  cmpBName: document.getElementById('cmp-b-name'),
  cmpBFee: document.getElementById('cmp-b-fee'),
  cmpBBmin: document.getElementById('cmp-b-bmin'),
  cmpBBfee: document.getElementById('cmp-b-bfee'),
  cmpBUmin: document.getElementById('cmp-b-umin'),
  cmpBUfee: document.getElementById('cmp-b-ufee'),
  cmpBMax: document.getElementById('cmp-b-max'),
  cmpBPct: document.getElementById('cmp-b-pct'),
};

/* ================= 실시간 주차 타이머 ================= */
function startParkingTimer(lotId, discountCodes = []) {
  const lot = state.lots.find((l) => l.id === lotId);
  if (!lot) return;
  const now = new Date();
  state.activeTimer = {
    lotId: lot.id,
    lotName: lot.name,
    startedAtMs: now.getTime(),
    entryHour: now.getHours() + now.getMinutes() / 60,
    dayType: isWeekendToday() ? 'weekend' : 'weekday',
    discountCodes,
  };
  saveJsonStorage(ACTIVE_TIMER_KEY, state.activeTimer);
  renderActiveTimer();
  showToast(`'${lot.name}' 입차 타이머가 시작되었습니다.`);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function stopParkingTimer() {
  state.activeTimer = null;
  saveJsonStorage(ACTIVE_TIMER_KEY, null);
  clearInterval(state.timerIntervalId);
  state.timerIntervalId = null;
  els.activeTimerCard.classList.add('hidden');
  showToast('주차 타이머를 종료했습니다.');
}

function renderActiveTimer() {
  if (!state.activeTimer) {
    els.activeTimerCard.classList.add('hidden');
    return;
  }
  const lot = state.lots.find((l) => l.id === state.activeTimer.lotId);
  if (!lot) {
    els.activeTimerCard.classList.add('hidden');
    return;
  }

  const elapsedMs = Math.max(0, Date.now() - state.activeTimer.startedAtMs);
  const elapsedMins = Math.max(1, Math.ceil(elapsedMs / 60000));

  const calc = calculateParkingLotFee({
    lot,
    durationMinutes: elapsedMins,
    dayType: state.activeTimer.dayType,
    selectedDiscountCodes: state.activeTimer.discountCodes || [],
    entryHour: state.activeTimer.entryHour,
  });

  const startDate = new Date(state.activeTimer.startedAtMs);
  const startLabel = `${String(startDate.getHours()).padStart(2, '0')}:${String(startDate.getMinutes()).padStart(2, '0')}`;

  els.timerLotName.textContent = `${lot.name} (${startLabel} 입차)`;
  els.timerElapsed.textContent = formatDuration(elapsedMins);
  els.timerCurrentFee.textContent = calc.finalFee === 0 ? '무료 (0원)' : formatWon(calc.finalFee);

  const rate = state.activeTimer.dayType === 'weekend'
    ? (lot.rates.weekend || lot.rates.weekday)
    : (lot.rates.weekday || lot.rates.weekend);

  if (lot.freeMinutes > 0 && elapsedMins <= lot.freeMinutes) {
    const remFree = lot.freeMinutes - elapsedMins;
    els.timerNextHint.textContent = `무료 회차(${formatDuration(lot.freeMinutes)}) 종료까지 약 ${remFree}분 남음`;
  } else if (rate.baseFee === 0 && rate.baseMinutes > 0 && elapsedMins <= rate.baseMinutes) {
    const remFree = rate.baseMinutes - elapsedMins;
    els.timerNextHint.textContent = `기본 무료(${formatDuration(rate.baseMinutes)}) 종료까지 ${formatDuration(remFree)} 남음`;
  } else if (rate.unitMinutes > 0 && !calc.dailyMaxApplied) {
    const overBase = Math.max(0, elapsedMins - (rate.baseMinutes || 0));
    const mod = overBase % rate.unitMinutes;
    const toNext = mod === 0 ? rate.unitMinutes : (rate.unitMinutes - mod);
    els.timerNextHint.textContent = `다음 ${rate.unitMinutes}분 단위 추가 과금까지 약 ${toNext}분 남음`;
  } else if (calc.dailyMaxApplied) {
    els.timerNextHint.textContent = '1일 최대 요금 상한 구간에 도달했습니다.';
  } else {
    els.timerNextHint.textContent = '출차 전 사전 무인정산기 이용 시 출차 대기를 줄일 수 있습니다.';
  }

  els.activeTimerCard.classList.remove('hidden');

  if (!state.timerIntervalId) {
    state.timerIntervalId = setInterval(renderActiveTimer, 15000);
  }
}

/* ================= 탭 1: 심플 1·2·3순위 추천 렌더링 ================= */
function getFilteredDestinations() {
  const searched = searchDestinations(state.rec.searchQuery, state.destinations, state.lots);
  if (state.rec.category === '전체') return searched;
  return searched.filter((d) => d.category === state.rec.category);
}

function getQuickDestinations() {
  const ordered = [];
  const added = new Set();

  // 현재 선택된 목적지를 맨 앞에 고정
  if (state.rec.selectedDestination) {
    const cur = state.destinations.find((d) => d.name === state.rec.selectedDestination);
    if (cur) {
      ordered.push(cur);
      added.add(cur.name);
    }
  }
  for (const name of POPULAR_DEST_ORDER) {
    const found = state.destinations.find((d) => d.name === name);
    if (found && !added.has(found.name)) {
      ordered.push(found);
      added.add(found.name);
    }
  }
  for (const d of state.destinations) {
    if (ordered.length >= 8) break;
    if (!added.has(d.name)) {
      ordered.push(d);
      added.add(d.name);
    }
  }
  return ordered;
}

function renderRecDestinationControls() {
  const quickList = getQuickDestinations();
  els.recQuickDests.innerHTML = quickList.map((dest) => {
    const isSel = dest.name === state.rec.selectedDestination;
    const shortName = dest.name.split(' (')[0].split(' · ')[0];
    return `
      <button type="button" class="quick-dest-chip ${isSel ? 'is-selected' : ''}" role="option" aria-selected="${isSel}" data-dest="${escapeHtml(dest.name)}">
        ${escapeHtml(shortName)}
      </button>
    `;
  }).join('');

  els.btnToggleAllDests.textContent = state.rec.allDestsOpen ? `접기 ▴` : `전체 ${state.destinations.length}곳 ▾`;
  els.btnToggleAllDests.setAttribute('aria-expanded', String(state.rec.allDestsOpen));

  const showDrawer = state.rec.allDestsOpen || Boolean(state.rec.searchQuery.trim());
  els.recAllDestsDrawer.classList.toggle('hidden', !showDrawer);

  if (!showDrawer) return;

  // 카테고리 칩
  const existingCats = [...new Set(state.destinations.map((d) => d.category).filter(Boolean))];
  const orderedCats = ['전체', ...BASE_CATEGORIES.slice(1).filter((c) => existingCats.includes(c))];
  for (const c of existingCats) {
    if (!orderedCats.includes(c)) orderedCats.push(c);
  }
  els.recCategoryChips.innerHTML = orderedCats.map((cat) => {
    const active = state.rec.category === cat ? 'is-active' : '';
    return `<button type="button" class="cat-chip ${active}" data-rcat="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`;
  }).join('');

  const filtered = getFilteredDestinations();
  if (filtered.length === 0) {
    const q = state.rec.searchQuery.trim();
    const requestUrl = getRequestPlaceUrl();
    els.recDestList.innerHTML = `
      <div class="unlisted-box">
        <p><strong>'${escapeHtml(q || '해당 장소')}'</strong>은(는) 아직 그로비트 블로그에 없는 장소예요.</p>
        <div class="unlisted-actions">
          <a class="outline-action-btn" href="${escapeHtml(requestUrl)}" target="_blank" rel="noopener noreferrer">블로그 댓글로 추가 요청 ↗</a>
          <button type="button" class="outline-action-btn" id="btn-unlisted-custom">직접 요금 비교하기</button>
          <button type="button" class="outline-action-btn secondary" id="btn-unlisted-reset">전체 ${state.destinations.length}곳 보기</button>
        </div>
      </div>
    `;
    document.getElementById('btn-unlisted-custom')?.addEventListener('click', () => switchMode('custom'));
    document.getElementById('btn-unlisted-reset')?.addEventListener('click', () => {
      state.rec.searchQuery = '';
      state.rec.category = '전체';
      els.recDestSearch.value = '';
      els.recDestClear.classList.add('hidden');
      renderRecAll();
    });
    return;
  }

  if (state.rec.searchQuery.trim() && !filtered.some((d) => d.name === state.rec.selectedDestination)) {
    state.rec.selectedDestination = filtered[0].name;
  }

  els.recDestList.innerHTML = filtered.map((dest) => {
    const isSel = dest.name === state.rec.selectedDestination;
    return `
      <button type="button" class="dest-btn ${isSel ? 'is-selected' : ''}" role="option" aria-selected="${isSel}" data-dest="${escapeHtml(dest.name)}">
        ${escapeHtml(dest.name)}
      </button>
    `;
  }).join('');
}

function renderRecTimeControls() {
  const mins = state.rec.durationMinutes;
  els.recDurationLabel.textContent = formatDuration(mins);
  els.recDurationSub.textContent = `${mins.toLocaleString('ko-KR')}분`;
  els.recDurationSlider.value = String(Math.min(1440, Math.max(30, mins)));

  els.recPresetChips.querySelectorAll('.mini-preset').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.rmin) === mins);
  });
  els.recDayToggle.querySelectorAll('.seg-btn').forEach((btn) => {
    const active = btn.dataset.rday === state.rec.dayType;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const entryHour = parseTimeToHourFloat(state.rec.entryTimeStr);
  if (entryHour !== null) {
    const exitStr = formatClockHour(entryHour + mins / 60);
    els.recTimeSummaryText.textContent = `입차 ${state.rec.entryTimeStr} → 출차 ${exitStr} (야간할인·마감 반영 중)`;
    els.recExitPreview.textContent = `${state.rec.entryTimeStr} ~ ${exitStr}`;
    els.recExitPreview.className = 'pill pill-blue';
  } else {
    els.recTimeSummaryText.textContent = `세부 시간(${formatDuration(mins)}) · 입차 시각 설정 (야간할인·마감 체크)`;
    els.recExitPreview.textContent = '미지정';
    els.recExitPreview.className = 'pill pill-muted';
  }

  els.recEntryTime.value = state.rec.entryTimeStr;
  els.recEntryPresets.querySelectorAll('.mini-preset').forEach((btn) => {
    const val = btn.dataset.entry;
    btn.classList.toggle('is-active', val === state.rec.entryTimeStr);
  });

  els.recTimeDrawer.classList.toggle('hidden', !state.rec.timeDrawerOpen);
  els.btnToggleTimeDetail.setAttribute('aria-expanded', String(state.rec.timeDrawerOpen));
}

function renderRecBenefits() {
  const destName = state.rec.selectedDestination;
  const candidateLots = destName ? getLotsForDestination(destName, state.lots) : [];

  const selectedVehicleLabels = USER_BENEFIT_CATALOG.vehicle
    .filter((b) => state.rec.selectedBenefits.has(b.tag))
    .map((b) => b.label);

  els.recVehicleSummaryText.textContent = selectedVehicleLabels.length > 0
    ? `내 차량 조건: ${selectedVehicleLabels.join(' · ')}`
    : '내 차량 조건: 없음 (경차·저공해·다자녀·SUV·5등급 설정)';

  els.recVehicleDrawer.classList.toggle('hidden', !state.rec.vehicleDrawerOpen);
  els.btnToggleVehicle.setAttribute('aria-expanded', String(state.rec.vehicleDrawerOpen));
  els.recClearVehicle.classList.toggle('hidden', selectedVehicleLabels.length === 0);

  els.recVehicleBenefits.innerHTML = USER_BENEFIT_CATALOG.vehicle.map((b) => {
    const selected = state.rec.selectedBenefits.has(b.tag);
    const warnCls = (b.tag === 'suv_tall' || b.tag === 'grade5_winter') ? 'is-warn' : '';
    return `
      <button type="button" class="benefit-chip ${warnCls} ${selected ? 'is-selected' : ''}" aria-pressed="${selected}" data-benefit="${escapeHtml(b.tag)}">
        ${selected ? '✓ ' : ''}${escapeHtml(b.label)}
      </button>
    `;
  }).join('');

  const relevantVisit = getRelevantVisitBenefits(candidateLots);
  if (relevantVisit.length === 0) {
    els.recVisitGroup.classList.add('hidden');
  } else {
    els.recVisitGroup.classList.remove('hidden');
    const shortDest = (destName || '').split(' (')[0];
    els.recVisitGroupTitle.textContent = `${shortDest} 방문 혜택`;
    els.recVisitBenefits.innerHTML = relevantVisit.map((b) => {
      const selected = state.rec.selectedBenefits.has(b.tag);
      return `
        <button type="button" class="benefit-chip ${selected ? 'is-selected' : ''}" aria-pressed="${selected}" data-benefit="${escapeHtml(b.tag)}">
          ${selected ? '✓ ' : ''}${escapeHtml(b.label)}
        </button>
      `;
    }).join('');
  }

  els.recClearBenefits.classList.toggle('hidden', state.rec.selectedBenefits.size === 0);
}

function renderRecRanking() {
  const destName = state.rec.selectedDestination;
  const entryHour = parseTimeToHourFloat(state.rec.entryTimeStr);

  // 정렬 & 상황 필터 버튼 상태 동기화
  els.recPriorityToggle.querySelectorAll('.seg-btn').forEach((btn) => {
    const active = btn.dataset.priority === state.rec.priority;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  els.recSituationFilters.querySelectorAll('.filter-pill').forEach((btn) => {
    const active = Boolean(state.rec.filters[btn.dataset.filter]);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  if (!destName) {
    els.recRankingList.innerHTML = '<p class="micro-hint">위에서 방문할 장소를 선택해 주세요.</p>';
    return;
  }

  const res = recommendParkingLots({
    destinationName: destName,
    lots: state.lots,
    durationMinutes: state.rec.durationMinutes,
    dayType: state.rec.dayType,
    selectedBenefitTags: state.rec.selectedBenefits,
    priority: state.rec.priority,
    entryHour,
    filters: state.rec.filters,
  });
  state.rec.lastResult = res;

  const dayLabel = state.rec.dayType === 'weekend' ? '주말·휴일' : '평일';
  const clockMeta = entryHour !== null ? ` · ${state.rec.entryTimeStr} 입차` : '';
  const filterMeta = res.filteredOutCount > 0 ? ` · 필터로 ${res.filteredOutCount}곳 제외` : '';
  els.recResultTitle.textContent = `${destName.split(' (')[0]} 추천 주차장`;
  els.recResultMeta.textContent = `${dayLabel} ${formatDuration(state.rec.durationMinutes)}${clockMeta} · ${res.recommendations.length}곳 비교${filterMeta}`;

  if (res.recommendations.length === 0) {
    els.recRankingList.innerHTML = `
      <div class="unlisted-box">
        <p>선택한 조건(실내만/24시간/대형)에 맞는 주차장이 없습니다.</p>
        <button type="button" class="outline-action-btn" id="btn-reset-situation-filters">상황 필터 해제하기</button>
      </div>
    `;
    document.getElementById('btn-reset-situation-filters')?.addEventListener('click', () => {
      state.rec.filters = { indoorOnly: false, is24hOnly: false, largeOnly: false };
      renderRecRanking();
    });
    return;
  }

  const bestFee = res.recommendations[0].calc.finalFee;
  const expandedBenefits = expandUserBenefits(state.rec.selectedBenefits);

  els.recRankingList.innerHTML = res.recommendations.map((item) => {
    const { rank, lot, calc, isBlocked, heightBlocked, heightWarningText, closingBlocked, closingWarningText, savingsVsMain, reasonSummary } = item;
    const medalLabel = rank === 1 ? '🥇 1순위' : (rank === 2 ? '🥈 2순위' : (rank === 3 ? '🥉 3순위' : `${rank}순위`));
    const medalCls = rank <= 3 ? `rank-medal-${rank}` : 'rank-medal-other';

    let diffBadge = '';
    if (!isBlocked) {
      if (savingsVsMain > 0) {
        diffBadge = `<span class="rank-diff-tag">대표 대비 ${formatWon(savingsVsMain)} 절약</span>`;
      } else if (rank > 1 && calc.finalFee > bestFee) {
        diffBadge = `<span class="rank-diff-tag is-more">1순위 대비 +${formatWon(calc.finalFee - bestFee)}</span>`;
      } else if (calc.savedAmount > 0) {
        diffBadge = `<span class="rank-diff-tag">${formatWon(calc.savedAmount)} 절약</span>`;
      }
    }

    const searchAddr = lot.address || lot.name;
    const encQuery = encodeURIComponent(searchAddr);
    const naverUrl = `https://map.naver.com/p/search/${encQuery}`;
    const kakaoUrl = `https://map.kakao.com/link/search/${encQuery}`;
    const tmapUrl = `https://surl.tmobiapi.com/search?q=${encodeURIComponent(lot.name)}`;

    const warnLine = heightBlocked
      ? `<p class="rank-warn-line is-danger">⚠️ ${escapeHtml(heightWarningText)}</p>`
      : (closingBlocked
        ? `<p class="rank-warn-line is-danger">⏰ ${escapeHtml(closingWarningText)}</p>`
        : (lot.caution ? `<p class="rank-warn-line">💡 ${escapeHtml(lot.caution)}</p>` : ''));

    const matchedCodesJson = escapeHtml(JSON.stringify(matchDiscountsForLot(lot, expandedBenefits)));

    return `
      <article class="rank-card ${rank === 1 && !isBlocked ? 'rank-1' : ''} ${isBlocked ? 'is-blocked' : ''}">
        <div class="rank-head-line">
          <span class="rank-medal ${medalCls}">${medalLabel}</span>
          <h3 class="rank-lot-name">${escapeHtml(lot.name)}</h3>
        </div>

        <div class="rank-price-line">
          <strong class="rank-final-price ${calc.finalFee === 0 ? 'is-free' : ''}">${calc.finalFee === 0 ? '무료 (0원)' : formatWon(calc.finalFee)}</strong>
          ${calc.savedAmount > 0 ? `<s class="rank-orig-price">정가 ${formatWon(calc.originalFee)}</s>` : ''}
          ${diffBadge}
        </div>

        <p class="rank-summary-line">${escapeHtml(reasonSummary)}</p>
        ${warnLine}

        <div class="rank-actions">
          <button type="button" class="rank-action-btn" data-copy-addr="${escapeHtml(searchAddr)}">주소 복사</button>
          <a class="rank-action-btn primary" href="${escapeHtml(lot.blogUrl || state.sourceBlog.url)}" target="_blank" rel="noopener noreferrer">블로그 팁 ↗</a>
        </div>

        <details class="rank-details">
          <summary>계산 근거 · 내비 길찾기 · 출차 체크 · 주차 타이머 ▾</summary>
          <div class="rank-details-body">
            <div class="navi-row">
              <a class="navi-btn" href="${naverUrl}" target="_blank" rel="noopener noreferrer">네이버 지도 ↗</a>
              <a class="navi-btn" href="${kakaoUrl}" target="_blank" rel="noopener noreferrer">카카오맵 ↗</a>
              <a class="navi-btn" href="${tmapUrl}" target="_blank" rel="noopener noreferrer">티맵 검색 ↗</a>
            </div>

            <button type="button" class="rank-action-btn soft" data-start-timer="${escapeHtml(lot.id)}" data-timer-codes="${matchedCodesJson}">
              ⏱ 이 주차장에 지금 입차 기록 (실시간 타이머)
            </button>

            ${Array.isArray(lot.checklist) && lot.checklist.length > 0 ? `
              <div class="checklist-box">
                <p class="checklist-title">출차 전 실수 방지 체크리스트</p>
                <ul class="checklist-items">
                  ${lot.checklist.map((itemText) => `<li><label><input type="checkbox" /><span>${escapeHtml(itemText)}</span></label></li>`).join('')}
                </ul>
              </div>
            ` : ''}

            <div class="breakdown-box">
              <dl class="breakdown-list">${renderBreakdownMarkup(calc.breakdown)}</dl>
            </div>

            <button type="button" class="rank-action-btn" data-open-detail-lot="${escapeHtml(lot.id)}">
              상세 계산기에서 직접 조절하기 →
            </button>
          </div>
        </details>
      </article>
    `;
  }).join('');
}

function renderRecAll() {
  renderRecDestinationControls();
  renderRecTimeControls();
  renderRecBenefits();
  renderRecRanking();
}

/* ================= 탭 2: 개별 주차장 상세 계산 ================= */
function getSelectedBlogLot() {
  return state.lots.find((l) => l.id === state.blog.selectedLotId) || state.lots[0] || null;
}

function getFilteredBlogLots() {
  const q = state.blog.searchQuery.trim().toLowerCase();
  return state.lots.filter((lot) => {
    const matchCat = state.blog.selectedCategory === '전체' || lot.category === state.blog.selectedCategory;
    if (!matchCat) return false;
    if (!q) return true;
    return [lot.name, lot.region, lot.category, lot.address, ...(lot.destinations || [])].join(' ').toLowerCase().includes(q);
  });
}

function getActiveBlogDuration() {
  if (state.blog.timeMode === 'clock') {
    const parsed = calculateDurationFromTimes(state.blog.entryDatetime, state.blog.exitDatetime);
    return parsed.valid ? parsed.minutes : 0;
  }
  return state.blog.durationMinutes;
}

function getActiveBlogEntryHour() {
  if (state.blog.timeMode === 'clock' && state.blog.entryDatetime) {
    const dt = new Date(state.blog.entryDatetime);
    if (!Number.isNaN(dt.getTime())) return dt.getHours() + dt.getMinutes() / 60;
  }
  return null;
}

function renderBlogCategories() {
  const existing = [...new Set(state.lots.map((l) => l.category).filter(Boolean))];
  const allCats = ['전체', ...BASE_CATEGORIES.slice(1).filter((c) => existing.includes(c))];
  for (const c of existing) if (!allCats.includes(c)) allCats.push(c);
  els.categoryChips.innerHTML = allCats.map((cat) => {
    const active = state.blog.selectedCategory === cat ? 'is-active' : '';
    return `<button type="button" class="cat-chip ${active}" data-cat="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`;
  }).join('');
}

function renderBlogLotList() {
  const filtered = getFilteredBlogLots();
  els.lotCountBadge.textContent = `${filtered.length}곳`;
  if (filtered.length === 0) {
    els.lotList.innerHTML = `<div class="unlisted-box"><p>조건에 맞는 주차장이 없습니다.</p></div>`;
    return;
  }
  els.lotList.innerHTML = filtered.map((lot) => {
    const isSel = lot.id === state.blog.selectedLotId;
    return `
      <button type="button" class="lot-card ${isSel ? 'is-selected' : ''}" role="option" aria-selected="${isSel}" data-lot-id="${escapeHtml(lot.id)}">
        <div class="lot-card-top">
          <span class="lot-name">${escapeHtml(lot.name)}</span>
          <span class="pill pill-muted">${escapeHtml(lot.category)}</span>
        </div>
        <div class="lot-meta-line">${escapeHtml(summarizeLotRate(lot))}</div>
      </button>
    `;
  }).join('');
}

function renderBlogDurationControls() {
  const mins = state.blog.durationMinutes;
  els.durationLabel.textContent = formatDuration(mins);
  els.durationMinutesSub.textContent = `${mins.toLocaleString('ko-KR')}분`;
  els.durationSlider.value = String(Math.min(1440, Math.max(10, mins)));
  els.inputHours.value = String(Math.floor(mins / 60));
  els.inputMins.value = String(mins % 60);

  els.presetChips.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.minutes) === mins);
  });
  els.dayTypeToggle.querySelectorAll('.seg-btn').forEach((btn) => {
    const active = btn.dataset.day === state.blog.dayType;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  if (state.blog.timeMode === 'clock') {
    const parsed = calculateDurationFromTimes(state.blog.entryDatetime, state.blog.exitDatetime);
    if (!parsed.valid) {
      els.clockDurationSummary.textContent = parsed.error;
      els.clockDurationSummary.classList.add('is-error');
    } else {
      els.clockDurationSummary.textContent = `총 주차 시간: ${formatDuration(parsed.minutes)} (${parsed.minutes.toLocaleString('ko-KR')}분)`;
      els.clockDurationSummary.classList.remove('is-error');
    }
  }
}

function renderBlogCalculation() {
  const lot = getSelectedBlogLot();
  if (!lot) return;

  if (lot.caution) {
    els.sampleNoticeBanner.innerHTML = `<strong>출발 전 주의:</strong> ${escapeHtml(lot.caution)}`;
    els.sampleNoticeBanner.classList.remove('hidden');
  } else {
    els.sampleNoticeBanner.classList.add('hidden');
  }

  const diffRates = lot.rates?.weekday && lot.rates?.weekend
    && JSON.stringify(lot.rates.weekday) !== JSON.stringify(lot.rates.weekend);
  els.rateDiffHint.textContent = diffRates ? '평일과 주말·공휴일 요금이 다른 주차장입니다.' : '';
  els.rateDiffHint.classList.toggle('hidden', !diffRates);

  const durationMinutes = getActiveBlogDuration();
  const entryHour = getActiveBlogEntryHour();
  const result = calculateParkingLotFee({
    lot,
    durationMinutes,
    dayType: state.blog.dayType,
    selectedDiscountCodes: [...state.blog.selectedDiscounts],
    entryHour,
  });

  const isStackable = lot.discountPolicy === 'stackable';
  els.discountPolicyBadge.textContent = isStackable ? '중복 합산' : '중복 불가 · 최대 1개';
  els.discountPolicyBadge.className = `pill ${isStackable ? 'pill-green' : 'pill-blue'}`;
  els.discountPolicyDesc.textContent = isStackable
    ? '체크한 할인이 순차 합산됩니다.'
    : '여러 개를 체크해도 가장 절약되는 1개만 자동 적용됩니다.';

  const appliedCodes = new Set(result.appliedDiscounts.map((d) => d.code));
  const ignoredCodes = new Set(result.ignoredDiscounts.map((d) => d.code));
  const discounts = lot.discounts || [];

  if (discounts.length === 0) {
    els.discountList.innerHTML = '<p class="micro-hint" style="margin:0;">별도 할인 조건이 없는 주차장입니다.</p>';
    els.btnClearDiscounts.classList.add('hidden');
  } else {
    els.discountList.innerHTML = discounts.map((d) => {
      const checked = state.blog.selectedDiscounts.has(d.code);
      const isApplied = checked && appliedCodes.has(d.code);
      const isIgnored = checked && ignoredCodes.has(d.code);
      const tag = isApplied ? '<span class="discount-state-tag tag-applied">적용됨</span>'
        : (isIgnored ? '<span class="discount-state-tag tag-ignored">중복 제외</span>' : '');
      return `
        <label class="discount-item ${checked ? 'is-checked' : ''} ${isIgnored ? 'is-ignored' : ''}">
          <input type="checkbox" value="${escapeHtml(d.code)}" ${checked ? 'checked' : ''} />
          <div class="discount-body">
            <div class="discount-title-row">
              <span class="discount-label">${escapeHtml(d.label)}</span>
              <span class="discount-val-badge">${escapeHtml(formatDiscountBadge(d))}</span>
              ${tag}
            </div>
            ${d.note ? `<p class="discount-note">${escapeHtml(d.note)}</p>` : ''}
          </div>
        </label>
      `;
    }).join('');
    els.btnClearDiscounts.classList.toggle('hidden', state.blog.selectedDiscounts.size === 0);
  }

  const dayLabel = state.blog.dayType === 'weekend' ? '주말·휴일' : '평일';
  els.resultLotMeta.textContent = `${lot.name} · ${dayLabel} · ${formatDuration(durationMinutes)}`;

  if (result.graceApplied) {
    els.resultStatusPill.textContent = `무료 회차 ${lot.freeMinutes}분`;
    els.resultStatusPill.classList.remove('hidden');
  } else if (result.savedAmount > 0) {
    els.resultStatusPill.textContent = `${result.discountRatePercent}% 절약`;
    els.resultStatusPill.classList.remove('hidden');
  } else if (result.nightApplied) {
    els.resultStatusPill.textContent = '야간 요금 적용';
    els.resultStatusPill.classList.remove('hidden');
  } else {
    els.resultStatusPill.classList.add('hidden');
  }

  if (result.savedAmount > 0) {
    els.resultOriginalRow.classList.remove('hidden');
    els.resultOriginalFee.textContent = formatWon(result.originalFee);
    els.resultSavedBadge.textContent = `${formatWon(result.savedAmount)} 절약`;
  } else {
    els.resultOriginalRow.classList.add('hidden');
  }

  els.resultFinalFee.textContent = result.finalFee === 0 ? '무료 (0원)' : formatWon(result.finalFee);
  els.resultFinalFee.classList.toggle('is-free', result.finalFee === 0);
  els.resultBreakdown.innerHTML = renderBreakdownMarkup(result.breakdown);

  if (Array.isArray(lot.tips) && lot.tips.length > 0) {
    els.tipsList.innerHTML = lot.tips.map((t) => `<li>${escapeHtml(t)}</li>`).join('');
    els.tipsBox.classList.remove('hidden');
  } else {
    els.tipsBox.classList.add('hidden');
  }

  els.btnBlogCta.href = lot.blogUrl || state.sourceBlog.url;
  els.resultLastUpdated.textContent = `데이터 기준일: ${lot.lastUpdated || '-'} (${lot.verified ? '블로그 검증' : '자동반영'})`;
}

/* ================= 탭 3: 직접 입력 & A vs B 비교 ================= */
function renderCustomCalculation() {
  const c = state.custom;
  els.customDurationBadge.textContent = formatDuration(c.durationMinutes);
  els.customHours.value = String(Math.floor(c.durationMinutes / 60));
  els.customMins.value = String(c.durationMinutes % 60);

  els.customPresetChips.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.cmin) === c.durationMinutes);
  });
  els.customPolicyToggle.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.cpolicy === c.discountPolicy);
  });

  const discounts = [];
  if (c.discountFreeMinutes > 0) discounts.push({ code: 'f', label: `무료 ${formatDuration(c.discountFreeMinutes)}`, type: 'freeMinutes', value: c.discountFreeMinutes });
  if (c.discountPct > 0) discounts.push({ code: 'p', label: `${c.discountPct}% 할인`, type: 'percent', value: c.discountPct });
  if (c.discountFixed > 0) discounts.push({ code: 'x', label: `${formatWon(c.discountFixed)} 차감`, type: 'fixed', value: c.discountFixed });

  const result = calculateFeeCore({
    durationMinutes: c.durationMinutes,
    freeMinutes: c.freeMinutes,
    rate: { baseMinutes: c.baseMinutes, baseFee: c.baseFee, unitMinutes: c.unitMinutes, unitFee: c.unitFee, dailyMax: c.dailyMax },
    discounts,
    discountPolicy: c.discountPolicy,
  });

  els.customStatusPill.classList.toggle('hidden', !(result.graceApplied || result.savedAmount > 0));
  if (result.graceApplied) els.customStatusPill.textContent = '무료 회차';
  else if (result.savedAmount > 0) els.customStatusPill.textContent = `${result.discountRatePercent}% 절약`;

  els.customOriginalRow.classList.toggle('hidden', result.savedAmount === 0);
  if (result.savedAmount > 0) {
    els.customOriginalFee.textContent = formatWon(result.originalFee);
    els.customSavedBadge.textContent = `${formatWon(result.savedAmount)} 절약`;
  }
  els.customFinalFee.textContent = result.finalFee === 0 ? '무료 (0원)' : formatWon(result.finalFee);
  els.customFinalFee.classList.toggle('is-free', result.finalFee === 0);
  els.customBreakdown.innerHTML = renderBreakdownMarkup(result.breakdown);
}

function renderCustomCompare() {
  const dur = state.custom.compareDuration;
  els.cmpDurationBadge.textContent = formatDuration(dur);
  els.cmpPresetChips.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.cmpmin) === dur);
  });

  const calcSide = (side) => calculateFeeCore({
    durationMinutes: dur,
    rate: { baseMinutes: side.baseMinutes, baseFee: side.baseFee, unitMinutes: side.unitMinutes, unitFee: side.unitFee, dailyMax: side.dailyMax },
    discounts: side.pct > 0 ? [{ code: 'p', label: `${side.pct}%`, type: 'percent', value: side.pct }] : [],
  });

  const resA = calcSide(state.custom.cmpA);
  const resB = calcSide(state.custom.cmpB);

  els.cmpAFee.textContent = resA.finalFee === 0 ? '무료 (0원)' : formatWon(resA.finalFee);
  els.cmpBFee.textContent = resB.finalFee === 0 ? '무료 (0원)' : formatWon(resB.finalFee);

  const diff = Math.abs(resA.finalFee - resB.finalFee);
  els.cmpCardA.classList.toggle('is-winner', resA.finalFee < resB.finalFee);
  els.cmpCardB.classList.toggle('is-winner', resB.finalFee < resA.finalFee);

  if (diff === 0) {
    els.cmpWinnerBanner.textContent = `두 주차장의 예상 요금이 ${formatWon(resA.finalFee)}으로 동일합니다.`;
  } else if (resA.finalFee < resB.finalFee) {
    els.cmpWinnerBanner.textContent = `🏆 ${state.custom.cmpA.name}이(가) ${formatWon(diff)} 더 저렴합니다!`;
  } else {
    els.cmpWinnerBanner.textContent = `🏆 ${state.custom.cmpB.name}이(가) ${formatWon(diff)} 더 저렴합니다!`;
  }
}

function syncCustomInputsFromState() {
  const c = state.custom;
  els.customFreeMin.value = String(c.freeMinutes);
  els.customDailyMax.value = String(c.dailyMax);
  els.customBaseMin.value = String(c.baseMinutes);
  els.customBaseFee.value = String(c.baseFee);
  els.customUnitMin.value = String(c.unitMinutes);
  els.customUnitFee.value = String(c.unitFee);
  els.customDiscountPct.value = String(c.discountPct);
  els.customDiscountFree.value = String(c.discountFreeMinutes);
  els.customDiscountFixed.value = String(c.discountFixed);
}

function switchMode(nextMode) {
  state.mode = nextMode;
  const tabMap = [
    ['recommend', els.tabBtnRecommend, els.panelRecommend],
    ['blog', els.tabBtnBlog, els.panelBlog],
    ['custom', els.tabBtnCustom, els.panelCustom],
  ];
  for (const [key, btn, panel] of tabMap) {
    const active = key === nextMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
    panel.classList.toggle('hidden', !active);
  }
  if (nextMode === 'recommend') renderRecAll();
  else if (nextMode === 'blog') {
    renderBlogDurationControls();
    renderBlogCalculation();
  } else {
    renderCustomCalculation();
    renderCustomCompare();
  }
}

/* ================= 이벤트 바인딩 ================= */
function bindEvents() {
  els.btnStopTimer.addEventListener('click', stopParkingTimer);

  [els.tabBtnRecommend, els.tabBtnBlog, els.tabBtnCustom].forEach((btn) => {
    btn.addEventListener('click', () => switchMode(btn.dataset.mode));
  });

  // -------- 탭 1 --------
  els.recDestSearch.addEventListener('input', (e) => {
    state.rec.searchQuery = e.target.value;
    els.recDestClear.classList.toggle('hidden', !state.rec.searchQuery);
    renderRecAll();
  });

  els.recDestClear.addEventListener('click', () => {
    state.rec.searchQuery = '';
    els.recDestSearch.value = '';
    els.recDestClear.classList.add('hidden');
    renderRecAll();
    els.recDestSearch.focus();
  });

  els.btnToggleAllDests.addEventListener('click', () => {
    state.rec.allDestsOpen = !state.rec.allDestsOpen;
    renderRecDestinationControls();
  });

  const handleDestClick = (e) => {
    const btn = e.target.closest('[data-dest]');
    if (!btn) return;
    state.rec.selectedDestination = btn.dataset.dest;
    state.rec.allDestsOpen = false;
    state.rec.searchQuery = '';
    els.recDestSearch.value = '';
    els.recDestClear.classList.add('hidden');
    renderRecAll();
  };
  els.recQuickDests.addEventListener('click', handleDestClick);
  els.recDestList.addEventListener('click', handleDestClick);

  els.recCategoryChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.cat-chip');
    if (!chip) return;
    state.rec.category = chip.dataset.rcat;
    renderRecDestinationControls();
  });

  els.recDayToggle.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.rec.dayType = btn.dataset.rday;
    renderRecAll();
  });

  els.recPresetChips.addEventListener('click', (e) => {
    const btn = e.target.closest('.mini-preset');
    if (!btn) return;
    state.rec.durationMinutes = Number(btn.dataset.rmin);
    renderRecAll();
  });

  els.btnToggleTimeDetail.addEventListener('click', () => {
    state.rec.timeDrawerOpen = !state.rec.timeDrawerOpen;
    renderRecTimeControls();
  });

  els.recDurationSlider.addEventListener('input', (e) => {
    state.rec.durationMinutes = Number(e.target.value);
    renderRecAll();
  });
  els.recMinus30.addEventListener('click', () => {
    state.rec.durationMinutes = Math.max(30, state.rec.durationMinutes - 30);
    renderRecAll();
  });
  els.recPlus30.addEventListener('click', () => {
    state.rec.durationMinutes = Math.min(43200, state.rec.durationMinutes + 30);
    renderRecAll();
  });

  els.recEntryPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('.mini-preset');
    if (!btn) return;
    const v = btn.dataset.entry;
    state.rec.entryTimeStr = v === 'now' ? getCurrentHHMM() : v;
    renderRecAll();
  });

  els.recEntryTime.addEventListener('change', (e) => {
    state.rec.entryTimeStr = e.target.value;
    renderRecAll();
  });

  els.btnToggleVehicle.addEventListener('click', () => {
    state.rec.vehicleDrawerOpen = !state.rec.vehicleDrawerOpen;
    renderRecBenefits();
  });

  const handleBenefitToggle = (e) => {
    const chip = e.target.closest('.benefit-chip');
    if (!chip) return;
    const tag = chip.dataset.benefit;
    if (state.rec.selectedBenefits.has(tag)) state.rec.selectedBenefits.delete(tag);
    else state.rec.selectedBenefits.add(tag);
    saveVehicleBenefits(state.rec.selectedBenefits);
    renderRecAll();
  };
  els.recVehicleBenefits.addEventListener('click', handleBenefitToggle);
  els.recVisitBenefits.addEventListener('click', handleBenefitToggle);

  els.recClearVehicle.addEventListener('click', () => {
    const vehicleIds = new Set(USER_BENEFIT_CATALOG.vehicle.map((b) => b.tag));
    for (const id of vehicleIds) state.rec.selectedBenefits.delete(id);
    saveVehicleBenefits(state.rec.selectedBenefits);
    renderRecAll();
  });

  els.recClearBenefits.addEventListener('click', () => {
    state.rec.selectedBenefits.clear();
    saveVehicleBenefits(state.rec.selectedBenefits);
    renderRecAll();
  });

  els.recPriorityToggle.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.rec.priority = btn.dataset.priority;
    renderRecRanking();
  });

  els.recSituationFilters.addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-pill');
    if (!btn) return;
    const key = btn.dataset.filter;
    state.rec.filters[key] = !state.rec.filters[key];
    renderRecRanking();
  });

  // 결과 공유 + 딥링크 복사
  els.btnShareRec.addEventListener('click', async () => {
    const res = state.rec.lastResult;
    if (!res || res.recommendations.length === 0) return;
    const top1 = res.recommendations[0];
    const top2 = res.recommendations[1];
    const shareUrl = buildDeepLinkUrl();
    const lines = [
      `[그로비트 주차 추천] ${res.destinationName} (${formatDuration(state.rec.durationMinutes)})`,
      `🥇 1순위: ${top1.lot.name} (${top1.calc.finalFee === 0 ? '무료' : formatWon(top1.calc.finalFee)})`,
    ];
    if (top2) lines.push(`🥈 2순위: ${top2.lot.name} (${top2.calc.finalFee === 0 ? '무료' : formatWon(top2.calc.finalFee)})`);
    lines.push(shareUrl);
    const shareText = lines.join('\n');

    if (navigator.share) {
      try {
        await navigator.share({ title: `${res.destinationName} 주차장 추천`, text: shareText, url: shareUrl });
        return;
      } catch {
        // 사용자 취소 또는 미지원 시 클립보드 폴백
      }
    }
    await copyToClipboard(shareText, '추천 결과와 공유 링크가 복사되었습니다!');
  });

  // 추천 카드 내부 액션 (주소 복사 / 타이머 시작 / 상세 계산기 열기)
  els.recRankingList.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('[data-copy-addr]');
    if (copyBtn) {
      copyToClipboard(copyBtn.dataset.copyAddr, '내비용 주소가 복사되었습니다!');
      return;
    }
    const timerBtn = e.target.closest('[data-start-timer]');
    if (timerBtn) {
      let codes = [];
      try { codes = JSON.parse(timerBtn.dataset.timerCodes || '[]'); } catch { codes = []; }
      startParkingTimer(timerBtn.dataset.startTimer, codes);
      return;
    }
    const detailBtn = e.target.closest('[data-open-detail-lot]');
    if (detailBtn) {
      state.blog.selectedLotId = detailBtn.dataset.openDetailLot;
      state.blog.dayType = state.rec.dayType;
      state.blog.durationMinutes = state.rec.durationMinutes;
      state.blog.selectedDiscounts.clear();
      renderBlogLotList();
      switchMode('blog');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  // -------- 탭 2 --------
  els.lotSearch.addEventListener('input', (e) => {
    state.blog.searchQuery = e.target.value;
    els.lotSearchClear.classList.toggle('hidden', !state.blog.searchQuery);
    renderBlogLotList();
  });
  els.lotSearchClear.addEventListener('click', () => {
    state.blog.searchQuery = '';
    els.lotSearch.value = '';
    els.lotSearchClear.classList.add('hidden');
    renderBlogLotList();
  });
  els.categoryChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.cat-chip');
    if (!chip) return;
    state.blog.selectedCategory = chip.dataset.cat;
    renderBlogCategories();
    renderBlogLotList();
  });
  els.lotList.addEventListener('click', (e) => {
    const card = e.target.closest('.lot-card');
    if (!card) return;
    state.blog.selectedLotId = card.dataset.lotId;
    state.blog.selectedDiscounts.clear();
    renderBlogLotList();
    renderBlogCalculation();
  });
  els.dayTypeToggle.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.blog.dayType = btn.dataset.day;
    renderBlogDurationControls();
    renderBlogCalculation();
  });

  document.querySelectorAll('[data-time-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.blog.timeMode = btn.dataset.timeMode;
      document.querySelectorAll('[data-time-mode]').forEach((b) => b.classList.toggle('is-active', b.dataset.timeMode === state.blog.timeMode));
      els.timeModeDuration.classList.toggle('hidden', state.blog.timeMode !== 'duration');
      els.timeModeClock.classList.toggle('hidden', state.blog.timeMode !== 'clock');
      renderBlogDurationControls();
      renderBlogCalculation();
    });
  });

  const setBlogDur = (m) => {
    state.blog.durationMinutes = Math.max(0, Math.min(43200, Math.round(m)));
    renderBlogDurationControls();
    renderBlogCalculation();
  };
  els.durationSlider.addEventListener('input', (e) => setBlogDur(Number(e.target.value)));
  els.btnMinus10.addEventListener('click', () => setBlogDur(Math.max(10, state.blog.durationMinutes - 10)));
  els.btnPlus10.addEventListener('click', () => setBlogDur(state.blog.durationMinutes + 10));
  els.presetChips.addEventListener('click', (e) => {
    const btn = e.target.closest('.preset-btn');
    if (btn) setBlogDur(Number(btn.dataset.minutes));
  });
  const handleManualHm = () => setBlogDur((Number(els.inputHours.value) || 0) * 60 + Math.min(59, Number(els.inputMins.value) || 0));
  els.inputHours.addEventListener('change', handleManualHm);
  els.inputMins.addEventListener('change', handleManualHm);
  els.entryDatetime.addEventListener('change', (e) => { state.blog.entryDatetime = e.target.value; renderBlogDurationControls(); renderBlogCalculation(); });
  els.exitDatetime.addEventListener('change', (e) => { state.blog.exitDatetime = e.target.value; renderBlogDurationControls(); renderBlogCalculation(); });

  els.discountList.addEventListener('change', (e) => {
    const input = e.target.closest('input[type="checkbox"]');
    if (!input) return;
    if (input.checked) state.blog.selectedDiscounts.add(input.value);
    else state.blog.selectedDiscounts.delete(input.value);
    renderBlogCalculation();
  });
  els.btnClearDiscounts.addEventListener('click', () => { state.blog.selectedDiscounts.clear(); renderBlogCalculation(); });
  els.btnStartTimerDetail.addEventListener('click', () => {
    const lot = getSelectedBlogLot();
    if (lot) startParkingTimer(lot.id, [...state.blog.selectedDiscounts]);
  });

  // -------- 탭 3 --------
  document.querySelectorAll('[data-custom-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.custom.view = btn.dataset.customView;
      document.querySelectorAll('[data-custom-view]').forEach((b) => {
        const active = b.dataset.customView === state.custom.view;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      els.customSingleView.classList.toggle('hidden', state.custom.view !== 'single');
      els.customCompareView.classList.toggle('hidden', state.custom.view !== 'compare');
      if (state.custom.view === 'compare') renderCustomCompare();
    });
  });

  const bindNum = (el, key, maxVal = Infinity) => {
    el.addEventListener('input', () => {
      state.custom[key] = Math.max(0, Math.min(maxVal, Number(el.value) || 0));
      renderCustomCalculation();
    });
  };
  bindNum(els.customFreeMin, 'freeMinutes', 1440);
  bindNum(els.customDailyMax, 'dailyMax', 1000000);
  bindNum(els.customBaseMin, 'baseMinutes', 1440);
  bindNum(els.customBaseFee, 'baseFee', 500000);
  bindNum(els.customUnitMin, 'unitMinutes', 1440);
  bindNum(els.customUnitFee, 'unitFee', 100000);
  bindNum(els.customDiscountPct, 'discountPct', 100);
  bindNum(els.customDiscountFree, 'discountFreeMinutes', 10080);
  bindNum(els.customDiscountFixed, 'discountFixed', 500000);

  els.customPresetChips.addEventListener('click', (e) => {
    const btn = e.target.closest('.preset-btn');
    if (!btn) return;
    state.custom.durationMinutes = Number(btn.dataset.cmin);
    renderCustomCalculation();
  });
  const handleCustomHm = () => {
    state.custom.durationMinutes = (Number(els.customHours.value) || 0) * 60 + Math.min(59, Number(els.customMins.value) || 0);
    renderCustomCalculation();
  };
  els.customHours.addEventListener('change', handleCustomHm);
  els.customMins.addEventListener('change', handleCustomHm);
  els.customPolicyToggle.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.custom.discountPolicy = btn.dataset.cpolicy;
    renderCustomCalculation();
  });

  document.querySelectorAll('[data-custom-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.customPreset;
      if (p === 'public') Object.assign(state.custom, { freeMinutes: 10, baseMinutes: 30, baseFee: 1200, unitMinutes: 10, unitFee: 400, dailyMax: 12000, discountPct: 50, discountFreeMinutes: 0, discountFixed: 0 });
      else if (p === 'building') Object.assign(state.custom, { freeMinutes: 15, baseMinutes: 30, baseFee: 3000, unitMinutes: 10, unitFee: 1000, dailyMax: 30000, discountPct: 0, discountFreeMinutes: 60, discountFixed: 0 });
      else Object.assign(state.custom, { freeMinutes: 0, baseMinutes: 30, baseFee: 0, unitMinutes: 10, unitFee: 0, dailyMax: 0, durationMinutes: 60, discountPct: 0, discountFreeMinutes: 0, discountFixed: 0 });
      syncCustomInputsFromState();
      renderCustomCalculation();
    });
  });

  // A vs B 비교 바인딩
  els.cmpPresetChips.addEventListener('click', (e) => {
    const btn = e.target.closest('.preset-btn');
    if (!btn) return;
    state.custom.compareDuration = Number(btn.dataset.cmpmin);
    renderCustomCompare();
  });
  const bindCmp = (el, sideKey, field, isText = false) => {
    el.addEventListener('input', () => {
      state.custom[sideKey][field] = isText ? (el.value || sideKey) : Math.max(0, Number(el.value) || 0);
      renderCustomCompare();
    });
  };
  bindCmp(els.cmpAName, 'cmpA', 'name', true);
  bindCmp(els.cmpABmin, 'cmpA', 'baseMinutes');
  bindCmp(els.cmpABfee, 'cmpA', 'baseFee');
  bindCmp(els.cmpAUmin, 'cmpA', 'unitMinutes');
  bindCmp(els.cmpAUfee, 'cmpA', 'unitFee');
  bindCmp(els.cmpAMax, 'cmpA', 'dailyMax');
  bindCmp(els.cmpAPct, 'cmpA', 'pct');
  bindCmp(els.cmpBName, 'cmpB', 'name', true);
  bindCmp(els.cmpBBmin, 'cmpB', 'baseMinutes');
  bindCmp(els.cmpBBfee, 'cmpB', 'baseFee');
  bindCmp(els.cmpBUmin, 'cmpB', 'unitMinutes');
  bindCmp(els.cmpBUfee, 'cmpB', 'unitFee');
  bindCmp(els.cmpBMax, 'cmpB', 'dailyMax');
  bindCmp(els.cmpBPct, 'cmpB', 'pct');
}

/* ================= PWA Service Worker & 자동 최신화 ================= */
let swRegistration = null;
let lastDataSignature = '';
let lastLiveCheckAt = 0;

function computeDataSignature(payload) {
  return [
    payload.updatedAt || '',
    Array.isArray(payload.destinations) ? payload.destinations.length : 0,
    Array.isArray(payload.lots) ? payload.lots.length : 0,
    payload.sourceBlog?.requestPostUrl || '',
  ].join('|');
}

async function fetchLatestPayload() {
  const freshUrl = `${DATA_URL}?t=${Date.now()}`;
  try {
    const resp = await fetch(freshUrl, { cache: 'no-store' });
    if (resp.ok) return await resp.json();
  } catch {
    // 오프라인(지하주차장 등) 시 Service Worker 캐시 폴백
  }
  const fallbackResp = await fetch(DATA_URL);
  if (!fallbackResp.ok) throw new Error(`HTTP ${fallbackResp.status}`);
  return fallbackResp.json();
}

function updateHeaderStatsBadge() {
  if (!els.headerStatsBadge) return;
  els.headerStatsBadge.innerHTML = `<span class="header-live-dot" aria-hidden="true"></span>${state.destinations.length}곳 · ${state.lots.length}개 주차장`;
}

function applyPayload(payload, { isRefresh = false } = {}) {
  state.sourceBlog = { ...state.sourceBlog, ...(payload.sourceBlog || {}) };
  state.lots = Array.isArray(payload.lots) ? payload.lots : [];
  state.destinations = deriveDestinationsFromLots(state.lots, payload.destinations);

  if (!state.rec.selectedDestination || !state.destinations.some((d) => d.name === state.rec.selectedDestination)) {
    state.rec.selectedDestination = state.destinations.find((d) => d.name === '코엑스 (삼성역)')?.name || state.destinations[0]?.name || null;
  }
  if (!state.blog.selectedLotId || !state.lots.some((l) => l.id === state.blog.selectedLotId)) {
    state.blog.selectedLotId = state.lots[0]?.id || null;
  }

  updateHeaderStatsBadge();
  els.btnRequestPlace.href = getRequestPlaceUrl();
  if (state.sourceBlog.requestPostUrl) {
    els.btnRequestPlace.textContent = '블로그 댓글로 추가 요청 ↗';
  }

  if (!isRefresh) {
    applyUrlParams();
  }

  renderRecAll();
  renderBlogCategories();
  renderBlogLotList();
  renderBlogDurationControls();
  renderBlogCalculation();
  renderActiveTimer();
}

async function checkForLiveUpdates() {
  const now = Date.now();
  if (now - lastLiveCheckAt < 60 * 1000) return;
  lastLiveCheckAt = now;

  if (swRegistration) {
    swRegistration.update().catch(() => {});
  }

  try {
    const payload = await fetchLatestPayload();
    const sig = computeDataSignature(payload);
    if (lastDataSignature && sig !== lastDataSignature) {
      lastDataSignature = sig;
      applyPayload(payload, { isRefresh: true });
      showToast(`최신 주차장 정보(${state.destinations.length}곳)로 업데이트되었습니다.`);
    }
  } catch {
    // 오프라인 상태에서는 기존 캐시 데이터 유지
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    const hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      try {
        const lastReload = Number(sessionStorage.getItem('grovit_sw_reloaded_at') || '0');
        if (Date.now() - lastReload < 15000) return;
        sessionStorage.setItem('grovit_sw_reloaded_at', String(Date.now()));
      } catch {
        // ignore storage restrictions
      }
      window.location.reload();
    });

    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        swRegistration = reg;
        reg.update().catch(() => {});
      })
      .catch(() => {});
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForLiveUpdates();
    }
  });
  window.addEventListener('online', () => {
    checkForLiveUpdates();
  });
}

/* ================= 초기화 ================= */
async function bootstrap() {
  const now = new Date();
  now.setMinutes(Math.floor(now.getMinutes() / 10) * 10, 0, 0);
  state.blog.entryDatetime = toDatetimeLocalString(now);
  state.blog.exitDatetime = toDatetimeLocalString(new Date(now.getTime() + 120 * 60000));
  els.entryDatetime.value = state.blog.entryDatetime;
  els.exitDatetime.value = state.blog.exitDatetime;

  bindEvents();
  syncCustomInputsFromState();
  renderCustomCalculation();
  renderCustomCompare();
  registerServiceWorker();

  try {
    const payload = await fetchLatestPayload();
    lastDataSignature = computeDataSignature(payload);
    lastLiveCheckAt = Date.now();
    applyPayload(payload, { isRefresh: false });
  } catch (err) {
    const fileHint = window.location.protocol === 'file:'
      ? ' 파일을 직접 여신 경우 CORS 제한으로 JSON을 읽을 수 없습니다. <code>python -m http.server 8000</code> 실행 후 접속해 주세요.'
      : '';
    els.loadErrorBanner.innerHTML = `<strong>주차장 데이터를 불러오지 못했습니다.</strong> (${escapeHtml(err.message)})${fileHint}`;
    els.loadErrorBanner.classList.remove('hidden');
  }
}

bootstrap();

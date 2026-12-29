/**
 * 목적지 기반 1·2·3순위 최적 주차장 자동 추천 순수 엔진 (v2.1)
 *
 * - 내 차량·법정 감면 + 장소 맞춤 방문 혜택 자동 매칭
 * - 입차 시각(entryHour) 지정 시 주간·야간 할인/무료 시간대 자동 반영 및 마감시간 초과 경고
 * - 현장 상황 필터(실내만 / 24시간 / 대형) 및 대형 SUV 높이 제한 / 5등급 계절 할증 반영
 */

import {
  calculateParkingLotFee,
  checkOperatingHoursWarning,
  formatWon,
} from './calculator.js';

export const USER_BENEFIT_CATALOG = {
  vehicle: [
    { tag: 'compact', label: '경차' },
    { tag: 'low_emission_12', label: '저공해 1·2종' },
    { tag: 'low_emission_3', label: '저공해 3종' },
    { tag: 'ev_charge', label: '전기차 충전' },
    { tag: 'multichild_2', label: '다자녀(2자녀)' },
    { tag: 'multichild_3', label: '다자녀(3자녀+)' },
    { tag: 'disabled', label: '장애인' },
    { tag: 'veteran', label: '국가유공자' },
    { tag: 'pregnant', label: '임산부' },
    { tag: 'suv_tall', label: '대형 SUV(1.8m+)' },
    { tag: 'grade5_winter', label: '5등급 차량(12~3월)' },
  ],
  visit: [
    { tag: 'medical_visit', label: '외래·검진·입퇴원' },
    { tag: 'inpatient_caregiver', label: '입원 보호자' },
    { tag: 'movie_culture', label: '영화·전시·공연 티켓' },
    { tag: 'shop_30k', label: '3~5만원 구매' },
    { tag: 'shop_100k', label: '10만원 구매' },
    { tag: 'shop_150k', label: '15만원 구매' },
    { tag: 'dept_app', label: '백화점 앱 쿠폰' },
    { tag: 'train_ticket', label: 'KTX·SRT 승차권' },
    { tag: 'transit_transfer', label: '지하철·버스 환승' },
    { tag: 'parking_app', label: '주차 앱 사전예약' },
  ],
};

function normalizeQuery(str) {
  return String(str || '').toLowerCase().replace(/\s+/g, '');
}

export function expandUserBenefits(selectedTags) {
  const expanded = new Set(selectedTags || []);
  if (expanded.has('multichild_3')) expanded.add('multichild_2');
  if (expanded.has('shop_150k')) {
    expanded.add('shop_100k');
    expanded.add('shop_30k');
  }
  if (expanded.has('shop_100k')) expanded.add('shop_30k');
  return expanded;
}

export function searchDestinations(query, destinations = [], lots = []) {
  const q = normalizeQuery(query);
  if (!q) return destinations;

  return destinations.filter((dest) => {
    const relatedLots = lots.filter((l) => (l.destinations || []).includes(dest.name));
    const haystack = [
      dest.name,
      dest.category,
      dest.region,
      ...(dest.aliases || []),
      ...relatedLots.map((l) => l.name),
    ].map(normalizeQuery).join(' ');
    return haystack.includes(q);
  });
}

export function getLotsForDestination(destinationName, lots = []) {
  return lots.filter((lot) => {
    if (Array.isArray(lot.destinations) && lot.destinations.includes(destinationName)) {
      return true;
    }
    return lot.destination === destinationName || lot.name === destinationName;
  });
}

export function getRelevantVisitBenefits(candidateLots = []) {
  const availableTags = new Set();
  for (const lot of candidateLots) {
    for (const d of lot.discounts || []) {
      const tag = d.benefitTag || d.code;
      if (tag) availableTags.add(tag);
    }
  }
  return USER_BENEFIT_CATALOG.visit.filter((item) => availableTags.has(item.tag));
}

export function matchDiscountsForLot(lot, expandedBenefits) {
  const matchedCodes = [];
  for (const d of lot.discounts || []) {
    const primaryTag = d.benefitTag || d.code;
    if (!expandedBenefits.has(primaryTag)) continue;
    if (Array.isArray(d.requiresAnyTag) && d.requiresAnyTag.length > 0) {
      const hasCombo = d.requiresAnyTag.some((t) => expandedBenefits.has(t));
      if (!hasCombo) continue;
    }
    matchedCodes.push(d.code);
  }
  return matchedCodes;
}

export function recommendParkingLots({
  destinationName,
  lots = [],
  durationMinutes = 120,
  dayType = 'weekday',
  selectedBenefitTags = [],
  priority = 'balanced',
  entryHour = null,
  filters = {},
}) {
  const allCandidates = getLotsForDestination(destinationName, lots);
  if (allCandidates.length === 0) {
    return {
      destinationName,
      priority,
      totalCandidateCount: 0,
      filteredOutCount: 0,
      mainReferenceFee: null,
      recommendations: [],
    };
  }

  // 현장 상황 필터 적용
  const candidates = allCandidates.filter((lot) => {
    if (filters.indoorOnly && !lot.indoor) return false;
    if (filters.is24hOnly && !lot.is24h) return false;
    if (filters.largeOnly && !lot.largeCapacity) return false;
    return true;
  });

  const filteredOutCount = allCandidates.length - candidates.length;
  if (candidates.length === 0) {
    return {
      destinationName,
      priority,
      totalCandidateCount: allCandidates.length,
      filteredOutCount,
      mainReferenceFee: null,
      recommendations: [],
    };
  }

  const expandedBenefits = expandUserBenefits(selectedBenefitTags);
  const hasTallSuv = expandedBenefits.has('suv_tall');
  const applyGrade5Surcharge = expandedBenefits.has('grade5_winter');

  // 본관 기준 비교 금액 산출 (필터와 무관하게 대표 주차장 요금 기준 유지)
  const mainCandidate = allCandidates.find((l) => l.role === 'main') || allCandidates[0];
  const mainCalc = calculateParkingLotFee({
    lot: mainCandidate,
    durationMinutes,
    dayType,
    selectedDiscountCodes: matchDiscountsForLot(mainCandidate, expandedBenefits),
    entryHour,
    applyGrade5Surcharge,
  });
  const mainReferenceFee = mainCalc.finalFee;

  const evaluated = candidates.map((lot) => {
    const matchedCodes = matchDiscountsForLot(lot, expandedBenefits);
    const calc = calculateParkingLotFee({
      lot,
      durationMinutes,
      dayType,
      selectedDiscountCodes: matchedCodes,
      entryHour,
      applyGrade5Surcharge,
    });

    const walkMinutes = (
      lot.walkMinutesByDestination && Number.isFinite(lot.walkMinutesByDestination[destinationName])
    )
      ? lot.walkMinutesByDestination[destinationName]
      : (Number.isFinite(lot.walkMinutes) ? lot.walkMinutes : 5);

    const heightLimit = Number(lot.heightLimitMeters) || 0;
    const heightBlocked = hasTallSuv && heightLimit > 0 && heightLimit <= 2.0;
    const closingWarning = checkOperatingHoursWarning(entryHour, durationMinutes, lot.operatingHours);
    const closingBlocked = Boolean(closingWarning);
    const isBlocked = heightBlocked || closingBlocked;

    const balancedScore = calc.finalFee + walkMinutes * 220 + (heightBlocked ? 500000 : 0) + (closingBlocked ? 300000 : 0);

    return {
      lot,
      walkMinutes,
      heightBlocked,
      heightWarningText: heightBlocked ? `차량 높이 ${heightLimit}m 제한 — 대형 SUV 진입 불가/주의` : null,
      closingBlocked,
      closingWarningText: closingWarning,
      isBlocked,
      matchedCodes,
      calc,
      balancedScore,
    };
  });

  evaluated.sort((a, b) => {
    if (a.isBlocked !== b.isBlocked) return a.isBlocked ? 1 : -1;
    if (priority === 'cheapest') {
      if (a.calc.finalFee !== b.calc.finalFee) return a.calc.finalFee - b.calc.finalFee;
      return a.walkMinutes - b.walkMinutes;
    }
    if (priority === 'closest') {
      if (a.walkMinutes !== b.walkMinutes) return a.walkMinutes - b.walkMinutes;
      return a.calc.finalFee - b.calc.finalFee;
    }
    if (a.balancedScore !== b.balancedScore) return a.balancedScore - b.balancedScore;
    if (a.calc.finalFee !== b.calc.finalFee) return a.calc.finalFee - b.calc.finalFee;
    return a.walkMinutes - b.walkMinutes;
  });

  const nonBlockedFees = evaluated.filter((e) => !e.isBlocked).map((e) => e.calc.finalFee);
  const minFee = nonBlockedFees.length > 0 ? Math.min(...nonBlockedFees) : Infinity;

  const recommendations = evaluated.map((item, idx) => {
    const rank = idx + 1;
    const savingsVsMain = (item.lot.id !== mainCandidate.id)
      ? Math.max(0, mainReferenceFee - item.calc.finalFee)
      : 0;

    const summaryTags = [];
    if (item.walkMinutes <= 2) summaryTags.push('직결·초인접');
    else summaryTags.push(`도보·이동 ${item.walkMinutes}분`);

    if (item.calc.nightApplied) summaryTags.push('야간 할인/무료 반영');
    if (item.calc.appliedDiscounts.length > 0) {
      summaryTags.push(item.calc.appliedDiscounts.map((d) => d.label).join('+'));
    } else if (item.calc.finalFee === 0) {
      summaryTags.push('무료 주차');
    } else if (item.calc.finalFee === minFee && !item.isBlocked) {
      summaryTags.push('최저가');
    }
    if (item.lot.indoor) summaryTags.push('실내');
    if (item.lot.is24h) summaryTags.push('24시간');

    return {
      rank,
      ...item,
      savingsVsMain,
      reasonSummary: summaryTags.join(' · '),
    };
  });

  return {
    destinationName,
    priority,
    totalCandidateCount: allCandidates.length,
    filteredOutCount,
    mainReferenceFee,
    mainLotName: mainCandidate.name,
    recommendations,
  };
}

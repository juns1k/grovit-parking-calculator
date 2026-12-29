/**
 * 그로비트 GROVIT 주차장 요금·할인 순수 계산 엔진 (v2.1)
 *
 * 지원 규칙:
 * - 무료 회차(freeMinutes), 올림(Math.ceil) 단위 과금, 단일/다일(24h 반복) 일 최대요금 캡
 * - 입차 시각(entryHour) 지정 시 주간/야간 할인·무료 시간대 자동 분할 계산 및 운영 마감시간 경고
 * - 12~3월 배출가스 5등급 공영주차장 할증(+50%) 반영
 * - 할인 유형 5종: percent, freeMinutes, fixed, flatCap, freeThenPercent
 * - 중복 할인 정책: highest_only(최대 절약 1개 자동 선택) / stackable(순차 합산)
 */

const MINUTES_PER_DAY = 1440;

function toSafeInt(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

export function formatDuration(minutes) {
  const safe = toSafeInt(minutes, 0);
  if (safe === 0) return '0분';

  const days = Math.floor(safe / MINUTES_PER_DAY);
  const remAfterDays = safe % MINUTES_PER_DAY;
  const hours = Math.floor(remAfterDays / 60);
  const mins = remAfterDays % 60;

  const parts = [];
  if (days > 0) parts.push(`${days}일`);
  if (hours > 0) parts.push(`${hours}시간`);
  if (mins > 0) parts.push(`${mins}분`);
  return parts.join(' ');
}

export function formatWon(amount) {
  const safe = Math.max(0, Math.round(Number(amount) || 0));
  return `${safe.toLocaleString('ko-KR')}원`;
}

export function formatClockHour(hourFloat) {
  if (!Number.isFinite(hourFloat)) return '';
  const totalMins = Math.round(hourFloat * 60);
  const dayOffset = Math.floor(totalMins / MINUTES_PER_DAY);
  const modMins = ((totalMins % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hh = String(Math.floor(modMins / 60)).padStart(2, '0');
  const mm = String(modMins % 60).padStart(2, '0');
  return dayOffset > 0 ? `익일 ${hh}:${mm}` : `${hh}:${mm}`;
}

export function parseTimeToHourFloat(timeStr) {
  if (timeStr === null || timeStr === undefined || timeStr === '') return null;
  if (typeof timeStr === 'number' && Number.isFinite(timeStr)) return timeStr;
  const m = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  return hh + mm / 60;
}

export function formatDiscountBadge(discount) {
  if (!discount) return '';
  if (discount.type === 'percent') return `${toSafeInt(discount.value)}% 할인`;
  if (discount.type === 'freeMinutes') {
    if (toSafeInt(discount.value) >= MINUTES_PER_DAY) return '당일 무료';
    return `${formatDuration(discount.value)} 무료`;
  }
  if (discount.type === 'fixed') return `${formatWon(discount.value)} 할인`;
  if (discount.type === 'flatCap') {
    const cap = toSafeInt(discount.capMinutes, MINUTES_PER_DAY);
    const periodLabel = cap >= MINUTES_PER_DAY ? '1일' : formatDuration(cap);
    return `${periodLabel} ${formatWon(discount.value)}`;
  }
  if (discount.type === 'freeThenPercent') {
    return `${formatDuration(discount.freeMinutes)} 무료+${toSafeInt(discount.value)}%`;
  }
  return '';
}

export function calculateDurationFromTimes(entryStr, exitStr) {
  if (!entryStr || !exitStr) {
    return { valid: false, minutes: 0, crossedMidnight: false, error: '입차와 출차 시각을 모두 입력해 주세요.' };
  }

  const timeOnlyRegex = /^(\d{1,2}):(\d{2})$/;
  const entryTimeMatch = String(entryStr).trim().match(timeOnlyRegex);
  const exitTimeMatch = String(exitStr).trim().match(timeOnlyRegex);

  if (entryTimeMatch && exitTimeMatch) {
    const eh = Number(entryTimeMatch[1]);
    const em = Number(entryTimeMatch[2]);
    const xh = Number(exitTimeMatch[1]);
    const xm = Number(exitTimeMatch[2]);

    if (eh > 23 || em > 59 || xh > 23 || xm > 59) {
      return { valid: false, minutes: 0, crossedMidnight: false, error: '올바른 시각 형식(00:00~23:59)이 아닙니다.' };
    }

    const entryTotal = eh * 60 + em;
    const exitTotal = xh * 60 + xm;
    if (exitTotal < entryTotal) {
      return {
        valid: true,
        minutes: MINUTES_PER_DAY - entryTotal + exitTotal,
        crossedMidnight: true,
        error: null,
      };
    }

    return {
      valid: true,
      minutes: exitTotal - entryTotal,
      crossedMidnight: false,
      error: null,
    };
  }

  const entryDate = new Date(entryStr);
  const exitDate = new Date(exitStr);
  if (Number.isNaN(entryDate.getTime()) || Number.isNaN(exitDate.getTime())) {
    return { valid: false, minutes: 0, crossedMidnight: false, error: '날짜·시각 형식을 확인해 주세요.' };
  }

  const diffMs = exitDate.getTime() - entryDate.getTime();
  if (diffMs < 0) {
    return { valid: false, minutes: 0, crossedMidnight: false, error: '출차 시각은 입차 시각 이후여야 합니다.' };
  }

  const minutes = Math.round(diffMs / 60000);
  const crossedMidnight = entryDate.toDateString() !== exitDate.toDateString();
  return { valid: true, minutes, crossedMidnight, error: null };
}

/**
 * 입차 시각 기준 주간/야간 분(minute) 분할
 */
export function splitDayNightMinutes(entryHour, durationMinutes, nightPolicy) {
  const safeDuration = toSafeInt(durationMinutes, 0);
  if (!nightPolicy || !Number.isFinite(entryHour) || safeDuration === 0) {
    return { dayMinutes: safeDuration, nightMinutes: 0 };
  }

  const startMin = Math.round(Number(nightPolicy.startHour) * 60) % MINUTES_PER_DAY;
  const endMin = Math.round(Number(nightPolicy.endHour) * 60) % MINUTES_PER_DAY;
  const entryStart = ((Math.round(entryHour * 60) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;

  const isNight = (m) => (startMin < endMin ? (m >= startMin && m < endMin) : (m >= startMin || m < endMin));

  // 24시간 단위 전체 일수 최적화
  const fullDays = Math.floor(safeDuration / MINUTES_PER_DAY);
  const rem = safeDuration % MINUTES_PER_DAY;

  let nightPerFullDay = 0;
  if (fullDays > 0) {
    nightPerFullDay = startMin < endMin
      ? (endMin - startMin)
      : (MINUTES_PER_DAY - startMin + endMin);
  }

  let remNight = 0;
  for (let i = 0; i < rem; i += 1) {
    const m = (entryStart + i) % MINUTES_PER_DAY;
    if (isNight(m)) remNight += 1;
  }

  const nightMinutes = fullDays * nightPerFullDay + remNight;
  const dayMinutes = safeDuration - nightMinutes;
  return { dayMinutes, nightMinutes };
}

/**
 * 운영 마감시간 초과 여부 검사
 */
export function checkOperatingHoursWarning(entryHour, durationMinutes, operatingHours) {
  if (!operatingHours || !Number.isFinite(entryHour) || durationMinutes <= 0) {
    return null;
  }
  const openH = Number(operatingHours.open);
  const closeH = Number(operatingHours.close);
  if (!Number.isFinite(openH) || !Number.isFinite(closeH)) return null;

  const exitHour = entryHour + durationMinutes / 60;
  if (entryHour < openH) {
    return `입차 시각(${formatClockHour(entryHour)})이 운영 시작(${formatClockHour(openH)}) 전입니다 (${operatingHours.note || ''})`;
  }
  if (exitHour > closeH) {
    return `출차 예정(${formatClockHour(exitHour)})이 마감(${formatClockHour(closeH)}) 초과 — ${operatingHours.note || '야간 출차 제한 주의'}`;
  }
  return null;
}

function normalizeRate(rate = {}) {
  return {
    baseMinutes: toSafeInt(rate.baseMinutes, 0),
    baseFee: toSafeInt(rate.baseFee, 0),
    unitMinutes: toSafeInt(rate.unitMinutes, 0),
    unitFee: toSafeInt(rate.unitFee, 0),
    dailyMax: rate.dailyMax === null || rate.dailyMax === undefined || rate.dailyMax === ''
      ? 0
      : toSafeInt(rate.dailyMax, 0),
  };
}

function computeFirstDaySegment(minutes, rate) {
  if (minutes <= 0) return { rawFee: 0, extraMinutes: 0, extraUnits: 0 };
  if (minutes <= rate.baseMinutes) return { rawFee: rate.baseFee, extraMinutes: 0, extraUnits: 0 };
  const extraMinutes = minutes - rate.baseMinutes;
  const extraUnits = rate.unitMinutes > 0 ? Math.ceil(extraMinutes / rate.unitMinutes) : 0;
  return { rawFee: rate.baseFee + extraUnits * rate.unitFee, extraMinutes, extraUnits };
}

function computeSubsequentDaySegment(minutes, rate) {
  if (minutes <= 0) return { rawFee: 0, extraUnits: 0 };
  if (rate.unitMinutes > 0 && rate.unitFee > 0) {
    const extraUnits = Math.ceil(minutes / rate.unitMinutes);
    return { rawFee: extraUnits * rate.unitFee, extraUnits };
  }
  return { rawFee: rate.baseFee, extraUnits: 0 };
}

export function calculateBaseFee(durationMinutes, rawRate, options = {}) {
  const duration = toSafeInt(durationMinutes, 0);
  const rate = normalizeRate(rawRate);
  const freeMinutes = toSafeInt(options.freeMinutes, 0);
  const allowGracePeriod = options.allowGracePeriod !== false;

  if (duration === 0) {
    return {
      fee: 0,
      rawFee: 0,
      graceApplied: false,
      dailyMaxApplied: false,
      fullDays: 0,
      remMinutes: 0,
      extraMinutes: 0,
      extraUnits: 0,
      summary: '주차 시간 0분 (요금 없음)',
    };
  }

  if (allowGracePeriod && freeMinutes > 0 && duration <= freeMinutes) {
    return {
      fee: 0,
      rawFee: 0,
      graceApplied: true,
      dailyMaxApplied: false,
      fullDays: 0,
      remMinutes: duration,
      extraMinutes: 0,
      extraUnits: 0,
      summary: `무료 회차 ${formatDuration(freeMinutes)} 이내 출차로 0원 적용`,
    };
  }

  if (duration <= MINUTES_PER_DAY) {
    const seg = computeFirstDaySegment(duration, rate);
    const dailyMaxApplied = rate.dailyMax > 0 && seg.rawFee > rate.dailyMax;
    const fee = dailyMaxApplied ? rate.dailyMax : seg.rawFee;

    let summary;
    if (seg.extraMinutes === 0) {
      summary = rate.baseFee === 0
        ? `기본 ${formatDuration(rate.baseMinutes)} 무료 구간 적용`
        : `기본 ${formatDuration(rate.baseMinutes)} ${formatWon(rate.baseFee)}`;
    } else {
      const basePart = rate.baseMinutes > 0
        ? (rate.baseFee === 0
          ? `기본 ${formatDuration(rate.baseMinutes)} 무료`
          : `기본 ${formatDuration(rate.baseMinutes)} ${formatWon(rate.baseFee)}`)
        : '';
      const extraPart = rate.unitFee === 0
        ? `추가 ${formatDuration(seg.extraMinutes)} 무료`
        : `추가 ${formatDuration(seg.extraMinutes)} (${rate.unitMinutes}분당 ${formatWon(rate.unitFee)} × ${seg.extraUnits}단위 올림 = ${formatWon(seg.extraUnits * rate.unitFee)})`;
      summary = basePart ? `${basePart} + ${extraPart}` : extraPart;
    }

    if (dailyMaxApplied) {
      summary += ` → 일 최대 ${formatWon(rate.dailyMax)} 상한 적용`;
    }

    return {
      fee,
      rawFee: seg.rawFee,
      graceApplied: false,
      dailyMaxApplied,
      fullDays: duration === MINUTES_PER_DAY ? 1 : 0,
      remMinutes: duration === MINUTES_PER_DAY ? 0 : duration,
      extraMinutes: seg.extraMinutes,
      extraUnits: seg.extraUnits,
      summary,
    };
  }

  const fullDays = Math.floor(duration / MINUTES_PER_DAY);
  const remMinutes = duration % MINUTES_PER_DAY;

  const day1Seg = computeFirstDaySegment(MINUTES_PER_DAY, rate);
  const day1Capped = rate.dailyMax > 0 && day1Seg.rawFee > rate.dailyMax;
  const day1Fee = day1Capped ? rate.dailyMax : day1Seg.rawFee;

  const extraFullDays = Math.max(0, fullDays - 1);
  const otherDaySeg = computeSubsequentDaySegment(MINUTES_PER_DAY, rate);
  const otherDayCapped = rate.dailyMax > 0 && otherDaySeg.rawFee > rate.dailyMax;
  const otherDayFee = otherDayCapped ? rate.dailyMax : otherDaySeg.rawFee;

  const remSeg = computeSubsequentDaySegment(remMinutes, rate);
  const remCapped = rate.dailyMax > 0 && remSeg.rawFee > rate.dailyMax;
  const remFee = remCapped ? rate.dailyMax : remSeg.rawFee;

  const rawFee = day1Seg.rawFee + extraFullDays * otherDaySeg.rawFee + remSeg.rawFee;
  const fee = day1Fee + extraFullDays * otherDayFee + remFee;
  const dailyMaxApplied = day1Capped || otherDayCapped || remCapped;

  const dayParts = [];
  if (extraFullDays === 0) {
    dayParts.push(`1일(24시간) ${formatWon(day1Fee)}`);
  } else if (day1Fee === otherDayFee) {
    dayParts.push(`${fullDays}일(${fullDays * 24}시간) ${formatWon(day1Fee)} × ${fullDays}일`);
  } else {
    dayParts.push(`1일차 ${formatWon(day1Fee)} + 추가 ${extraFullDays}일 ${formatWon(otherDayFee * extraFullDays)}`);
  }

  if (remMinutes > 0) {
    const remLabel = remCapped
      ? `잔여 ${formatDuration(remMinutes)} (일 최대 ${formatWon(remFee)} 상한)`
      : `잔여 ${formatDuration(remMinutes)} (${formatWon(remFee)})`;
    dayParts.push(remLabel);
  }

  return {
    fee,
    rawFee,
    graceApplied: false,
    dailyMaxApplied,
    fullDays,
    remMinutes,
    extraMinutes: Math.max(0, duration - rate.baseMinutes),
    extraUnits: day1Seg.extraUnits + extraFullDays * otherDaySeg.extraUnits + remSeg.extraUnits,
    summary: `다일 주차: ${dayParts.join(' + ')}`,
  };
}

function evaluateSingleDiscount(discount, durationMinutes, originalFee, rate) {
  if (!discount || originalFee <= 0) {
    return { ...discount, savedAmount: 0, afterFee: originalFee, effectDetail: '적용 가능한 요금 없음' };
  }

  if (discount.type === 'freeMinutes') {
    const freeVal = toSafeInt(discount.value, 0);
    const remainingMinutes = Math.max(0, durationMinutes - freeVal);
    const reCalc = remainingMinutes === 0
      ? { fee: 0 }
      : calculateBaseFee(remainingMinutes, rate, { freeMinutes: 0, allowGracePeriod: false });
    const afterFee = Math.min(originalFee, reCalc.fee);
    const savedAmount = Math.max(0, originalFee - afterFee);
    return {
      ...discount,
      savedAmount,
      afterFee,
      remainingMinutes,
      effectDetail: remainingMinutes === 0
        ? `${formatDuration(freeVal)} 무료 적용 → 잔여 0분 (전액 무료)`
        : `${formatDuration(freeVal)} 무료 차감 → 잔여 ${formatDuration(remainingMinutes)} 재계산`,
    };
  }

  if (discount.type === 'percent') {
    const pct = Math.max(0, Math.min(100, Number(discount.value) || 0));
    const savedAmount = Math.min(originalFee, Math.round((originalFee * pct) / 100));
    return {
      ...discount,
      savedAmount,
      afterFee: originalFee - savedAmount,
      effectDetail: `${pct}% 감면 (-${formatWon(savedAmount)})`,
    };
  }

  if (discount.type === 'fixed') {
    const fixedAmt = toSafeInt(discount.value, 0);
    const savedAmount = Math.min(originalFee, fixedAmt);
    return {
      ...discount,
      savedAmount,
      afterFee: originalFee - savedAmount,
      effectDetail: `정액 ${formatWon(fixedAmt)} 차감 (-${formatWon(savedAmount)})`,
    };
  }

  if (discount.type === 'flatCap') {
    const flatFee = toSafeInt(discount.value, 0);
    const capMinutes = toSafeInt(discount.capMinutes, MINUTES_PER_DAY);
    let candidateFee = flatFee;
    let detail = '';

    if (capMinutes >= MINUTES_PER_DAY && durationMinutes > capMinutes) {
      const days = Math.ceil(durationMinutes / capMinutes);
      candidateFee = days * flatFee;
      detail = `1일 정액권 ${formatWon(flatFee)} × ${days}일 = ${formatWon(candidateFee)}`;
    } else if (durationMinutes <= capMinutes) {
      candidateFee = flatFee;
      detail = `${formatDuration(capMinutes)} 이내 정액 ${formatWon(flatFee)} 적용`;
    } else {
      const excessMinutes = durationMinutes - capMinutes;
      const excessCalc = calculateBaseFee(excessMinutes, rate, { freeMinutes: 0, allowGracePeriod: false });
      candidateFee = flatFee + excessCalc.fee;
      detail = `${formatDuration(capMinutes)} 정액 ${formatWon(flatFee)} + 초과 ${formatDuration(excessMinutes)} (${formatWon(excessCalc.fee)})`;
    }

    const afterFee = Math.min(originalFee, candidateFee);
    const savedAmount = Math.max(0, originalFee - afterFee);
    return {
      ...discount,
      savedAmount,
      afterFee,
      effectDetail: savedAmount > 0 ? detail : `정가(${formatWon(originalFee)})가 정액권보다 저렴해 일반 요금 유지`,
    };
  }

  if (discount.type === 'freeThenPercent') {
    const freeMins = toSafeInt(discount.freeMinutes, 0);
    const pct = Math.max(0, Math.min(100, Number(discount.value) || 0));
    const remainingMinutes = Math.max(0, durationMinutes - freeMins);
    const remFee = remainingMinutes === 0
      ? 0
      : calculateBaseFee(remainingMinutes, rate, { freeMinutes: 0, allowGracePeriod: false }).fee;
    const pctSaved = Math.round((remFee * pct) / 100);
    const afterFee = Math.min(originalFee, Math.max(0, remFee - pctSaved));
    const savedAmount = Math.max(0, originalFee - afterFee);
    return {
      ...discount,
      savedAmount,
      afterFee,
      effectDetail: remainingMinutes === 0
        ? `${formatDuration(freeMins)} 무료 면제 적용 → 0원`
        : `${formatDuration(freeMins)} 무료 후 잔여 ${formatDuration(remainingMinutes)}(${formatWon(remFee)})의 ${pct}% 추가 감면`,
    };
  }

  return { ...discount, savedAmount: 0, afterFee: originalFee, effectDetail: '지원하지 않는 할인 유형' };
}

export function calculateFeeCore({
  durationMinutes,
  freeMinutes = 0,
  rate,
  discounts = [],
  discountPolicy = 'highest_only',
  entryHour = null,
  nightPolicy = null,
  surchargePercent = 0,
}) {
  const safeDuration = toSafeInt(durationMinutes, 0);
  const safeRate = normalizeRate(rate);
  const policy = discountPolicy === 'stackable' ? 'stackable' : 'highest_only';

  const base = calculateBaseFee(safeDuration, safeRate, {
    freeMinutes,
    allowGracePeriod: true,
  });

  let originalFee = base.fee;
  let nightApplied = false;
  let nightDetail = null;

  // 입차 시각이 지정되고 야간 할인/무료 정책이 있을 때 주간·야간 분할 계산
  if (!base.graceApplied && originalFee > 0 && Number.isFinite(entryHour) && nightPolicy) {
    const { dayMinutes, nightMinutes } = splitDayNightMinutes(entryHour, safeDuration, nightPolicy);
    if (nightMinutes > 0) {
      const dayFee = dayMinutes > 0
        ? calculateBaseFee(dayMinutes, safeRate, { freeMinutes: 0, allowGracePeriod: false }).fee
        : 0;

      let nightFee = 0;
      if (nightPolicy.mode === 'free') {
        nightFee = 0;
      } else if (nightPolicy.mode === 'percent50') {
        const rawNight = calculateBaseFee(nightMinutes, safeRate, { freeMinutes: 0, allowGracePeriod: false }).fee;
        nightFee = Math.round(rawNight * 0.5);
      } else if (nightPolicy.mode === 'unitRate') {
        const uMin = toSafeInt(nightPolicy.unitMinutes, 10) || 10;
        const uFee = toSafeInt(nightPolicy.unitFee, 0);
        const rawNight = Math.ceil(nightMinutes / uMin) * uFee;
        const capFee = toSafeInt(nightPolicy.capFee, 0);
        nightFee = capFee > 0 ? Math.min(rawNight, capFee) : rawNight;
      } else if (nightPolicy.mode === 'flat') {
        nightFee = toSafeInt(nightPolicy.flatFee, 0);
      }

      let combined = dayFee + nightFee;
      if (safeDuration <= MINUTES_PER_DAY && safeRate.dailyMax > 0) {
        combined = Math.min(combined, safeRate.dailyMax);
      }

      if (combined < originalFee) {
        nightApplied = true;
        nightDetail = `${nightPolicy.label || '야간 정책'} 적용 — 주간 ${formatDuration(dayMinutes)}(${formatWon(dayFee)}) + 야간 ${formatDuration(nightMinutes)}(${formatWon(nightFee)})`;
        originalFee = combined;
      }
    }
  }

  // 배출가스 5등급 등 계절 할증(+50%) 적용
  let surchargeAmount = 0;
  if (!base.graceApplied && originalFee > 0 && Number(surchargePercent) > 0) {
    surchargeAmount = Math.round((originalFee * Number(surchargePercent)) / 100);
    originalFee += surchargeAmount;
  }

  const exitClockText = Number.isFinite(entryHour)
    ? ` (${formatClockHour(entryHour)} ~ ${formatClockHour(entryHour + safeDuration / 60)})`
    : '';

  const breakdown = [
    {
      label: '총 주차 시간',
      value: formatDuration(safeDuration),
      detail: `${safeDuration.toLocaleString('ko-KR')}분 기준${exitClockText}`,
      tone: 'neutral',
    },
    {
      label: base.graceApplied ? '무료 회차 적용' : (nightApplied ? '주·야간 분할 기본 요금' : '기본·추가 요금 (정가)'),
      value: formatWon(originalFee - surchargeAmount),
      detail: nightApplied ? nightDetail : base.summary,
      tone: (base.graceApplied || nightApplied) ? 'positive' : 'neutral',
    },
  ];

  if (surchargeAmount > 0) {
    breakdown.push({
      label: `배출가스 5등급 할증 (+${surchargePercent}%)`,
      value: `+${formatWon(surchargeAmount)}`,
      detail: '12~3월 미세먼지 계절관리제 서울시 공영주차장 할증 반영',
      tone: 'info',
    });
  }

  if (originalFee === 0 || !Array.isArray(discounts) || discounts.length === 0) {
    return {
      durationMinutes: safeDuration,
      originalFee,
      finalFee: originalFee,
      savedAmount: 0,
      discountRatePercent: 0,
      graceApplied: base.graceApplied,
      dailyMaxApplied: base.dailyMaxApplied,
      nightApplied,
      surchargeAmount,
      discountPolicy: policy,
      appliedDiscounts: [],
      ignoredDiscounts: [],
      baseBreakdown: base,
      breakdown,
    };
  }

  let finalFee = originalFee;
  let appliedDiscounts = [];
  let ignoredDiscounts = [];

  if (policy === 'highest_only') {
    const evaluated = discounts.map((d) => evaluateSingleDiscount(d, safeDuration, originalFee, safeRate));
    let bestIndex = 0;
    for (let i = 1; i < evaluated.length; i += 1) {
      if (evaluated[i].savedAmount > evaluated[bestIndex].savedAmount) {
        bestIndex = i;
      }
    }

    const best = evaluated[bestIndex];
    if (best.savedAmount > 0) {
      appliedDiscounts = [best];
      ignoredDiscounts = evaluated.filter((_, idx) => idx !== bestIndex);
      finalFee = best.afterFee;

      breakdown.push({
        label: `할인 적용 · ${best.label}`,
        value: `-${formatWon(best.savedAmount)}`,
        detail: best.effectDetail,
        tone: 'discount',
      });

      if (ignoredDiscounts.length > 0) {
        const ignoredNames = ignoredDiscounts.map((d) => d.label).join(', ');
        breakdown.push({
          label: '중복 할인 불가 규칙',
          value: '최대 할인 1개 적용',
          detail: `선택한 [${ignoredNames}]은(는) 중복 불가로 제외되고 가장 저렴한 '${best.label}'이 자동 선택되었습니다.`,
          tone: 'info',
        });
      }
    } else {
      ignoredDiscounts = evaluated;
    }
  } else {
    const freeList = discounts.filter((d) => d.type === 'freeMinutes');
    const otherSpecial = discounts.filter((d) => d.type === 'flatCap' || d.type === 'freeThenPercent');
    const percentList = discounts.filter((d) => d.type === 'percent');
    const fixedList = discounts.filter((d) => d.type === 'fixed');

    let runningMinutes = safeDuration;
    let runningFee = originalFee;

    for (const d of freeList) {
      const freeVal = toSafeInt(d.value, 0);
      const nextMinutes = Math.max(0, runningMinutes - freeVal);
      const nextCalc = nextMinutes === 0
        ? { fee: 0 }
        : calculateBaseFee(nextMinutes, safeRate, { freeMinutes: 0, allowGracePeriod: false });
      const nextFee = Math.min(runningFee, nextCalc.fee);
      const saved = Math.max(0, runningFee - nextFee);

      appliedDiscounts.push({
        ...d,
        savedAmount: saved,
        afterFee: nextFee,
        effectDetail: `${formatDuration(freeVal)} 무료 차감 (잔여 ${formatDuration(nextMinutes)})`,
      });
      breakdown.push({
        label: `중복 할인 · ${d.label}`,
        value: `-${formatWon(saved)}`,
        detail: `${formatDuration(freeVal)} 무료 시간 차감 → 잔여 ${formatDuration(nextMinutes)}`,
        tone: 'discount',
      });

      runningMinutes = nextMinutes;
      runningFee = nextFee;
    }

    for (const d of otherSpecial) {
      const ev = evaluateSingleDiscount(d, runningMinutes, runningFee, safeRate);
      if (ev.savedAmount > 0) {
        appliedDiscounts.push(ev);
        breakdown.push({
          label: `중복 할인 · ${d.label}`,
          value: `-${formatWon(ev.savedAmount)}`,
          detail: ev.effectDetail,
          tone: 'discount',
        });
        runningFee = ev.afterFee;
      }
    }

    for (const d of percentList) {
      const pct = Math.max(0, Math.min(100, Number(d.value) || 0));
      const saved = Math.min(runningFee, Math.round((runningFee * pct) / 100));
      const nextFee = runningFee - saved;

      appliedDiscounts.push({
        ...d,
        savedAmount: saved,
        afterFee: nextFee,
        effectDetail: `잔여 요금 ${formatWon(runningFee)}의 ${pct}% 감면`,
      });
      breakdown.push({
        label: `중복 할인 · ${d.label}`,
        value: `-${formatWon(saved)}`,
        detail: `잔여 금액 ${formatWon(runningFee)} 기준 ${pct}% 감면`,
        tone: 'discount',
      });

      runningFee = nextFee;
    }

    for (const d of fixedList) {
      const amt = toSafeInt(d.value, 0);
      const saved = Math.min(runningFee, amt);
      const nextFee = runningFee - saved;

      appliedDiscounts.push({
        ...d,
        savedAmount: saved,
        afterFee: nextFee,
        effectDetail: `정액 ${formatWon(amt)} 차감`,
      });
      breakdown.push({
        label: `중복 할인 · ${d.label}`,
        value: `-${formatWon(saved)}`,
        detail: `정액 ${formatWon(amt)} 차감`,
        tone: 'discount',
      });

      runningFee = nextFee;
    }

    finalFee = runningFee;
  }

  const savedAmount = Math.max(0, originalFee - finalFee);
  const discountRatePercent = originalFee > 0 ? Math.round((savedAmount / originalFee) * 100) : 0;

  return {
    durationMinutes: safeDuration,
    originalFee,
    finalFee,
    savedAmount,
    discountRatePercent,
    graceApplied: base.graceApplied,
    dailyMaxApplied: base.dailyMaxApplied,
    nightApplied,
    surchargeAmount,
    discountPolicy: policy,
    appliedDiscounts,
    ignoredDiscounts,
    baseBreakdown: base,
    breakdown,
  };
}

export function calculateParkingLotFee({
  lot,
  durationMinutes,
  dayType = 'weekday',
  selectedDiscountCodes = [],
  entryHour = null,
  applyGrade5Surcharge = false,
}) {
  if (!lot || !lot.rates) {
    throw new Error('유효한 주차장 데이터(lot.rates)가 필요합니다.');
  }

  const rate = dayType === 'weekend'
    ? (lot.rates.weekend || lot.rates.weekday)
    : (lot.rates.weekday || lot.rates.weekend);

  const selectedSet = new Set(selectedDiscountCodes);
  const selectedDiscounts = (lot.discounts || []).filter((d) => selectedSet.has(d.code));

  return calculateFeeCore({
    durationMinutes,
    freeMinutes: lot.freeMinutes || 0,
    rate,
    discounts: selectedDiscounts,
    discountPolicy: lot.discountPolicy || 'highest_only',
    entryHour,
    nightPolicy: lot.nightPolicy || null,
    surchargePercent: (applyGrade5Surcharge && lot.grade5Surcharge) ? 50 : 0,
  });
}

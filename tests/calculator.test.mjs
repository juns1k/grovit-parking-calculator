import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateBaseFee,
  calculateDurationFromTimes,
  calculateFeeCore,
  calculateParkingLotFee,
  checkOperatingHoursWarning,
  formatDuration,
  formatWon,
  splitDayNightMinutes,
} from '../src/calculator.js';
import {
  recommendParkingLots,
  searchDestinations,
} from '../src/recommender.js';

const sampleHospitalLot = {
  id: 'seoul-asan-hospital',
  name: '서울아산병원',
  freeMinutes: 30,
  rates: {
    weekday: { baseMinutes: 30, baseFee: 2000, unitMinutes: 10, unitFee: 500, dailyMax: 20000 },
    weekend: { baseMinutes: 30, baseFee: 2000, unitMinutes: 10, unitFee: 500, dailyMax: 20000 },
  },
  discounts: [
    { code: 'outpatient', label: '외래 진료', type: 'freeMinutes', value: 240 },
    { code: 'compact', label: '경차 50%', type: 'percent', value: 50 },
    { code: 'fixed3k', label: '3천원 쿠폰', type: 'fixed', value: 3000 },
  ],
  discountPolicy: 'highest_only',
};

const sampleAirportLot = {
  id: 'gimpo-airport',
  name: '김포공항',
  freeMinutes: 15,
  rates: {
    weekday: { baseMinutes: 30, baseFee: 1000, unitMinutes: 15, unitFee: 500, dailyMax: 20000 },
    weekend: { baseMinutes: 30, baseFee: 1000, unitMinutes: 15, unitFee: 500, dailyMax: 30000 },
  },
  discounts: [{ code: 'low_emission_12', label: '저공해 1·2종', type: 'percent', value: 50 }],
  discountPolicy: 'highest_only',
};

const sampleMallLot = {
  id: 'starfield-suwon',
  name: '스타필드 수원',
  freeMinutes: 30,
  rates: {
    weekday: { baseMinutes: 360, baseFee: 0, unitMinutes: 10, unitFee: 500, dailyMax: 18000 },
    weekend: { baseMinutes: 360, baseFee: 0, unitMinutes: 10, unitFee: 500, dailyMax: 18000 },
  },
  discounts: [
    { code: 'movie', label: '영화 관람', type: 'freeMinutes', value: 120 },
    { code: 'receipt', label: '5만원 구매', type: 'freeMinutes', value: 60 },
    { code: 'coupon', label: '앱 쿠폰', type: 'fixed', value: 2000 },
  ],
  discountPolicy: 'stackable',
};

test('1. 무료 회차 30분 이내 출차 시 0원', () => {
  const res = calculateParkingLotFee({ lot: sampleHospitalLot, durationMinutes: 30 });
  assert.equal(res.finalFee, 0);
  assert.equal(res.graceApplied, true);
});

test('2. 올림 단위 과금 (31분 -> 2,500원)', () => {
  assert.equal(calculateParkingLotFee({ lot: sampleHospitalLot, durationMinutes: 31 }).originalFee, 2500);
});

test('3. 일 최대요금 캡 (10시간 -> 20,000원)', () => {
  const res = calculateParkingLotFee({ lot: sampleHospitalLot, durationMinutes: 600 });
  assert.equal(res.originalFee, 20000);
  assert.equal(res.dailyMaxApplied, true);
});

test('4. 평일/주말 차이 및 다일(25h/48h) 계산', () => {
  assert.equal(calculateParkingLotFee({ lot: sampleAirportLot, durationMinutes: 1500, dayType: 'weekday' }).originalFee, 22000);
  assert.equal(calculateParkingLotFee({ lot: sampleAirportLot, durationMinutes: 1440, dayType: 'weekend' }).originalFee, 30000);
  assert.equal(calculateParkingLotFee({ lot: sampleAirportLot, durationMinutes: 2880, dayType: 'weekday' }).originalFee, 40000);
});

test('5. 중복 할인 불가(highest_only) 최대 할인 1개 적용', () => {
  const res = calculateParkingLotFee({
    lot: sampleHospitalLot,
    durationMinutes: 180,
    selectedDiscountCodes: ['compact', 'outpatient', 'fixed3k'],
  });
  assert.equal(res.finalFee, 0);
  assert.equal(res.appliedDiscounts[0].code, 'outpatient');
});

test('6. 중복 할인 가능(stackable) 순차 합산', () => {
  const res = calculateParkingLotFee({
    lot: sampleMallLot,
    durationMinutes: 600,
    selectedDiscountCodes: ['movie', 'receipt', 'coupon'],
  });
  assert.equal(res.finalFee, 1000);
});

test('7. 입차/출차 시각 및 자정 넘김·다일 계산', () => {
  assert.equal(calculateDurationFromTimes('09:30', '12:15').minutes, 165);
  assert.equal(calculateDurationFromTimes('22:30', '01:00').minutes, 150);
  assert.equal(calculateDurationFromTimes('2026-12-25T10:00', '2026-12-27T11:30').minutes, 2970);
  assert.equal(calculateDurationFromTimes('2026-12-26T10:00', '2026-12-25T10:00').valid, false);
});

test('8. 직접 입력 커스텀 계산 및 포맷터', () => {
  const res = calculateFeeCore({
    durationMinutes: 95,
    freeMinutes: 10,
    rate: { baseMinutes: 30, baseFee: 1500, unitMinutes: 10, unitFee: 400, dailyMax: 0 },
    discounts: [{ code: 'custom_pct', label: '30%', type: 'percent', value: 30 }],
  });
  assert.equal(res.finalFee, 3010);
  assert.equal(formatDuration(150), '2시간 30분');
  assert.equal(formatWon(12500), '12,500원');
  assert.equal(calculateBaseFee(0, { baseMinutes: 30, baseFee: 1000 }).fee, 0);
});

test('9. flatCap 정액권 및 freeThenPercent 혼합 감면', () => {
  const sac = calculateFeeCore({
    durationMinutes: 240,
    freeMinutes: 30,
    rate: { baseMinutes: 0, baseFee: 0, unitMinutes: 10, unitFee: 1500, dailyMax: 0 },
    discounts: [{ code: 'ex', label: '전시 3h', type: 'flatCap', value: 4000, capMinutes: 180 }],
  });
  assert.equal(sac.finalFee, 13000);

  const ghs = calculateFeeCore({
    durationMinutes: 240,
    rate: { baseMinutes: 0, baseFee: 0, unitMinutes: 5, unitFee: 290, dailyMax: 0 },
    discounts: [{ code: 't', label: '환승+경차', type: 'freeThenPercent', freeMinutes: 180, value: 80 }],
  });
  assert.equal(ghs.finalFee, 696);
});

test('10. 주·야간 분할 계산 (롯데월드몰 야간 10분 200원 / DDP 21시 50% / 연남3 22시 무료)', () => {
  // 롯데월드몰 주말 20:00 입차 2시간 -> 10분당 200원 = 2,400원
  const lwm = calculateFeeCore({
    durationMinutes: 120,
    rate: { baseMinutes: 0, baseFee: 0, unitMinutes: 10, unitFee: 800, dailyMax: 45000 },
    entryHour: 20,
    nightPolicy: { startHour: 20, endHour: 10, mode: 'unitRate', unitMinutes: 10, unitFee: 200 },
  });
  assert.equal(lwm.finalFee, 2400);
  assert.equal(lwm.nightApplied, true);

  // DDP 20:00 입차 3시간 (20~21 주간 4,800 + 21~23 야간 50% 4,800 = 9,600원)
  const ddp = calculateFeeCore({
    durationMinutes: 180,
    rate: { baseMinutes: 0, baseFee: 0, unitMinutes: 5, unitFee: 400, dailyMax: 50000 },
    entryHour: 20,
    nightPolicy: { startHour: 21, endHour: 9, mode: 'percent50' },
  });
  assert.equal(ddp.finalFee, 9600);

  // 연남3 20:00 입차 4시간 (20~22 유료 6,000 + 22~24 무료 0 = 6,000원)
  const yn = calculateFeeCore({
    durationMinutes: 240,
    rate: { baseMinutes: 0, baseFee: 0, unitMinutes: 5, unitFee: 250, dailyMax: 0 },
    entryHour: 20,
    nightPolicy: { startHour: 22, endHour: 11, mode: 'free' },
  });
  assert.equal(yn.finalFee, 6000);
  assert.deepEqual(splitDayNightMinutes(20, 240, { startHour: 22, endHour: 11 }), { dayMinutes: 120, nightMinutes: 120 });
});

test('11. 운영 마감시간 경고, 배출가스 5등급 +50% 할증 및 상황 필터(실내/24시간)', () => {
  const warn = checkOperatingHoursWarning(19, 240, { open: 6, close: 22, note: '22시 마감' });
  assert.ok(warn && warn.includes('초과'));

  const lots = [
    {
      id: 'outdoor-cheap',
      name: '야외 공영',
      destinations: ['테스트장소'],
      role: 'public',
      walkMinutes: 5,
      indoor: false,
      is24h: true,
      grade5Surcharge: true,
      rates: { weekday: { baseMinutes: 0, baseFee: 0, unitMinutes: 5, unitFee: 200, dailyMax: 0 } },
      discounts: [],
    },
    {
      id: 'indoor-closing',
      name: '실내 마감형',
      destinations: ['테스트장소'],
      role: 'main',
      walkMinutes: 1,
      indoor: true,
      is24h: false,
      operatingHours: { open: 8, close: 21, note: '21시 마감' },
      rates: { weekday: { baseMinutes: 0, baseFee: 0, unitMinutes: 10, unitFee: 500, dailyMax: 0 } },
      discounts: [],
    },
  ];

  // 19시 입차 4시간(23시 출차) -> 실내 마감형(21시 마감) 차단되어 야외 공영이 1순위 + 5등급 50% 할증 반영
  const rec = recommendParkingLots({
    destinationName: '테스트장소',
    lots,
    durationMinutes: 240,
    entryHour: 19,
    selectedBenefitTags: ['grade5_winter'],
  });
  assert.equal(rec.recommendations[0].lot.id, 'outdoor-cheap');
  // 240분(48*200=9,600) + 50% 할증(4,800) = 14,400원
  assert.equal(rec.recommendations[0].calc.finalFee, 14400);
  assert.equal(rec.recommendations[1].closingBlocked, true);

  // 실내 필터 켜면 indoor-closing 1곳만 남음
  const indoorRec = recommendParkingLots({
    destinationName: '테스트장소',
    lots,
    durationMinutes: 120,
    filters: { indoorOnly: true },
  });
  assert.equal(indoorRec.recommendations.length, 1);
  assert.equal(indoorRec.filteredOutCount, 1);
  assert.equal(searchDestinations('테스트', [{ name: '테스트장소', aliases: [] }], lots).length, 1);
});

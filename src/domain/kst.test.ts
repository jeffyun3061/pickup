import { describe, expect, it } from 'vitest';

import {
  dDayLabel,
  eventCountdownLabel,
  formatKstDate,
  isActiveTimeBound,
  isTodayKst,
} from './models';

describe('한국 시각 기준 홈과 일정', () => {
  const before = new Date('2026-12-31T14:59:59.999Z');
  const midnight = '2026-12-31T15:00:00Z';
  const after = new Date(midnight);

  it('한국 자정에 오늘 소식과 마감까지 남은 날짜가 함께 바뀐다', () => {
    expect(isTodayKst(midnight, before)).toBe(false);
    expect(isTodayKst(before.toISOString(), after)).toBe(false);
    expect(isTodayKst('2026-12-31T07:00:00-08:00', after)).toBe(true);
    expect(isTodayKst('2027-01-01T00:01:00', after)).toBe(true);
    expect(eventCountdownLabel(midnight, before)).toBe('내일 종료');
    expect(dDayLabel(midnight, before)).toBe('D-1');
    expect(eventCountdownLabel(midnight, after)).toBe('오늘 종료');
    expect(dDayLabel(midnight, after)).toBe('D-DAY');
  });

  it('현재 한국 연도와 다른 일정에 연도를 표시한다', () => {
    expect(formatKstDate(midnight, before)).toContain('2027');
    expect(formatKstDate(midnight, after)).not.toContain('2027');
    expect(formatKstDate(before.toISOString(), after)).toContain('2026');
  });

  it('마감 시각까지 활성이고 같은 날에도 시각이 지나면 종료된다', () => {
    const event = { kind: 'event' as const, startsAt: before.toISOString(), endsAt: midnight };
    const expired = new Date(after.getTime() + 1);
    expect(isActiveTimeBound(event, after)).toBe(true);
    expect(isActiveTimeBound(event, expired)).toBe(false);
    expect(eventCountdownLabel(midnight, expired)).toBeNull();
    expect(dDayLabel(midnight, expired)).toBe('종료');
  });

  it('윤일을 포함해 한국 날짜를 세고 기존 14일 한도를 지킨다', () => {
    const now = new Date('2028-02-27T23:59:00+09:00');
    expect(eventCountdownLabel('2028-03-01T00:00:00+09:00', now)).toBe('종료 D-3');
    expect(dDayLabel('2028-03-12T00:00:00+09:00', now)).toBe('D-14');
    expect(dDayLabel('2028-03-13T00:00:00+09:00', now)).toBeNull();
  });

  it.each(['', 'invalid', '2026-02-29T12:00:00Z', '2027-04-31', '2027-01-01T25:00:00Z'])(
    '잘못된 일정 %s을 표시하지 않는다',
    (value) => {
      expect(formatKstDate(value, before)).toBe('');
      expect(isTodayKst(value, after)).toBe(false);
      expect(dDayLabel(value, after)).toBeNull();
      expect(eventCountdownLabel(value, after)).toBeNull();
    },
  );
});

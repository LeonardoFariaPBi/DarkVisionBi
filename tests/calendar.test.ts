import { describe, it, expect } from 'vitest';
import { generateCalendar, isoWeek } from '../src/core/calendar/calendar';

describe('calendar', () => {
  it('generates correct fields for a short range', () => {
    const rows = generateCalendar('2025-01-01', '2025-01-03');
    expect(rows).toHaveLength(3);
    const first = rows[0];
    expect(first.data).toBe('2025-01-01');
    expect(first.dia).toBe(1);
    expect(first.diaSemana).toBe('Quarta'); // 2025-01-01 is Wednesday
    expect(first.mes).toBe(1);
    expect(first.nomeMes).toBe('Janeiro');
    expect(first.trimestre).toBe(1);
    expect(first.semestre).toBe(1);
    expect(first.ano).toBe(2025);
    expect(first.anoMes).toBe('2025-01');
    expect(first.anoTrimestre).toBe('2025-Q1');
  });

  it('computes ISO week numbers correctly', () => {
    expect(isoWeek(new Date(2025, 0, 1))).toBe(1); // Wed, week 1
    expect(isoWeek(new Date(2025, 0, 6))).toBe(2); // Mon, week 2
    expect(isoWeek(new Date(2024, 11, 30))).toBe(1); // Mon Dec 30 2024 -> ISO week 1 of 2025
  });

  it('supports fiscal calendar', () => {
    const rows = generateCalendar('2025-03-15', '2025-04-15', { fiscalStartMonth: 4 });
    const march = rows.find((r) => r.data === '2025-03-15')!;
    const april = rows.find((r) => r.data === '2025-04-15')!;
    // Fiscal year starts in April: March belongs to previous fiscal year, month 12
    expect(march.mesFiscal).toBe(12);
    expect(march.anoFiscal).toBe(2026);
    expect(april.mesFiscal).toBe(1);
    expect(april.anoFiscal).toBe(2025);
  });

  it('throws when end is before start', () => {
    expect(() => generateCalendar('2025-02-01', '2025-01-01')).toThrow();
  });
});
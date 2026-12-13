export interface CalendarRow {
  data: string; // YYYY-MM-DD
  dia: number;
  diaSemana: string;
  semanaAno: number;
  mes: number;
  nomeMes: string;
  trimestre: number;
  semestre: number;
  ano: number;
  anoMes: string; // YYYY-MM
  anoTrimestre: string; // YYYY-Qn
  anoFiscal?: number;
  mesFiscal?: number;
}

export interface CalendarOptions {
  fiscalStartMonth?: number; // 1-12; when set, computes fiscal year/month
  lang?: 'pt' | 'en';
}

const MONTHS_PT = [
  'Janeiro', 'Fevereiro', 'Marco', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];
const MONTHS_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS_PT = ['Domingo', 'Segunda', 'Terca', 'Quarta', 'Quinta', 'Sexta', 'Sabado'];
const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** ISO 8601 week number. */
export function isoWeek(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7; // Sunday=7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

function toISODate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Generates a date dimension from `start` to `end` (inclusive, local dates).
 * Pure function; no dependencies.
 */
export function generateCalendar(startISO: string, endISO: string, opts: CalendarOptions = {}): CalendarRow[] {
  const start = new Date(`${startISO}T00:00:00`);
  const end = new Date(`${endISO}T00:00:00`);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    throw new Error('Datas invalidas');
  }
  if (end < start) throw new Error('Data final anterior a inicial');

  const months = opts.lang === 'en' ? MONTHS_EN : MONTHS_PT;
  const weekdays = opts.lang === 'en' ? WEEKDAYS_EN : WEEKDAYS_PT;
  const fiscalStart = opts.fiscalStartMonth;

  const rows: CalendarRow[] = [];
  const cur = new Date(start);
  while (cur <= end) {
    const ano = cur.getFullYear();
    const mes = cur.getMonth() + 1;
    const trimestre = Math.ceil(mes / 3);
    const semestre = mes <= 6 ? 1 : 2;
    const row: CalendarRow = {
      data: toISODate(cur),
      dia: cur.getDate(),
      diaSemana: weekdays[cur.getDay()],
      semanaAno: isoWeek(cur),
      mes,
      nomeMes: months[cur.getMonth()],
      trimestre,
      semestre,
      ano,
      anoMes: `${ano}-${pad2(mes)}`,
      anoTrimestre: `${ano}-Q${trimestre}`,
    };
    if (fiscalStart) {
      const offset = (mes - fiscalStart + 12) % 12;
      row.mesFiscal = offset + 1;
      // Fiscal year is named by its start year: months before the start
      // month belong to the previous calendar year's fiscal year.
      row.anoFiscal = mes >= fiscalStart ? ano : ano - 1;
    }
    rows.push(row);
    cur.setDate(cur.getDate() + 1);
  }
  return rows;
}
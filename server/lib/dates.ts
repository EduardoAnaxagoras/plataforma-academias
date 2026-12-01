/**
 * Datas de calendário são strings ISO 'YYYY-MM-DD' (sem fuso).
 * "Hoje" é sempre calculado no fuso da academia, nunca em UTC,
 * para que um pagamento às 23h30 não vire "atrasado" por causa do fuso.
 */
export type ISODate = string;

export function todayIn(timeZone = 'America/Sao_Paulo', now = new Date()): ISODate {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function parts(d: ISODate) {
  const [y, m, day] = d.split('-').map(Number);
  return { y, m, d: day };
}

export function fmt(y: number, m: number, d: number): ISODate {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function daysInMonth(y: number, m: number) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Soma meses e fixa o dia em `day`, limitado ao último dia do mês (31 vira 28/29 em fevereiro). */
export function addMonthsOnDay(d: ISODate, months: number, day: number): ISODate {
  const p = parts(d);
  const total = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return fmt(y, m, Math.min(day, daysInMonth(y, m)));
}

export function addDays(d: ISODate, n: number): ISODate {
  const p = parts(d);
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return fmt(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function diffDays(a: ISODate, b: ISODate) {
  const pa = parts(a), pb = parts(b);
  return Math.round((Date.UTC(pa.y, pa.m - 1, pa.d) - Date.UTC(pb.y, pb.m - 1, pb.d)) / 86_400_000);
}

export function ageOn(birth: ISODate, on: ISODate) {
  const b = parts(birth), o = parts(on);
  let age = o.y - b.y;
  if (o.m < b.m || (o.m === b.m && o.d < b.d)) age--;
  return age;
}

/** Aceita 'dd/mm/aaaa' ou 'aaaa-mm-dd'. Retorna null se inválida. */
export function parseBRDate(s: string): ISODate | null {
  s = (s ?? '').trim();
  let y: number, m: number, d: number;
  let mt = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mt) { d = +mt[1]; m = +mt[2]; y = +mt[3]; }
  else if ((mt = s.match(/^(\d{4})-(\d{2})-(\d{2})$/))) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
  else return null;
  if (m < 1 || m > 12 || y < 1900 || y > 2100 || d < 1 || d > daysInMonth(y, m)) return null;
  return fmt(y, m, d);
}

/** Converte um valor DATE vindo do banco (Date em UTC à meia-noite ou string) em ISODate. */
export function toISODate(v: unknown): ISODate {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const brlShort = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1 });
const int = new Intl.NumberFormat('pt-BR');

export const money = (cents: number | null | undefined) => brl.format((cents ?? 0) / 100);
export const moneyShort = (cents: number) => (Math.abs(cents) >= 1_000_000 ? brlShort.format(cents / 100) : brl.format(cents / 100));
export const n = (v: number | null | undefined) => int.format(v ?? 0);
export const pct = (v: number) => `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

/** 'YYYY-MM-DD' -> 'dd/mm/aaaa' sem passar por fuso horário. */
export function date(iso: string | null | undefined) {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
export function dateShort(iso: string) {
  const [, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}`;
}
export function dateTime(ts: string | Date | null | undefined) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}
export function time(ts: string | Date) {
  return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
export function relative(ts: string | Date | null | undefined) {
  if (!ts) return 'nunca';
  const diff = (Date.now() - new Date(ts).getTime()) / 1000;
  if (diff < 60) return 'agora';
  if (diff < 3600) return `há ${Math.floor(diff / 60)} min`;
  if (diff < 86400) return `há ${Math.floor(diff / 3600)} h`;
  const d = Math.floor(diff / 86400);
  if (d === 1) return 'ontem';
  if (d < 30) return `há ${d} dias`;
  if (d < 365) return `há ${Math.floor(d / 30)} ${Math.floor(d / 30) === 1 ? 'mês' : 'meses'}`;
  return `há ${Math.floor(d / 365)} ano(s)`;
}
export function monthLabel(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
}

export const onlyDigits = (s: string) => s.replace(/\D/g, '');
export function cpfMask(v: string) {
  const d = onlyDigits(v).slice(0, 11);
  return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/(\d{3})\.(\d{3})\.(\d{3})(\d)/, '$1.$2.$3-$4');
}
export function phoneMask(v: string) {
  const d = onlyDigits(v).slice(0, 11);
  if (d.length <= 10) return d.replace(/(\d{2})(\d)/, '($1) $2').replace(/(\d{4})(\d)/, '$1-$2');
  return d.replace(/(\d{2})(\d)/, '($1) $2').replace(/(\d{5})(\d)/, '$1-$2');
}
export function isValidCPF(input: string) {
  const c = onlyDigits(input);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const nums = c.split('').map(Number);
  const dv = (len: number) => {
    const s = nums.slice(0, len).reduce((a, v, i) => a + v * (len + 1 - i), 0);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === nums[9] && dv(10) === nums[10];
}
/** Reais digitados ("99,90", "1.234,5") -> centavos. */
export function parseMoney(s: string): number | null {
  const clean = s.replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const v = Number(clean);
  return Number.isFinite(v) && clean !== '' ? Math.round(v * 100) : null;
}
export function todayISO() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}
export function addDaysISO(iso: string, days: number) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export const METHOD_LABEL: Record<string, string> = { pix: 'Pix', card: 'Cartão', boleto: 'Boleto', cash: 'Dinheiro', pos: 'Maquininha' };
export const ROLE_LABEL: Record<string, string> = { owner: 'Dona', manager: 'Gerente', reception: 'Recepção', instructor: 'Instrutor' };
export const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
export const firstName = (s: string) => s.split(' ')[0];

/** Link de WhatsApp com mensagem pronta (canal real de cobrança no Brasil). */
export function whatsappLink(phone: string | null | undefined, text: string) {
  const d = onlyDigits(phone ?? '');
  if (d.length < 10) return null;
  return `https://wa.me/55${d}?text=${encodeURIComponent(text)}`;
}

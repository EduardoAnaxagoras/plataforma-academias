export function onlyDigits(s: string) {
  return (s ?? '').replace(/\D/g, '');
}

function checkDigit(nums: number[]) {
  const sum = nums.reduce((acc, n, i) => acc + n * (nums.length + 1 - i), 0);
  const r = (sum * 10) % 11;
  return r === 10 ? 0 : r;
}

export function isValidCPF(input: string) {
  const c = onlyDigits(input);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const n = c.split('').map(Number);
  return checkDigit(n.slice(0, 9)) === n[9] && checkDigit(n.slice(0, 10)) === n[10];
}

export function formatCPF(c: string) {
  const d = onlyDigits(c);
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : c;
}

/** Gera um CPF válido (fictício) a partir de um gerador aleatório. */
export function generateCPF(rand: () => number = Math.random) {
  const n = Array.from({ length: 9 }, () => Math.floor(rand() * 10));
  n.push(checkDigit(n));
  n.push(checkDigit(n));
  return n.join('');
}

/** Recria o banco local do zero com dados fictícios. Uso: npm run db:reset */
import { rm, mkdir } from 'node:fs/promises';
import { Database, DatabaseLockedError, acquireLock } from '../db/index.ts';
import { dirname } from 'node:path';
import { seed, DEMO_PASSWORD, DEMO_MEMBER_CPF, DEMO_DEBTOR_CPF } from '../db/seed.ts';
import { todayIn } from '../lib/dates.ts';
import { formatCPF } from '../lib/cpf.ts';
import { config } from '../config.ts';

// O banco embutido não aceita dois processos ao mesmo tempo: apagar com o servidor rodando corromperia os arquivos.
const running = await fetch(`http://127.0.0.1:${process.env.API_PORT ?? 3333}/api/health`).then(() => true, () => false);
if (running) {
  console.error('✖ O servidor está rodando. Pare o "npm run dev" / "npm start" (Ctrl+C) e rode o reset de novo.');
  process.exit(1);
}

const t0 = Date.now();
// trava ANTES de apagar: se o servidor estiver rodando ou subindo, para aqui sem estragar nada
try {
  await mkdir(dirname(config.dataDir), { recursive: true });
  acquireLock(config.dataDir);
} catch (e) {
  if (e instanceof DatabaseLockedError) { console.error('✖ ' + e.message); process.exit(1); }
  throw e;
}
await rm(config.dataDir, { recursive: true, force: true });
const db = await Database.open(config.dataDir);
await db.migrate();
console.log('› schema criado');
await seed(db, todayIn(), { log: (s) => console.log('› ' + s) });

const stats = await db.system((sql) => sql.one(`SELECT
  (SELECT count(*) FROM members)::int AS alunos, (SELECT count(*) FROM memberships)::int AS matriculas,
  (SELECT count(*) FROM invoices)::int AS cobrancas, (SELECT count(*) FROM payments)::int AS pagamentos,
  (SELECT count(*) FROM checkins)::int AS checkins, (SELECT count(*) FROM workout_items)::int AS exercicios`));
await db.close();

console.log(`\n✓ banco pronto em ${((Date.now() - t0) / 1000).toFixed(1)}s`, stats);
console.log(`
  Painel (equipe)  e-mail: dona@demo.local · recepcao@demo.local · rafael@demo.local   senha: ${DEMO_PASSWORD}
  App do aluno     CPF ${formatCPF(DEMO_MEMBER_CPF)} (em dia) · CPF ${formatCPF(DEMO_DEBTOR_CPF)} (inadimplente)
`);

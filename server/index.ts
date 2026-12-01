import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import { Database, DatabaseLockedError } from './db/index.ts';
import { seed } from './db/seed.ts';
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { generateAllInvoices } from './domain/billing.ts';
import { aggregatorJob } from './domain/aggregators.ts';
import { todayIn } from './lib/dates.ts';

let db: Database;
try {
  db = await Database.open(config.dataDir);
} catch (e) {
  if (e instanceof DatabaseLockedError) { console.error(`\n✖ ${e.message}\n`); process.exit(1); }
  console.error('\n✖ Não foi possível abrir o banco local. Se ele foi corrompido, rode "npm run db:reset" (apaga os dados de demonstração e recria).\n');
  throw e;
}
if (await db.migrate()) {
  console.log('Banco novo: gerando dados fictícios de demonstração…');
  await seed(db, todayIn(), { log: (s) => console.log('  › ' + s) });
}

const app = await buildApp(db, { logger: true });

// Em produção (npm start) o mesmo servidor entrega o front já compilado.
const dist = join(config.root, 'dist');
if (existsSync(dist)) {
  await app.register(fastifyStatic, { root: dist, wildcard: false, maxAge: '1h' });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ code: 'nao_encontrado', message: 'Rota inexistente' });
    return reply.header('cache-control', 'no-cache').sendFile('index.html');
  });
}

/** Rotina de cobrança: idempotente, roda na subida e a cada hora para todas as academias. */
async function billingJob() {
  try {
    const tenants = await db.system((sql) => sql.query<{ id: string; timezone: string }>(`SELECT id, timezone FROM tenants`));
    for (const t of tenants) {
      const r = await db.withTenant(t.id, (sql) => generateAllInvoices(sql, todayIn(t.timezone)));
      if (r.created) app.log.info({ tenant: t.id, ...r }, 'cobranças geradas');
    }
    await db.system(async (sql) => {
      await sql.query(`DELETE FROM sessions WHERE expires_at < now()`);
      await sql.query(`DELETE FROM login_codes WHERE expires_at < now() - interval '1 day'`);
    });
    await db.pg.exec('ANALYZE'); // banco embutido não tem autovacuum confiável: mantém as estatísticas em dia
  } catch (err) {
    app.log.error({ err }, 'falha na rotina de cobrança'); // em produção: alerta para o suporte
  }
}
await billingJob();
const timer = setInterval(billingJob, config.billingIntervalMs);

/** Agregadores: expira visitas fora do prazo e tenta de novo as que falharam (a cada minuto). */
const aggTimer = setInterval(async () => {
  try {
    const r = await aggregatorJob(db, app.aggregatorClient);
    if (r.expired) app.log.warn(r, 'visitas de agregador expiraram sem validação'); // produção: alerta
    else if (r.retried) app.log.info(r, 'nova tentativa de validação de agregador');
  } catch (err) { app.log.error({ err }, 'falha na rotina de agregadores'); }
}, 60_000);

await app.listen({ port: config.port, host: config.host });
console.log(`\n  API pronta em http://localhost:${config.port}${existsSync(dist) ? '  (painel e app servidos aqui)' : ''}\n`);

async function shutdown(signal: string) {
  app.log.info(`${signal}: encerrando com segurança…`);
  clearInterval(timer);
  clearInterval(aggTimer);
  await app.close();
  await db.close(); // fecha o banco direito para não corromper os arquivos
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

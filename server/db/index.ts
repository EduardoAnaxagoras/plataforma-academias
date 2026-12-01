import { PGlite, type Transaction } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { readFile, readdir, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { openSync, writeSync, closeSync, readFileSync, unlinkSync } from 'node:fs';

/**
 * Trava exclusiva do banco local: o Postgres embutido corrompe os arquivos se
 * dois processos (servidor + reset, ou dois servidores) abrirem a mesma pasta.
 * O segundo processo recebe um erro claro em vez de estragar os dados.
 */
export class DatabaseLockedError extends Error {}
export function acquireLock(dataDir: string) {
  const lock = `${dataDir}.lock`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      const release = () => { try { if (readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock); } catch { /* já liberada */ } };
      process.once('exit', release);
      return release;
    } catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
      const pid = Number(readFileSync(lock, 'utf8'));
      let alive = false;
      try { process.kill(pid, 0); alive = pid !== process.pid; } catch { alive = false; }
      if (alive) throw new DatabaseLockedError(`O banco local já está aberto por outro processo (pid ${pid}). Pare o servidor (Ctrl+C) antes de rodar outro comando.`);
      unlinkSync(lock); // trava velha de um processo que morreu: pode assumir
    }
  }
  throw new DatabaseLockedError('Não foi possível travar o banco local.');
}

// O banco embutido tem uma única conexão: abrir uma transação dentro de outra
// travaria para sempre. Detectamos e falhamos alto em vez de travar.
const inTx = new AsyncLocalStorage<boolean>();
function guard() {
  if (inTx.getStore()) throw new Error('Transação aninhada: chame db.system/withTenant fora de outra transação');
}
import { fileURLToPath } from 'node:url';

/**
 * Interface mínima de acesso ao banco. Toda a aplicação fala com ela,
 * então trocar o PGlite (Postgres embutido, para rodar local sem instalar
 * nada) por um Postgres gerenciado em produção é trocar este arquivo.
 */
export interface Sql {
  query<T = any>(text: string, params?: unknown[]): Promise<T[]>;
  one<T = any>(text: string, params?: unknown[]): Promise<T>;
  maybe<T = any>(text: string, params?: unknown[]): Promise<T | undefined>;
}

export class NotFoundError extends Error {
  statusCode = 404;
}

function wrap(q: PGlite | Transaction): Sql {
  const query = async <T>(text: string, params: unknown[] = []) => (await q.query<T>(text, params)).rows;
  return {
    query,
    async one<T>(text: string, params?: unknown[]) {
      const rows = await query<T>(text, params);
      if (rows.length === 0) throw new NotFoundError('Registro não encontrado');
      return rows[0];
    },
    async maybe<T>(text: string, params?: unknown[]) {
      return (await query<T>(text, params))[0];
    },
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class Database {
  readonly pg: PGlite;
  private release?: () => void;
  private constructor(pg: PGlite, release?: () => void) {
    this.pg = pg;
    this.release = release;
  }

  /** dataDir undefined = banco em memória (testes). */
  static async open(dataDir?: string): Promise<Database> {
    if (dataDir) await mkdir(dirname(dataDir), { recursive: true });
    const release = dataDir ? acquireLock(dataDir) : undefined;
    try {
      const pg = await PGlite.create({ dataDir, extensions: { pg_trgm, unaccent } });
      return new Database(pg, release);
    } catch (e) {
      release?.();
      throw e;
    }
  }

  /**
   * Aplica as migrações de server/db/migrations em ordem (001_, 002_…), cada uma
   * numa transação. Quem já tem um banco com dados recebe só as novas, sem perder nada.
   * Retorna true se o banco era novo (sem academias), para o seed decidir rodar.
   */
  async migrate(): Promise<boolean> {
    const dir = fileURLToPath(new URL('./migrations/', import.meta.url));
    const files = (await readdir(dir)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
    await this.pg.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const hadTenants = !!((await this.pg.query(`SELECT to_regclass('public.tenants') AS t`)).rows[0] as any).t;
    const applied = new Set(((await this.pg.query(`SELECT name FROM schema_migrations`)).rows as any[]).map((r) => r.name));
    // banco criado antes do controle de migrações: a base já existe
    if (hadTenants && applied.size === 0) {
      await this.pg.query(`INSERT INTO schema_migrations (name) VALUES ($1)`, [files[0]]);
      applied.add(files[0]);
    }
    for (const f of files) {
      if (applied.has(f)) continue;
      const sql = await readFile(dir + f, 'utf8');
      await this.pg.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.query(`INSERT INTO schema_migrations (name) VALUES ($1)`, [f]);
      });
      console.log(`  migração aplicada: ${f}`);
    }
    if (!hadTenants) return true;
    const n = ((await this.pg.query(`SELECT count(*)::int AS n FROM tenants`)).rows[0] as any).n;
    return n === 0;
  }

  /**
   * Executa fn dentro de uma transação com o papel app_user e a academia
   * fixada. O RLS garante que nada de outra academia é lido ou gravado,
   * mesmo que uma consulta esqueça o filtro.
   */
  async withTenant<T>(tenantId: string, fn: (sql: Sql) => Promise<T>): Promise<T> {
    if (!UUID_RE.test(tenantId)) throw new Error('tenantId inválido');
    guard();
    return this.pg.transaction((tx) => inTx.run(true, async () => {
      await tx.query(`SET LOCAL ROLE app_user`);
      await tx.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      return fn(wrap(tx));
    }));
  }

  /**
   * Acesso privilegiado (ignora RLS). Usar só para: login, sessões,
   * webhooks do provedor e rotinas de sistema que ainda não sabem a academia.
   */
  async system<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
    guard();
    return this.pg.transaction((tx) => inTx.run(true, () => fn(wrap(tx))));
  }

  async close() {
    await this.pg.close();
    this.release?.();
  }
}

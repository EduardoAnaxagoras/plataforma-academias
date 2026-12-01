import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { randomUUID } from 'node:crypto';
import type { Database, Sql } from './db/index.ts';
import { NotFoundError } from './db/index.ts';
import { BusinessError } from './domain/billing.ts';
import { MockProvider } from './domain/payments.ts';
import { sha256 } from './lib/crypto.ts';
import { todayIn } from './lib/dates.ts';
import { config } from './config.ts';
import { authRoutes } from './routes/auth.ts';
import { memberRoutes } from './routes/members.ts';
import { billingRoutes } from './routes/billing.ts';
import { checkinRoutes } from './routes/checkins.ts';
import { insightRoutes } from './routes/insights.ts';
import { dataRoutes } from './routes/data.ts';
import { workoutRoutes } from './routes/workouts.ts';
import { studentRoutes } from './routes/student.ts';
import { equipmentRoutes } from './routes/equipment.ts';
import { aggregatorRoutes } from './routes/aggregators.ts';
import { MockAggregatorClient, type AggregatorClient } from './domain/aggregators.ts';

export type Role = 'owner' | 'manager' | 'reception' | 'instructor';

export interface StaffCtx {
  id: string;
  name: string;
  role: Role;
  tenantId: string;
  timezone: string;
  graceDays: number;
  /** null = todas as unidades (dona e gerente) */
  unitIds: string[] | null;
}
export interface MemberCtx {
  id: string;
  tenantId: string;
  timezone: string;
  graceDays: number;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Database;
    provider: MockProvider;
    loginRateMax: number;
    aggregatorClient: AggregatorClient;
  }
  interface FastifyRequest {
    staff?: StaffCtx;
    member?: MemberCtx;
    rawBody?: string;
  }
}

export const STAFF_COOKIE = 'sid';
export const MEMBER_COOKIE = 'msid';

export function cookieOpts() {
  return { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: config.isProd, maxAge: config.sessionDays * 86400 };
}

/** preHandler: exige equipe logada, opcionalmente com um dos papéis. */
export function requireStaff(...roles: Role[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.staff) return reply.code(401).send({ code: 'nao_autenticado', message: 'Faça login para continuar' });
    if (roles.length && !roles.includes(req.staff.role)) {
      return reply.code(403).send({ code: 'sem_permissao', message: 'Seu perfil não tem acesso a esta função' });
    }
  };
}

export async function requireMember(req: FastifyRequest, reply: FastifyReply) {
  if (!req.member) return reply.code(401).send({ code: 'nao_autenticado', message: 'Entre com seu CPF para continuar' });
}

export function staffToday(req: FastifyRequest) {
  return todayIn(req.staff?.timezone ?? req.member?.timezone ?? 'America/Sao_Paulo');
}

/** Garante que recepção/instrutor só atuem nas próprias unidades. */
export function assertUnit(req: FastifyRequest, unitId: string | undefined | null) {
  if (!unitId || !req.staff || req.staff.unitIds === null) return;
  if (!req.staff.unitIds.includes(unitId)) {
    throw Object.assign(new Error('Você não tem acesso a esta unidade'), { statusCode: 403, code: 'unidade_proibida' });
  }
}

export async function audit(sql: Sql, req: FastifyRequest, action: string, entity: string | null, entityId: string | null, data?: unknown) {
  // rotas do app do aluno são sempre atribuídas ao aluno, mesmo se o navegador também tiver sessão da equipe
  const asMember = req.url.startsWith('/api/member/') && req.member;
  const actorType = asMember ? 'member' : req.staff ? 'staff' : req.member ? 'member' : 'system';
  const actorId = asMember ? req.member!.id : req.staff?.id ?? req.member?.id ?? null;
  await sql.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, entity, entity_id, data, ip)
     VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [actorType, actorId, action, entity, entityId, data === undefined ? null : JSON.stringify(data), req.ip],
  );
}

export async function buildApp(db: Database, opts: { logger?: boolean; loginRateMax?: number } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ? { level: 'info', redact: ['req.headers.cookie', 'req.headers.authorization'] } : false,
    genReqId: () => randomUUID(),
    trustProxy: config.isProd,
    bodyLimit: 5 * 1024 * 1024, // importação de planilha
  });
  app.decorate('db', db);
  app.decorate('provider', new MockProvider(config.webhookSecret));
  app.decorate('loginRateMax', opts.loginRateMax ?? 10);
  app.decorate('aggregatorClient', new MockAggregatorClient());

  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  // JSON guardando o corpo cru (necessário para conferir a assinatura de webhooks)
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as FastifyRequest).rawBody = body as string;
    if (!body) return done(null, {});
    try { done(null, JSON.parse(body as string)); }
    catch { done(Object.assign(new Error('JSON inválido'), { statusCode: 400 }), undefined); }
  });

  // Defesa contra CSRF: toda mutação precisa vir como JSON (formulário de outro site não consegue)
  app.addHook('onRequest', async (req, reply) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.url.startsWith('/api/')) {
      const ct = req.headers['content-type'] ?? '';
      if (!ct.startsWith('application/json')) {
        return reply.code(415).send({ code: 'tipo_invalido', message: 'Envie application/json' });
      }
    }
  });

  // Sessões
  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    const sid = req.cookies[STAFF_COOKIE];
    const msid = req.cookies[MEMBER_COOKIE];
    if (!sid && !msid) return;
    await db.system(async (sql) => {
      if (sid) {
        const s = await sql.maybe<any>(
          `SELECT st.id, st.name, st.role, st.tenant_id, t.timezone, t.grace_days,
                  (SELECT array_agg(unit_id) FROM staff_units su WHERE su.staff_id = st.id) AS unit_ids
             FROM sessions se JOIN staff st ON st.id = se.subject_id JOIN tenants t ON t.id = st.tenant_id
            WHERE se.id = $1 AND se.subject_type = 'staff' AND se.expires_at > now() AND st.active`,
          [sha256(sid)],
        );
        if (s) {
          req.staff = {
            id: s.id, name: s.name, role: s.role, tenantId: s.tenant_id, timezone: s.timezone, graceDays: s.grace_days,
            unitIds: s.role === 'owner' || s.role === 'manager' ? null : (s.unit_ids ?? []),
          };
        }
      }
      if (msid) {
        const m = await sql.maybe<any>(
          `SELECT se.subject_id, se.tenant_id, t.timezone, t.grace_days
             FROM sessions se JOIN tenants t ON t.id = se.tenant_id
            WHERE se.id = $1 AND se.subject_type = 'member' AND se.expires_at > now()`, [sha256(msid)],
        );
        if (m) req.member = { id: m.subject_id, tenantId: m.tenant_id, timezone: m.timezone, graceDays: m.grace_days };
      }
    });
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-frame-options', 'DENY');
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.code(400).send({
        code: 'dados_invalidos',
        message: first ? `${first.path.join('.') || 'campo'}: ${first.message}` : 'Dados inválidos',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    if (err instanceof BusinessError) return reply.code(422).send({ code: err.code, message: err.message });
    if (err instanceof NotFoundError) return reply.code(404).send({ code: 'nao_encontrado', message: err.message });
    // violação de unicidade do Postgres
    if (err?.code === '23505') return reply.code(409).send({ code: 'duplicado', message: 'Já existe um registro com esses dados', detail: err.detail });
    if (err?.code === '23514' || err?.code === '23503') return reply.code(422).send({ code: 'regra_violada', message: 'Os dados violam uma regra do sistema', detail: err.message });
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'erro inesperado');
    return reply.code(status).send({
      code: err.code && typeof err.code === 'string' && status < 500 ? err.code : status === 429 ? 'muitas_tentativas' : 'erro',
      message: status >= 500 ? `Erro inesperado. Informe ao suporte o código ${req.id.slice(0, 8)}.` : err.message,
      ...(status < 500 && err.details ? { details: err.details } : {}),
    });
  });

  app.get('/api/health', async () => {
    await db.pg.query('SELECT 1');
    // demo = ambiente local: código de login na tela e simulador de pagamento ligados
    return { ok: true, time: new Date().toISOString(), demo: !config.isProd };
  });

  await app.register(authRoutes);
  await app.register(memberRoutes);
  await app.register(billingRoutes);
  await app.register(checkinRoutes);
  await app.register(insightRoutes);
  await app.register(dataRoutes);
  await app.register(workoutRoutes);
  await app.register(studentRoutes);
  await app.register(equipmentRoutes);
  await app.register(aggregatorRoutes);

  return app;
}

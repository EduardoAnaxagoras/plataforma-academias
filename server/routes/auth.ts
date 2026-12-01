import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { STAFF_COOKIE, MEMBER_COOKIE, cookieOpts, requireStaff } from '../app.ts';
import { newToken, sha256, verifyPassword, sixDigits, safeEqual } from '../lib/crypto.ts';
import { onlyDigits, isValidCPF } from '../lib/cpf.ts';
import { config } from '../config.ts';

export async function authRoutes(app: FastifyInstance) {
  const { db } = app;
  // limite de tentativas por IP (contra adivinhação de senha e de código)
  const LOGIN_LIMIT = { rateLimit: { max: app.loginRateMax, timeWindow: '1 minute' } };

  async function createSession(tenantId: string, type: 'staff' | 'member', subjectId: string, ua?: string) {
    const token = newToken();
    await db.system((sql) => sql.query(
      `INSERT INTO sessions (id, tenant_id, subject_type, subject_id, expires_at, user_agent)
       VALUES ($1, $2, $3, $4, now() + make_interval(days => $5), $6)`,
      [sha256(token), tenantId, type, subjectId, config.sessionDays, ua?.slice(0, 200) ?? null],
    ));
    return token;
  }

  // ------------------------------------------------------------- equipe
  app.post('/api/auth/login', { config: LOGIN_LIMIT }, async (req, reply) => {
    const body = z.object({ email: z.string().trim().min(3), password: z.string().min(1) }).parse(req.body);
    const user = await db.system((sql) => sql.maybe<any>(
      `SELECT id, tenant_id, password_hash, active FROM staff WHERE lower(email) = lower($1)`, [body.email],
    ));
    // compara mesmo quando o usuário não existe, para não revelar e-mails pelo tempo de resposta
    const ok = await verifyPassword(body.password, user?.password_hash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    if (!user || !ok || !user.active) {
      return reply.code(401).send({ code: 'credenciais_invalidas', message: 'E-mail ou senha incorretos' });
    }
    const token = await createSession(user.tenant_id, 'staff', user.id, req.headers['user-agent']);
    await db.withTenant(user.tenant_id, (sql) => sql.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, ip) VALUES (current_tenant(), 'staff', $1, 'login', $2)`, [user.id, req.ip],
    ));
    reply.setCookie(STAFF_COOKIE, token, cookieOpts());
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const sid = req.cookies[STAFF_COOKIE];
    if (sid) await db.system((sql) => sql.query(`DELETE FROM sessions WHERE id = $1`, [sha256(sid)]));
    reply.clearCookie(STAFF_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: requireStaff() }, async (req) => {
    const s = req.staff!;
    return db.withTenant(s.tenantId, async (sql) => {
      const tenant = await sql.one(`SELECT id, name, slug, plan_tier, grace_days, timezone FROM tenants`);
      const units = await sql.query(
        `SELECT id, name, capacity FROM units ${s.unitIds ? 'WHERE id = ANY($1::uuid[])' : ''} ORDER BY name`,
        s.unitIds ? [s.unitIds] : [],
      );
      return { staff: { id: s.id, name: s.name, role: s.role }, tenant, units };
    });
  });

  // ------------------------------------------------------------- aluno (sem senha)
  app.post('/api/member/auth/request', { config: LOGIN_LIMIT }, async (req) => {
    const { cpf } = z.object({ cpf: z.string() }).parse(req.body);
    const digits = onlyDigits(cpf);
    if (!isValidCPF(digits)) return { ok: false, code: 'cpf_invalido', message: 'CPF inválido. Confira os números.' };

    const code = sixDigits();
    const found = await db.system(async (sql) => {
      const members = await sql.query<{ id: string; tenant_id: string; phone: string | null }>(
        `SELECT mb.id, mb.tenant_id, mb.phone FROM members mb WHERE mb.cpf = $1`, [digits],
      );
      for (const m of members) {
        await sql.query(
          `INSERT INTO login_codes (tenant_id, member_id, code_hash, expires_at) VALUES ($1, $2, $3, now() + interval '10 minutes')`,
          [m.tenant_id, m.id, sha256(`${m.id}:${code}`)],
        );
      }
      return members;
    });
    // TODO produção: enviar `code` por WhatsApp/SMS/e-mail ao telefone cadastrado.
    // A resposta é a mesma exista ou não o CPF, para não revelar quem é aluno.
    const withPhone = found.find((m) => m.phone);
    const masked = withPhone ? withPhone.phone!.replace(/\d(?=\d{4})/g, '•') : null;
    return {
      ok: true,
      message: masked ? `Enviamos um código para ${masked}` : 'Se o CPF estiver cadastrado, você receberá um código.',
      ...(config.exposeLoginCode && found.length ? { devCode: code } : {}),
    };
  });

  app.post('/api/member/auth/verify', { config: LOGIN_LIMIT }, async (req, reply) => {
    const body = z.object({ cpf: z.string(), code: z.string().regex(/^\d{6}$/, 'O código tem 6 dígitos'), memberId: z.uuid().optional() }).parse(req.body);
    const digits = onlyDigits(body.cpf);
    const match = await db.system(async (sql) => {
      const codes = await sql.query<any>(
        `SELECT DISTINCT ON (lc.member_id) lc.id, lc.member_id, lc.tenant_id, lc.code_hash, lc.attempts, t.name AS tenant_name,
                EXISTS (SELECT 1 FROM memberships ms WHERE ms.member_id = lc.member_id AND ms.status IN ('active','frozen')) AS current
           FROM login_codes lc JOIN members mb ON mb.id = lc.member_id JOIN tenants t ON t.id = lc.tenant_id
          WHERE mb.cpf = $1 AND lc.used_at IS NULL AND lc.expires_at > now()
          ORDER BY lc.member_id, lc.created_at DESC`, [digits],
      );
      const valid = codes.filter((c) => c.attempts < 5 && safeEqual(c.code_hash, sha256(`${c.member_id}:${body.code}`)));
      if (!valid.length) {
        if (codes.length) await sql.query(`UPDATE login_codes SET attempts = attempts + 1 WHERE id = ANY($1::uuid[])`, [codes.map((c) => c.id)]);
        return null;
      }
      // Mesmo CPF em mais de uma academia da plataforma: o aluno escolhe (o código continua válido)
      let chosen = valid;
      if (body.memberId) chosen = valid.filter((c) => c.member_id === body.memberId);
      if (chosen.length > 1) {
        return { choose: chosen.sort((a, b) => Number(b.current) - Number(a.current)).map((c) => ({ memberId: c.member_id, tenant: c.tenant_name, current: c.current })) };
      }
      if (!chosen.length) return null;
      await sql.query(`UPDATE login_codes SET used_at = now() WHERE id = ANY($1::uuid[])`, [valid.map((c) => c.id)]);
      return chosen[0];
    });
    if (!match) return reply.code(401).send({ code: 'codigo_invalido', message: 'Código incorreto ou expirado' });
    if ('choose' in match) return { ok: false, choose: match.choose };
    const token = await createSession(match.tenant_id, 'member', match.member_id, req.headers['user-agent']);
    reply.setCookie(MEMBER_COOKIE, token, cookieOpts());
    return { ok: true };
  });

  app.post('/api/member/auth/logout', async (req, reply) => {
    const t = req.cookies[MEMBER_COOKIE];
    if (t) await db.system((sql) => sql.query(`DELETE FROM sessions WHERE id = $1`, [sha256(t)]));
    reply.clearCookie(MEMBER_COOKIE, { path: '/' });
    return { ok: true };
  });
}

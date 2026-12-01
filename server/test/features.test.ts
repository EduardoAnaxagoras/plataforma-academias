import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { Database } from '../db/index.ts';
import { seed, DEMO_PASSWORD, DEMO_MEMBER_CPF } from '../db/seed.ts';
import { buildApp } from '../app.ts';
import { todayIn } from '../lib/dates.ts';
import { signAggregator, fakeWebhook, aggregatorJob, MockAggregatorClient } from '../domain/aggregators.ts';
import { config } from '../config.ts';

let db: Database;
let app: FastifyInstance;
let tA: string, tB: string;
let U: Record<string, string>;
const today = todayIn();

before(async () => {
  db = await Database.open();
  await db.migrate();
  ({ tenantA: tA, tenantB: tB } = await seed(db, today));
  app = await buildApp(db, { loginRateMax: 10_000 });
  U = Object.fromEntries((await db.withTenant(tA, (sql) => sql.query<any>(`SELECT id, name FROM units`))).map((u: any) => [u.name, u.id]));
});
after(async () => { await app.close(); await db.close(); });

/** Login do aluno; se o CPF existir em mais de uma academia, escolhe a academia de demonstração. */
async function verifyMember(cpf: string, code: string) {
  let r = await app.inject({ method: 'POST', url: '/api/member/auth/verify', payload: { cpf, code } });
  const choose = r.json().choose as { memberId: string; tenant: string }[] | undefined;
  if (choose) r = await app.inject({ method: 'POST', url: '/api/member/auth/verify', payload: { cpf, code, memberId: choose.find((c) => c.tenant.startsWith('Rede'))!.memberId } });
  return r;
}

async function login(email: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: DEMO_PASSWORD } });
  assert.equal(r.statusCode, 200, r.body);
  return { cookie: `sid=${r.cookies.find((x) => x.name === 'sid')!.value}` };
}
const exercise = (name: string) => db.withTenant(tA, (sql) => sql.one<{ id: string }>(`SELECT id FROM exercises WHERE name = $1`, [name]));
const memberOf = (unit: string) => db.withTenant(tA, (sql) => sql.one<{ id: string }>(
  `SELECT mb.id FROM members mb JOIN memberships ms ON ms.member_id = mb.id AND ms.status = 'active' WHERE mb.home_unit_id = $1 AND mb.cpf <> $2 LIMIT 1`, [U[unit], DEMO_MEMBER_CPF]));

describe('migrações', () => {
  test('rodar de novo não reaplica nada nem pede seed', async () => {
    assert.equal(await db.migrate(), false);
    const m = await db.system((sql) => sql.query(`SELECT name FROM schema_migrations ORDER BY name`));
    assert.deepEqual(m.map((r: any) => r.name), ['001_base.sql', '002_equipamentos_treinos_agregadores.sql']);
  });
  test('equipamentos e agregadores também ficam isolados por academia', async () => {
    for (const t of ['unit_equipment', 'exercises', 'aggregator_checkins']) {
      const n = await db.withTenant(tB, (sql) => sql.one<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`));
      assert.equal(n.n, 0, t);
    }
  });
});

describe('montagem e validação de treino', () => {
  test('quem não tem CREF não publica ficha', async () => {
    const owner = await login('dona@demo.local');
    const m = await memberOf('Polvilho');
    const ex = await exercise('Supino reto com barra');
    const r = await app.inject({ method: 'POST', url: `/api/members/${m.id}/workouts`, headers: owner, payload: {
      name: 'Teste', unitId: U.Polvilho, acknowledgeWarnings: true, items: [{ exerciseId: ex.id, exercise: 'Supino reto com barra', sets: 3, reps: '10' }] } });
    assert.equal(r.statusCode, 422);
    assert.equal(r.json().code, 'ficha_bloqueada');
    assert.ok(r.json().details.issues.some((i: any) => i.code === 'sem_cref'));
  });

  test('exercício sem equipamento na unidade bloqueia e sugere substituto', async () => {
    const larissa = await login('larissa@demo.local');
    const m = await memberOf('Jordanésia');
    const ex = await exercise('Leg press 45°');
    const v = (await app.inject({ method: 'POST', url: '/api/workouts/validate', headers: larissa, payload: {
      memberId: m.id, unitId: U['Jordanésia'], items: [{ exerciseId: ex.id, exercise: 'Leg press 45°', sets: 4, reps: '12' }] } })).json();
    const issue = v.issues.find((i: any) => i.code === 'sem_equipamento');
    assert.ok(issue, JSON.stringify(v.issues));
    assert.equal(issue.substitutes[0].name, 'Agachamento no Smith');
    assert.equal(v.canPublish, false);
  });

  test('equipamento em manutenção é aviso: publica só com ciência do instrutor', async () => {
    const rafael = await login('rafael@demo.local');
    const m = await memberOf('Cajamar');
    const ex = await exercise('Crucifixo na máquina'); // peck deck em manutenção em Cajamar
    const body = { name: 'Peito', unitId: U.Cajamar, items: [{ exerciseId: ex.id, exercise: 'Crucifixo na máquina', sets: 3, reps: '12' }] };
    const r1 = await app.inject({ method: 'POST', url: `/api/members/${m.id}/workouts`, headers: rafael, payload: body });
    assert.equal(r1.statusCode, 422);
    assert.equal(r1.json().code, 'avisos_pendentes');
    const r2 = await app.inject({ method: 'POST', url: `/api/members/${m.id}/workouts`, headers: rafael, payload: { ...body, acknowledgeWarnings: true } });
    assert.equal(r2.statusCode, 200, r2.body);
    const w = await db.withTenant(tA, (sql) => sql.one<any>(`SELECT w.approved_by, w.review_due, st.cref FROM workouts w JOIN staff st ON st.id = w.approved_by WHERE w.id = $1`, [r2.json().id]));
    assert.equal(w.cref, '045821-G/SP');
    assert.ok(w.review_due, 'ficha nasce com data de revisão');
  });

  test('modelo aplicado em Jordanésia troca o que a unidade não tem e avisa', async () => {
    const larissa = await login('larissa@demo.local');
    const tpl = (await app.inject({ method: 'GET', url: '/api/workout-templates', headers: larissa })).json().find((t: any) => t.name === 'Iniciante · corpo todo');
    const r = (await app.inject({ method: 'POST', url: `/api/workout-templates/${tpl.id}/adapt`, headers: larissa, payload: { unitId: U['Jordanésia'] } })).json();
    const from = r.changes.map((c: any) => c.from).sort();
    assert.deepEqual(from, ['Leg press 45°', 'Supino na máquina']);
    assert.ok(r.items.some((i: any) => i.exercise === 'Agachamento no Smith'));
    assert.ok(!r.items.some((i: any) => i.exercise === 'Leg press 45°'));
  });

  test('CPF em duas academias: o app pergunta qual, sem gastar o código', async () => {
    const r1 = (await app.inject({ method: 'POST', url: '/api/member/auth/request', payload: { cpf: DEMO_MEMBER_CPF } })).json();
    const a = (await app.inject({ method: 'POST', url: '/api/member/auth/verify', payload: { cpf: DEMO_MEMBER_CPF, code: r1.devCode } })).json();
    assert.equal(a.choose.length, 2);
    const b = await app.inject({ method: 'POST', url: '/api/member/auth/verify', payload: { cpf: DEMO_MEMBER_CPF, code: r1.devCode, memberId: a.choose[1].memberId } });
    assert.equal(b.statusCode, 200);
    assert.ok(b.cookies.some((c) => c.name === 'msid'));
  });

  test('aluno da rede vê substitutos ao escolher treinar em outra unidade', async () => {
    const r1 = (await app.inject({ method: 'POST', url: '/api/member/auth/request', payload: { cpf: DEMO_MEMBER_CPF } })).json();
    const r2 = await verifyMember(DEMO_MEMBER_CPF, r1.devCode);
    const s = { cookie: `msid=${r2.cookies.find((c) => c.name === 'msid')!.value}` };
    const home = (await app.inject({ method: 'GET', url: '/api/member/workouts', headers: s })).json();
    assert.equal(home.units.length, 3, 'plano Rede vale nas 3 unidades');
    const away = (await app.inject({ method: 'GET', url: `/api/member/workouts?unitId=${U['Jordanésia']}`, headers: s })).json();
    const legs = away.workouts.flatMap((w: any) => w.items).find((i: any) => i.exercise === 'Leg press 45°');
    assert.equal(legs.availability, 'ausente');
    assert.equal(legs.substitute.name, 'Agachamento no Smith');
  });

  test('instrutor marca máquina em manutenção, mas não altera inventário', async () => {
    const rafael = await login('rafael@demo.local');
    const eq = (await app.inject({ method: 'GET', url: `/api/equipment?unitId=${U.Cajamar}`, headers: rafael })).json().items.find((i: any) => i.name === 'Leg press 45°');
    const ok = await app.inject({ method: 'PATCH', url: `/api/equipment/${eq.id}`, headers: rafael, payload: { status: 'manutencao', notes: 'Banco solto' } });
    assert.equal(ok.statusCode, 200);
    assert.ok(ok.json().affectedWorkouts > 0, 'informa quantas fichas são afetadas');
    const no = await app.inject({ method: 'PATCH', url: `/api/equipment/${eq.id}`, headers: rafael, payload: { quantity: 9 } });
    assert.equal(no.statusCode, 403);
    await app.inject({ method: 'PATCH', url: `/api/equipment/${eq.id}`, headers: rafael, payload: { status: 'ok' } });
  });

  test('CREF com formato inválido é recusado', async () => {
    const owner = await login('dona@demo.local');
    const st = await db.withTenant(tA, (sql) => sql.one<any>(`SELECT id FROM staff WHERE email = 'gerente@demo.local'`));
    const bad = await app.inject({ method: 'PATCH', url: `/api/staff/${st.id}/cref`, headers: owner, payload: { cref: '123' } });
    assert.equal(bad.statusCode, 400);
    const good = await app.inject({ method: 'PATCH', url: `/api/staff/${st.id}/cref`, headers: owner, payload: { cref: '012345-g/sp', verified: true } });
    assert.equal(good.statusCode, 200);
  });
});

describe('agregadores (Wellhub / TotalPass)', () => {
  async function send(provider: 'wellhub' | 'totalpass', gymId: string, userId: string, sig?: string) {
    const body = fakeWebhook(provider, gymId, { id: userId, name: 'Visitante Teste' });
    const r = await app.inject({ method: 'POST', url: `/api/webhooks/aggregator/${provider}`, headers: { 'content-type': 'application/json', 'x-signature': sig ?? signAggregator(config.webhookSecret, body) }, payload: body });
    return { r, body };
  }
  const gym = (unit: string, provider: string) => db.withTenant(tA, (sql) => sql.one<{ external_gym_id: string }>(`SELECT external_gym_id FROM aggregator_accounts WHERE unit_id = $1 AND provider = $2`, [U[unit], provider]));

  test('assinatura inválida é recusada', async () => {
    const g = await gym('Polvilho', 'wellhub');
    assert.equal((await send('wellhub', g.external_gym_id, 'x', 'assinatura-falsa')).r.statusCode, 401);
  });

  test('modo automático: valida na hora, gera check-in; repetido não duplica; 2ª visita no dia é recusada', async () => {
    const g = await gym('Polvilho', 'wellhub');
    const { r, body } = await send('wellhub', g.external_gym_id, 'teste-auto-1');
    assert.equal(r.json().status, 'validated');
    const again = await app.inject({ method: 'POST', url: '/api/webhooks/aggregator/wellhub', headers: { 'content-type': 'application/json', 'x-signature': signAggregator(config.webhookSecret, body) }, payload: body });
    assert.equal(again.json().status, 'duplicate');
    const second = await send('wellhub', g.external_gym_id, 'teste-auto-1');
    assert.equal(second.r.json().status, 'rejected');
    const c = await db.withTenant(tA, (sql) => sql.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM checkins c JOIN aggregator_users au ON au.id = c.aggregator_user_id WHERE au.external_user_id = 'teste-auto-1'`));
    assert.equal(c.n, 1);
  });

  test('modo manual (TotalPass em Jordanésia): fica na fila e a recepção valida', async () => {
    const g = await gym('Jordanésia', 'totalpass');
    const { r } = await send('totalpass', g.external_gym_id, 'teste-manual-1');
    assert.equal(r.json().status, 'pending');
    const rec = await login('recepcao@demo.local');
    const q = (await app.inject({ method: 'GET', url: `/api/aggregators/queue?unitId=${U['Jordanésia']}`, headers: rec })).json();
    const item = q.pending.find((p: any) => p.id === r.json().checkinId);
    assert.ok(item);
    const v = await app.inject({ method: 'POST', url: `/api/aggregators/checkins/${item.id}/validate`, headers: rec, payload: {} });
    assert.equal(v.json().status, 'validated');
  });

  test('agregador fora do ar: nova tentativa automática valida depois', async () => {
    const g = await gym('Cajamar', 'wellhub');
    const body = fakeWebhook('wellhub', g.external_gym_id, { id: 'teste-falha-1', name: 'Instável' });
    (app.aggregatorClient as MockAggregatorClient).failing.set(JSON.parse(body).id, 1);
    const r = await app.inject({ method: 'POST', url: '/api/webhooks/aggregator/wellhub', headers: { 'content-type': 'application/json', 'x-signature': signAggregator(config.webhookSecret, body) }, payload: body });
    assert.equal(r.json().status, 'pending');
    const job = await aggregatorJob(db, app.aggregatorClient);
    assert.ok(job.validated >= 1);
    const st = await db.withTenant(tA, (sql) => sql.one<any>(`SELECT status, attempts FROM aggregator_checkins WHERE id = $1`, [r.json().checkinId]));
    assert.equal(st.status, 'validated');
    assert.equal(st.attempts, 2);
  });

  test('visita não validada em 20 minutos expira (e conta como receita perdida)', async () => {
    const g = await gym('Jordanésia', 'totalpass');
    const { r } = await send('totalpass', g.external_gym_id, 'teste-expira-1');
    await db.system((sql) => sql.query(`UPDATE aggregator_checkins SET expires_at = now() - interval '1 minute' WHERE id = $1`, [r.json().checkinId]));
    const job = await aggregatorJob(db, app.aggregatorClient);
    assert.ok(job.expired >= 1);
    const owner = await login('dona@demo.local');
    const s = (await app.inject({ method: 'GET', url: `/api/aggregators/summary?unitId=${U['Jordanésia']}`, headers: owner })).json();
    const tp = s.byProvider.find((p: any) => p.provider === 'totalpass');
    assert.ok(tp.expired >= 1 && tp.lost_cents > 0);
  });

  test('painel mostra candidatos a virar aluno direto', async () => {
    const owner = await login('dona@demo.local');
    const s = (await app.inject({ method: 'GET', url: '/api/aggregators/summary', headers: owner })).json();
    assert.ok(s.candidates.length > 0);
    assert.ok(s.candidates.every((c: any) => c.visits >= 8));
  });
});

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { Database } from '../db/index.ts';
import { seed, DEMO_PASSWORD, DEMO_MEMBER_CPF, DEMO_DEBTOR_CPF } from '../db/seed.ts';
import { buildApp } from '../app.ts';
import { generateAllInvoices, periodStart, applyPayment } from '../domain/billing.ts';
import { todayIn, addDays } from '../lib/dates.ts';
import { isValidCPF, generateCPF } from '../lib/cpf.ts';
import { totp, verifyTotp, newSecret } from '../lib/totp.ts';
import { parseCSV } from '../lib/csv.ts';

let db: Database;
let app: FastifyInstance;
let tA: string, tB: string;
const today = todayIn();

before(async () => {
  db = await Database.open();
  await db.migrate();
  ({ tenantA: tA, tenantB: tB } = await seed(db, today));
  app = await buildApp(db, { loginRateMax: 10_000 });
});
after(async () => {
  await app.close();
  await db.close();
});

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
  const c = r.cookies.find((x) => x.name === 'sid')!;
  return { cookie: `sid=${c.value}` };
}
async function memberLogin(cpf: string) {
  const r1 = await app.inject({ method: 'POST', url: '/api/member/auth/request', payload: { cpf } });
  const code = r1.json().devCode;
  assert.ok(code, 'código de dev deve vir na resposta');
  const r2 = await verifyMember(cpf, code);
  assert.equal(r2.statusCode, 200, r2.body);
  return { cookie: `msid=${r2.cookies.find((x) => x.name === 'msid')!.value}` };
}

describe('bibliotecas', () => {
  test('CPF', () => {
    assert.ok(isValidCPF('529.982.247-25'));
    assert.ok(!isValidCPF('111.111.111-11'));
    assert.ok(!isValidCPF('529.982.247-26'));
    for (let i = 0; i < 50; i++) assert.ok(isValidCPF(generateCPF()));
  });
  test('TOTP: código vale na janela e expira depois', () => {
    const s = newSecret();
    const now = Date.now();
    assert.ok(verifyTotp(s, totp(s, now), now));
    assert.ok(verifyTotp(s, totp(s, now), now + 30_000)); // tolerância de 1 passo
    assert.ok(!verifyTotp(s, totp(s, now), now + 120_000));
  });
  test('TOTP bate com o vetor oficial da RFC 6238', () => {
    // segredo ASCII "12345678901234567890" em base32
    assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000), '287082');
  });
  test('vencimento no dia 31 cai no último dia de fevereiro e volta ao 31', () => {
    assert.equal(periodStart('2026-01-31', 31, 1, 1), '2026-02-28');
    assert.equal(periodStart('2026-01-31', 31, 1, 2), '2026-03-31');
    assert.equal(periodStart('2027-12-31', 31, 1, 2), '2028-02-29');
    assert.equal(periodStart('2026-01-15', 15, 3, 1), '2026-04-15');
  });
  test('CSV com ; aspas e quebra de linha', () => {
    const rows = parseCSV('﻿nome;obs\r\n"Silva; João";"linha 1\nlinha 2"\r\n');
    assert.deepEqual(rows, [['nome', 'obs'], ['Silva; João', 'linha 1\nlinha 2']]);
  });
});

describe('isolamento entre academias (RLS)', () => {
  test('academia B não enxerga nenhum dado da academia A', async () => {
    const countB = await db.withTenant(tB, (sql) => sql.one<{ n: number }>(`SELECT count(*)::int AS n FROM members`));
    assert.equal(countB.n, 20);
    const leak = await db.withTenant(tB, (sql) => sql.query(`SELECT id FROM members WHERE tenant_id = $1`, [tA]));
    assert.equal(leak.length, 0, 'consulta explícita pelo tenant A deve voltar vazia');
  });
  test('academia B não consegue gravar dados na academia A', async () => {
    await assert.rejects(
      db.withTenant(tB, (sql) => sql.query(`INSERT INTO audit_log (tenant_id, actor_type, action) VALUES ($1, 'system', 'invasao')`, [tA])),
      /row-level security/,
    );
  });
  test('pagamentos e auditoria são append-only para a aplicação', async () => {
    await assert.rejects(db.withTenant(tA, (sql) => sql.query(`DELETE FROM payments`)), /permission denied/);
    await assert.rejects(db.withTenant(tA, (sql) => sql.query(`UPDATE audit_log SET action = 'x'`)), /permission denied/);
  });
  test('mesmo CPF pode existir em academias diferentes', async () => {
    const a = await db.withTenant(tA, (sql) => sql.query(`SELECT id FROM members WHERE cpf = $1`, [DEMO_MEMBER_CPF]));
    const b = await db.withTenant(tB, (sql) => sql.query(`SELECT id FROM members WHERE cpf = $1`, [DEMO_MEMBER_CPF]));
    assert.equal(a.length, 1);
    assert.equal(b.length, 1);
  });
});

describe('cobrança', () => {
  test('rodar a rotina de cobrança de novo não duplica nada', async () => {
    const r = await db.withTenant(tA, (sql) => generateAllInvoices(sql, today));
    assert.equal(r.created, 0);
    const dup = await db.system((sql) => sql.query(
      `SELECT membership_id, kind, period_start FROM invoices GROUP BY 1,2,3 HAVING count(*) > 1`));
    assert.equal(dup.length, 0);
  });
  test('pagamento manual repetido (clique duplo) conta uma vez só', async () => {
    const inv = await db.withTenant(tA, (sql) => sql.one<any>(`SELECT id, amount_cents FROM invoices WHERE status = 'open' LIMIT 1`));
    const p = { invoiceId: inv.id, amountCents: inv.amount_cents, method: 'cash' as const, source: 'manual' as const, idempotencyKey: 'teste-clique-duplo' };
    const r1 = await db.withTenant(tA, (sql) => applyPayment(sql, p));
    const r2 = await db.withTenant(tA, (sql) => applyPayment(sql, p));
    assert.equal(r1.duplicate, false);
    assert.equal(r1.invoiceStatus, 'paid');
    assert.equal(r2.duplicate, true);
    const n = await db.withTenant(tA, (sql) => sql.one<{ n: number }>(`SELECT count(*)::int AS n FROM payments WHERE invoice_id = $1`, [inv.id]));
    assert.equal(n.n, 1);
  });
});

describe('webhooks e conciliação', () => {
  test('assinatura inválida é rejeitada', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/webhooks/mock', headers: { 'x-signature': 'abc' }, payload: { id: 'x', type: 'charge.paid', data: { charge_id: 'y' } } });
    assert.equal(r.statusCode, 401);
  });

  test('webhook entregue duas vezes aplica o pagamento uma vez', async () => {
    const s = await memberLogin(DEMO_MEMBER_CPF);
    const invs = (await app.inject({ method: 'GET', url: '/api/member/invoices', headers: s })).json();
    const open = invs.find((i: any) => i.status === 'open');
    assert.ok(open, 'aluna demo deve ter uma cobrança em aberto');
    const charge = (await app.inject({ method: 'POST', url: `/api/member/invoices/${open.id}/pay`, headers: s, payload: { method: 'pix' } })).json();
    assert.match(charge.pixCode, /^000201/);
    const sim = (await app.inject({ method: 'POST', url: '/api/dev/simulate-payment', payload: { chargeId: charge.chargeId, duplicateWebhook: true } })).json();
    assert.equal(sim.first.status, 'applied');
    assert.equal(sim.second.status, 'duplicate');
    const after = (await app.inject({ method: 'GET', url: '/api/member/invoices', headers: s })).json().find((i: any) => i.id === open.id);
    assert.equal(after.status, 'paid');
    assert.equal(after.paid_cents, after.amount_cents);
  });

  test('webhook perdido aparece na conciliação, é corrigido, e o webhook atrasado não duplica', async () => {
    const owner = await login('dona@demo.local');
    const inv = await db.withTenant(tA, (sql) => sql.one<any>(`SELECT id FROM invoices WHERE status = 'open' AND provider_charge_id IS NULL LIMIT 1`));
    const charge = (await app.inject({ method: 'POST', url: `/api/invoices/${inv.id}/charge`, headers: owner, payload: { method: 'pix' } })).json();
    await app.inject({ method: 'POST', url: '/api/dev/simulate-payment', payload: { chargeId: charge.chargeId, loseWebhook: true } });

    const rec = (await app.inject({ method: 'GET', url: '/api/reconciliation', headers: owner })).json();
    const issue = rec.issues.find((i: any) => i.charge_id === charge.chargeId);
    assert.equal(issue?.type, 'webhook_perdido');

    const fix = await app.inject({ method: 'POST', url: '/api/reconciliation/apply', headers: owner, payload: { chargeId: charge.chargeId } });
    assert.equal(fix.json().invoiceStatus, 'paid');

    // o provedor reenvia o webhook depois: não pode contar de novo
    const { body, signature } = await db.system((sql) => app.provider.simulatePay(sql, charge.chargeId));
    const late = await app.inject({ method: 'POST', url: '/api/webhooks/mock', headers: { 'content-type': 'application/json', 'x-signature': signature }, payload: body });
    assert.equal(late.json().status, 'duplicate');
    const n = await db.withTenant(tA, (sql) => sql.one<{ n: number }>(`SELECT count(*)::int AS n FROM payments WHERE invoice_id = $1`, [inv.id]));
    assert.equal(n.n, 1);
    const rec2 = (await app.inject({ method: 'GET', url: '/api/reconciliation', headers: owner })).json();
    assert.ok(!rec2.issues.some((i: any) => i.charge_id === charge.chargeId));
  });
});

describe('check-in', () => {
  async function ids() {
    return db.withTenant(tA, async (sql) => ({
      debtor: (await sql.one<any>(`SELECT id, home_unit_id FROM members WHERE cpf = $1`, [DEMO_DEBTOR_CPF])),
      demo: (await sql.one<any>(`SELECT id, home_unit_id, totp_secret FROM members WHERE cpf = $1`, [DEMO_MEMBER_CPF])),
      cajamar: (await sql.one<any>(`SELECT id FROM units WHERE name = 'Cajamar'`)).id,
      polvilho: (await sql.one<any>(`SELECT id FROM units WHERE name = 'Polvilho'`)).id,
    }));
  }

  test('inadimplente é barrado; liberação exige justificativa e fica auditada', async () => {
    const { debtor, cajamar } = await ids();
    const rec = await login('recepcao@demo.local');
    const r1 = (await app.inject({ method: 'POST', url: '/api/checkins', headers: rec, payload: { unitId: cajamar, memberId: debtor.id } })).json();
    assert.equal(r1.ok, false);
    assert.equal(r1.decision.reason, 'inadimplente');
    const short = await app.inject({ method: 'POST', url: '/api/checkins', headers: rec, payload: { unitId: cajamar, memberId: debtor.id, overrideReason: 'ok' } });
    assert.equal(short.statusCode, 422);
    const r2 = (await app.inject({ method: 'POST', url: '/api/checkins', headers: rec, payload: { unitId: cajamar, memberId: debtor.id, overrideReason: 'Vai pagar hoje no Pix' } })).json();
    assert.equal(r2.ok, true);
    assert.equal(r2.overridden, true);
    const a = await db.withTenant(tA, (sql) => sql.query(`SELECT * FROM audit_log WHERE action = 'acesso.liberado_manualmente' AND entity_id = $1`, [debtor.id]));
    assert.equal(a.length, 1);
  });

  test('QR rotativo válido libera; QR velho é recusado; passada repetida não duplica', async () => {
    const { demo, polvilho } = await ids();
    const rec = await login('recepcao.polvilho@demo.local');
    const old = `AC1.${demo.id}.${totp(demo.totp_secret, Date.now() - 10 * 60_000)}`;
    const r0 = await app.inject({ method: 'POST', url: '/api/checkins', headers: rec, payload: { unitId: polvilho, qr: old } });
    assert.equal(r0.statusCode, 422);
    assert.equal(r0.json().code, 'qr_expirado');
    const qr = `AC1.${demo.id}.${totp(demo.totp_secret)}`;
    const r1 = (await app.inject({ method: 'POST', url: '/api/checkins', headers: rec, payload: { unitId: polvilho, qr } })).json();
    assert.equal(r1.ok, true);
    const r2 = (await app.inject({ method: 'POST', url: '/api/checkins', headers: rec, payload: { unitId: polvilho, qr } })).json();
    assert.equal(r2.duplicate, true);
  });

  test('recepção não opera unidade que não é dela', async () => {
    const { demo, polvilho } = await ids();
    const rec = await login('recepcao@demo.local'); // Cajamar e Jordanésia
    const r = await app.inject({ method: 'POST', url: '/api/checkins', headers: rec, payload: { unitId: polvilho, memberId: demo.id } });
    assert.equal(r.statusCode, 403);
  });

  test('matrícula trancada bloqueia o acesso', async () => {
    const owner = await login('dona@demo.local');
    const m = await db.withTenant(tA, (sql) => sql.one<any>(
      `SELECT ms.id, mb.id AS member_id, mb.home_unit_id FROM memberships ms JOIN members mb ON mb.id = ms.member_id
        WHERE ms.status = 'active' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.member_id = mb.id AND i.status = 'open' AND i.due_date < $1::date)
          AND mb.cpf <> $2 LIMIT 1`, [today, DEMO_MEMBER_CPF]));
    const fr = await app.inject({ method: 'POST', url: `/api/memberships/${m.id}/freeze`, headers: owner, payload: { from: today, until: addDays(today, 30), reason: 'Cirurgia' } });
    assert.equal(fr.statusCode, 200, fr.body);
    const acc = (await app.inject({ method: 'GET', url: `/api/access?memberId=${m.member_id}&unitId=${m.home_unit_id}`, headers: owner })).json();
    assert.equal(acc.allowed, false);
    assert.equal(acc.reason, 'trancada');
  });
});

describe('permissões e segurança', () => {
  test('recepção e instrutor não veem o painel financeiro', async () => {
    for (const email of ['recepcao@demo.local', 'rafael@demo.local']) {
      const r = await app.inject({ method: 'GET', url: '/api/dashboard', headers: await login(email) });
      assert.equal(r.statusCode, 403);
    }
  });
  test('sem login = 401; senha errada = 401 sem dizer se o e-mail existe', async () => {
    assert.equal((await app.inject({ method: 'GET', url: '/api/members' })).statusCode, 401);
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'dona@demo.local', password: 'errada' } });
    assert.equal(r.statusCode, 401);
    assert.equal(r.json().message, 'E-mail ou senha incorretos');
  });
  test('login tem limite de tentativas por IP', async () => {
    const strict = await buildApp(db, { loginRateMax: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      codes.push((await strict.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'x@x.com', password: 'y' } })).statusCode);
    }
    await strict.close();
    assert.deepEqual(codes, [401, 401, 401, 429]);
  });
  test('mutação sem JSON é recusada (proteção CSRF)', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'a=1' });
    assert.equal(r.statusCode, 415);
  });
  test('código de login do aluno: 5 tentativas erradas invalidam o código', async () => {
    const r1 = (await app.inject({ method: 'POST', url: '/api/member/auth/request', payload: { cpf: DEMO_DEBTOR_CPF } })).json();
    const wrong = r1.devCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/api/member/auth/verify', payload: { cpf: DEMO_DEBTOR_CPF, code: wrong } });
    const r = await app.inject({ method: 'POST', url: '/api/member/auth/verify', payload: { cpf: DEMO_DEBTOR_CPF, code: r1.devCode } });
    assert.equal(r.statusCode, 401);
  });
  test('ação no app do aluno é auditada como do aluno, mesmo com sessão da equipe no mesmo navegador', async () => {
    const staff = await login('dona@demo.local');
    const member = await memberLogin(DEMO_DEBTOR_CPF);
    const both = { cookie: `${staff.cookie}; ${member.cookie}` };
    const inv = (await app.inject({ method: 'GET', url: '/api/member/invoices', headers: both })).json().find((i: any) => i.status === 'open');
    await app.inject({ method: 'POST', url: `/api/member/invoices/${inv.id}/pay`, headers: both, payload: { method: 'pix' } });
    const a = await db.withTenant(tA, (sql) => sql.one<any>(`SELECT actor_type FROM audit_log WHERE action = 'aluno.gerou_pagamento' AND entity_id = $1`, [inv.id]));
    assert.equal(a.actor_type, 'member');
  });
  test('exportação completa não vaza senhas nem segredos do QR', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/export/full.json', headers: await login('dona@demo.local') });
    assert.equal(r.statusCode, 200);
    assert.ok(!r.body.includes('scrypt$'));
    assert.ok(!r.body.includes('totp_secret'));
    assert.ok(!r.body.includes('Isolamento'), 'não pode conter dados da outra academia');
    const csv = await app.inject({ method: 'GET', url: '/api/export/alunos.csv', headers: await login('dona@demo.local') });
    assert.equal(csv.statusCode, 200);
    assert.match(csv.body, /^﻿id;name;cpf/);
  });
});

describe('cadastro e importação', () => {
  test('menor de idade exige responsável', async () => {
    const rec = await login('recepcao@demo.local');
    const units = (await app.inject({ method: 'GET', url: '/api/units', headers: rec })).json();
    const r = await app.inject({ method: 'POST', url: '/api/members', headers: rec, payload: {
      name: 'Teste Menor', cpf: generateCPF(), homeUnitId: units[0].id, birthDate: addDays(today, -365 * 15),
    } });
    assert.equal(r.statusCode, 422);
    assert.equal(r.json().code, 'responsavel_obrigatorio');
  });

  test('cadastro + matrícula gera taxa e primeira mensalidade', async () => {
    const rec = await login('recepcao@demo.local');
    const units = (await app.inject({ method: 'GET', url: '/api/units', headers: rec })).json();
    const plans = (await app.inject({ method: 'GET', url: '/api/plans', headers: rec })).json();
    const plan = plans.find((p: any) => p.name === 'Mensal Cajamar');
    const r = await app.inject({ method: 'POST', url: '/api/members', headers: rec, payload: {
      name: 'Aluno Novo Teste', cpf: generateCPF(), homeUnitId: units.find((u: any) => u.name === 'Cajamar').id,
      enrollment: { planId: plan.id, termsAccepted: true },
    } });
    assert.equal(r.statusCode, 200, r.body);
    const det = (await app.inject({ method: 'GET', url: `/api/members/${r.json().id}`, headers: rec })).json();
    assert.deepEqual(det.invoices.map((i: any) => i.kind).sort(), ['enrollment', 'recurring']);
  });

  test('importação: simulação aponta erros por linha e não grava nada', async () => {
    const owner = await login('dona@demo.local');
    const csv = [
      'Nome;CPF;Unidade;Plano;Início;Nascimento',
      `Fulano de Tal;${generateCPF()};Cajamar;Mensal Cajamar;10/01/2025;01/01/1990`,
      'Cpf Errado;123.456.789-00;Cajamar;;;',
      `Unidade Errada;${generateCPF()};Centro;;;`,
      `Data Errada;${generateCPF()};Polvilho;;;31/02/1990`,
      `Ja Existe;${DEMO_MEMBER_CPF};Polvilho;;;`,
    ].join('\n');
    const r = (await app.inject({ method: 'POST', url: '/api/import/members', headers: owner, payload: { csv } })).json();
    assert.equal(r.committed, false);
    assert.equal(r.valid, 1);
    assert.deepEqual(r.errors.map((e: any) => [e.line, e.field]), [[3, 'cpf'], [4, 'unidade'], [5, 'nascimento'], [6, 'cpf']]);
    const blocked = (await app.inject({ method: 'POST', url: '/api/import/members', headers: owner, payload: { csv, commit: true } })).json();
    assert.equal(blocked.committed, false, 'com erro, nada é gravado');
  });

  test('importação de matrícula antiga não gera meses passados em aberto', async () => {
    const owner = await login('dona@demo.local');
    const cpf = generateCPF();
    const csv = `nome;cpf;unidade;plano;inicio\nMigrado Antigo;${cpf};Cajamar;Mensal Cajamar;15/01/2024`;
    const r = (await app.inject({ method: 'POST', url: '/api/import/members', headers: owner, payload: { csv, commit: true } })).json();
    assert.equal(r.committed, true);
    assert.equal(r.enrolled, 1);
    const inv = await db.withTenant(tA, (sql) => sql.query<any>(
      `SELECT i.due_date FROM invoices i JOIN members m ON m.id = i.member_id WHERE m.cpf = $1 AND i.due_date < $2::date`, [cpf, today]));
    assert.equal(inv.length, 0);
    await db.withTenant(tA, (sql) => generateAllInvoices(sql, today)); // a rotina horária também respeita
    const inv2 = await db.withTenant(tA, (sql) => sql.query<any>(
      `SELECT i.due_date FROM invoices i JOIN members m ON m.id = i.member_id WHERE m.cpf = $1 AND i.due_date < $2::date`, [cpf, today]));
    assert.equal(inv2.length, 0);
  });
});

describe('painéis', () => {
  test('dashboard e lotação respondem rápido com 1 mil alunos e 37 mil check-ins', async () => {
    const owner = await login('dona@demo.local');
    const units = (await app.inject({ method: 'GET', url: '/api/units', headers: owner })).json();
    let t = performance.now();
    const d = await app.inject({ method: 'GET', url: '/api/dashboard', headers: owner });
    const dashMs = performance.now() - t;
    assert.equal(d.statusCode, 200);
    assert.ok(d.json().kpis.active > 700);
    t = performance.now();
    const o = await app.inject({ method: 'GET', url: `/api/occupancy?unitId=${units.find((u: any) => u.name === 'Polvilho').id}`, headers: owner });
    const occMs = performance.now() - t;
    assert.equal(o.statusCode, 200);
    assert.ok(o.json().insights.length > 0, 'deve gerar recomendações de escala');
    t = performance.now();
    const s = await app.inject({ method: 'GET', url: '/api/members?q=silva', headers: owner });
    const searchMs = performance.now() - t;
    assert.ok(s.json().items.length > 0);
    console.log(`    dashboard ${dashMs.toFixed(0)}ms · lotação ${occMs.toFixed(0)}ms · busca ${searchMs.toFixed(0)}ms`);
    assert.ok(dashMs < 1500 && occMs < 1500 && searchMs < 800, 'consultas principais devem ficar abaixo de 1,5 s');
  });
});

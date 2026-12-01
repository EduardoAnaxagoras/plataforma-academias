/**
 * Dados FICTÍCIOS para desenvolvimento e demonstração.
 * Nomes, CPFs (válidos mas inventados), telefones e e-mails são gerados.
 * Regra do plano: dados reais só depois de contrato e autorização da dona.
 */
import type { Database, Sql } from './index.ts';
import { generateAllInvoices } from '../domain/billing.ts';
import { addDays, addMonthsOnDay, parts, type ISODate } from '../lib/dates.ts';
import { generateCPF } from '../lib/cpf.ts';
import { hashPassword } from '../lib/crypto.ts';
import { newSecret } from '../lib/totp.ts';
import { seedCatalog, seedAggregators, UNIT_SWAPS } from './seed-catalog.ts';

export const DEMO_PASSWORD = 'demo1234';
export const DEMO_MEMBER_CPF = '52998224725';
export const DEMO_DEBTOR_CPF = '11144477735';

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = ['Ana','Beatriz','Camila','Daniela','Eduarda','Fernanda','Gabriela','Helena','Isabela','Juliana','Larissa','Mariana','Natália','Patrícia','Rafaela','Sofia','Tatiane','Vanessa','Yasmin','Bruna','Letícia','Aline','Priscila','Renata','Luana','Carla','Débora','Elaine','Jéssica','Karina',
  'André','Bruno','Carlos','Diego','Eduardo','Felipe','Gabriel','Henrique','Igor','João','Lucas','Marcelo','Nicolas','Otávio','Pedro','Rafael','Samuel','Thiago','Vinícius','Wagner','Leonardo','Matheus','Gustavo','Rodrigo','Fábio','Caio','Danilo','Renan','Alex','Murilo'];
const LAST = ['Silva','Santos','Oliveira','Souza','Rodrigues','Ferreira','Alves','Pereira','Lima','Gomes','Costa','Ribeiro','Martins','Carvalho','Almeida','Lopes','Soares','Fernandes','Vieira','Barbosa','Rocha','Dias','Nascimento','Andrade','Moreira','Nunes','Marques','Machado','Mendes','Freitas','Cardoso','Ramos','Gonçalves','Santana','Teixeira','Araújo','Pinto','Moura','Cavalcanti','Campos'];

const WORKOUT_TEMPLATES: Record<string, [string, number, string, number][]> = {
  'Treino A · Peito e tríceps': [['Supino reto com barra', 4, '8-10', 30], ['Supino inclinado com halteres', 3, '10-12', 14], ['Crucifixo na máquina', 3, '12', 35], ['Tríceps na polia', 3, '12-15', 20], ['Tríceps francês', 3, '10-12', 10], ['Prancha', 3, '40s', 0]],
  'Treino B · Costas e bíceps': [['Puxada frontal', 4, '10-12', 45], ['Remada baixa', 3, '10-12', 40], ['Remada unilateral', 3, '10', 16], ['Rosca direta', 3, '10-12', 20], ['Rosca martelo', 3, '12', 10], ['Abdominal infra', 3, '15', 0]],
  'Treino C · Pernas': [['Agachamento livre', 4, '8-10', 40], ['Leg press 45°', 4, '12', 120], ['Cadeira extensora', 3, '12-15', 35], ['Mesa flexora', 3, '12', 30], ['Stiff', 3, '10', 30], ['Panturrilha em pé', 4, '15-20', 50]],
};

const lit = (v: string | number | null) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`);

async function bulkInsert(sql: Sql, table: string, cols: string[], rows: (string | number | null)[][], chunk = 2000) {
  for (let i = 0; i < rows.length; i += chunk) {
    const values = rows.slice(i, i + chunk).map((r) => `(${r.map(lit).join(',')})`).join(',');
    await sql.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${values}`);
  }
}

/** Próximo dia útil (seg-sex) a partir de hoje + n: ausência em dia sem expediente não faz sentido. */
function nextWeekday(from: ISODate, n: number) {
  let d = addDays(from, n);
  while ([0, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay())) d = addDays(d, 1);
  return d;
}

export async function seed(db: Database, today: ISODate, opts: { log?: (s: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  const rand = mulberry32(20261201);
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  const chance = (p: number) => rand() < p;
  const pwHash = await hashPassword(DEMO_PASSWORD);

  // ------------------------------------------------------------------ tenants
  const [tA, tB] = await db.system(async (sql) => {
    const a = await sql.one<{ id: string }>(`INSERT INTO tenants (name, slug, plan_tier, grace_days) VALUES ('Rede Movimento (demo)', 'rede-movimento', 'premium', 5) RETURNING id`);
    const b = await sql.one<{ id: string }>(`INSERT INTO tenants (name, slug) VALUES ('Academia Isolamento (teste)', 'isolamento') RETURNING id`);
    return [a.id, b.id];
  });

  // Toda a carga da academia A roda como app_user com RLS ativo: o seed também prova o isolamento.
  await db.withTenant(tA, async (sql) => {
    log('unidades, equipe e planos…');
    const units = await sql.query<{ id: string; name: string }>(
      `INSERT INTO units (tenant_id, name, address, capacity) VALUES
        (current_tenant(), 'Cajamar', 'Av. Tenente Marques, 1000 · Cajamar/SP', 80),
        (current_tenant(), 'Polvilho', 'Rua das Flores, 250 · Polvilho, Cajamar/SP', 120),
        (current_tenant(), 'Jordanésia', 'Av. Prof. Walter Ribas de Andrade, 500 · Jordanésia, Cajamar/SP', 60)
       RETURNING id, name`,
    );
    const U = Object.fromEntries(units.map((u) => [u.name, u.id])) as Record<string, string>;

    const staffDef: [string, string, string, string[]][] = [
      ['Dona Demo', 'dona@demo.local', 'owner', []],
      ['Gerente Demo', 'gerente@demo.local', 'manager', []],
      ['Recepção Cajamar', 'recepcao@demo.local', 'reception', ['Cajamar', 'Jordanésia']],
      ['Recepção Polvilho', 'recepcao.polvilho@demo.local', 'reception', ['Polvilho']],
      ['Rafael Instrutor', 'rafael@demo.local', 'instructor', ['Cajamar']],
      ['Juliana Instrutora', 'juliana@demo.local', 'instructor', ['Cajamar']],
      ['Bruno Instrutor', 'bruno@demo.local', 'instructor', ['Polvilho']],
      ['Camila Instrutora', 'camila@demo.local', 'instructor', ['Polvilho']],
      ['Diego Instrutor', 'diego@demo.local', 'instructor', ['Polvilho']],
      ['Larissa Instrutora', 'larissa@demo.local', 'instructor', ['Jordanésia']],
    ];
    const staffIds: Record<string, string> = {};
    for (const [name, email, role, unitNames] of staffDef) {
      const s = await sql.one<{ id: string }>(
        `INSERT INTO staff (tenant_id, name, email, password_hash, role) VALUES (current_tenant(), $1, $2, $3, $4) RETURNING id`,
        [name, email, pwHash, role],
      );
      staffIds[email] = s.id;
      for (const un of unitNames) await sql.query(`INSERT INTO staff_units VALUES (current_tenant(), $1, $2)`, [s.id, U[un]]);
    }
    // CREF fictício dos instrutores (a Larissa ainda sem conferência da gerência)
    const crefs: Record<string, [string, boolean]> = {
      'rafael@demo.local': ['045821-G/SP', true], 'juliana@demo.local': ['051237-G/SP', true], 'bruno@demo.local': ['038904-G/SP', true],
      'camila@demo.local': ['060115-G/SP', true], 'diego@demo.local': ['072356-G/SP', true], 'larissa@demo.local': ['081492-G/SP', false],
    };
    for (const [email, [cref, ok]] of Object.entries(crefs)) {
      await sql.query(`UPDATE staff SET cref = $2, cref_verified_at = CASE WHEN $3 THEN now() ELSE NULL END WHERE id = $1`, [staffIds[email], cref, ok]);
    }
    const instructorsByUnit: Record<string, string[]> = {
      Cajamar: [staffIds['rafael@demo.local'], staffIds['juliana@demo.local']],
      Polvilho: [staffIds['bruno@demo.local'], staffIds['camila@demo.local'], staffIds['diego@demo.local']],
      Jordanésia: [staffIds['larissa@demo.local']],
    };

    // Escalas: o Polvilho tem pico às 18-20h com só 1 instrutor em parte da semana (o BI deve apontar)
    const shifts: (string | number | null)[][] = [];
    const addShift = (email: string, unit: string, days: number[], start: string, end: string) =>
      days.forEach((d) => shifts.push([tA, staffIds[email], U[unit], d, start, end]));
    addShift('rafael@demo.local', 'Cajamar', [1, 2, 3, 4, 5], '06:00', '14:00');
    addShift('juliana@demo.local', 'Cajamar', [1, 2, 3, 4, 5], '14:00', '22:00');
    addShift('rafael@demo.local', 'Cajamar', [6], '08:00', '13:00');
    addShift('bruno@demo.local', 'Polvilho', [1, 2, 3, 4, 5], '06:00', '14:00');
    addShift('camila@demo.local', 'Polvilho', [1, 2, 3, 4, 5], '14:00', '22:00');
    addShift('diego@demo.local', 'Polvilho', [1, 3, 5], '17:00', '22:00');
    addShift('diego@demo.local', 'Polvilho', [6], '08:00', '13:00');
    addShift('larissa@demo.local', 'Jordanésia', [1, 2, 3, 4, 5], '06:00', '12:00');
    addShift('larissa@demo.local', 'Jordanésia', [1, 2, 3, 4, 5], '17:00', '21:00');
    await bulkInsert(sql, 'staff_shifts', ['tenant_id', 'staff_id', 'unit_id', 'weekday', 'start_time', 'end_time'], shifts);
    await sql.query(`INSERT INTO staff_absences (tenant_id, staff_id, date, reason) VALUES
      (current_tenant(), $1, $3, 'Consulta médica'), (current_tenant(), $2, $4, 'Viagem')`,
      [staffIds['camila@demo.local'], staffIds['larissa@demo.local'], nextWeekday(today, 2), nextWeekday(today, 5)]);

    const plans = await sql.query<{ id: string; name: string; unit_id: string | null; price_cents: number; interval_months: number; enrollment_fee_cents: number }>(
      `INSERT INTO plans (tenant_id, unit_id, name, price_cents, interval_months, enrollment_fee_cents) VALUES
        (current_tenant(), $1, 'Mensal Cajamar', 9990, 1, 5000),
        (current_tenant(), $2, 'Mensal Polvilho', 11990, 1, 5000),
        (current_tenant(), $3, 'Mensal Jordanésia', 8990, 1, 5000),
        (current_tenant(), NULL, 'Mensal Rede', 14990, 1, 5000),
        (current_tenant(), NULL, 'Trimestral Rede', 38970, 3, 0),
        (current_tenant(), NULL, 'Anual Rede', 119880, 12, 0)
       RETURNING id, name, unit_id, price_cents, interval_months, enrollment_fee_cents`,
      [U.Cajamar, U.Polvilho, U['Jordanésia']],
    );
    const unitPlan = (unitId: string) => plans.find((p) => p.unit_id === unitId)!;
    const redePlans = plans.filter((p) => p.unit_id === null);

    // ------------------------------------------------------------------ alunos
    log('alunos e matrículas…');
    const counts: [string, number][] = [['Cajamar', 330], ['Polvilho', 480], ['Jordanésia', 230]];
    const usedCpf = new Set([DEMO_MEMBER_CPF, DEMO_DEBTOR_CPF]);
    type M = { id?: string; name: string; cpf: string; unit: string; birth: ISODate; start: ISODate; status: 'active' | 'frozen' | 'cancelled'; cancelAt?: ISODate; plan: typeof plans[number]; badPayer: boolean; freq: number; hour: number; demo?: boolean };
    const members: M[] = [];
    const ty = parts(today).y;

    const mk = (unit: string, demo?: Partial<M>): M => {
      let cpf = generateCPF(rand);
      while (usedCpf.has(cpf)) cpf = generateCPF(rand);
      usedCpf.add(cpf);
      const minor = chance(0.05);
      const by = minor ? ty - 14 - Math.floor(rand() * 4) : ty - 18 - Math.floor(rand() * 45);
      const birth = `${by}-${String(1 + Math.floor(rand() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rand() * 28)).padStart(2, '0')}`;
      const start = addDays(today, -Math.floor(rand() * 540) - 1);
      const r = rand();
      const status = r < 0.8 ? 'active' : r < 0.86 ? 'frozen' : 'cancelled';
      const plan = chance(0.7) ? unitPlan(U[unit]) : chance(0.75) ? redePlans[0] : chance(0.6) ? redePlans[1] : redePlans[2];
      const slot = rand();
      const hour = slot < 0.32 ? 6 + Math.floor(rand() * 3) : slot < 0.45 ? 11 + Math.floor(rand() * 2) : slot < 0.55 ? 14 + Math.floor(rand() * 3) : 17 + Math.floor(rand() * 4);
      const m: M = {
        name: `${pick(FIRST)} ${pick(LAST)} ${pick(LAST)}`, cpf, unit, birth, start, status, plan,
        badPayer: chance(0.09), freq: 1 + rand() * 4, hour, ...demo,
      };
      if (m.status === 'cancelled') {
        const span = Math.max(30, Math.floor((Date.parse(today) - Date.parse(m.start)) / 86_400_000));
        m.cancelAt = addDays(m.start, 30 + Math.floor(rand() * (span - 29)));
        if (m.cancelAt >= today) m.cancelAt = addDays(today, -3);
      }
      return m;
    };
    for (const [unit, n] of counts) for (let i = 0; i < n; i++) members.push(mk(unit));
    // início escolhido para a próxima mensalidade vencer em 5 dias (sempre há algo a pagar na demo)
    const demoDue = addDays(today, 5);
    const demoStart = addMonthsOnDay(demoDue, -6, parts(demoDue).d);
    members.push(mk('Polvilho', { name: 'Mariana Souza (demo)', cpf: DEMO_MEMBER_CPF, status: 'active', plan: redePlans[0], badPayer: false, start: demoStart, freq: 4, hour: 18, demo: true }));
    members.push(mk('Cajamar', { name: 'Carlos Pereira (demo inadimplente)', cpf: DEMO_DEBTOR_CPF, status: 'active', plan: unitPlan(U.Cajamar), badPayer: true, start: addDays(today, -150), freq: 3, hour: 7, demo: true }));

    for (const m of members) {
      const minor = parseInt(m.birth) > ty - 18;
      const row = await sql.one<{ id: string }>(
        `INSERT INTO members (tenant_id, home_unit_id, name, cpf, email, phone, birth_date, guardian_name, guardian_cpf, medical_cert_until, totp_secret, source, created_at)
         VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'seed', $11::date) RETURNING id`,
        [U[m.unit], m.name, m.cpf,
          `${m.name.split(' ')[0].normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()}.${m.cpf.slice(0, 4)}@exemplo.com.br`,
          `(11) 9${String(Math.floor(rand() * 1e8)).padStart(8, '0').replace(/(\d{4})(\d{4})/, '$1-$2')}`,
          m.birth, minor ? `Responsável de ${m.name.split(' ')[0]}` : null, minor ? generateCPF(rand) : null,
          chance(0.7) ? addDays(today, Math.floor(rand() * 400) - 60) : null, newSecret(), m.start],
      );
      m.id = row.id;
      const ms = await sql.one<{ id: string }>(
        `INSERT INTO memberships (tenant_id, member_id, plan_id, status, start_date, billing_day, price_cents, discount_cents, terms_version, terms_accepted_at, created_at)
         VALUES (current_tenant(), $1, $2, 'active', $3, $4, $5, $6, '2026-12-v1', ($3::date + time '10:00') AT TIME ZONE 'America/Sao_Paulo', $3::date) RETURNING id`,
        [m.id, m.plan.id, m.start, parts(m.start).d, m.plan.price_cents, chance(0.08) ? 1000 : 0],
      );
      (m as any).msId = ms.id;
      if (m.plan.enrollment_fee_cents > 0) {
        await sql.query(
          `INSERT INTO invoices (tenant_id, membership_id, member_id, kind, period_start, period_end, due_date, amount_cents)
           VALUES (current_tenant(), $1, $2, 'enrollment', $3, $3, $3, $4)`, [ms.id, m.id, m.start, m.plan.enrollment_fee_cents],
        );
      }
    }

    log('cobranças (motor de cobrança real)…');
    await generateAllInvoices(sql, today);

    // cancelamentos e trancamentos aplicados depois do histórico
    for (const m of members) {
      const msId = (m as any).msId;
      if (m.status === 'cancelled') {
        await sql.query(`UPDATE memberships SET status='cancelled', cancelled_at=$2::date + time '15:00', cancel_reason=$3 WHERE id=$1`,
          [msId, m.cancelAt, pick(['Mudou de cidade', 'Questões financeiras', 'Migrou para Wellhub', 'Falta de tempo', 'Lesão'])]);
        await sql.query(`UPDATE invoices SET status='cancelled' WHERE membership_id=$1 AND period_start > $2`, [msId, m.cancelAt]);
      } else if (m.status === 'frozen') {
        const from = addDays(today, -Math.floor(rand() * 20)), until = addDays(from, 30 + Math.floor(rand() * 60));
        await sql.query(`UPDATE memberships SET status='frozen', frozen_from=$2, frozen_until=$3 WHERE id=$1`, [msId, from, until]);
        await sql.query(`UPDATE invoices SET status='cancelled' WHERE membership_id=$1 AND period_start BETWEEN $2 AND $3`, [msId, from, until]);
      }
    }

    log('pagamentos…');
    // Bons pagadores: tudo vencido pago (alguns com atraso de poucos dias). Maus pagadores: últimas 1-3 em aberto.
    const bad = members.filter((m) => m.badPayer).map((m) => m.id!);
    await sql.query(`SELECT setseed(0.42)`);
    await sql.query(
      `WITH ranked AS (
         SELECT i.id, i.member_id, row_number() OVER (PARTITION BY i.member_id ORDER BY i.due_date DESC) AS rn
           FROM invoices i WHERE i.status = 'open' AND i.due_date <= $1::date)
       UPDATE invoices i SET status = 'paid', paid_cents = i.amount_cents,
              paid_at = (i.due_date + (floor(random() * 6) - 2)::int) + time '09:00' + (random() * interval '12 hours')
         FROM ranked r
        WHERE r.id = i.id AND NOT (r.member_id = ANY($2::uuid[]) AND r.rn <= 1 + (abs(hashtext(r.member_id::text)) % 3))`,
      [today, bad],
    );
    // parte das cobranças futuras já pagas adiantado
    await sql.query(
      `UPDATE invoices SET status='paid', paid_cents=amount_cents, paid_at = now() - interval '1 day'
        WHERE status='open' AND due_date > $1::date AND random() < 0.25 AND NOT (member_id = ANY($2::uuid[]))`,
      [today, [...bad, members.find((m) => m.cpf === DEMO_MEMBER_CPF)!.id]],
    );
    await sql.query(
      `UPDATE invoices SET paid_at = least(paid_at, now()) WHERE status='paid'`,
    );
    await sql.query(
      `INSERT INTO payments (tenant_id, invoice_id, amount_cents, method, source, idempotency_key, created_at)
       SELECT current_tenant(), id, amount_cents,
              (ARRAY['pix','pix','pix','pix','pix','card','card','card','cash','boleto'])[1 + floor(random() * 10)::int],
              'manual', 'seed:' || id, paid_at
         FROM invoices WHERE status = 'paid'`,
    );

    // ------------------------------------------------------------------ check-ins
    log('check-ins (120 dias)…');
    const checkinRows: (string | number | null)[][] = [];
    const unitIds = Object.values(U);
    for (let back = 120; back >= 0; back--) {
      const day = addDays(today, -back);
      const wd = new Date(day + 'T12:00:00Z').getUTCDay();
      if (wd === 0) continue; // domingo fechado
      for (const m of members) {
        if (day < m.start) continue;
        if (m.status === 'cancelled' && m.cancelAt && day > m.cancelAt) continue;
        if (m.status === 'frozen' && back < 15) continue;
        let p = m.freq / 6;
        if (wd === 6) p *= 0.35;
        if (wd === 5) p *= 0.8;
        if (!chance(p)) continue;
        let hour = wd === 6 ? 8 + Math.floor(rand() * 5) : m.hour + (chance(0.25) ? (chance(0.5) ? 1 : -1) : 0);
        hour = Math.min(21, Math.max(6, hour));
        const unitId = m.plan.unit_id === null && chance(0.12) ? pick(unitIds) : U[m.unit];
        const minute = Math.floor(rand() * 60);
        // nada no futuro, nem nas últimas 2 h (deixa a demo de check-in limpa)
        if (back <= 1 && Date.parse(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-03:00`) > Date.now() - 2 * 3600_000) continue;
        checkinRows.push([tA, unitId, m.id!, `${day} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-03`, chance(0.85) ? 'qr' : 'manual']);
      }
    }
    await bulkInsert(sql, 'checkins', ['tenant_id', 'unit_id', 'member_id', 'checked_in_at', 'source'], checkinRows);

    log('agregadores (Wellhub, TotalPass)…');
    const ag = await seedAggregators(sql, tA, U, today, rand);
    await bulkInsert(sql, 'aggregator_users', ['id', 'tenant_id', 'provider', 'external_user_id', 'name', 'email', 'first_seen_at'], ag.userRows);
    await bulkInsert(sql, 'aggregator_checkins', ['tenant_id', 'unit_id', 'provider', 'external_checkin_id', 'aggregator_user_id', 'status', 'received_at', 'expires_at', 'decided_at', 'reason'], ag.visitRows);
    await bulkInsert(sql, 'checkins', ['tenant_id', 'unit_id', 'aggregator_user_id', 'checked_in_at', 'source'], ag.checkinRows);

    log('equipamentos, exercícios e modelos de treino…');
    const cat = await seedCatalog(sql, U, staffIds['dona@demo.local']);

    // ------------------------------------------------------------------ treinos
    log('fichas de treino…');
    const wRows: (string | number | null)[][] = [];
    const itemRows: (string | number | null)[][] = [];
    const { randomUUID } = await import('node:crypto');
    const demoItems: string[] = [];
    for (const m of members.filter((x) => x.status !== 'cancelled')) {
      const names = Object.keys(WORKOUT_TEMPLATES).slice(0, m.demo || chance(0.5) ? 3 : 2); // aluno demo sempre com A, B e C
      const instr = pick(instructorsByUnit[m.unit]);
      names.forEach((wname, pos) => {
        const wid = randomUUID();
        // 15% das fichas já venceram (o instrutor precisa reavaliar)
        const review = addDays(today, chance(0.15) ? -Math.floor(rand() * 40) - 1 : Math.floor(rand() * 50) + 3);
        wRows.push([wid, tA, m.id!, instr, wname, pos === 0 ? 'Aquecer 10 min na esteira antes.' : null, pos, U[m.unit], 'Hipertrofia', review, instr, `${addDays(review, -56)} 10:00:00-03`]);
        WORKOUT_TEMPLATES[wname].forEach(([orig, sets, reps, load], ip) => {
          const iid = randomUUID();
          const scale = 0.6 + rand() * 0.8;
          // a ficha foi montada para a unidade do aluno: sem o equipamento lá, usa o substituto
          const ex = cat.has(m.unit, orig) ? orig : UNIT_SWAPS[orig] ?? orig;
          itemRows.push([iid, tA, wid, ex, sets, reps, load ? Math.round(load * scale) : null, 60, ip, cat.exId[ex] ?? null]);
          if (m.demo) demoItems.push(`${iid}|${load ? Math.round(load * scale) : 0}`);
        });
      });
    }
    await bulkInsert(sql, 'workouts', ['id', 'tenant_id', 'member_id', 'instructor_id', 'name', 'notes', 'position', 'unit_id', 'goal', 'review_due', 'approved_by', 'approved_at'], wRows);
    await bulkInsert(sql, 'workout_items', ['id', 'tenant_id', 'workout_id', 'exercise', 'sets', 'reps', 'load_kg', 'rest_seconds', 'position', 'exercise_id'], itemRows);
    // histórico de carga da aluna demo (evolução visível no app)
    const demo = members.find((m) => m.cpf === DEMO_MEMBER_CPF)!;
    const logs: (string | number | null)[][] = [];
    for (const it of demoItems) {
      const [iid, base] = it.split('|');
      if (+base === 0) continue;
      for (let w = 10; w >= 1; w--) logs.push([tA, demo.id!, iid, Math.round(+base * (0.8 + (10 - w) * 0.025)), 10, `${addDays(today, -w * 7)} 18:40:00-03`]);
    }
    await bulkInsert(sql, 'workout_logs', ['tenant_id', 'member_id', 'workout_item_id', 'load_kg', 'reps', 'performed_at'], logs);

    await sql.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, entity, data) VALUES
       (current_tenant(), 'system', NULL, 'sistema.dados_demo_gerados', 'tenant', '{"origem":"seed"}')`,
    );
  });

  // ------------------------------------------------------------------ academia B (isolamento)
  await db.withTenant(tB, async (sql) => {
    const u = await sql.one<{ id: string }>(`INSERT INTO units (tenant_id, name, capacity) VALUES (current_tenant(), 'Centro', 50) RETURNING id`);
    await sql.query(`INSERT INTO staff (tenant_id, name, email, password_hash, role) VALUES (current_tenant(), 'Dono Outra Academia', 'outra@demo.local', $1, 'owner')`, [pwHash]);
    const p = await sql.one<{ id: string }>(`INSERT INTO plans (tenant_id, unit_id, name, price_cents, interval_months) VALUES (current_tenant(), $1, 'Mensal', 7990, 1) RETURNING id`, [u.id]);
    for (let i = 0; i < 20; i++) {
      // o primeiro aluno tem o MESMO CPF da aluna demo da academia A: prova que CPF é único por academia, não global
      const cpf = i === 0 ? DEMO_MEMBER_CPF : generateCPF(rand);
      const m = await sql.one<{ id: string }>(
        `INSERT INTO members (tenant_id, home_unit_id, name, cpf, totp_secret, source) VALUES (current_tenant(), $1, $2, $3, $4, 'seed') RETURNING id`,
        [u.id, i === 0 ? 'Mariana Souza (outra academia)' : `${pick(FIRST)} ${pick(LAST)}`, cpf, newSecret()],
      );
      await sql.query(
        `INSERT INTO memberships (tenant_id, member_id, plan_id, start_date, billing_day, price_cents, terms_version, terms_accepted_at)
         VALUES (current_tenant(), $1, $2, $3, $4, 7990, '2026-12-v1', now())`, [m.id, p.id, addDays(today, -40), parts(addDays(today, -40)).d],
      );
    }
    await generateAllInvoices(sql, today);
  });

  // estatísticas do planejador em dia depois de carga em massa (sem isso, consultas ficam 50x mais lentas)
  await db.pg.exec('ANALYZE');
  return { tenantA: tA, tenantB: tB };
}

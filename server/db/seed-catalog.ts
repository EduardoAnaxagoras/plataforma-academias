/**
 * Dados fictícios de equipamentos, biblioteca de exercícios, modelos de treino
 * e agregadores. Marcas não são informadas, exceto a BioWalk em Jordanésia
 * (informada pelo Eduardo; confirmar com a dona o que é e o modelo).
 */
import type { Sql } from './index.ts';
import { addDays, type ISODate } from '../lib/dates.ts';

type Cat = 'cardio' | 'maquina' | 'peso_livre' | 'acessorio' | 'funcional';
const EQUIPMENT: [string, Cat][] = [
  ['Esteira', 'cardio'], ['Bicicleta ergométrica', 'cardio'], ['Elíptico', 'cardio'],
  ['Barra e anilhas', 'peso_livre'], ['Halteres', 'peso_livre'], ['Kettlebell', 'peso_livre'], ['Rack de agachamento', 'peso_livre'],
  ['Banco de supino reto', 'acessorio'], ['Banco ajustável', 'acessorio'], ['Colchonete', 'acessorio'],
  ['Smith', 'maquina'], ['Leg press 45°', 'maquina'], ['Cadeira extensora', 'maquina'], ['Mesa flexora', 'maquina'],
  ['Cadeira abdutora', 'maquina'], ['Panturrilha em pé (máquina)', 'maquina'], ['Polia / cross-over', 'maquina'],
  ['Puxador (pulley alto)', 'maquina'], ['Remada baixa (máquina)', 'maquina'], ['Peck deck (voador)', 'maquina'], ['Supino máquina', 'maquina'],
  ['Barra fixa', 'funcional'],
];

// [nome, grupo, equipamento (null = peso do corpo), nível, dica]
const EXERCISES: [string, string, string | null, string, string][] = [
  ['Supino reto com barra', 'peito', 'Banco de supino reto', 'intermediario', 'Escápulas encaixadas, desça a barra até a linha do peito.'],
  ['Supino inclinado com halteres', 'peito', 'Halteres', 'intermediario', 'Banco a 30°, cotovelos a 45° do tronco.'],
  ['Supino na máquina', 'peito', 'Supino máquina', 'iniciante', 'Ajuste o banco para a pegada ficar na altura do peito.'],
  ['Crucifixo na máquina', 'peito', 'Peck deck (voador)', 'iniciante', 'Cotovelos levemente flexionados, sem bater os braços.'],
  ['Crucifixo com halteres', 'peito', 'Halteres', 'iniciante', 'Abra até sentir alongar o peito, sem passar da linha do ombro.'],
  ['Crossover', 'peito', 'Polia / cross-over', 'intermediario', 'Leve inclinação do tronco, junte as mãos à frente do quadril.'],
  ['Flexão de braço', 'peito', null, 'iniciante', 'Corpo alinhado da cabeça ao calcanhar. Pode apoiar os joelhos.'],
  ['Puxada frontal', 'costas', 'Puxador (pulley alto)', 'iniciante', 'Puxe a barra até o queixo levando os cotovelos para baixo.'],
  ['Remada baixa', 'costas', 'Remada baixa (máquina)', 'iniciante', 'Coluna neutra, puxe com os cotovelos rentes ao corpo.'],
  ['Remada unilateral', 'costas', 'Halteres', 'iniciante', 'Apoie joelho e mão no banco, puxe o halter em direção ao quadril.'],
  ['Remada curvada com barra', 'costas', 'Barra e anilhas', 'intermediario', 'Tronco a 45°, lombar neutra o tempo todo.'],
  ['Pulldown na polia', 'costas', 'Polia / cross-over', 'iniciante', 'Braços quase estendidos, leve a barra até as coxas.'],
  ['Barra fixa', 'costas', 'Barra fixa', 'avancado', 'Pegada pronada, suba até o queixo passar a barra.'],
  ['Desenvolvimento com halteres', 'ombros', 'Halteres', 'iniciante', 'Sentado, empurre os halteres para cima sem travar os cotovelos.'],
  ['Elevação lateral', 'ombros', 'Halteres', 'iniciante', 'Suba até a altura dos ombros, sem balançar o tronco.'],
  ['Rosca direta', 'biceps', 'Barra e anilhas', 'iniciante', 'Cotovelos parados ao lado do corpo.'],
  ['Rosca martelo', 'biceps', 'Halteres', 'iniciante', 'Pegada neutra, alterne os braços.'],
  ['Rosca na polia', 'biceps', 'Polia / cross-over', 'iniciante', 'Tensão contínua, desça devagar.'],
  ['Tríceps na polia', 'triceps', 'Polia / cross-over', 'iniciante', 'Cotovelos fixos, estenda totalmente os braços.'],
  ['Tríceps francês', 'triceps', 'Halteres', 'intermediario', 'Cotovelos apontando para cima, desça o halter atrás da cabeça.'],
  ['Mergulho no banco', 'triceps', null, 'iniciante', 'Mãos no banco, desça até os cotovelos a 90°.'],
  ['Agachamento livre', 'quadriceps', 'Rack de agachamento', 'intermediario', 'Pés na largura dos ombros, joelhos na direção dos pés.'],
  ['Agachamento no Smith', 'quadriceps', 'Smith', 'iniciante', 'Pés um pouco à frente da barra, desça até 90°.'],
  ['Agachamento goblet', 'quadriceps', 'Kettlebell', 'iniciante', 'Segure o peso junto ao peito, tronco ereto.'],
  ['Leg press 45°', 'quadriceps', 'Leg press 45°', 'iniciante', 'Não tire a lombar do encosto; não trave os joelhos.'],
  ['Cadeira extensora', 'quadriceps', 'Cadeira extensora', 'iniciante', 'Estenda até em cima e segure 1 segundo.'],
  ['Afundo com halteres', 'quadriceps', 'Halteres', 'intermediario', 'Passo longo, joelho de trás quase toca o chão.'],
  ['Mesa flexora', 'posterior', 'Mesa flexora', 'iniciante', 'Quadril colado no banco durante todo o movimento.'],
  ['Stiff', 'posterior', 'Barra e anilhas', 'intermediario', 'Joelhos levemente flexionados, desça a barra rente às pernas.'],
  ['Stiff com halteres', 'posterior', 'Halteres', 'iniciante', 'Coluna neutra, sinta alongar atrás da coxa.'],
  ['Elevação pélvica', 'gluteos', 'Barra e anilhas', 'intermediario', 'Costas no banco, suba o quadril até alinhar com o tronco.'],
  ['Cadeira abdutora', 'gluteos', 'Cadeira abdutora', 'iniciante', 'Abra as pernas de forma controlada, sem impulso.'],
  ['Panturrilha em pé', 'panturrilha', 'Panturrilha em pé (máquina)', 'iniciante', 'Amplitude total, pause no alto.'],
  ['Panturrilha no Smith', 'panturrilha', 'Smith', 'iniciante', 'Ponta dos pés num step, suba e desça devagar.'],
  ['Prancha', 'core', null, 'iniciante', 'Cotovelos abaixo dos ombros, abdômen contraído.'],
  ['Abdominal infra', 'core', 'Colchonete', 'iniciante', 'Eleve o quadril do chão sem embalo.'],
  ['Kettlebell swing', 'corpo_todo', 'Kettlebell', 'intermediario', 'O movimento vem do quadril, não dos braços.'],
  ['Caminhada / corrida na esteira', 'cardio', 'Esteira', 'iniciante', 'Comece leve por 5 minutos antes de acelerar.'],
  ['Bicicleta ergométrica', 'cardio', 'Bicicleta ergométrica', 'iniciante', 'Ajuste o banco na altura do quadril.'],
  ['Elíptico', 'cardio', 'Elíptico', 'iniciante', 'Postura ereta, use os braços.'],
];

// inventário por unidade: [equipamento, quantidade, status?, marca?]
type Inv = [string, number, ('ok' | 'manutencao')?, string?][];
const ALL = EQUIPMENT.map(([n]) => n);
const INVENTORY: Record<string, Inv> = {
  Polvilho: ALL.map((n) => [n, n === 'Esteira' ? 10 : n === 'Halteres' ? 30 : n === 'Bicicleta ergométrica' ? 6 : 2] as [string, number]),
  Cajamar: ALL.filter((n) => !['Elíptico', 'Smith', 'Cadeira abdutora'].includes(n))
    .map((n) => [n, n === 'Esteira' ? 6 : n === 'Halteres' ? 20 : 1, n === 'Peck deck (voador)' ? 'manutencao' : 'ok'] as [string, number, 'ok' | 'manutencao']),
  // Jordanésia: unidade menor, sem várias máquinas. Esteiras BioWalk (informado; confirmar modelo).
  Jordanésia: [
    ['Esteira', 4, 'ok', 'BioWalk'], ['Bicicleta ergométrica', 2], ['Barra e anilhas', 4], ['Halteres', 16], ['Kettlebell', 6],
    ['Rack de agachamento', 1], ['Banco de supino reto', 1], ['Banco ajustável', 3], ['Colchonete', 10], ['Smith', 1],
    ['Cadeira extensora', 1], ['Mesa flexora', 1], ['Polia / cross-over', 1], ['Puxador (pulley alto)', 1],
  ],
};

/** Troca usada nas fichas já existentes de quem treina numa unidade sem aquele equipamento. */
export const UNIT_SWAPS: Record<string, string> = {
  'Leg press 45°': 'Agachamento no Smith', 'Crucifixo na máquina': 'Crucifixo com halteres',
  'Remada baixa': 'Remada curvada com barra', 'Panturrilha em pé': 'Panturrilha no Smith', 'Supino na máquina': 'Flexão de braço',
};

const TEMPLATES: { name: string; goal: string; level: string; items: [string, number, string][] }[] = [
  { name: 'Iniciante · corpo todo', goal: 'Adaptação', level: 'iniciante', items: [
    ['Caminhada / corrida na esteira', 1, '10 min'], ['Leg press 45°', 3, '12'], ['Supino na máquina', 3, '12'], ['Puxada frontal', 3, '12'],
    ['Desenvolvimento com halteres', 3, '12'], ['Mesa flexora', 3, '12'], ['Prancha', 3, '30s']] },
  { name: 'Hipertrofia · A peito e tríceps', goal: 'Hipertrofia', level: 'intermediario', items: [
    ['Supino reto com barra', 4, '8-10'], ['Supino inclinado com halteres', 3, '10-12'], ['Crucifixo na máquina', 3, '12'],
    ['Tríceps na polia', 3, '12-15'], ['Tríceps francês', 3, '10-12'], ['Prancha', 3, '40s']] },
  { name: 'Hipertrofia · B costas e bíceps', goal: 'Hipertrofia', level: 'intermediario', items: [
    ['Puxada frontal', 4, '10-12'], ['Remada baixa', 3, '10-12'], ['Remada unilateral', 3, '10'], ['Rosca direta', 3, '10-12'],
    ['Rosca martelo', 3, '12'], ['Abdominal infra', 3, '15']] },
  { name: 'Hipertrofia · C pernas', goal: 'Hipertrofia', level: 'intermediario', items: [
    ['Agachamento livre', 4, '8-10'], ['Leg press 45°', 4, '12'], ['Cadeira extensora', 3, '12-15'], ['Mesa flexora', 3, '12'],
    ['Stiff', 3, '10'], ['Panturrilha em pé', 4, '15-20']] },
  { name: 'Emagrecimento · circuito', goal: 'Condicionamento', level: 'iniciante', items: [
    ['Bicicleta ergométrica', 1, '8 min'], ['Agachamento goblet', 3, '15'], ['Flexão de braço', 3, '10'], ['Remada unilateral', 3, '12'],
    ['Kettlebell swing', 3, '15'], ['Elíptico', 1, '10 min'], ['Prancha', 3, '30s']] },
];

export async function seedCatalog(sql: Sql, U: Record<string, string>, ownerId: string) {
  const typeId: Record<string, string> = {};
  for (const [name, cat] of EQUIPMENT) {
    typeId[name] = (await sql.one<{ id: string }>(`INSERT INTO equipment_types (tenant_id, name, category) VALUES (current_tenant(), $1, $2) RETURNING id`, [name, cat])).id;
  }
  const exId: Record<string, string> = {};
  for (const [name, muscle, equip, level, cues] of EXERCISES) {
    exId[name] = (await sql.one<{ id: string }>(
      `INSERT INTO exercises (tenant_id, name, muscle_group, equipment_type_id, level, cues) VALUES (current_tenant(), $1, $2, $3, $4, $5) RETURNING id`,
      [name, muscle, equip ? typeId[equip] : null, level, cues])).id;
  }
  for (const [unit, inv] of Object.entries(INVENTORY)) {
    for (const [equip, qty, status, brand] of inv) {
      await sql.query(
        `INSERT INTO unit_equipment (tenant_id, unit_id, equipment_type_id, quantity, status, brand, notes) VALUES (current_tenant(), $1, $2, $3, $4, $5, $6)`,
        [U[unit], typeId[equip], qty, status ?? 'ok', brand ?? null,
          status === 'manutencao' ? 'Cabo rompido, aguardando técnico' : brand === 'BioWalk' ? 'Marca informada; confirmar modelo com a dona' : null]);
    }
  }
  for (const t of TEMPLATES) {
    await sql.query(`INSERT INTO workout_templates (tenant_id, name, goal, level, items, created_by) VALUES (current_tenant(), $1, $2, $3, $4, $5)`,
      [t.name, t.goal, t.level, JSON.stringify(t.items.map(([n, sets, reps]) => ({ exercise_id: exId[n], sets, reps, rest_seconds: 60 }))), ownerId]);
  }
  /** O exercício existe (funcionando) na unidade? */
  const has = (unit: string, exercise: string) => {
    const e = EXERCISES.find((x) => x[0] === exercise);
    if (!e || !e[2]) return true;
    return INVENTORY[unit].some(([eq, , st]) => eq === e[2] && (st ?? 'ok') === 'ok');
  };
  return { exId, has };
}

const AG_FIRST = ['Amanda', 'Bernardo', 'Cecília', 'Davi', 'Estela', 'Frederico', 'Giovana', 'Heitor', 'Isadora', 'Joaquim', 'Lívia', 'Miguel', 'Noemi', 'Otto', 'Pietra', 'Rui', 'Sabrina', 'Tomás', 'Valéria', 'Yuri'];
const AG_LAST = ['Azevedo', 'Brandão', 'Correia', 'Duarte', 'Esteves', 'Fontes', 'Guimarães', 'Lacerda', 'Magalhães', 'Neves', 'Peixoto', 'Quintana', 'Sampaio', 'Tavares'];

/**
 * Agregadores: contas por unidade (repasse por visita é ESTIMATIVA editável no painel),
 * visitantes e 60 dias de visitas validadas. Jordanésia usa TotalPass em modo manual.
 */
export async function seedAggregators(sql: Sql, tenantId: string, U: Record<string, string>, today: ISODate, rand: () => number) {
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  const codes: Record<string, string> = { Cajamar: 'CAJ', Polvilho: 'POL', 'Jordanésia': 'JOR' };
  const accounts: Record<string, Record<string, number>> = {};
  for (const [unit, uid] of Object.entries(U)) {
    accounts[unit] = {};
    for (const provider of ['wellhub', 'totalpass'] as const) {
      const payout = provider === 'wellhub' ? 1200 : 900; // placeholder: conferir no contrato de cada agregador
      accounts[unit][provider] = payout;
      await sql.query(
        `INSERT INTO aggregator_accounts (tenant_id, unit_id, provider, external_gym_id, mode, payout_cents) VALUES (current_tenant(), $1, $2, $3, $4, $5)`,
        [uid, provider, `${provider === 'wellhub' ? 'WH' : 'TP'}-${codes[unit]}-${1000 + Object.keys(U).indexOf(unit)}`,
          unit === 'Jordanésia' && provider === 'totalpass' ? 'manual' : 'auto', payout]);
    }
  }
  const userRows: (string | number | null)[][] = [];
  const visitRows: (string | number | null)[][] = [];
  const checkinRows: (string | number | null)[][] = [];
  const { randomUUID } = await import('node:crypto');
  const units = Object.keys(U);
  for (let i = 0; i < 170; i++) {
    const provider = rand() < 0.62 ? 'wellhub' : 'totalpass';
    const id = randomUUID();
    const name = `${pick(AG_FIRST)} ${pick(AG_LAST)}`;
    const unit = units[i % 3 === 0 ? 1 : i % 3 === 1 ? 0 : 2] ?? pick(units);
    // poucos muito frequentes (candidatos a plano direto), muitos ocasionais
    const perWeek = i < 14 ? 3 + rand() * 1.5 : 0.3 + rand() * 1.6;
    userRows.push([id, tenantId, provider, `${provider}-u-${String(i).padStart(4, '0')}`, name,
      `${name.split(' ')[0].normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()}.${i}@exemplo.com.br`, `${addDays(today, -70)} 08:00:00-03`]);
    for (let back = 60; back >= 1; back--) {
      const day = addDays(today, -back);
      if (new Date(day + 'T12:00:00Z').getUTCDay() === 0) continue;
      if (rand() > perWeek / 6) continue;
      const h = 6 + Math.floor(rand() * 15), mi = Math.floor(rand() * 60);
      const ts = `${day} ${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:00-03`;
      const r = rand();
      const status = r < 0.025 ? 'expired' : r < 0.035 ? 'rejected' : 'validated';
      visitRows.push([tenantId, U[unit], provider, `${provider}_seed_${i}_${back}`, id, status, ts, ts, ts,
        status === 'expired' ? 'prazo de validação esgotado' : status === 'rejected' ? 'já fez uma visita hoje' : null]);
      if (status === 'validated') checkinRows.push([tenantId, U[unit], id, ts, provider]);
    }
  }
  return { userRows, visitRows, checkinRows };
}

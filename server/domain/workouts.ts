import type { Sql } from '../db/index.ts';
import { ageOn, toISODate, type ISODate } from '../lib/dates.ts';

/**
 * Montagem de treino ciente da unidade:
 *  - cada exercício da biblioteca depende de um tipo de equipamento (ou de nenhum);
 *  - cada unidade tem o próprio inventário (com status "em manutenção");
 *  - a ficha é validada contra a unidade e contra o perfil do aluno,
 *    e só um profissional com CREF pode publicá-la.
 */

export type Availability = 'ok' | 'manutencao' | 'ausente' | 'livre';

export interface LibraryExercise {
  id: string;
  name: string;
  muscle_group: string;
  level: string;
  cues: string | null;
  equipment_type_id: string | null;
  equipment: string | null;
  category: string | null;
  availability: Availability;
}

export const MUSCLE_LABEL: Record<string, string> = {
  peito: 'Peito', costas: 'Costas', ombros: 'Ombros', biceps: 'Bíceps', triceps: 'Tríceps', quadriceps: 'Quadríceps',
  posterior: 'Posterior de coxa', gluteos: 'Glúteos', panturrilha: 'Panturrilha', core: 'Core / abdômen', cardio: 'Cardio', corpo_todo: 'Corpo todo',
};

/** Biblioteca com a disponibilidade de cada exercício na unidade. */
export async function library(sql: Sql, unitId: string): Promise<LibraryExercise[]> {
  return sql.query<LibraryExercise>(
    `SELECT e.id, e.name, e.muscle_group, e.level, e.cues, e.equipment_type_id, et.name AS equipment, et.category,
            CASE
              WHEN e.equipment_type_id IS NULL THEN 'livre'
              WHEN EXISTS (SELECT 1 FROM unit_equipment ue WHERE ue.unit_id = $1 AND ue.equipment_type_id = e.equipment_type_id AND ue.status = 'ok') THEN 'ok'
              WHEN EXISTS (SELECT 1 FROM unit_equipment ue WHERE ue.unit_id = $1 AND ue.equipment_type_id = e.equipment_type_id) THEN 'manutencao'
              ELSE 'ausente'
            END AS availability
       FROM exercises e LEFT JOIN equipment_types et ON et.id = e.equipment_type_id
      ORDER BY e.muscle_group, e.name`, [unitId]);
}

const usable = (a: Availability) => a === 'ok' || a === 'livre';
const LEVEL_ORDER = ['iniciante', 'intermediario', 'avancado'];

/** Até `n` substitutos que trabalham o mesmo grupo muscular e existem (funcionando) na unidade. */
export function substitutes(ex: Pick<LibraryExercise, 'id' | 'muscle_group' | 'category' | 'level'>, lib: LibraryExercise[], n = 2) {
  return lib
    .filter((c) => c.id !== ex.id && c.muscle_group === ex.muscle_group && usable(c.availability))
    .map((c) => ({
      c,
      score: (c.category === ex.category ? 3 : 0) + (c.level === ex.level ? 2 : 0) - Math.abs(LEVEL_ORDER.indexOf(c.level) - LEVEL_ORDER.indexOf(ex.level)),
    }))
    .sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name))
    .slice(0, n)
    .map(({ c }) => ({ id: c.id, name: c.name, equipment: c.equipment ?? 'Peso do corpo' }));
}

export interface DraftItem {
  exerciseId?: string | null;
  exercise: string;
  sets: number;
  reps: string;
}

export interface Issue {
  level: 'bloqueio' | 'atencao' | 'info';
  code: string;
  message: string;
  itemIndex?: number;
  substitutes?: { id: string; name: string; equipment: string }[];
}

// palavras que, nas observações do aluno, pedem atenção do instrutor
const RESTRICTION_WORDS = ['joelho', 'lombar', 'coluna', 'ombro', 'hérnia', 'hernia', 'gestante', 'grávida', 'gravida', 'hipertens', 'cardí', 'cardi', 'diabet', 'cirurgia', 'lesão', 'lesao', 'dor'];

export async function validateWorkout(sql: Sql, args: { memberId: string; unitId: string; staffId: string; items: DraftItem[]; today: ISODate }) {
  const issues: Issue[] = [];
  const staff = await sql.one<{ name: string; role: string; cref: string | null }>(`SELECT name, role, cref FROM staff WHERE id = $1`, [args.staffId]);
  if (!staff.cref) {
    issues.push({ level: 'bloqueio', code: 'sem_cref', message: 'Só um profissional de Educação Física com CREF cadastrado pode publicar fichas. Cadastre o CREF em Equipe.' });
  }
  if (args.items.length === 0) issues.push({ level: 'bloqueio', code: 'vazia', message: 'Adicione pelo menos um exercício.' });

  const lib = await library(sql, args.unitId);
  const byId = new Map(lib.map((e) => [e.id, e]));
  const seen = new Map<string, number>();
  const setsByGroup: Record<string, number> = {};
  let totalSets = 0;

  args.items.forEach((it, i) => {
    totalSets += it.sets;
    const key = (it.exerciseId ?? it.exercise.toLowerCase().trim());
    if (seen.has(key)) issues.push({ level: 'atencao', code: 'repetido', itemIndex: i, message: `"${it.exercise}" aparece duas vezes (itens ${seen.get(key)! + 1} e ${i + 1}).` });
    seen.set(key, i);
    if (it.sets > 6) issues.push({ level: 'atencao', code: 'series_altas', itemIndex: i, message: `${it.sets} séries em "${it.exercise}" é acima do usual.` });

    const ex = it.exerciseId ? byId.get(it.exerciseId) : undefined;
    if (!ex) {
      issues.push({ level: 'info', code: 'fora_biblioteca', itemIndex: i, message: `"${it.exercise}" não está na biblioteca: não dá para conferir o equipamento na unidade.` });
      return;
    }
    setsByGroup[ex.muscle_group] = (setsByGroup[ex.muscle_group] ?? 0) + it.sets;
    if (ex.availability === 'ausente') {
      issues.push({ level: 'bloqueio', code: 'sem_equipamento', itemIndex: i, substitutes: substitutes(ex, lib),
        message: `A unidade não tem ${ex.equipment} para "${ex.name}".` });
    } else if (ex.availability === 'manutencao') {
      issues.push({ level: 'atencao', code: 'em_manutencao', itemIndex: i, substitutes: substitutes(ex, lib),
        message: `${ex.equipment} está em manutenção nesta unidade ("${ex.name}").` });
    }
  });

  if (args.items.length > 12) issues.push({ level: 'atencao', code: 'muitos_exercicios', message: `${args.items.length} exercícios numa sessão: o treino tende a passar de 90 minutos.` });
  if (totalSets > 32) issues.push({ level: 'atencao', code: 'volume_alto', message: `${totalSets} séries no total: volume alto para uma sessão.` });
  const push = (setsByGroup.peito ?? 0) + (setsByGroup.ombros ?? 0);
  const pull = setsByGroup.costas ?? 0;
  if (push >= 8 && pull > 0 && push > pull * 2) issues.push({ level: 'info', code: 'desequilibrio', message: `Bem mais séries de empurrar (${push}) que de puxar (${pull}). Confira o equilíbrio na semana.` });

  // perfil do aluno
  const m = await sql.one<any>(
    `SELECT name, notes, to_char(birth_date,'YYYY-MM-DD') AS birth_date, to_char(medical_cert_until,'YYYY-MM-DD') AS cert FROM members WHERE id = $1`, [args.memberId]);
  if (!m.cert) issues.push({ level: 'atencao', code: 'sem_atestado', message: 'Aluno sem atestado/PAR-Q registrado.' });
  else if (m.cert < args.today) issues.push({ level: 'atencao', code: 'atestado_vencido', message: `Atestado vencido em ${m.cert.split('-').reverse().join('/')}.` });
  if (m.birth_date) {
    const age = ageOn(m.birth_date, args.today);
    if (age < 16) issues.push({ level: 'atencao', code: 'menor', message: `Aluno com ${age} anos: priorize técnica e cargas moderadas.` });
    if (age >= 60) issues.push({ level: 'info', code: 'idoso', message: `Aluno com ${age} anos: considere mobilidade, equilíbrio e progressão mais lenta.` });
  }
  const notes = (m.notes ?? '').toLowerCase();
  if (notes && RESTRICTION_WORDS.some((w) => notes.includes(w))) {
    issues.push({ level: 'atencao', code: 'restricao', message: `Observação do aluno: "${m.notes}". Confirme se a ficha está adaptada.` });
  }

  const order = { bloqueio: 0, atencao: 1, info: 2 };
  issues.sort((a, b) => order[a.level] - order[b.level]);
  return { issues, canPublish: !issues.some((i) => i.level === 'bloqueio'), professional: { name: staff.name, cref: staff.cref } };
}

/**
 * Aplica um modelo de treino a uma unidade: o que não existe ali é trocado
 * automaticamente pelo melhor substituto, e cada troca é informada.
 */
export async function adaptTemplate(sql: Sql, templateId: string, unitId: string) {
  const t = await sql.one<{ name: string; goal: string | null; items: any[] }>(`SELECT name, goal, items FROM workout_templates WHERE id = $1`, [templateId]);
  const lib = await library(sql, unitId);
  const byId = new Map(lib.map((e) => [e.id, e]));
  const changes: { from: string; to: string | null; reason: string }[] = [];
  const items: (DraftItem & { restSeconds: number | null; loadKg: null })[] = [];
  for (const it of t.items) {
    const ex = byId.get(it.exercise_id);
    if (!ex) continue;
    let chosen = ex;
    if (!usable(ex.availability)) {
      const sub = substitutes(ex, lib, 1)[0];
      changes.push({ from: ex.name, to: sub?.name ?? null, reason: ex.availability === 'manutencao' ? `${ex.equipment} em manutenção` : `sem ${ex.equipment} na unidade` });
      if (!sub) continue;
      chosen = byId.get(sub.id)!;
    }
    items.push({ exerciseId: chosen.id, exercise: chosen.name, sets: it.sets, reps: it.reps, restSeconds: it.rest_seconds ?? 60, loadKg: null });
  }
  return { name: t.name, goal: t.goal, items, changes };
}

/** Itens de uma ficha vistos de outra unidade (aluno treinando fora da unidade de casa). */
export function annotateForUnit(items: any[], lib: LibraryExercise[]) {
  const byId = new Map(lib.map((e) => [e.id, e]));
  return items.map((it) => {
    const ex = it.exercise_id ? byId.get(it.exercise_id) : undefined;
    if (!ex) return { ...it, availability: 'desconhecido' };
    return {
      ...it,
      availability: ex.availability,
      cues: ex.cues,
      substitute: usable(ex.availability) ? null : substitutes(ex, lib, 1)[0] ?? null,
    };
  });
}

export function defaultReviewDue(today: ISODate) {
  const d = new Date(today + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + 56); // 8 semanas
  return toISODate(d);
}

-- =====================================================================
-- 002: equipamentos por unidade, biblioteca de exercícios, treino validado
--      por profissional com CREF e integração com Wellhub / TotalPass.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Registro profissional: prescrição de treino é atividade do profissional
-- de Educação Física (Lei 9.696/98). Sem CREF, não publica ficha.
-- ---------------------------------------------------------------------
ALTER TABLE staff ADD COLUMN cref text;
ALTER TABLE staff ADD COLUMN cref_verified_at timestamptz;

-- ---------------------------------------------------------------------
-- Equipamentos
-- ---------------------------------------------------------------------
CREATE TABLE equipment_types (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  name       text NOT NULL,
  category   text NOT NULL CHECK (category IN ('cardio','maquina','peso_livre','acessorio','funcional')),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);

CREATE TABLE unit_equipment (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  unit_id           uuid NOT NULL,
  equipment_type_id uuid NOT NULL,
  brand             text,
  model             text,
  quantity          smallint NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 500),
  status            text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','manutencao')),
  notes             text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units(tenant_id, id),
  FOREIGN KEY (tenant_id, equipment_type_id) REFERENCES equipment_types(tenant_id, id)
);
CREATE INDEX unit_equipment_unit_idx ON unit_equipment (tenant_id, unit_id, equipment_type_id);

-- ---------------------------------------------------------------------
-- Biblioteca de exercícios (cada um exige um tipo de equipamento, ou nenhum)
-- ---------------------------------------------------------------------
CREATE TABLE exercises (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  name              text NOT NULL,
  muscle_group      text NOT NULL CHECK (muscle_group IN ('peito','costas','ombros','biceps','triceps','quadriceps','posterior','gluteos','panturrilha','core','cardio','corpo_todo')),
  equipment_type_id uuid,             -- NULL = peso do corpo
  level             text NOT NULL DEFAULT 'iniciante' CHECK (level IN ('iniciante','intermediario','avancado')),
  cues              text,             -- dicas de execução que o aluno vê no app
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, equipment_type_id) REFERENCES equipment_types(tenant_id, id)
);
CREATE INDEX exercises_muscle_idx ON exercises (tenant_id, muscle_group);

ALTER TABLE workout_items ADD COLUMN exercise_id uuid;
ALTER TABLE workout_items ADD FOREIGN KEY (tenant_id, exercise_id) REFERENCES exercises(tenant_id, id);

ALTER TABLE workouts ADD COLUMN unit_id uuid;           -- unidade para a qual a ficha foi montada
ALTER TABLE workouts ADD COLUMN goal text;
ALTER TABLE workouts ADD COLUMN review_due date;        -- ficha vence: o instrutor reavalia
ALTER TABLE workouts ADD COLUMN approved_by uuid;       -- profissional com CREF que assina a ficha
ALTER TABLE workouts ADD COLUMN approved_at timestamptz;
ALTER TABLE workouts ADD FOREIGN KEY (tenant_id, unit_id) REFERENCES units(tenant_id, id);

CREATE TABLE workout_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  name        text NOT NULL,
  goal        text,
  level       text NOT NULL DEFAULT 'iniciante',
  items       jsonb NOT NULL,      -- [{exercise_id, sets, reps, rest_seconds}]
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

-- ---------------------------------------------------------------------
-- Agregadores (Wellhub, TotalPass)
-- ---------------------------------------------------------------------
CREATE TABLE aggregator_accounts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL,
  unit_id          uuid NOT NULL,
  provider         text NOT NULL CHECK (provider IN ('wellhub','totalpass')),
  external_gym_id  text NOT NULL,                       -- id da unidade no agregador
  mode             text NOT NULL DEFAULT 'auto' CHECK (mode IN ('auto','manual')),
  payout_cents     integer NOT NULL DEFAULT 0 CHECK (payout_cents >= 0), -- repasse estimado por visita (configurável)
  enabled          boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (unit_id, provider),
  UNIQUE (provider, external_gym_id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units(tenant_id, id)
);

CREATE TABLE aggregator_users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  provider          text NOT NULL CHECK (provider IN ('wellhub','totalpass')),
  external_user_id  text NOT NULL,
  name              text,
  email             text,
  member_id         uuid,           -- quando vira (ou já é) aluno direto
  first_seen_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider, external_user_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES members(tenant_id, id)
);

CREATE TABLE aggregator_checkins (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL,
  unit_id              uuid NOT NULL,
  provider             text NOT NULL CHECK (provider IN ('wellhub','totalpass')),
  external_checkin_id  text NOT NULL,
  aggregator_user_id   uuid NOT NULL,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','validated','rejected','expired')),
  received_at          timestamptz NOT NULL DEFAULT now(),
  expires_at           timestamptz NOT NULL,              -- Wellhub: validar em até 20 min
  decided_at           timestamptz,
  decided_by           uuid,                              -- NULL = validação automática
  reason               text,
  attempts             smallint NOT NULL DEFAULT 0,
  last_error           text,
  checkin_id           bigint,
  UNIQUE (provider, external_checkin_id),                 -- webhook repetido não duplica
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units(tenant_id, id),
  FOREIGN KEY (tenant_id, aggregator_user_id) REFERENCES aggregator_users(tenant_id, id)
);
CREATE INDEX aggregator_checkins_pending_idx ON aggregator_checkins (status, expires_at);
CREATE INDEX aggregator_checkins_unit_idx ON aggregator_checkins (tenant_id, unit_id, received_at);

-- check-in de visitante de agregador não tem cadastro de aluno (sem CPF)
ALTER TABLE checkins ALTER COLUMN member_id DROP NOT NULL;
ALTER TABLE checkins ADD COLUMN aggregator_user_id uuid;
ALTER TABLE checkins ADD FOREIGN KEY (tenant_id, aggregator_user_id) REFERENCES aggregator_users(tenant_id, id);
ALTER TABLE checkins ADD CONSTRAINT checkins_who CHECK (member_id IS NOT NULL OR aggregator_user_id IS NOT NULL);

-- ---------------------------------------------------------------------
-- RLS e permissões das tabelas novas
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['equipment_types','unit_equipment','exercises','workout_templates',
                           'aggregator_accounts','aggregator_users','aggregator_checkins']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON equipment_types, unit_equipment, exercises, workout_templates TO app_user;
GRANT SELECT, INSERT, UPDATE ON aggregator_accounts, aggregator_users, aggregator_checkins TO app_user;

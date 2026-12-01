-- =====================================================================
-- Plataforma de gestão para academias de bairro — schema v1
-- Princípios:
--   * Multi-tenant desde o dia 1: toda tabela de negócio tem tenant_id e
--     é protegida por Row-Level Security. A aplicação roda as consultas
--     com o papel app_user, que NÃO ignora RLS.
--   * Dinheiro em centavos (integer). Nunca float.
--   * Datas de calendário (vencimento, competência) como DATE no fuso da
--     academia; instantes como TIMESTAMPTZ.
--   * Tabelas financeiras e auditoria são append-only para app_user.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN;
  END IF;
END $$;

-- unaccent() não é IMMUTABLE; este wrapper permite usá-lo em índice.
CREATE OR REPLACE FUNCTION f_norm(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, $1)) $$;

CREATE OR REPLACE FUNCTION current_tenant() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

-- ---------------------------------------------------------------------
-- Academias (tenants) e unidades
-- ---------------------------------------------------------------------
CREATE TABLE tenants (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  slug          text NOT NULL UNIQUE,
  timezone      text NOT NULL DEFAULT 'America/Sao_Paulo',
  grace_days    smallint NOT NULL DEFAULT 5 CHECK (grace_days BETWEEN 0 AND 60),
  terms_version text NOT NULL DEFAULT '2026-12-v1',
  plan_tier     text NOT NULL DEFAULT 'essencial' CHECK (plan_tier IN ('essencial','premium')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE units (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  name        text NOT NULL,
  address     text,
  capacity    integer CHECK (capacity > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);

-- ---------------------------------------------------------------------
-- Equipe
-- ---------------------------------------------------------------------
CREATE TABLE staff (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  name           text NOT NULL,
  email          text NOT NULL,
  password_hash  text NOT NULL,
  role           text NOT NULL CHECK (role IN ('owner','manager','reception','instructor')),
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
-- e-mail é o login: único globalmente
CREATE UNIQUE INDEX staff_email_uq ON staff (lower(email));

CREATE TABLE staff_units (
  tenant_id uuid NOT NULL,
  staff_id  uuid NOT NULL,
  unit_id   uuid NOT NULL,
  PRIMARY KEY (staff_id, unit_id),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id)  REFERENCES units(tenant_id, id)
);

CREATE TABLE staff_shifts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  staff_id   uuid NOT NULL,
  unit_id    uuid NOT NULL,
  weekday    smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- 0 = domingo
  start_time time NOT NULL,
  end_time   time NOT NULL CHECK (end_time > start_time),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id)  REFERENCES units(tenant_id, id)
);
CREATE INDEX staff_shifts_unit_idx ON staff_shifts (tenant_id, unit_id, weekday);

CREATE TABLE staff_absences (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  staff_id   uuid NOT NULL,
  date       date NOT NULL,
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (staff_id, date),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES staff(tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------
-- Alunos
-- ---------------------------------------------------------------------
CREATE TABLE members (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  home_unit_id       uuid NOT NULL,
  name               text NOT NULL CHECK (length(trim(name)) >= 3),
  cpf                char(11) NOT NULL CHECK (cpf ~ '^[0-9]{11}$'),
  email              text,
  phone              text,
  birth_date         date,
  guardian_name      text,
  guardian_cpf       char(11),
  medical_cert_until date,
  notes              text,
  totp_secret        text NOT NULL,           -- segredo do QR rotativo (base32)
  source             text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','import','seed')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, cpf),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, home_unit_id) REFERENCES units(tenant_id, id)
);
CREATE INDEX members_name_trgm ON members USING gin (f_norm(name) gin_trgm_ops);
CREATE INDEX members_unit_idx  ON members (tenant_id, home_unit_id, name);

-- ---------------------------------------------------------------------
-- Planos e matrículas
-- ---------------------------------------------------------------------
CREATE TABLE plans (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  unit_id              uuid,                   -- NULL = vale em todas as unidades
  name                 text NOT NULL,
  price_cents          integer NOT NULL CHECK (price_cents > 0),
  interval_months      smallint NOT NULL CHECK (interval_months IN (1,3,6,12)),
  enrollment_fee_cents integer NOT NULL DEFAULT 0 CHECK (enrollment_fee_cents >= 0),
  active               boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES units(tenant_id, id)
);

CREATE TABLE memberships (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  member_id         uuid NOT NULL,
  plan_id           uuid NOT NULL,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen','cancelled')),
  start_date        date NOT NULL,
  billing_day       smallint NOT NULL CHECK (billing_day BETWEEN 1 AND 31),
  price_cents       integer NOT NULL CHECK (price_cents > 0),     -- preço congelado na assinatura
  discount_cents    integer NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  terms_version     text NOT NULL,
  terms_accepted_at timestamptz NOT NULL,
  -- matrícula migrada de outro sistema: só gera cobrança a partir desta data
  billing_from      date,
  frozen_from       date,
  frozen_until      date,
  cancelled_at      timestamptz,
  cancel_reason     text,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (discount_cents < price_cents),
  CHECK (status <> 'frozen' OR (frozen_from IS NOT NULL AND frozen_until IS NOT NULL AND frozen_until >= frozen_from)),
  CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL),
  FOREIGN KEY (tenant_id, member_id) REFERENCES members(tenant_id, id),
  FOREIGN KEY (tenant_id, plan_id)   REFERENCES plans(tenant_id, id)
);
-- no máximo uma matrícula vigente por aluno
CREATE UNIQUE INDEX memberships_one_current ON memberships (member_id) WHERE status IN ('active','frozen');
CREATE INDEX memberships_status_idx ON memberships (tenant_id, status);

-- ---------------------------------------------------------------------
-- Cobranças e pagamentos
-- ---------------------------------------------------------------------
CREATE TABLE invoices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL,
  membership_id      uuid NOT NULL,
  member_id          uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('recurring','enrollment')),
  period_start       date NOT NULL,
  period_end         date NOT NULL,
  due_date           date NOT NULL,
  amount_cents       integer NOT NULL CHECK (amount_cents > 0),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','cancelled')),
  paid_at            timestamptz,
  paid_cents         integer NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  provider           text,
  provider_charge_id text,
  pix_code           text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  -- idempotência da geração: rodar a rotina 2x não duplica cobrança
  UNIQUE (membership_id, kind, period_start),
  UNIQUE (tenant_id, id),
  CHECK (status <> 'paid' OR paid_at IS NOT NULL),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES memberships(tenant_id, id),
  FOREIGN KEY (tenant_id, member_id)     REFERENCES members(tenant_id, id)
);
CREATE INDEX invoices_status_due_idx ON invoices (tenant_id, status, due_date);
CREATE INDEX invoices_member_idx     ON invoices (member_id, due_date DESC);
CREATE UNIQUE INDEX invoices_provider_charge_uq ON invoices (provider, provider_charge_id) WHERE provider_charge_id IS NOT NULL;

CREATE TABLE payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  invoice_id        uuid NOT NULL,
  amount_cents      integer NOT NULL CHECK (amount_cents > 0),
  method            text NOT NULL CHECK (method IN ('pix','card','boleto','cash','pos')),
  source            text NOT NULL CHECK (source IN ('provider','manual')),
  idempotency_key   text NOT NULL,
  received_by       uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices(tenant_id, id)
);
CREATE INDEX payments_created_idx ON payments (tenant_id, created_at);
CREATE INDEX payments_invoice_idx ON payments (invoice_id);

-- Webhooks recebidos do provedor (acesso só do sistema, sem RLS de app)
CREATE TABLE webhook_events (
  provider     text NOT NULL,
  event_id     text NOT NULL,
  tenant_id    uuid,
  payload      jsonb NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error        text,
  PRIMARY KEY (provider, event_id)
);

-- Livro-razão do provedor SIMULADO (em produção isso vive no provedor)
CREATE TABLE mock_provider_charges (
  id           text PRIMARY KEY,
  tenant_id    uuid NOT NULL,
  invoice_id   uuid NOT NULL,
  method       text NOT NULL,
  amount_cents integer NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid')),
  paid_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Acesso
-- ---------------------------------------------------------------------
CREATE TABLE checkins (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id       uuid NOT NULL,
  unit_id         uuid NOT NULL,
  member_id       uuid NOT NULL,
  checked_in_at   timestamptz NOT NULL DEFAULT now(),
  source          text NOT NULL CHECK (source IN ('qr','code','manual','wellhub','totalpass')),
  override_reason text,
  staff_id        uuid,
  FOREIGN KEY (tenant_id, unit_id)   REFERENCES units(tenant_id, id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES members(tenant_id, id)
);
CREATE INDEX checkins_unit_time_idx   ON checkins (tenant_id, unit_id, checked_in_at);
CREATE INDEX checkins_member_time_idx ON checkins (member_id, checked_in_at DESC);

-- ---------------------------------------------------------------------
-- Treinos
-- ---------------------------------------------------------------------
CREATE TABLE workouts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  member_id     uuid NOT NULL,
  instructor_id uuid,
  name          text NOT NULL,
  notes         text,
  position      smallint NOT NULL DEFAULT 0,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, member_id) REFERENCES members(tenant_id, id)
);
CREATE INDEX workouts_member_idx ON workouts (member_id, active, position);

CREATE TABLE workout_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  workout_id    uuid NOT NULL,
  exercise      text NOT NULL,
  sets          smallint NOT NULL CHECK (sets BETWEEN 1 AND 20),
  reps          text NOT NULL,                 -- "10-12", "até a falha", "30s"
  load_kg       numeric(6,2),
  rest_seconds  smallint,
  position      smallint NOT NULL DEFAULT 0,
  archived      boolean NOT NULL DEFAULT false,  -- saiu da ficha mas tem histórico de carga
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workout_id) REFERENCES workouts(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX workout_items_workout_idx ON workout_items (workout_id, position);

CREATE TABLE workout_logs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id       uuid NOT NULL,
  member_id       uuid NOT NULL,
  workout_item_id uuid NOT NULL,
  load_kg         numeric(6,2) NOT NULL CHECK (load_kg >= 0),
  reps            smallint,
  performed_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workout_item_id) REFERENCES workout_items(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, member_id) REFERENCES members(tenant_id, id)
);
CREATE INDEX workout_logs_item_idx ON workout_logs (workout_item_id, performed_at DESC);

-- ---------------------------------------------------------------------
-- Auditoria
-- ---------------------------------------------------------------------
CREATE TABLE audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  actor_type  text NOT NULL CHECK (actor_type IN ('staff','member','system')),
  actor_id    uuid,
  action      text NOT NULL,
  entity      text,
  entity_id   text,
  data        jsonb,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_tenant_time_idx ON audit_log (tenant_id, created_at DESC);

-- ---------------------------------------------------------------------
-- Autenticação (acesso só do sistema)
-- ---------------------------------------------------------------------
CREATE TABLE sessions (
  id            text PRIMARY KEY,          -- sha256 do token; o token em si nunca é gravado
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  subject_type  text NOT NULL CHECK (subject_type IN ('staff','member')),
  subject_id    uuid NOT NULL,
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  user_agent    text
);
CREATE INDEX sessions_subject_idx ON sessions (subject_type, subject_id);

CREATE TABLE login_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  member_id   uuid NOT NULL,
  code_hash   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  attempts    smallint NOT NULL DEFAULT 0,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_codes_member_idx ON login_codes (member_id, created_at DESC);

-- ---------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['units','staff','staff_units','staff_shifts','staff_absences','members','plans',
                           'memberships','invoices','payments','checkins','workouts','workout_items',
                           'workout_logs','audit_log']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP;
END $$;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants USING (id = current_tenant());

GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, UPDATE ON tenants TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON units, staff, staff_units, staff_shifts, staff_absences, members,
  plans, memberships, workouts, workout_items, workout_logs TO app_user;
-- financeiro: sem DELETE; pagamentos e auditoria são append-only
GRANT SELECT, INSERT, UPDATE ON invoices TO app_user;
GRANT SELECT, INSERT ON payments, checkins, audit_log TO app_user;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app_user;
GRANT EXECUTE ON FUNCTION f_norm(text), current_tenant() TO app_user;

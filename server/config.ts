import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));
const isProd = process.env.NODE_ENV === 'production';

if (isProd && !process.env.WEBHOOK_SECRET) {
  console.warn('[config] WEBHOOK_SECRET não definido: usando um valor aleatório (webhooks reais vão falhar).');
}

export const config = {
  root,
  isProd,
  port: Number(process.env.PORT ?? 3333),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir: process.env.DATA_DIR ?? `${root}.data/pg`,
  webhookSecret: process.env.WEBHOOK_SECRET ?? (isProd ? randomBytes(32).toString('hex') : 'dev-webhook-secret'),
  sessionDays: 30,
  /** Em dev, o código de login do aluno aparece na resposta (em produção vai por WhatsApp/SMS/e-mail). */
  exposeLoginCode: !isProd,
  billingIntervalMs: 60 * 60 * 1000,
};

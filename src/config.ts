import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');

const booleanFromEnv = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    return ['true', '1', 'yes', 'on'].includes(val.trim().toLowerCase());
  });

const optionalNumberFromEnv = z
  .union([z.number(), z.string(), z.undefined()])
  .transform((val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === 'number') return val === 0 ? undefined : val;
    const trimmed = val.trim();
    if (!trimmed || trimmed === '0') return undefined;
    const num = Number(trimmed);
    return Number.isInteger(num) ? num : NaN;
  })
  .refine((val) => val === undefined || !Number.isNaN(val), {
    message: 'Must be a valid numeric Telegram chat ID or left empty',
  });

const optionalStringFromEnv = z
  .string()
  .optional()
  .transform((val) => {
    const trimmed = val?.trim();
    return trimmed ? trimmed : undefined;
  });

const envSchema = z.object({
  MAGANGHUB_URL: z.string().url().default('https://monev.maganghub.kemnaker.go.id'),

  // Required bot credentials & AI provider (host sets these once!)
  TELEGRAM_BOT_TOKEN: z.string().min(1, 'TELEGRAM_BOT_TOKEN is required'),
  AI_PROVIDER: z.enum(['openai', 'gemini']).default('gemini'),
  OPENAI_API_KEY: optionalStringFromEnv,
  OPENAI_MODEL: z.string().min(1).default('gpt-4o-mini'),
  GEMINI_API_KEY: optionalStringFromEnv,
  GEMINI_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),

  // Multi-user access & security
  INVITE_CODE: z.string().min(4, 'INVITE_CODE must be at least 4 characters (e.g., MAGANG2026)'),
  ADMIN_CHAT_ID: optionalNumberFromEnv,
  ENCRYPTION_KEY: optionalStringFromEnv,

  // Optional host bootstrap credentials (not required if you use /setup in Telegram!)
  MAGANGHUB_EMAIL: optionalStringFromEnv,
  MAGANGHUB_PASSWORD: optionalStringFromEnv,

  // Browser & safety controls
  DRY_RUN: booleanFromEnv.default(true),
  BROWSER_CHANNEL: z.enum(['msedge', 'chrome', 'chromium']).default('msedge'),
  HEADLESS: booleanFromEnv.default(true),
  /** On Linux/cloud VPS without Windows Location Services, ask user for live Telegram GPS before auto-submit */
  REQUIRE_TELEGRAM_LOCATION: booleanFromEnv.default(false),

  // Default schedule settings (WIB / Asia/Jakarta)
  TIMEZONE: z.string().min(1).default('Asia/Jakarta'),
  REMINDER_HOUR: z.coerce.number().int().min(0).max(23).default(17),
  REMINDER_MINUTE: z.coerce.number().int().min(0).max(59).default(0),
  FRIDAY_REMINDER_HOUR: z.coerce.number().int().min(0).max(23).default(12),
  FRIDAY_REMINDER_MINUTE: z.coerce.number().int().min(0).max(59).default(0),
  NUDGE_INTERVAL_MINUTES: z.coerce.number().int().min(5).max(180).default(30),
  /** Stop hour in 24h time (24 = nudge all the way until 23:59 WIB) */
  NUDGE_STOP_HOUR: z.coerce.number().int().min(1).max(24).default(24),
  MIN_FIELD_CHARS: z.coerce.number().int().min(10).max(1000).default(200),
}).superRefine((val, ctx) => {
  if (val.AI_PROVIDER === 'openai' && !val.OPENAI_API_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['OPENAI_API_KEY'],
      message: 'OPENAI_API_KEY is required when AI_PROVIDER=openai',
    });
  }
  if (val.AI_PROVIDER === 'gemini' && !val.GEMINI_API_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['GEMINI_API_KEY'],
      message: 'GEMINI_API_KEY is required when AI_PROVIDER=gemini',
    });
  }
});

export type EnvConfig = z.infer<typeof envSchema>;

export interface AppConfig extends EnvConfig {
  dataDir: string;
  usersDir: string;
  usersFilePath: string;
}

export function loadConfig(envOverride?: NodeJS.ProcessEnv): AppConfig {
  if (!envOverride) {
    dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });
  }

  const parsed = envSchema.safeParse(envOverride ?? process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration (.env):\n${details}`);
  }

  const dataDir = path.join(PROJECT_ROOT, 'data');

  return {
    ...parsed.data,
    dataDir,
    usersDir: path.join(dataDir, 'users'),
    usersFilePath: path.join(dataDir, 'users.json'),
  };
}

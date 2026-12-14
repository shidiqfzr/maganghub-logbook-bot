import {
  GeminiStructuredGenerator,
  LogbookGenerator,
  OpenAiStructuredGenerator,
  type StructuredGenerator,
} from './ai/logbookGenerator.js';
import { MagangHubTelegramBot } from './bot/telegram.js';
import { checkLogbookStatus } from './browser/checker.js';
import { submitLogbook } from './browser/submitter.js';
import { loadConfig } from './config.js';
import { ReminderScheduler } from './scheduler/cron.js';
import { resolveEncryptionKey, SecretBox } from './security/crypto.js';
import { UserStore } from './state/userStore.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const encryptionKey = resolveEncryptionKey(config.dataDir, config.ENCRYPTION_KEY);
  const secretBox = new SecretBox(encryptionKey);

  const store = new UserStore(config.usersFilePath, config.usersDir, secretBox, {
    reminderHour: config.REMINDER_HOUR,
    reminderMinute: config.REMINDER_MINUTE,
  });

  // Optional bootstrap: if ADMIN_CHAT_ID and MAGANGHUB_EMAIL/PASSWORD are provided in .env, pre-configure admin
  if (config.ADMIN_CHAT_ID) {
    store.getOrCreateUser(config.ADMIN_CHAT_ID, { authorized: true });
    if (
      config.MAGANGHUB_EMAIL &&
      config.MAGANGHUB_PASSWORD &&
      !store.hasCredentials(config.ADMIN_CHAT_ID)
    ) {
      store.setCredentials(config.ADMIN_CHAT_ID, config.MAGANGHUB_EMAIL, config.MAGANGHUB_PASSWORD);
      store.setMode(config.ADMIN_CHAT_ID, 'auto');
      console.log(`[App] Bootstrapped admin account (${config.ADMIN_CHAT_ID}) from .env.`);
    }
  }

  let aiClient: StructuredGenerator;
  let aiLabel: string;
  if (config.AI_PROVIDER === 'openai') {
    aiClient = new OpenAiStructuredGenerator(config.OPENAI_API_KEY!, config.OPENAI_MODEL);
    aiLabel = `openai/${config.OPENAI_MODEL}`;
  } else {
    aiClient = new GeminiStructuredGenerator(config.GEMINI_API_KEY!, config.GEMINI_MODEL);
    aiLabel = `gemini/${config.GEMINI_MODEL}`;
  }

  const generator = new LogbookGenerator(aiClient);

  const telegramBot = new MagangHubTelegramBot({
    config,
    store,
    generator,
    checkPortal: (target, options) => checkLogbookStatus(config, target, options),
    submitToPortal: (target, entry) => submitLogbook(config, target, entry),
  });

  const scheduler = new ReminderScheduler({
    config,
    store,
    checkPortal: (target, now) => checkLogbookStatus(config, target, now),
    onReminderNeeded: (params) => telegramBot.sendReminder(params),
    onCheckError: (chatId, err) => telegramBot.sendErrorAlert(chatId, err),
  });

  await telegramBot.start();
  scheduler.start();

  const activeUsers = store.listActiveScheduledUsers().length;
  console.log(
    `[App] MagangHub Multi-User Bot running (AI=${aiLabel}, DRY_RUN=${config.DRY_RUN}, MinChars=${config.MIN_FIELD_CHARS}, ActiveUsers=${activeUsers}, TZ=${config.TIMEZONE}, MonThu=${String(config.REMINDER_HOUR).padStart(2, '0')}:${String(config.REMINDER_MINUTE).padStart(2, '0')}, Fri=${String(config.FRIDAY_REMINDER_HOUR).padStart(2, '0')}:${String(config.FRIDAY_REMINDER_MINUTE).padStart(2, '0')}, Nudge=${config.NUDGE_INTERVAL_MINUTES}m until ${config.NUDGE_STOP_HOUR >= 24 ? '23:59' : `${config.NUDGE_STOP_HOUR}:00`}).`,
  );

  const shutdown = async (signal: string) => {
    console.log(`[App] Received ${signal}, shutting down...`);
    scheduler.stop();
    await telegramBot.stop();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('[App] Fatal startup error:', error);
  process.exit(1);
});

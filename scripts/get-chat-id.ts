import path from 'node:path';
import dotenv from 'dotenv';
import { Bot } from 'grammy';
import { PROJECT_ROOT } from '../src/config.js';

dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

async function main(): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || token.includes('replace_with_botfather_token')) {
    console.error('Set TELEGRAM_BOT_TOKEN di file .env terlebih dahulu (dari @BotFather).');
    process.exit(1);
  }

  const bot = new Bot(token);
  const me = await bot.api.getMe();
  console.log(`\nBot @${me.username} siap!`);
  console.log(`Buka Telegram, cari @${me.username}, dan kirim pesan /start...\n`);

  bot.on('message', async (ctx) => {
    const chatId = ctx.chat.id;
    const sender = ctx.from?.username ? `@${ctx.from.username}` : ctx.from?.first_name ?? 'User';
    console.log(`✅ Pesan diterima dari ${sender}`);
    console.log(`👉 ADMIN_CHAT_ID=${chatId}\n`);
    console.log('Salin angka di atas ke file .env pada baris ADMIN_CHAT_ID=');
    await ctx.reply(
      `✅ Chat ID kamu adalah: ${chatId}\nSalin angka ini ke ADMIN_CHAT_ID di file .env (opsional untuk akses admin /users).`,
    );
    await bot.stop();
    process.exit(0);
  });

  await bot.start();
}

main().catch((err) => {
  console.error('Error:', err);
  process.exit(1);
});

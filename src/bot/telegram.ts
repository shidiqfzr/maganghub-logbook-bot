import fs from 'node:fs';
import { Bot, InlineKeyboard, InputFile, Keyboard, type Context } from 'grammy';
import {
  getFieldLengths,
  type LogbookEntry,
  type LogbookGenerator,
} from '../ai/logbookGenerator.js';
import type { CheckStatusResult } from '../browser/checker.js';
import type { GeolocationCoords, UserBrowserTarget } from '../browser/client.js';
import type { SubmitLogbookResult } from '../browser/submitter.js';
import type { AppConfig } from '../config.js';
import type { SubmissionMode, UserProfile, UserStore } from '../state/userStore.js';
import { formatIndonesianDate, formatTimeWib, getZonedParts } from '../utils/time.js';

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatModeLabel(mode: SubmissionMode): string {
  return mode === 'auto' ? 'Auto-Submit (Playwright)' : 'Reminder + AI Draft (Tap-to-Copy)';
}

export function formatStopTime(stopHour: number): string {
  return stopHour >= 24 ? '23:59' : `${String(stopHour).padStart(2, '0')}:00`;
}

export function formatTimeHHMM(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function formatDraftPreview(
  entry: LogbookEntry,
  dateLabel: string,
  mode: SubmissionMode,
  dryRun: boolean,
): string {
  const lengths = getFieldLengths(entry);
  let modeNote = '';

  if (mode === 'auto' && dryRun) {
    modeNote =
      '\n⚠️ <i>Mode DRY_RUN aktif: Approve akan mengisi form + kirim screenshot tanpa klik final Submit.</i>';
  } else if (mode === 'draft_only') {
    modeNote =
      '\n💡 <i>Mode Tap-to-Copy: klik "Format Siap Copy" untuk mendapatkan 3 blok teks siap salin ke Monev di HP kamu.</i>';
  }

  return [
    `📝 <b>Draf Logbook — ${escapeHtml(dateLabel)}</b>`,
    '',
    `<b>1. Uraian Aktivitas</b> (${lengths.uraianAktivitas} karakter)`,
    escapeHtml(entry.uraianAktivitas),
    '',
    `<b>2. Pembelajaran yang Diperoleh</b> (${lengths.pembelajaran} karakter)`,
    escapeHtml(entry.pembelajaran),
    '',
    `<b>3. Kendala yang Dialami</b> (${lengths.kendala} karakter)`,
    escapeHtml(entry.kendala),
    modeNote,
    '',
    'Periksa draf di atas, lalu pilih aksi:',
  ].join('\n');
}

export interface TelegramAppDeps {
  config: AppConfig;
  store: UserStore;
  generator: LogbookGenerator;
  checkPortal: (
    target: UserBrowserTarget,
    options?: { now?: Date; includeScreenshot?: boolean },
  ) => Promise<CheckStatusResult>;
  submitToPortal: (target: UserBrowserTarget, entry: LogbookEntry) => Promise<SubmitLogbookResult>;
}

export class MagangHubTelegramBot {
  public readonly bot: Bot;
  private readonly submittingChats = new Set<number>();

  constructor(private readonly deps: TelegramAppDeps) {
    this.bot = new Bot(deps.config.TELEGRAM_BOT_TOKEN);
    this.registerHandlers();
  }

  private getChatId(ctx: Context): number | null {
    return ctx.chat?.id ?? null;
  }

  private isAdmin(chatId: number): boolean {
    return this.deps.config.ADMIN_CHAT_ID !== undefined && chatId === this.deps.config.ADMIN_CHAT_ID;
  }

  private ensureUserRecord(ctx: Context): UserProfile | null {
    const chatId = this.getChatId(ctx);
    if (chatId === null) return null;

    return this.deps.store.getOrCreateUser(chatId, {
      username: ctx.from?.username,
      firstName: ctx.from?.first_name,
      authorized: this.isAdmin(chatId),
    });
  }

  private buildTarget(chatId: number): UserBrowserTarget | null {
    const creds = this.deps.store.getDecryptedCredentials(chatId);
    if (!creds) return null;
    const paths = this.deps.store.getUserPaths(chatId);
    return {
      chatId,
      email: creds.email,
      password: creds.password,
      storageStatePath: paths.storageStatePath,
      screenshotsDir: paths.screenshotsDir,
    };
  }

  private buildModePickerKeyboard(prefix: 'setup_mode' | 'settings_mode'): InlineKeyboard {
    return new InlineKeyboard()
      .text('🤖 Auto-Submit (1 kantor dengan host)', `cb:${prefix}:auto`)
      .row()
      .text('📋 Reminder + AI Draft (Tap-to-Copy)', `cb:${prefix}:draft_only`);
  }

  private buildDraftKeyboard(mode: SubmissionMode): InlineKeyboard {
    const kb = new InlineKeyboard();
    if (mode === 'auto') {
      kb.text(
        this.deps.config.DRY_RUN ? '✅ Approve (Dry Run)' : '✅ Approve & Submit',
        'cb:approve',
      ).row();
    } else {
      kb.text('📋 Format Siap Copy (1-Tap)', 'cb:copy_blocks').row();
    }

    return kb
      .text('🔄 Regenerate', 'cb:regenerate')
      .text('✏️ Edit', 'cb:edit')
      .row()
      .text('❌ Cancel', 'cb:cancel');
  }

  private buildReminderKeyboard(): InlineKeyboard {
    return new InlineKeyboard()
      .text('✍️ Isi Logbook Sekarang', 'cb:start_fill')
      .row()
      .text('🔍 Cek Ulang Monev', 'cb:recheck');
  }

  private buildSettingsKeyboard(user: UserProfile): InlineKeyboard {
    const toggleLabel = user.notificationsEnabled
      ? '🔕 Matikan Pengingat'
      : '🔔 Aktifkan Pengingat';

    return new InlineKeyboard()
      .text('🔄 Ganti Mode Pengisian', 'cb:open_mode_picker')
      .row()
      .text('⏰ 16:30', 'cb:set_time:16:30')
      .text('⏰ 17:00', 'cb:set_time:17:00')
      .text('⏰ 17:30', 'cb:set_time:17:30')
      .text('⏰ 18:00', 'cb:set_time:18:00')
      .row()
      .text(toggleLabel, 'cb:toggle_notif')
      .row()
      .text('🔐 Ubah Email / Password (/setup)', 'cb:start_setup');
  }

  private async requireAuthorized(ctx: Context): Promise<UserProfile | null> {
    const user = this.ensureUserRecord(ctx);
    if (!user) return null;
    if (user.authorized) return user;

    const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
    this.deps.store.setActiveSession(user.chatId, {
      dateKey: parts.dateKey,
      stage: 'AWAITING_INVITE',
      rawNotes: '',
    });

    await ctx.reply(
      [
        '🔒 <b>Bot ini khusus untuk undangan.</b>',
        '',
        'Masukkan <b>Kode Undangan</b> dari admin dengan mengetik:',
        '<code>/join KODE_UNDANGAN</code>',
        'atau langsung kirim kode undangannya sekarang.',
      ].join('\n'),
      { parse_mode: 'HTML' },
    );
    return null;
  }

  private async requireConfigured(ctx: Context): Promise<UserProfile | null> {
    const user = await this.requireAuthorized(ctx);
    if (!user) return null;

    if (!this.deps.store.hasCredentials(user.chatId)) {
      await ctx.reply(
        '⚙️ Akun Monev MagangHub kamu belum terhubung.\nKlik tombol di bawah atau ketik /setup untuk menghubungkan akunmu.',
        {
          reply_markup: new InlineKeyboard().text('⚙️ Setup Akun Monev', 'cb:start_setup'),
        },
      );
      return null;
    }

    return user;
  }

  private async startSetupFlow(ctx: Context, chatId: number): Promise<void> {
    const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
    this.deps.store.setActiveSession(chatId, {
      dateKey: parts.dateKey,
      stage: 'SETUP_EMAIL',
      rawNotes: '',
    });

    await ctx.reply(
      [
        '⚙️ <b>Setup Akun Monev MagangHub (Langkah 1/3)</b>',
        '',
        'Kirim <b>Email / Nomor HP / NIK</b> akun SIAPkerja / Monev MagangHub kamu.',
        '<i>(Data login disimpan terenkripsi AES-256-GCM dan bisa kamu hapus kapan saja dengan /deleteaccount.)</i>',
      ].join('\n'),
      {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard().text('❌ Batal Setup', 'cb:cancel_setup'),
      },
    );
  }

  private registerHandlers(): void {
    this.bot.command(['start', 'help'], async (ctx) => {
      const user = await this.requireAuthorized(ctx);
      if (!user) return;

      if (!this.deps.store.hasCredentials(user.chatId)) {
        await ctx.reply(
          [
            '👋 <b>Selamat datang di Monev MagangHub Assistant!</b>',
            '',
            'Bot ini membantu kamu:',
            '• Mengecek akun Monev otomatis (Senin–Kamis 17:00 WIB, Jumat 12:00 WIB)',
            '• Mengingatkan jika logbook belum diisi (tiap 30 menit hingga 23:59 WIB)',
            `• Mengubah poin singkat jadi 3 kolom logbook lengkap (≥ ${this.deps.config.MIN_FIELD_CHARS} karakter) dengan AI`,
            '',
            'Yuk mulai dengan menghubungkan akun Monev kamu dulu:',
          ].join('\n'),
          {
            parse_mode: 'HTML',
            reply_markup: new InlineKeyboard().text('⚙️ Setup Akun Monev', 'cb:start_setup'),
          },
        );
        return;
      }

      const reminderStr = formatTimeHHMM(user.reminderHour, user.reminderMinute);
      await ctx.reply(
        [
          '🤖 <b>Monev MagangHub Logbook Assistant</b>',
          '',
          `• Mode: <b>${escapeHtml(formatModeLabel(user.mode))}</b>`,
          `• Pengingat: <b>${user.notificationsEnabled ? `Aktif (Senin–Kamis ${reminderStr} WIB, Jumat ${formatTimeHHMM(this.deps.config.FRIDAY_REMINDER_HOUR, this.deps.config.FRIDAY_REMINDER_MINUTE)} WIB)` : 'Nonaktif'}</b>`,
          '',
          '<b>Cara pakai cepat:</b>',
          `Cukup kirim poin-poin singkat kegiatanmu hari ini, lalu AI akan menyusun 3 kolom logbook (masing-masing ≥ ${this.deps.config.MIN_FIELD_CHARS} karakter)!`,
          '',
          '<b>Perintah:</b>',
          '/status — Cek status logbook hari ini di Monev',
          '/fill — Mulai isi logbook hari ini',
          '/settings — Ubah mode, jam pengingat, atau notifikasi',
          '/setup — Ubah email/password Monev',
          '/skip — Lewati pengingat hari ini (libur/izin)',
          '/reset — Reset status pengingat hari ini',
          '/deleteaccount — Hapus semua data & kredensial kamu dari bot',
        ].join('\n'),
        { parse_mode: 'HTML' },
      );
    });

    this.bot.command('join', async (ctx) => {
      const user = this.ensureUserRecord(ctx);
      if (!user) return;

      if (user.authorized) {
        await ctx.reply('✅ Akun Telegram kamu sudah terdaftar! Gunakan /setup atau /help.');
        return;
      }

      const code = ctx.match?.trim();
      if (!code) {
        await ctx.reply('Format: <code>/join KODE_UNDANGAN</code>', { parse_mode: 'HTML' });
        return;
      }

      await this.tryInviteCode(ctx, user.chatId, code);
    });

    this.bot.command('setup', async (ctx) => {
      const user = await this.requireAuthorized(ctx);
      if (!user) return;
      await this.startSetupFlow(ctx, user.chatId);
    });

    this.bot.command('settings', async (ctx) => {
      const user = await this.requireConfigured(ctx);
      if (!user) return;
      await this.sendSettingsPanel(ctx, user);
    });

    this.bot.command('status', async (ctx) => {
      const user = await this.requireConfigured(ctx);
      if (!user) return;
      await this.handleManualStatusCheck(ctx, user.chatId);
    });

    this.bot.command('fill', async (ctx) => {
      const user = await this.requireConfigured(ctx);
      if (!user) return;

      const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
      this.deps.store.setActiveSession(user.chatId, {
        dateKey: parts.dateKey,
        stage: 'AWAITING_NOTES',
        rawNotes: '',
      });
      await ctx.reply(
        '✍️ Kirim poin-poin singkat aktivitasmu hari ini (contoh:\n<code>- bikin API login\n- fix bug tampilan dashboard\n- kendala: error CORS</code>)',
        { parse_mode: 'HTML' },
      );
    });

    this.bot.command('skip', async (ctx) => {
      const user = await this.requireAuthorized(ctx);
      if (!user) return;

      const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
      this.deps.store.markSkipped(user.chatId, parts.dateKey, 'Skipped via /skip');
      this.deps.store.clearActiveSession(user.chatId);
      await ctx.reply(
        `⏭️ Pengingat untuk hari ini (<b>${escapeHtml(parts.dateKey)}</b>) dinonaktifkan. Ketik /reset jika ingin mengaktifkannya lagi.`,
        { parse_mode: 'HTML' },
      );
    });

    this.bot.command('reset', async (ctx) => {
      const user = await this.requireAuthorized(ctx);
      if (!user) return;

      const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
      this.deps.store.resetDay(user.chatId, parts.dateKey);
      this.deps.store.clearActiveSession(user.chatId);
      await ctx.reply(
        `🔄 Status hari ini (<b>${escapeHtml(parts.dateKey)}</b>) di-reset ke PENDING.`,
        { parse_mode: 'HTML' },
      );
    });

    this.bot.command('deleteaccount', async (ctx) => {
      const user = this.ensureUserRecord(ctx);
      if (!user) return;

      await ctx.reply(
        '⚠️ Yakin ingin menghapus akun Monev, sesi browser, dan seluruh riwayat kamu dari bot ini?',
        {
          reply_markup: new InlineKeyboard()
            .text('🗑️ Ya, Hapus Semua Data Saya', 'cb:confirm_delete_account')
            .row()
            .text('Batal', 'cb:cancel_delete_account'),
        },
      );
    });

    this.bot.command('users', async (ctx) => {
      const chatId = this.getChatId(ctx);
      if (chatId === null || !this.isAdmin(chatId)) {
        await ctx.reply('⛔ Perintah ini hanya untuk admin host.');
        return;
      }

      const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
      const users = this.deps.store.listAllUsers();
      if (users.length === 0) {
        await ctx.reply('Belum ada pengguna terdaftar.');
        return;
      }

      const lines = users.map((u, idx) => {
        const display = u.username ? `@${u.username}` : u.firstName || `User ${u.chatId}`;
        const creds = u.encryptedEmail ? '✅' : '⏳ belum setup';
        const dayStatus = u.days[parts.dateKey]?.status ?? 'PENDING';
        const timeStr = formatTimeHHMM(u.reminderHour, u.reminderMinute);
        return `${idx + 1}. <b>${escapeHtml(display)}</b> — ${creds} | ${u.mode} | ${timeStr} | Hari ini: <b>${dayStatus}</b>`;
      });

      await ctx.reply(
        `👥 <b>Daftar Pengguna (${users.length})</b>\n📅 ${escapeHtml(parts.dateKey)}\n\n${lines.join('\n')}`,
        { parse_mode: 'HTML' },
      );
    });

    // --- Callback Queries ---

    this.bot.callbackQuery('cb:cancel_setup', async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Setup dibatalkan' });
      const chatId = this.getChatId(ctx);
      if (chatId === null) return;
      this.deps.store.clearActiveSession(chatId);
      await ctx.reply('❌ Setup dibatalkan. Data login sebelumnya tetap aman.');
    });

    this.bot.callbackQuery('cb:start_setup', async (ctx) => {
      await ctx.answerCallbackQuery();
      const user = await this.requireAuthorized(ctx);
      if (!user) return;
      await this.startSetupFlow(ctx, user.chatId);
    });

    this.bot.callbackQuery(/^cb:(setup_mode|settings_mode):(auto|draft_only)$/, async (ctx) => {
      await ctx.answerCallbackQuery();
      const user = await this.requireAuthorized(ctx);
      if (!user) return;

      const source = ctx.match[1];
      const selectedMode = ctx.match[2] as SubmissionMode;
      this.deps.store.setMode(user.chatId, selectedMode);

      if (source === 'setup_mode') {
        this.deps.store.clearActiveSession(user.chatId);
        await ctx.reply(
          [
            '✅ <b>Setup selesai!</b>',
            '',
            `• Mode: <b>${escapeHtml(formatModeLabel(selectedMode))}</b>`,
            `• Pengingat: <b>Senin–Kamis ${formatTimeHHMM(user.reminderHour, user.reminderMinute)} WIB, Jumat ${formatTimeHHMM(this.deps.config.FRIDAY_REMINDER_HOUR, this.deps.config.FRIDAY_REMINDER_MINUTE)} WIB</b>`,
            '',
            'Klik <b>Test Login Sekarang</b> untuk memastikan email & password Monev kamu valid, atau langsung kirim poin aktivitasmu untuk mencoba AI!',
          ].join('\n'),
          {
            parse_mode: 'HTML',
            reply_markup: new InlineKeyboard()
              .text('🔍 Test Login Sekarang', 'cb:recheck')
              .row()
              .text('⚙️ Pengaturan', 'cb:open_settings'),
          },
        );
      } else {
        const refreshed = this.deps.store.getUser(user.chatId) ?? user;
        await ctx.reply(`✅ Mode berhasil diubah ke: <b>${escapeHtml(formatModeLabel(selectedMode))}</b>`, {
          parse_mode: 'HTML',
        });
        await this.sendSettingsPanel(ctx, refreshed);
      }
    });

    this.bot.callbackQuery('cb:open_settings', async (ctx) => {
      await ctx.answerCallbackQuery();
      const user = await this.requireConfigured(ctx);
      if (!user) return;
      await this.sendSettingsPanel(ctx, user);
    });

    this.bot.callbackQuery('cb:open_mode_picker', async (ctx) => {
      await ctx.answerCallbackQuery();
      const user = await this.requireConfigured(ctx);
      if (!user) return;

      await ctx.reply(
        [
          '🔄 <b>Pilih Mode Pengisian Logbook:</b>',
          '',
          '• <b>Auto-Submit (Playwright):</b> Bot otomatis cek lokasi & submit di PC host. Cocok jika kamu 1 kantor dengan host.',
          '• <b>Reminder + AI Draft (Tap-to-Copy):</b> Bot tetap cek Monev & kirim 3 blok teks 1-tap copy agar kamu tinggal paste di HP sendiri (pakai GPS HP kamu).',
        ].join('\n'),
        { parse_mode: 'HTML', reply_markup: this.buildModePickerKeyboard('settings_mode') },
      );
    });

    this.bot.callbackQuery(/^cb:set_time:(\d{2}):(\d{2})$/, async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Jam pengingat diperbarui' });
      const user = await this.requireConfigured(ctx);
      if (!user) return;

      const hour = Number(ctx.match[1]);
      const minute = Number(ctx.match[2]);
      const updated = this.deps.store.setReminderTime(user.chatId, hour, minute);
      await ctx.reply(
        `⏰ Jam pengingat Senin–Kamis diubah menjadi <b>${formatTimeHHMM(hour, minute)} WIB</b> (Jumat tetap ${formatTimeHHMM(this.deps.config.FRIDAY_REMINDER_HOUR, this.deps.config.FRIDAY_REMINDER_MINUTE)} WIB).`,
        {
        parse_mode: 'HTML',
      });
      await this.sendSettingsPanel(ctx, updated);
    });

    this.bot.callbackQuery('cb:toggle_notif', async (ctx) => {
      await ctx.answerCallbackQuery();
      const user = await this.requireConfigured(ctx);
      if (!user) return;

      const updated = this.deps.store.setNotificationsEnabled(
        user.chatId,
        !user.notificationsEnabled,
      );
      await ctx.reply(
        updated.notificationsEnabled
          ? '🔔 Pengingat otomatis <b>diaktifkan</b>.'
          : '🔕 Pengingat otomatis <b>dimatikan</b> (kamu tetap bisa pakai bot manual kapan saja).',
        { parse_mode: 'HTML' },
      );
      await this.sendSettingsPanel(ctx, updated);
    });

    this.bot.callbackQuery('cb:confirm_delete_account', async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Data dihapus' });
      const chatId = this.getChatId(ctx);
      if (chatId === null) return;
      this.deps.store.deleteUser(chatId);
      await ctx.reply(
        '🗑️ Semua data, kredensial terenkripsi, dan sesi browser kamu sudah dihapus permanen. Kirim /start jika suatu saat ingin mendaftar lagi.',
      );
    });

    this.bot.callbackQuery('cb:cancel_delete_account', async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Dibatalkan' });
      await ctx.reply('Penghapusan akun dibatalkan.');
    });

    this.bot.callbackQuery('cb:start_fill', async (ctx) => {
      await ctx.answerCallbackQuery();
      const user = await this.requireConfigured(ctx);
      if (!user) return;

      const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
      this.deps.store.setActiveSession(user.chatId, {
        dateKey: parts.dateKey,
        stage: 'AWAITING_NOTES',
        rawNotes: '',
      });
      await ctx.reply(
        `✍️ Silakan ketik poin-poin singkat aktivitasmu hari ini. Saya akan ubah menjadi 3 kolom logbook lengkap (≥ ${this.deps.config.MIN_FIELD_CHARS} karakter).`,
      );
    });

    this.bot.callbackQuery('cb:recheck', async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Mengecek Monev MagangHub...' });
      const user = await this.requireConfigured(ctx);
      if (!user) return;
      await this.handleManualStatusCheck(ctx, user.chatId);
    });

    this.bot.callbackQuery('cb:skip_today', async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Pengingat hari ini dilewati' });
      const user = await this.requireAuthorized(ctx);
      if (!user) return;

      const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
      this.deps.store.markSkipped(user.chatId, parts.dateKey, 'Skipped via button');
      this.deps.store.clearActiveSession(user.chatId);
      await ctx.reply(
        `⏭️ Oke, pengingat untuk <b>${escapeHtml(parts.dateKey)}</b> dihentikan.`,
        { parse_mode: 'HTML' },
      );
    });

    this.bot.callbackQuery('cb:mark_manual_done', async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Ditandai selesai!' });
      const user = await this.requireAuthorized(ctx);
      if (!user) return;

      const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
      this.deps.store.markDone(user.chatId, parts.dateKey, false);
      this.deps.store.clearActiveSession(user.chatId);
      await ctx.reply(
        `🎉 Mantap! Logbook hari ini (<b>${escapeHtml(parts.dateKey)}</b>) ditandai selesai. Sampai jumpa besok!`,
        { parse_mode: 'HTML' },
      );
    });

    this.bot.callbackQuery('cb:copy_blocks', async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Menyiapkan blok siap salin...' });
      const user = await this.requireAuthorized(ctx);
      if (!user) return;

      const session = this.deps.store.getActiveSession(user.chatId);
      if (!session?.draft) {
        await ctx.reply('Tidak ada draf aktif. Kirim poin aktivitasmu terlebih dahulu.');
        return;
      }

      const { uraianAktivitas, pembelajaran, kendala } = session.draft;
      await ctx.reply(
        `📋 <b>1. Uraian Aktivitas</b> (tap kotak di bawah untuk copy):\n<code>${escapeHtml(uraianAktivitas)}</code>`,
        { parse_mode: 'HTML' },
      );
      await ctx.reply(
        `📋 <b>2. Pembelajaran yang Diperoleh</b> (tap untuk copy):\n<code>${escapeHtml(pembelajaran)}</code>`,
        { parse_mode: 'HTML' },
      );
      await ctx.reply(
        `📋 <b>3. Kendala yang Dialami</b> (tap untuk copy):\n<code>${escapeHtml(kendala)}</code>`,
        {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard()
            .url('🌐 Buka Monev MagangHub', this.deps.config.MAGANGHUB_URL)
            .row()
            .text('✅ Sudah Saya Submit (Hentikan Nudge)', 'cb:mark_manual_done'),
        },
      );
    });

    this.bot.callbackQuery('cb:regenerate', async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Membuat ulang draf...' });
      const user = await this.requireAuthorized(ctx);
      if (!user) return;

      const session = this.deps.store.getActiveSession(user.chatId);
      if (!session || !session.rawNotes) {
        await ctx.reply('Belum ada poin yang tersimpan. Kirim poin aktivitasmu terlebih dahulu.');
        return;
      }
      await this.generateAndSendPreview(ctx, user, session.rawNotes);
    });

    this.bot.callbackQuery('cb:edit', async (ctx) => {
      await ctx.answerCallbackQuery();
      const user = await this.requireAuthorized(ctx);
      if (!user) return;

      const session = this.deps.store.getActiveSession(user.chatId);
      if (!session || !session.draft) {
        await ctx.reply('Tidak ada draf aktif. Kirim poin aktivitasmu untuk membuat draf baru.');
        return;
      }
      this.deps.store.setActiveSession(user.chatId, {
        ...session,
        stage: 'AWAITING_EDIT',
      });
      await ctx.reply(
        '✏️ Tulis revisi yang kamu inginkan (contoh: <i>"tambahkan bahwa saya juga ikut meeting sprint, dan kendalanya soal internet kantor lambat"</i>):',
        { parse_mode: 'HTML' },
      );
    });

    this.bot.callbackQuery('cb:cancel', async (ctx) => {
      await ctx.answerCallbackQuery({ text: 'Dibatalkan' });
      const user = await this.requireAuthorized(ctx);
      if (!user) return;
      this.deps.store.clearActiveSession(user.chatId);
      await ctx.reply('❌ Draf dibatalkan. Kirim poin baru kapan saja atau ketik /fill.');
    });

    this.bot.callbackQuery('cb:approve', async (ctx) => {
      const user = await this.requireConfigured(ctx);
      if (!user) {
        await ctx.answerCallbackQuery();
        return;
      }

      const session = this.deps.store.getActiveSession(user.chatId);
      if (!session?.draft) {
        await ctx.answerCallbackQuery({ text: 'Tidak ada draf aktif' });
        await ctx.reply('Tidak ada draf aktif untuk disubmit. Kirim poin aktivitasmu terlebih dahulu.');
        return;
      }

      if (this.deps.config.REQUIRE_TELEGRAM_LOCATION) {
        await ctx.answerCallbackQuery({ text: 'Kirim lokasi GPS dari HP kamu' });
        this.deps.store.setActiveSession(user.chatId, {
          ...session,
          stage: 'AWAITING_LOCATION',
        });
        const locationKeyboard = new Keyboard()
          .requestLocation('📍 Kirim Lokasi Saya Saat Ini')
          .row()
          .text('❌ Batal')
          .oneTime()
          .resized();

        await ctx.reply(
          '📍 <b>Verifikasi Lokasi (Server Cloud)</b>\n\nTekan tombol <b>📍 Kirim Lokasi Saya Saat Ini</b> di bawah (dari HP Telegram kamu) agar bot memakai lokasi GPS aktual kamu saat mengisi <i>check location</i> di Monev MagangHub.',
          { parse_mode: 'HTML', reply_markup: locationKeyboard },
        );
        return;
      }

      await ctx.answerCallbackQuery({ text: 'Memproses ke Monev MagangHub...' });
      await this.handleApproveSubmit(ctx, user.chatId);
    });

    // --- Live GPS location handler (used on Linux/cloud VPS before auto-submit) ---
    this.bot.on('message:location', async (ctx) => {
      const user = await this.requireConfigured(ctx);
      if (!user) return;

      const session = this.deps.store.getActiveSession(user.chatId);
      if (session?.stage !== 'AWAITING_LOCATION' || !session.draft) {
        await ctx.reply(
          '📍 Lokasi diterima, tetapi tidak ada draf yang menunggu submit. Kirim poin aktivitasmu dulu lalu klik Approve.',
          { reply_markup: { remove_keyboard: true } },
        );
        return;
      }

      const loc = ctx.message.location;
      await ctx.reply('📍 Lokasi GPS aktual diterima! Melanjutkan proses ke Monev MagangHub...', {
        reply_markup: { remove_keyboard: true },
      });

      await this.handleApproveSubmit(ctx, user.chatId, {
        latitude: loc.latitude,
        longitude: loc.longitude,
        accuracy: loc.horizontal_accuracy ?? 25,
      });
    });

    // --- Plain text intake (invite code, setup wizard, edit instructions, or bullet points) ---
    this.bot.on('message:text', async (ctx) => {
      const text = ctx.message.text.trim();
      if (!text || text.startsWith('/')) return;

      const user = this.ensureUserRecord(ctx);
      if (!user) return;

      if (!user.authorized) {
        await this.tryInviteCode(ctx, user.chatId, text);
        return;
      }

      const session = this.deps.store.getActiveSession(user.chatId);

      if (session?.stage === 'AWAITING_LOCATION' && text === '❌ Batal') {
        this.deps.store.setActiveSession(user.chatId, {
          ...session,
          stage: 'AWAITING_APPROVAL',
        });
        await ctx.reply('❌ Pengiriman lokasi dibatalkan. Draf kamu masih tersimpan — klik tombol di atas jika ingin mencoba lagi.', {
          reply_markup: { remove_keyboard: true },
        });
        return;
      }

      // Step 1 of /setup: receiving email / phone / NIK (validate so bullet points never overwrite login!)
      if (session?.stage === 'SETUP_EMAIL') {
        const looksValidLoginId =
          /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) || /^[0-9+]{8,20}$/.test(text);
        if (!looksValidLoginId) {
          await ctx.reply(
            '⚠️ Format tidak terlihat seperti Email, Nomor HP, atau NIK yang valid.\nKirim email/nomor HP akun SIAPkerja kamu, atau klik <b>Batal Setup</b> jika tadi kamu hanya ingin mengirim poin logbook.',
            {
              parse_mode: 'HTML',
              reply_markup: new InlineKeyboard().text('❌ Batal Setup', 'cb:cancel_setup'),
            },
          );
          return;
        }

        const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
        this.deps.store.setActiveSession(user.chatId, {
          dateKey: parts.dateKey,
          stage: 'SETUP_PASSWORD',
          rawNotes: '',
          pendingEmail: text,
        });
        await ctx.reply(
          [
            `📧 Akun disimpan sementara: <code>${escapeHtml(text)}</code>`,
            '',
            '🔐 <b>Langkah 2/3:</b> Sekarang kirim <b>Password</b> akun Monev MagangHub kamu.',
            '<i>(Pesan password kamu akan langsung dihapus dari riwayat chat dan dienkripsi AES-256-GCM.)</i>',
          ].join('\n'),
          {
            parse_mode: 'HTML',
            reply_markup: new InlineKeyboard().text('❌ Batal Setup', 'cb:cancel_setup'),
          },
        );
        return;
      }

      // Step 2 of /setup: receiving password (delete immediately!)
      if (session?.stage === 'SETUP_PASSWORD' && session.pendingEmail) {
        await ctx.deleteMessage().catch(() => {});
        this.deps.store.setCredentials(user.chatId, session.pendingEmail, text);
        const parts = getZonedParts(new Date(), this.deps.config.TIMEZONE);
        this.deps.store.setActiveSession(user.chatId, {
          dateKey: parts.dateKey,
          stage: 'SETUP_MODE',
          rawNotes: '',
        });

        await ctx.reply(
          [
            '🔒 <b>Password berhasil dienkripsi & pesan password sudah dihapus dari chat.</b>',
            '',
            '📍 <b>Langkah 3/3 — Pilih Mode Pengisian:</b>',
            '• <b>Auto-Submit (Playwright):</b> Cocok jika kamu <b>1 kantor/lokasi</b> dengan host (bot auto-isi lokasi & submit).',
            '• <b>Reminder + AI Draft (Tap-to-Copy):</b> Cocok jika kamu <b>beda kantor/lokasi</b> (bot cek Monev & kirim 3 blok teks siap 1-tap copy ke HP kamu).',
          ].join('\n'),
          { parse_mode: 'HTML', reply_markup: this.buildModePickerKeyboard('setup_mode') },
        );
        return;
      }

      if (session?.stage === 'AWAITING_EDIT' && session.draft) {
        await this.refineAndSendPreview(ctx, user, session.draft, text, session.rawNotes);
        return;
      }

      // Even without credentials yet, allow drafting AI logbook or prompt setup after!
      await this.generateAndSendPreview(ctx, user, text);
    });

    this.bot.catch((err) => {
      console.error('[Telegram] Unhandled bot error:', err.error);
    });
  }

  private async tryInviteCode(ctx: Context, chatId: number, submittedCode: string): Promise<void> {
    if (submittedCode.trim() !== this.deps.config.INVITE_CODE.trim()) {
      await ctx.reply('❌ Kode undangan tidak cocok. Minta kode yang benar ke admin host lalu coba lagi.');
      return;
    }

    this.deps.store.authorizeUser(chatId);
    this.deps.store.clearActiveSession(chatId);

    await ctx.reply(
      '✅ <b>Kode undangan valid! Selamat bergabung.</b>\n\nSekarang yuk hubungkan akun Monev MagangHub kamu:',
      {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard().text('⚙️ Setup Akun Monev', 'cb:start_setup'),
      },
    );
  }

  private async sendSettingsPanel(ctx: Context, user: UserProfile): Promise<void> {
    const creds = this.deps.store.getDecryptedCredentials(user.chatId);
    const maskedEmail = creds ? maskEmail(creds.email) : 'Belum diatur';
    const timeStr = formatTimeHHMM(user.reminderHour, user.reminderMinute);

    await ctx.reply(
      [
        '⚙️ <b>Pengaturan Akun Kamu</b>',
        '',
        `• Akun Monev: <code>${escapeHtml(maskedEmail)}</code>`,
        `• Mode: <b>${escapeHtml(formatModeLabel(user.mode))}</b>`,
        `• Jam Pengingat: <b>Senin–Kamis ${timeStr} WIB, Jumat ${formatTimeHHMM(this.deps.config.FRIDAY_REMINDER_HOUR, this.deps.config.FRIDAY_REMINDER_MINUTE)} WIB</b> (nudge tiap ${this.deps.config.NUDGE_INTERVAL_MINUTES}m s/d ${formatStopTime(this.deps.config.NUDGE_STOP_HOUR)})`,
        `• Notifikasi: <b>${user.notificationsEnabled ? 'Aktif' : 'Nonaktif'}</b>`,
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: this.buildSettingsKeyboard(user) },
    );
  }

  private async sendAndCleanupScreenshot(
    chatId: number,
    filePath: string | undefined,
    caption: string,
  ): Promise<void> {
    if (!filePath || !fs.existsSync(filePath)) return;
    try {
      await this.bot.api.sendPhoto(chatId, new InputFile(filePath), { caption });
    } finally {
      fs.rmSync(filePath, { force: true });
    }
  }

  private async handleManualStatusCheck(ctx: Context, chatId: number): Promise<void> {
    const target = this.buildTarget(chatId);
    if (!target) {
      await ctx.reply('⚙️ Akun Monev belum disetup. Jalankan /setup terlebih dahulu.');
      return;
    }

    const statusMsg = await ctx.reply('🔍 Mengecek status logbook hari ini di Monev MagangHub...');
    const now = new Date();
    const parts = getZonedParts(now, this.deps.config.TIMEZONE);

    try {
      const result = await this.deps.checkPortal(target, { now, includeScreenshot: true });
      this.deps.store.recordCheck(chatId, parts.dateKey, now);

      if (result.filled) {
        this.deps.store.markDone(chatId, parts.dateKey, false, now);
        const headline = result.isHoliday
          ? '🏖️ <b>Hari ini adalah hari libur!</b>'
          : '✅ <b>Logbook hari ini sudah terisi!</b>';
        await ctx.api.editMessageText(
          chatId,
          statusMsg.message_id,
          `${headline}\n${escapeHtml(result.reason)}`,
          { parse_mode: 'HTML' },
        );
        await this.sendAndCleanupScreenshot(
          chatId,
          result.screenshotPath,
          'Screenshot halaman Monev MagangHub saat ini.',
        );
        return;
      }

      await ctx.api.editMessageText(
        chatId,
        statusMsg.message_id,
        `⏰ <b>Logbook hari ini belum terisi.</b>\n${escapeHtml(result.reason)}\n\nBalas langsung dengan poin aktivitasmu hari ini untuk membuat draf AI.`,
        { parse_mode: 'HTML', reply_markup: this.buildReminderKeyboard() },
      );

      await this.sendAndCleanupScreenshot(
        chatId,
        result.screenshotPath,
        'Screenshot kondisi halaman Monev saat dicek.',
      );
    } catch (error) {
      const err = error as Error & { screenshotPath?: string };
      await ctx.api.editMessageText(
        chatId,
        statusMsg.message_id,
        `⚠️ Gagal mengecek Monev MagangHub:\n<code>${escapeHtml(err.message)}</code>`,
        { parse_mode: 'HTML' },
      );
      await this.sendAndCleanupScreenshot(
        chatId,
        err.screenshotPath,
        'Screenshot saat terjadi error.',
      );
    }
  }

  private async generateAndSendPreview(
    ctx: Context,
    user: UserProfile,
    rawNotes: string,
  ): Promise<void> {
    const now = new Date();
    const parts = getZonedParts(now, this.deps.config.TIMEZONE);
    const dateLabel = formatIndonesianDate(now, this.deps.config.TIMEZONE);
    const loadingMsg = await ctx.reply(
      `✨ Menyusun draf logbook (minimal ${this.deps.config.MIN_FIELD_CHARS} karakter per kolom)...`,
    );

    try {
      const draft = await this.deps.generator.generate(rawNotes, {
        minChars: this.deps.config.MIN_FIELD_CHARS,
        dateLabel,
      });

      this.deps.store.setActiveSession(user.chatId, {
        dateKey: parts.dateKey,
        stage: 'AWAITING_APPROVAL',
        rawNotes,
        draft,
      });

      const effectiveMode: SubmissionMode = this.deps.store.hasCredentials(user.chatId)
        ? user.mode
        : 'draft_only';

      await ctx.api.editMessageText(
        user.chatId,
        loadingMsg.message_id,
        formatDraftPreview(draft, dateLabel, effectiveMode, this.deps.config.DRY_RUN),
        { parse_mode: 'HTML', reply_markup: this.buildDraftKeyboard(effectiveMode) },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.api.editMessageText(
        user.chatId,
        loadingMsg.message_id,
        `⚠️ Gagal membuat draf AI:\n<code>${escapeHtml(message)}</code>`,
        { parse_mode: 'HTML' },
      );
    }
  }

  private async refineAndSendPreview(
    ctx: Context,
    user: UserProfile,
    previousDraft: LogbookEntry,
    editInstructions: string,
    originalNotes: string,
  ): Promise<void> {
    const now = new Date();
    const parts = getZonedParts(now, this.deps.config.TIMEZONE);
    const dateLabel = formatIndonesianDate(now, this.deps.config.TIMEZONE);
    const loadingMsg = await ctx.reply('✨ Merevisi draf sesuai catatanmu...');

    try {
      const updated = await this.deps.generator.refine(
        previousDraft,
        editInstructions,
        originalNotes,
        {
          minChars: this.deps.config.MIN_FIELD_CHARS,
          dateLabel,
        },
      );

      this.deps.store.setActiveSession(user.chatId, {
        dateKey: parts.dateKey,
        stage: 'AWAITING_APPROVAL',
        rawNotes: `${originalNotes}\n[Revisi]: ${editInstructions}`,
        draft: updated,
      });

      const effectiveMode: SubmissionMode = this.deps.store.hasCredentials(user.chatId)
        ? user.mode
        : 'draft_only';

      await ctx.api.editMessageText(
        user.chatId,
        loadingMsg.message_id,
        formatDraftPreview(updated, dateLabel, effectiveMode, this.deps.config.DRY_RUN),
        { parse_mode: 'HTML', reply_markup: this.buildDraftKeyboard(effectiveMode) },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.api.editMessageText(
        user.chatId,
        loadingMsg.message_id,
        `⚠️ Gagal merevisi draf:\n<code>${escapeHtml(message)}</code>`,
        { parse_mode: 'HTML' },
      );
    }
  }

  private async handleApproveSubmit(
    ctx: Context,
    chatId: number,
    geolocation?: GeolocationCoords,
  ): Promise<void> {
    if (this.submittingChats.has(chatId)) {
      await ctx.reply('⏳ Proses submit sedang berjalan, mohon tunggu sebentar...');
      return;
    }

    const baseTarget = this.buildTarget(chatId);
    if (!baseTarget) {
      await ctx.reply('⚙️ Akun Monev belum disetup. Jalankan /setup terlebih dahulu.');
      return;
    }

    const target: UserBrowserTarget = geolocation
      ? { ...baseTarget, geolocation }
      : baseTarget;

    const session = this.deps.store.getActiveSession(chatId);
    if (!session?.draft) {
      await ctx.reply('Tidak ada draf aktif untuk disubmit. Kirim poin aktivitasmu terlebih dahulu.');
      return;
    }

    this.submittingChats.add(chatId);
    const progressMsg = await ctx.reply(
      this.deps.config.DRY_RUN
        ? '🧪 Membuka Monev MagangHub (DRY_RUN): cek lokasi, isi 3 kolom, centang konfirmasi...'
        : '🚀 Membuka Monev MagangHub: cek lokasi, isi 3 kolom, centang konfirmasi, dan submit...',
    );

    try {
      const result = await this.deps.submitToPortal(target, session.draft);
      const now = new Date();
      this.deps.store.markDone(chatId, session.dateKey, result.dryRun, now);

      if (!result.dryRun) {
        this.deps.store.clearActiveSession(chatId);
      }

      const icon = result.dryRun ? '🧪' : '🎉';
      await ctx.api.editMessageText(
        chatId,
        progressMsg.message_id,
        `${icon} <b>${escapeHtml(result.message)}</b>\n📍 Lokasi dicek: ${result.locationChecked ? 'Ya' : 'Tombol lokasi tidak ditemukan'}`,
        { parse_mode: 'HTML' },
      );

      await this.sendAndCleanupScreenshot(
        chatId,
        result.screenshotPath,
        result.dryRun
          ? 'Bukti DRY_RUN (belum klik Submit).'
          : `Bukti submit logbook (${formatTimeWib(now, this.deps.config.TIMEZONE)} WIB).`,
      );
    } catch (error) {
      const err = error as Error & { screenshotPath?: string };
      await ctx.api.editMessageText(
        chatId,
        progressMsg.message_id,
        `❌ Gagal mengisi/submit ke Monev MagangHub:\n<code>${escapeHtml(err.message)}</code>`,
        { parse_mode: 'HTML' },
      );
      await this.sendAndCleanupScreenshot(
        chatId,
        err.screenshotPath,
        'Screenshot error saat proses submit.',
      );
    } finally {
      this.submittingChats.delete(chatId);
    }
  }

  async sendReminder(params: {
    chatId: number;
    dateKey: string;
    isNudge: boolean;
    checkResult: CheckStatusResult;
  }): Promise<void> {
    const now = new Date();
    const dateLabel = formatIndonesianDate(now, this.deps.config.TIMEZONE);
    const timeLabel = formatTimeWib(now, this.deps.config.TIMEZONE);

    const header = params.isNudge
      ? `🔔 <b>Pengingat Ulang (${timeLabel} WIB)</b>`
      : `⏰ <b>Waktunya Isi Logbook & Presensi MagangHub! (${timeLabel} WIB)</b>`;

    await this.bot.api.sendMessage(
      params.chatId,
      [
        header,
        `📅 ${escapeHtml(dateLabel)}`,
        '',
        `Status Monev: <i>${escapeHtml(params.checkResult.reason)}</i>`,
        '',
        `Balas chat ini langsung dengan <b>poin-poin singkat aktivitasmu hari ini</b>, nanti AI akan susun 3 kolom logbook (≥ ${this.deps.config.MIN_FIELD_CHARS} karakter)!`,
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: this.buildReminderKeyboard() },
    );

    await this.sendAndCleanupScreenshot(
      params.chatId,
      params.checkResult.screenshotPath,
      'Screenshot halaman Monev saat pengecekan otomatis.',
    );
  }

  async sendErrorAlert(chatId: number, error: Error & { screenshotPath?: string }): Promise<void> {
    await this.bot.api.sendMessage(
      chatId,
      `⚠️ <b>Pengecekan otomatis Monev MagangHub gagal:</b>\n<code>${escapeHtml(error.message)}</code>\n\nKetik /status untuk mencoba lagi atau /setup jika password berubah.`,
      { parse_mode: 'HTML' },
    );

    await this.sendAndCleanupScreenshot(
      chatId,
      error.screenshotPath,
      'Screenshot error pengecekan otomatis.',
    );
  }

  async start(): Promise<void> {
    await this.bot.api.setMyCommands([
      { command: 'setup', description: 'Hubungkan / ubah akun Monev MagangHub' },
      { command: 'status', description: 'Cek status logbook hari ini di Monev' },
      { command: 'fill', description: 'Mulai isi logbook hari ini' },
      { command: 'settings', description: 'Ubah mode (Auto / Copy) & jam pengingat' },
      { command: 'skip', description: 'Lewati pengingat hari ini (libur/izin)' },
      { command: 'reset', description: 'Reset status pengingat hari ini' },
      { command: 'deleteaccount', description: 'Hapus data & kredensial kamu dari bot' },
      { command: 'help', description: 'Panduan singkat bot' },
    ]);

    void this.bot.start({
      onStart: (botInfo) => {
        console.log(`[Telegram] Multi-user bot @${botInfo.username} is online.`);
      },
    });
  }

  async stop(): Promise<void> {
    await this.bot.stop();
  }
}

function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!domain) {
    return email.length <= 3 ? '***' : `${email.slice(0, 2)}***`;
  }
  const visible = user.length <= 2 ? user.slice(0, 1) : user.slice(0, 2);
  return `${visible}***@${domain}`;
}

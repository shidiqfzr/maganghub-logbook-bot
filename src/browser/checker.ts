import type { AppConfig } from '../config.js';
import { getZonedParts } from '../utils/time.js';
import {
  captureScreenshot,
  ensureAuthenticated,
  findFirstVisible,
  navigateToLogbookSection,
  openBrowserSession,
  type UserBrowserTarget,
} from './client.js';
import { loadSelectors } from './selectors.js';

export interface CheckStatusResult {
  filled: boolean;
  reason: string;
  screenshotPath?: string;
  checkedAt: string;
  pageUrl: string;
}

const INDONESIAN_MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

const INDONESIAN_MONTHS_LONG = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

export function buildTodayDatePatterns(now: Date, timeZone: string): string[] {
  const p = getZonedParts(now, timeZone);
  const dd = String(p.day).padStart(2, '0');
  const mm = String(p.month).padStart(2, '0');
  const shortMonth = INDONESIAN_MONTHS_SHORT[p.month - 1] ?? '';
  const longMonth = INDONESIAN_MONTHS_LONG[p.month - 1] ?? '';

  return [
    `${p.year}-${mm}-${dd}`,
    `${dd}/${mm}/${p.year}`,
    `${dd}-${mm}-${p.year}`,
    `${p.day} ${longMonth} ${p.year}`,
    `${dd} ${longMonth} ${p.year}`,
    `${p.day} ${shortMonth} ${p.year}`,
    `${dd} ${shortMonth} ${p.year}`,
  ];
}

export async function checkLogbookStatus(
  config: AppConfig,
  target: UserBrowserTarget,
  now = new Date(),
): Promise<CheckStatusResult> {
  const selectors = loadSelectors(config.dataDir);
  const { browser, context, page } = await openBrowserSession(config, target);

  try {
    await ensureAuthenticated(page, context, config, target, selectors);
    await navigateToLogbookSection(page, selectors);

    const alreadyIndicator = await findFirstVisible(
      page,
      selectors.status.alreadySubmittedIndicators,
      2000,
    );
    if (alreadyIndicator) {
      const matchedText = (await alreadyIndicator.innerText().catch(() => '')).trim();
      const isHoliday = /hari libur|tidak perlu diisi/i.test(matchedText);
      return {
        filled: true,
        reason: isHoliday
          ? 'Portal menampilkan hari ini adalah hari libur — laporan harian dan kehadiran tidak perlu diisi.'
          : 'Portal menampilkan status logbook hari ini sudah diisi.',
        checkedAt: now.toISOString(),
        pageUrl: page.url(),
      };
    }

    const datePatterns = buildTodayDatePatterns(now, config.TIMEZONE);
    const bodyText = (await page.locator('body').innerText()).replace(/\s+/g, ' ');

    const matchedDate = datePatterns.find((pattern) =>
      bodyText.toLowerCase().includes(pattern.toLowerCase()),
    );

    if (matchedDate) {
      const rows = page.locator('tr, [role="row"], .card, .logbook-item');
      const count = await rows.count();
      for (let i = 0; i < Math.min(count, 40); i++) {
        const rowText = (await rows.nth(i).innerText().catch(() => '')).toLowerCase();
        if (
          rowText.includes(matchedDate.toLowerCase()) &&
          /(hadir|terkirim|disetujui|menunggu verifikasi|sudah diisi|selesai|submitted|approved)/i.test(
            rowText,
          )
        ) {
          return {
            filled: true,
            reason: `Ditemukan entri logbook tanggal ${matchedDate} pada riwayat Monev.`,
            checkedAt: now.toISOString(),
            pageUrl: page.url(),
          };
        }
      }
    }

    const openFormButton = await findFirstVisible(page, selectors.navigation.openFormButton, 1500);
    const activityField = await findFirstVisible(page, selectors.form.uraianAktivitas, 1500);

    if (openFormButton || activityField) {
      return {
        filled: false,
        reason: 'Form pengisian logbook hari ini masih terbuka dan belum ditemukan entri terkirim.',
        checkedAt: now.toISOString(),
        pageUrl: page.url(),
      };
    }

    const screenshotPath = await captureScreenshot(page, target.screenshotsDir, 'status-check');
    return {
      filled: false,
      reason:
        'Belum ditemukan entri logbook hari ini (periksa screenshot jika struktur halaman Monev berbeda).',
      screenshotPath,
      checkedAt: now.toISOString(),
      pageUrl: page.url(),
    };
  } catch (error) {
    const screenshotPath = await captureScreenshot(
      page,
      target.screenshotsDir,
      'check-error',
    ).catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    const err = new Error(message) as Error & { screenshotPath?: string };
    err.screenshotPath = screenshotPath;
    throw err;
  } finally {
    await browser.close();
  }
}

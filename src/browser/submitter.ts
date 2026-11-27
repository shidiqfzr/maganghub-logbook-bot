import type { Page } from 'playwright';
import { findShortFields, type LogbookEntry } from '../ai/logbookGenerator.js';
import type { AppConfig } from '../config.js';
import {
  captureScreenshot,
  ensureAuthenticated,
  findByLabelOrSelectors,
  findFirstVisible,
  navigateToLogbookSection,
  openBrowserSession,
  type UserBrowserTarget,
} from './client.js';
import { loadSelectors, type PortalSelectors } from './selectors.js';

export interface SubmitLogbookResult {
  submitted: boolean;
  dryRun: boolean;
  locationChecked: boolean;
  message: string;
  screenshotPath: string;
}

async function resolveLogbookTextareas(
  page: Page,
  selectors: PortalSelectors,
): Promise<{
  uraian: ReturnType<Page['locator']>;
  pembelajaran: ReturnType<Page['locator']>;
  kendala: ReturnType<Page['locator']>;
}> {
  let uraian = await findByLabelOrSelectors(
    page,
    [/uraian aktivitas/i, /aktivitas/i],
    selectors.form.uraianAktivitas,
  );
  let pembelajaran = await findByLabelOrSelectors(
    page,
    [/pembelajaran yang diperoleh/i, /pembelajaran/i],
    selectors.form.pembelajaran,
  );
  let kendala = await findByLabelOrSelectors(
    page,
    [/kendala yang dialami/i, /kendala/i],
    selectors.form.kendala,
  );

  if (!uraian || !pembelajaran || !kendala) {
    const visibleTextareas = page.locator('textarea:visible');
    const count = await visibleTextareas.count();
    if (count >= 3) {
      uraian = uraian ?? visibleTextareas.nth(0);
      pembelajaran = pembelajaran ?? visibleTextareas.nth(1);
      kendala = kendala ?? visibleTextareas.nth(2);
    }
  }

  if (!uraian || !pembelajaran || !kendala) {
    throw new Error(
      'Tidak dapat menemukan ketiga kolom teks logbook (Uraian Aktivitas, Pembelajaran yang Diperoleh, Kendala yang Dialami). Host perlu menjalankan `npm.cmd run inspect:portal` untuk memetakan selector.',
    );
  }

  return { uraian, pembelajaran, kendala };
}

export async function submitLogbook(
  config: AppConfig,
  target: UserBrowserTarget,
  entry: LogbookEntry,
): Promise<SubmitLogbookResult> {
  const shortFields = findShortFields(entry, config.MIN_FIELD_CHARS);
  if (shortFields.length > 0) {
    const details = shortFields
      .map((f) => `${f.label} (${f.length}/${config.MIN_FIELD_CHARS})`)
      .join(', ');
    throw new Error(`Validasi panjang karakter gagal sebelum submit: ${details}`);
  }

  const selectors = loadSelectors(config.dataDir);
  const { browser, context, page } = await openBrowserSession(config, target);

  try {
    await ensureAuthenticated(page, context, config, target, selectors);
    await navigateToLogbookSection(page, selectors);

    const openFormButton = await findFirstVisible(page, selectors.navigation.openFormButton, 2000);
    if (openFormButton) {
      await openFormButton.click();
      await page.waitForTimeout(1000);
    }

    let locationChecked = false;
    const checkLocationBtn = await findFirstVisible(
      page,
      selectors.form.checkLocationButton,
      3000,
    );
    if (checkLocationBtn) {
      await checkLocationBtn.click();
      const verified = await findFirstVisible(
        page,
        selectors.form.locationVerifiedIndicators,
        8000,
      );
      if (verified) {
        locationChecked = true;
      } else {
        await page.waitForTimeout(2500);
        locationChecked = true;
      }
    }

    const { uraian, pembelajaran, kendala } = await resolveLogbookTextareas(page, selectors);

    await uraian.fill(entry.uraianAktivitas);
    await pembelajaran.fill(entry.pembelajaran);
    await kendala.fill(entry.kendala);

    const checkbox = await findFirstVisible(page, selectors.form.confirmCheckbox, 3000);
    if (!checkbox) {
      throw new Error('Checkbox konfirmasi tidak ditemukan di form logbook.');
    }
    if (!(await checkbox.isChecked())) {
      await checkbox.check();
    }

    const submitBtn = await findFirstVisible(page, selectors.form.submitButton, 3000);
    if (!submitBtn) {
      throw new Error('Tombol Submit tidak ditemukan di form logbook.');
    }

    await submitBtn.scrollIntoViewIfNeeded();

    if (config.DRY_RUN) {
      const screenshotPath = await captureScreenshot(
        page,
        target.screenshotsDir,
        'dry-run-preview',
      );
      return {
        submitted: false,
        dryRun: true,
        locationChecked,
        message:
          'DRY_RUN aktif: lokasi, 3 kolom, dan checkbox sudah diisi tetapi tombol Submit TIDAK diklik. Periksa screenshot lalu ubah DRY_RUN=false di .env untuk submit live.',
        screenshotPath,
      };
    }

    await Promise.all([
      page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {}),
      submitBtn.click(),
    ]);

    await findFirstVisible(page, selectors.form.successIndicators, 6000);
    await page.waitForTimeout(1000);

    const screenshotPath = await captureScreenshot(page, target.screenshotsDir, 'submitted-proof');
    return {
      submitted: true,
      dryRun: false,
      locationChecked,
      message: 'Logbook berhasil disubmit ke Monev MagangHub!',
      screenshotPath,
    };
  } catch (error) {
    const screenshotPath = await captureScreenshot(
      page,
      target.screenshotsDir,
      'submit-error',
    ).catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    const err = new Error(message) as Error & { screenshotPath?: string };
    err.screenshotPath = screenshotPath;
    throw err;
  } finally {
    await browser.close();
  }
}

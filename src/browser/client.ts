import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { PortalSelectors } from './selectors.js';

export interface UserBrowserTarget {
  chatId: number;
  email: string;
  password: string;
  storageStatePath: string;
  screenshotsDir: string;
}

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
}

export async function openBrowserSession(
  config: AppConfig,
  target: UserBrowserTarget,
): Promise<BrowserSession> {
  fs.mkdirSync(path.dirname(target.storageStatePath), { recursive: true });
  fs.mkdirSync(target.screenshotsDir, { recursive: true });

  const launchOptions: Parameters<typeof chromium.launch>[0] = {
    headless: config.HEADLESS,
  };

  if (config.BROWSER_CHANNEL !== 'chromium') {
    launchOptions.channel = config.BROWSER_CHANNEL;
  }

  const browser = await chromium.launch(launchOptions);

  const contextOptions: Parameters<Browser['newContext']>[0] = {
    locale: 'id-ID',
    timezoneId: config.TIMEZONE,
    viewport: { width: 1280, height: 900 },
  };

  if (fs.existsSync(target.storageStatePath)) {
    contextOptions.storageState = target.storageStatePath;
  }

  const context = await browser.newContext(contextOptions);

  // Grant browser geolocation permission for the Monev portal so Windows Location Services can be used
  const portalOrigin = new URL(config.MAGANGHUB_URL).origin;
  await context.grantPermissions(['geolocation'], { origin: portalOrigin });

  const page = await context.newPage();
  page.setDefaultTimeout(20_000);

  return { browser, context, page };
}

export async function findFirstVisible(
  page: Page,
  selectors: string[],
  timeoutMs = 2500,
): Promise<Locator | null> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    try {
      await locator.waitFor({ state: 'visible', timeout: timeoutMs });
      return locator;
    } catch {
      // Try next selector
    }
  }
  return null;
}

export async function findByLabelOrSelectors(
  page: Page,
  labelPatterns: RegExp[],
  selectors: string[],
): Promise<Locator | null> {
  for (const pattern of labelPatterns) {
    const byLabel = page.getByLabel(pattern).first();
    try {
      if (await byLabel.isVisible({ timeout: 1200 })) {
        return byLabel;
      }
    } catch {
      // Try next label pattern
    }
  }

  return findFirstVisible(page, selectors, 1500);
}

export async function captureScreenshot(
  page: Page,
  screenshotsDir: string,
  prefix: string,
): Promise<string> {
  fs.mkdirSync(screenshotsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(screenshotsDir, `${prefix}-${stamp}.jpg`);
  await page.screenshot({ path: filePath, fullPage: true, type: 'jpeg', quality: 85 });
  return filePath;
}

export async function ensureAuthenticated(
  page: Page,
  context: BrowserContext,
  config: AppConfig,
  target: UserBrowserTarget,
  selectors: PortalSelectors,
): Promise<void> {
  await page.goto(config.MAGANGHUB_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});

  const passwordInput = await findFirstVisible(page, selectors.login.passwordInput, 2500);
  if (!passwordInput) {
    return;
  }

  const emailInput = await findFirstVisible(page, selectors.login.emailInput, 4000);
  if (!emailInput) {
    throw new Error(
      'Halaman login terdeteksi tetapi kolom email/username tidak ditemukan. Host perlu menjalankan `npm.cmd run inspect:portal` untuk memverifikasi selector.',
    );
  }

  await emailInput.fill(target.email);
  await passwordInput.fill(target.password);

  const loginButton = await findFirstVisible(page, selectors.login.submitButton, 4000);
  if (!loginButton) {
    throw new Error('Tombol Login tidak ditemukan di halaman login Monev MagangHub.');
  }

  await Promise.all([
    page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {}),
    loginButton.click(),
  ]);

  await page.waitForTimeout(1500);

  const stillOnLogin = await findFirstVisible(page, selectors.login.passwordInput, 2000);
  if (stillOnLogin) {
    throw new Error(
      'Login ke Monev MagangHub gagal (masih di halaman login). Periksa ulang email & password kamu dengan /setup.',
    );
  }

  await context.storageState({ path: target.storageStatePath });
}

export async function navigateToLogbookSection(
  page: Page,
  selectors: PortalSelectors,
): Promise<void> {
  const alreadyHasForm = await findFirstVisible(page, selectors.form.uraianAktivitas, 1200);
  if (alreadyHasForm) return;

  const openBtn = await findFirstVisible(page, selectors.navigation.openFormButton, 1200);
  if (openBtn) return;

  const menuLink = await findFirstVisible(page, selectors.navigation.logbookMenuLink, 3000);
  if (menuLink) {
    await Promise.all([
      page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {}),
      menuLink.click(),
    ]);
    await page.waitForTimeout(1000);
  }
}

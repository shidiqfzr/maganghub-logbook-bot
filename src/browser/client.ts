import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { PortalSelectors } from './selectors.js';

export interface GeolocationCoords {
  latitude: number;
  longitude: number;
  accuracy?: number;
}

export interface UserBrowserTarget {
  chatId: number;
  email: string;
  password: string;
  storageStatePath: string;
  screenshotsDir: string;
  /** Optional live GPS coordinates provided by the user via Telegram on cloud/Linux hosts */
  geolocation?: GeolocationCoords;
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
    args: ['--disable-dev-shm-usage'],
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

  if (target.geolocation) {
    contextOptions.geolocation = {
      latitude: target.geolocation.latitude,
      longitude: target.geolocation.longitude,
      accuracy: target.geolocation.accuracy ?? 25,
    };
  }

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
  timeoutMs = 1500,
): Promise<Locator | null> {
  if (selectors.length === 0) return null;

  // Combine all selectors into a single Playwright .or() locator so they evaluate in parallel
  let combined = page.locator(selectors[0]).first();
  for (let i = 1; i < selectors.length; i++) {
    combined = combined.or(page.locator(selectors[i]).first());
  }

  try {
    await combined.first().waitFor({ state: 'visible', timeout: timeoutMs });
    return combined.first();
  } catch {
    return null;
  }
}

export async function findByLabelOrSelectors(
  page: Page,
  labelPatterns: RegExp[],
  selectors: string[],
): Promise<Locator | null> {
  const candidates: Locator[] = [
    ...labelPatterns.map((p) => page.getByLabel(p).first()),
    ...selectors.map((s) => page.locator(s).first()),
  ];
  if (candidates.length === 0) return null;

  let combined = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    combined = combined.or(candidates[i]);
  }

  try {
    await combined.first().waitFor({ state: 'visible', timeout: 2000 });
    return combined.first();
  } catch {
    return null;
  }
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
  await page.goto(config.MAGANGHUB_URL, { waitUntil: 'domcontentloaded', timeout: 25_000 });
  // Wait briefly for SPA hydration (either dashboard content or login form) without blocking 10s on live clocks
  await findFirstVisible(
    page,
    ['input[type="password"]', 'text=/Hari Ini/i', 'text=/Halo,/i', 'text=/Logbook/i'],
    6000,
  );

  const passwordInput = await findFirstVisible(page, selectors.login.passwordInput, 1000);
  if (!passwordInput) {
    return;
  }

  const emailInput = await findFirstVisible(page, selectors.login.emailInput, 3000);
  if (!emailInput) {
    throw new Error(
      'Halaman login terdeteksi tetapi kolom email/username tidak ditemukan. Host perlu menjalankan `npm.cmd run inspect:portal` untuk memverifikasi selector.',
    );
  }

  await emailInput.fill(target.email);
  await passwordInput.fill(target.password);

  const loginButton = await findFirstVisible(page, selectors.login.submitButton, 3000);
  if (!loginButton) {
    throw new Error('Tombol Login tidak ditemukan di halaman login Monev MagangHub.');
  }

  await loginButton.click();

  // Wait for redirect away from login page (or error alert)
  await findFirstVisible(
    page,
    ['text=/Hari Ini/i', 'text=/Halo,/i', 'text=/tidak benar/i', 'text=/salah/i'],
    10_000,
  );

  const stillOnLogin = await findFirstVisible(page, selectors.login.passwordInput, 800);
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
  // Fast check: if already on Beranda/dashboard with status or form visible, don't navigate away
  const alreadyReady = await findFirstVisible(
    page,
    [
      ...selectors.status.alreadySubmittedIndicators,
      ...selectors.form.uraianAktivitas,
      ...selectors.navigation.openFormButton,
    ],
    800,
  );
  if (alreadyReady) return;

  const menuLink = await findFirstVisible(page, selectors.navigation.logbookMenuLink, 1500);
  if (menuLink) {
    await menuLink.click();
    await page.waitForTimeout(800);
  }
}

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import dotenv from 'dotenv';
import { chromium } from 'playwright';
import { PROJECT_ROOT } from '../src/config.js';

dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

async function main(): Promise<void> {
  const url = process.env.MAGANGHUB_URL || 'https://monev.maganghub.kemnaker.go.id';
  const channel = (process.env.BROWSER_CHANNEL || 'msedge') as 'msedge' | 'chrome' | 'chromium';
  const dataDir = path.join(PROJECT_ROOT, 'data');
  const storageStatePath = path.join(dataDir, 'storageState.json');
  fs.mkdirSync(dataDir, { recursive: true });

  console.log(`\n[Inspector] Launching ${channel} for ${url}...`);
  const browser = await chromium.launch({
    headless: false,
    channel: channel === 'chromium' ? undefined : channel,
  });

  const context = await browser.newContext({
    locale: 'id-ID',
    timezoneId: process.env.TIMEZONE || 'Asia/Jakarta',
    storageState: fs.existsSync(storageStatePath) ? storageStatePath : undefined,
  });

  await context.grantPermissions(['geolocation'], { origin: new URL(url).origin });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });

  const rl = readline.createInterface({ input, output });
  try {
    console.log('\nLangkah-langkah:');
    console.log('1. Login ke akun Monev MagangHub kamu di jendela browser yang terbuka.');
    console.log('2. Buka halaman / form pengisian Logbook & Presensi hari ini.');
    await rl.question('\nTekan ENTER di terminal ini setelah form Logbook terlihat di browser... ');

    await context.storageState({ path: storageStatePath });
    console.log(`\n[Inspector] Session disimpan ke: ${storageStatePath}`);

    const report = await page.evaluate(() => {
      const describe = (el: Element) => {
        const htmlEl = el as HTMLElement;
        const attrs: Record<string, string> = {};
        for (const name of ['id', 'name', 'type', 'placeholder', 'aria-label', 'role']) {
          const val = el.getAttribute(name);
          if (val) attrs[name] = val;
        }
        const label =
          el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
            ? (document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent ?? '').trim()
            : '';
        return {
          tag: el.tagName.toLowerCase(),
          text: (htmlEl.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 100),
          label,
          attrs,
        };
      };

      const buttons = Array.from(document.querySelectorAll('button, a[role="button"], input[type="submit"]')).map(describe);
      const textareas = Array.from(document.querySelectorAll('textarea')).map(describe);
      const checkboxes = Array.from(document.querySelectorAll('input[type="checkbox"]')).map(describe);

      return { url: window.location.href, buttons, textareas, checkboxes };
    });

    const reportPath = path.join(dataDir, 'portal-inspection.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`[Inspector] Laporan DOM disimpan ke: ${reportPath}`);
    console.log(
      `[Inspector] Terdeteksi: ${report.textareas.length} textarea, ${report.checkboxes.length} checkbox, ${report.buttons.length} tombol.`,
    );
    console.log(
      'Jika ada selector yang berbeda dari default, tambahkan ke data/selectors.override.json (lihat src/browser/selectors.ts).',
    );
  } finally {
    rl.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[Inspector] Error:', err);
  process.exit(1);
});

import fs from 'node:fs';
import path from 'node:path';

export interface PortalSelectors {
  login: {
    emailInput: string[];
    passwordInput: string[];
    submitButton: string[];
  };
  navigation: {
    logbookMenuLink: string[];
    openFormButton: string[];
  };
  status: {
    /** Elements whose presence indicates today's logbook is already submitted */
    alreadySubmittedIndicators: string[];
  };
  form: {
    checkLocationButton: string[];
    locationVerifiedIndicators: string[];
    uraianAktivitas: string[];
    pembelajaran: string[];
    kendala: string[];
    confirmCheckbox: string[];
    submitButton: string[];
    successIndicators: string[];
  };
}

export const DEFAULT_SELECTORS: PortalSelectors = {
  login: {
    emailInput: [
      'input[type="email"]',
      'input[name="email"]',
      'input[name="username"]',
      'input[id*="email" i]',
      'input[id*="user" i]',
      'input[placeholder*="email" i]',
      'input[placeholder*="username" i]',
    ],
    passwordInput: [
      'input[type="password"]',
      'input[name="password"]',
      'input[id*="password" i]',
    ],
    submitButton: [
      'button[type="submit"]',
      'button:has-text("Masuk")',
      'button:has-text("Login")',
      'button:has-text("Sign In")',
      'input[type="submit"]',
    ],
  },
  navigation: {
    logbookMenuLink: [
      'a:has-text("Logbook")',
      'a:has-text("Laporan Harian")',
      'a:has-text("Aktivitas Harian")',
      'a:has-text("Kehadiran")',
      'button:has-text("Logbook")',
      'button:has-text("Laporan Harian")',
    ],
    openFormButton: [
      'button:has-text("Isi Logbook")',
      'button:has-text("Tambah Logbook")',
      'button:has-text("Buat Logbook")',
      'button:has-text("Isi Laporan")',
      'button:has-text("Tambah Laporan")',
      'a:has-text("Isi Logbook")',
      'a:has-text("Tambah Logbook")',
    ],
  },
  status: {
    alreadySubmittedIndicators: [
      'text=/hari ini adalah hari libur/i',
      'text=/laporan harian dan kehadiran tidak perlu diisi/i',
      'text=/sudah mengisi logbook/i',
      'text=/logbook hari ini sudah/i',
      'text=/laporan hari ini sudah/i',
      'text=/terima kasih telah mengisi/i',
    ],
  },
  form: {
    checkLocationButton: [
      'button:has-text("Check Location")',
      'button:has-text("Cek Lokasi")',
      'button:has-text("Ambil Lokasi")',
      'button:has-text("Deteksi Lokasi")',
      'button:has-text("Lokasi")',
    ],
    locationVerifiedIndicators: [
      'text=/lokasi berhasil/i',
      'text=/lokasi terdeteksi/i',
      'text=/lokasi valid/i',
      'text=/dalam jangkauan/i',
      'text=/location verified/i',
    ],
    uraianAktivitas: [
      'textarea[name*="aktivitas" i]',
      'textarea[id*="aktivitas" i]',
      'textarea[name*="uraian" i]',
      'textarea[id*="uraian" i]',
      'textarea[placeholder*="aktivitas" i]',
      'textarea[placeholder*="kegiatan" i]',
    ],
    pembelajaran: [
      'textarea[name*="pembelajaran" i]',
      'textarea[id*="pembelajaran" i]',
      'textarea[name*="pelajaran" i]',
      'textarea[placeholder*="pembelajaran" i]',
      'textarea[placeholder*="diperoleh" i]',
    ],
    kendala: [
      'textarea[name*="kendala" i]',
      'textarea[id*="kendala" i]',
      'textarea[name*="hambatan" i]',
      'textarea[placeholder*="kendala" i]',
      'textarea[placeholder*="hambatan" i]',
    ],
    confirmCheckbox: [
      'input[type="checkbox"][name*="confirm" i]',
      'input[type="checkbox"][name*="setuju" i]',
      'input[type="checkbox"][id*="confirm" i]',
      'input[type="checkbox"][id*="setuju" i]',
      'form input[type="checkbox"]',
      'input[type="checkbox"]',
    ],
    submitButton: [
      'form button[type="submit"]',
      'button:has-text("Submit")',
      'button:has-text("Kirim")',
      'button:has-text("Simpan")',
      'button[type="submit"]',
    ],
    successIndicators: [
      'text=/berhasil disimpan/i',
      'text=/berhasil dikirim/i',
      'text=/logbook berhasil/i',
      'text=/laporan berhasil/i',
      'text=/sukses/i',
    ],
  },
};

export function loadSelectors(dataDir: string): PortalSelectors {
  const overridePath = path.join(dataDir, 'selectors.override.json');
  if (!fs.existsSync(overridePath)) {
    return DEFAULT_SELECTORS;
  }

  try {
    const raw = fs.readFileSync(overridePath, 'utf-8');
    const override = JSON.parse(raw) as Partial<PortalSelectors>;
    return {
      login: { ...DEFAULT_SELECTORS.login, ...override.login },
      navigation: { ...DEFAULT_SELECTORS.navigation, ...override.navigation },
      status: { ...DEFAULT_SELECTORS.status, ...override.status },
      form: { ...DEFAULT_SELECTORS.form, ...override.form },
    };
  } catch {
    return DEFAULT_SELECTORS;
  }
}

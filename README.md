# Monev MagangHub Multi-User Logbook & Presence Bot

Asisten **multi-user** di Windows untuk kamu dan teman-teman magangmu! Bot mengecek akun **Monev MagangHub** masing-masing pengguna setiap **Senin–Jumat pukul 17:00 WIB** menggunakan **Playwright**, mengirim pengingat lewat **Telegram**, menyusun deskripsi logbook (minimal 100 karakter pada ketiga kolom) memakai **Google Gemini**, lalu mengisi otomatis atau menyediakan teks **1-tap copy** sesuai mode tiap pengguna.

---

## Fitur Multi-User

- **Onboarding di Telegram (`/setup`):** Teman-temanmu cukup buka bot, masukkan **Kode Undangan (`INVITE_CODE`)**, lalu kirim email & password Monev lewat wizard `/setup`. Tidak perlu install apa pun atau edit `.env`.
- **Keamanan Kredensial:**
  - Pesan password langsung **dihapus otomatis** dari riwayat chat Telegram begitu diterima.
  - Email & password dienkripsi saat disimpan (**AES-256-GCM**) dan sesi browser tiap pengguna terisolasi di `data/users/<chatId>/`.
  - Setiap pengguna bisa menghapus seluruh datanya kapan saja lewat `/deleteaccount`.
- **2 Mode per Pengguna (`/settings`):**
  - **Auto-Submit (Playwright):** Cocok untuk kamu dan teman yang **1 lokasi kantor** dengan PC host (bot cek lokasi via Windows Location Services, isi 3 kolom, centang konfirmasi, dan submit).
  - **Reminder + AI Draft (Tap-to-Copy):** Cocok untuk teman yang **beda kantor/lokasi** (bot tetap cek Monev tiap sore, mengingatkan, dan mengirim 3 blok teks `<code>` yang tinggal 1-tap copy lalu paste ke Monev di HP mereka dengan GPS HP sendiri).
- **AI Logbook Generator (Gemini):** Poin singkat → 3 kolom Bahasa Indonesia semi-formal (`Uraian Aktivitas`, `Pembelajaran yang Diperoleh`, `Kendala yang Dialami`), dijamin **≥ 100 karakter** di ketiga kolom.
- **Jadwal & Startup Catch-Up:** Senin–Jumat sesuai jam pilihan tiap pengguna (default 17:00 WIB), nudge ulang tiap 30 menit hingga 21:00 WIB, dan langsung catch-up jika PC baru menyala setelah jam 17:00.

---

## Setup Host (Hanya 1x di PC Kamu)

### 1. Buat Telegram Bot Token & Gemini API Key
- **Telegram Bot Token:** Buka **@BotFather** → `/newbot` → salin token.
- **Gemini API Key:** Buka https://aistudio.google.com/apikey → **Create API Key**.

### 2. Konfigurasi `.env`
Salin `.env.example` menjadi `.env`:
```powershell
Copy-Item .env.example .env
```
Isi minimal 3 baris ini di `.env`:
- `TELEGRAM_BOT_TOKEN=...`
- `GEMINI_API_KEY=...`
- `INVITE_CODE=KODE_RAHASIA_KAMU` *(bagikan ke teman-teman yang boleh pakai bot)*

*(Opsional)* Jalankan `npm.cmd run get:chat-id` untuk mendapatkan `ADMIN_CHAT_ID` kamu agar kamu otomatis terdaftar sebagai admin dan bisa memakai perintah `/users`.

### 3. Aktifkan Windows Location Services (Untuk Mode Auto-Submit)
Buka **Windows Settings → Privacy & security → Location** → aktifkan **Location services** dan **Let desktop apps access your location**.

### 4. Verifikasi Selector Portal (1x di Awal)
```powershell
npm.cmd run inspect:portal
```
Login di jendela Edge yang terbuka, buka form logbook hari ini, lalu tekan **ENTER** di terminal. Laporan DOM disimpan di `data/portal-inspection.json` (dan bisa di-override lewat `data/selectors.override.json` bila perlu).

### 5. Jalankan Bot
Uji coba aman (`DRY_RUN=true`):
```powershell
npm.cmd run dev
```
Untuk mode live + auto-start saat Windows menyala:
1. Ubah `DRY_RUN=false` di `.env`.
2. Build TypeScript:
   ```powershell
   npm.cmd run build
   ```
3. Daftarkan ke Windows Task Scheduler:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install-task.ps1
   Start-ScheduledTask -TaskName "MagangHubLogbookBot"
   ```

---

## Cara Pakai untuk Kamu & Teman-Teman di Telegram

1. Buka bot Telegram kamu → kirim `/start`.
2. Masukkan **Kode Undangan** (`/join KODE_RAHASIA_KAMU`).
3. Klik **Setup Akun Monev** (`/setup`):
   - Kirim email/username Monev.
   - Kirim password Monev *(pesan langsung dihapus & dienkripsi)*.
   - Pilih mode: **Auto-Submit** atau **Reminder + AI Draft (Tap-to-Copy)**.
4. Klik **Test Login Sekarang** untuk memastikan login berhasil.
5. Setiap sore pukul 17:00 WIB (atau kapan saja), cukup ketik poin-poin singkat aktivitasmu → AI buatkan 3 kolom ≥ 100 karakter → **Approve** atau **1-Tap Copy**!

### Daftar Perintah Telegram
- `/setup` — Hubungkan / ubah email & password Monev
- `/settings` — Ganti mode (`Auto-Submit` ↔ `Tap-to-Copy`), ubah jam pengingat (`16:30`/`17:00`/`17:30`/`18:00`), atau on/off notifikasi
- `/status` — Cek status logbook hari ini di Monev
- `/fill` — Mulai buat draf logbook kapan saja
- `/skip` — Lewati pengingat hari ini (cuti/libur)
- `/reset` — Reset status pengingat hari ini
- `/deleteaccount` — Hapus seluruh data, kredensial terenkripsi, & sesi browser kamu
- `/users` *(khusus admin)* — Lihat ringkasan daftar teman yang terdaftar & status hari ini

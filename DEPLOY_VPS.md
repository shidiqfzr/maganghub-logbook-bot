# Deploying Safely to a Shared Linux VPS (Docker)

This guide deploys `maganghub-logbook-bot` inside an isolated, resource-capped Docker container so it **cannot lag, crash, or interfere with other apps** on your VPS.

## Built-In Safety Guardrails (`docker-compose.yml`)

| Guardrail | Setting | Why It Matters on a Shared VPS |
| --- | --- | --- |
| **Memory cap** | `mem_limit: 768m` | Prevents Chromium from ever starving other apps on your 8 GB RAM server |
| **CPU cap** | `cpus: 1.0` | Leaves 3+ vCPUs completely untouched for your other apps |
| **Process cap** | `pids_limit: 128` + `init: true` | Automatically reaps any zombie Chromium processes |
| **Network isolation** | **0 open ports** | Uses outbound Telegram long-polling only — never touches Nginx/firewall |
| **Non-root container** | `USER node` + `no-new-privileges` | Follows container least-privilege best practices |
| **Log rotation** | `max-size: 10m`, `max-file: 3` | Caps Docker logs at 30 MB max so disk never fills up |
| **Live Phone GPS** | `REQUIRE_TELEGRAM_LOCATION=true` | On Approve, Telegram asks for 1 tap on **📍 Kirim Lokasi Saya Saat Ini** from your phone |

---

## Step-by-Step Deployment (Ubuntu / Debian VPS)

### 1. Stop the Local Windows Bot First (Important!)
Telegram only allows **one** active polling instance per bot token. Before starting the VPS container, stop your local Windows auto-start task on your laptop:
```powershell
cd C:\Users\LENOVO\.gemini\antigravity\scratch\maganghub-logbook-bot
powershell -ExecutionPolicy Bypass -File .\scripts\install-task.ps1 -Uninstall
```

### 2. SSH into Your VPS & Clone the Private Repo
```bash
ssh <your-user>@<your-vps-ip>
mkdir -p ~/apps && cd ~/apps
git clone https://github.com/shidiqfzr/maganghub-logbook-bot.git
cd maganghub-logbook-bot
```
*(If Git asks for credentials for your private repo, use a GitHub Personal Access Token or SSH key.)*

### 3. Configure `.env` & Lock Permissions
```bash
cp .env.example .env
chmod 600 .env
nano .env
```
Fill in:
- `TELEGRAM_BOT_TOKEN=...`
- `GEMINI_API_KEY=...`
- `INVITE_CODE=...`
- Keep `DRY_RUN=true` until you verify one live Dry-Run screenshot from the VPS!

Prepare the persistent `data/` folder with proper ownership for the container's `node` user (UID `1000`):
```bash
mkdir -p data
chmod 700 data
sudo chown -R 1000:1000 data
```

### 4. Build & Start the Container
```bash
docker compose up -d --build
```
*(First build downloads Chromium once and takes ~1–2 minutes. Future restarts are instant.)*

### 5. Verify Health & Tiny Resource Usage
```bash
docker compose logs -f --tail 30
```
You should see:
```text
[App] MagangHub Multi-User Bot running (AI=gemini/gemini-3.5-flash-lite, DRY_RUN=true, ...)
[Telegram] Multi-user bot @logbook_maganghub_bot is online.
```
Check RAM/CPU impact on your VPS:
```bash
docker stats --no-stream maganghub-logbook-bot
```
Expected idle usage: **~60–90 MB RAM**, **< 1% CPU**.

### 6. Re-Connect Your Account & Test
1. Open `@logbook_maganghub_bot` on **Telegram Mobile**.
2. Send `/start` → your `INVITE_CODE` → `/setup` (re-enter your Monev email/password + pick **Auto-Submit**).
3. Send `/status` to verify login from the VPS.
4. Send test bullet points → tap **`✅ Approve (Dry Run)`** → tap **`📍 Kirim Lokasi Saya Saat Ini`** on your phone → verify the filled-form screenshot!
5. When happy, edit `.env` to `DRY_RUN=false` and restart:
   ```bash
   docker compose up -d
   ```

---

## Updating Later
```bash
cd ~/apps/maganghub-logbook-bot
git pull origin main
docker compose up -d --build
```

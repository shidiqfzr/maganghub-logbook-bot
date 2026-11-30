import fs from 'node:fs';
import path from 'node:path';
import type { LogbookEntry } from '../ai/logbookGenerator.js';
import type { SecretBox } from '../security/crypto.js';

export type DayStatus = 'PENDING' | 'DONE' | 'SKIPPED';
export type SubmissionMode = 'auto' | 'draft_only';

export interface DayRecord {
  status: DayStatus;
  lastCheckedAt?: string;
  lastNudgedAt?: string;
  submittedAt?: string;
  dryRunSubmittedAt?: string;
  skipReason?: string;
}

export type SessionStage =
  | 'AWAITING_INVITE'
  | 'SETUP_EMAIL'
  | 'SETUP_PASSWORD'
  | 'SETUP_MODE'
  | 'AWAITING_NOTES'
  | 'AWAITING_APPROVAL'
  | 'AWAITING_EDIT'
  | 'AWAITING_LOCATION';

export interface ActiveSession {
  dateKey: string;
  stage: SessionStage;
  rawNotes: string;
  draft?: LogbookEntry;
  pendingEmail?: string;
  updatedAt: string;
}

export interface UserProfile {
  chatId: number;
  username?: string;
  firstName?: string;
  authorized: boolean;
  encryptedEmail?: string;
  encryptedPassword?: string;
  mode: SubmissionMode;
  reminderHour: number;
  reminderMinute: number;
  notificationsEnabled: boolean;
  days: Record<string, DayRecord>;
  activeSession?: ActiveSession;
  createdAt: string;
  updatedAt: string;
}

export interface DecryptedCredentials {
  email: string;
  password: string;
}

export interface UserBrowserPaths {
  userDir: string;
  storageStatePath: string;
  screenshotsDir: string;
}

interface PersistedUsersFile {
  version: 2;
  users: Record<string, UserProfile>;
}

const MAX_RETAINED_DAYS = 60;

export class UserStore {
  private data: PersistedUsersFile;

  constructor(
    private readonly filePath: string,
    private readonly usersDir: string,
    private readonly secretBox: SecretBox,
    private readonly defaults: { reminderHour: number; reminderMinute: number },
  ) {
    this.data = this.load();
  }

  private load(): PersistedUsersFile {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as PersistedUsersFile;
        if (parsed && typeof parsed === 'object' && parsed.users) {
          return parsed;
        }
      }
    } catch {
      // Fall back to empty store if corrupted
    }
    return { version: 2, users: {} };
  }

  private save(): void {
    this.pruneOldDays();
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  private pruneOldDays(): void {
    for (const user of Object.values(this.data.users)) {
      const keys = Object.keys(user.days).sort();
      if (keys.length <= MAX_RETAINED_DAYS) continue;
      for (const key of keys.slice(0, keys.length - MAX_RETAINED_DAYS)) {
        delete user.days[key];
      }
    }
  }

  getUserPaths(chatId: number): UserBrowserPaths {
    const userDir = path.join(this.usersDir, String(chatId));
    return {
      userDir,
      storageStatePath: path.join(userDir, 'storageState.json'),
      screenshotsDir: path.join(userDir, 'screenshots'),
    };
  }

  getUser(chatId: number): UserProfile | undefined {
    return this.data.users[String(chatId)];
  }

  getOrCreateUser(
    chatId: number,
    meta?: { username?: string; firstName?: string; authorized?: boolean },
    now = new Date(),
  ): UserProfile {
    const key = String(chatId);
    const existing = this.data.users[key];
    if (existing) {
      let changed = false;
      if (meta?.username && existing.username !== meta.username) {
        existing.username = meta.username;
        changed = true;
      }
      if (meta?.firstName && existing.firstName !== meta.firstName) {
        existing.firstName = meta.firstName;
        changed = true;
      }
      if (meta?.authorized && !existing.authorized) {
        existing.authorized = true;
        changed = true;
      }
      if (changed) {
        existing.updatedAt = now.toISOString();
        this.save();
      }
      return existing;
    }

    const iso = now.toISOString();
    const created: UserProfile = {
      chatId,
      username: meta?.username,
      firstName: meta?.firstName,
      authorized: Boolean(meta?.authorized),
      mode: 'draft_only',
      reminderHour: this.defaults.reminderHour,
      reminderMinute: this.defaults.reminderMinute,
      notificationsEnabled: true,
      days: {},
      createdAt: iso,
      updatedAt: iso,
    };

    this.data.users[key] = created;
    this.save();
    return created;
  }

  authorizeUser(chatId: number, now = new Date()): UserProfile {
    const user = this.getOrCreateUser(chatId, undefined, now);
    user.authorized = true;
    user.updatedAt = now.toISOString();
    this.save();
    return user;
  }

  setCredentials(chatId: number, email: string, password: string, now = new Date()): UserProfile {
    const user = this.getOrCreateUser(chatId, undefined, now);
    user.encryptedEmail = this.secretBox.encrypt(email.trim());
    user.encryptedPassword = this.secretBox.encrypt(password);
    user.updatedAt = now.toISOString();

    // Clear stale Playwright session whenever credentials change
    const { storageStatePath } = this.getUserPaths(chatId);
    if (fs.existsSync(storageStatePath)) {
      fs.rmSync(storageStatePath, { force: true });
    }

    this.save();
    return user;
  }

  hasCredentials(chatId: number): boolean {
    const user = this.getUser(chatId);
    return Boolean(user?.encryptedEmail && user?.encryptedPassword);
  }

  getDecryptedCredentials(chatId: number): DecryptedCredentials | null {
    const user = this.getUser(chatId);
    if (!user?.encryptedEmail || !user?.encryptedPassword) {
      return null;
    }
    return {
      email: this.secretBox.decrypt(user.encryptedEmail),
      password: this.secretBox.decrypt(user.encryptedPassword),
    };
  }

  setMode(chatId: number, mode: SubmissionMode, now = new Date()): UserProfile {
    const user = this.getOrCreateUser(chatId, undefined, now);
    user.mode = mode;
    user.updatedAt = now.toISOString();
    this.save();
    return user;
  }

  setReminderTime(chatId: number, hour: number, minute: number, now = new Date()): UserProfile {
    const user = this.getOrCreateUser(chatId, undefined, now);
    user.reminderHour = hour;
    user.reminderMinute = minute;
    user.updatedAt = now.toISOString();
    this.save();
    return user;
  }

  setNotificationsEnabled(chatId: number, enabled: boolean, now = new Date()): UserProfile {
    const user = this.getOrCreateUser(chatId, undefined, now);
    user.notificationsEnabled = enabled;
    user.updatedAt = now.toISOString();
    this.save();
    return user;
  }

  listAllUsers(): UserProfile[] {
    return Object.values(this.data.users);
  }

  listActiveScheduledUsers(): UserProfile[] {
    return Object.values(this.data.users).filter(
      (u) =>
        u.authorized &&
        u.notificationsEnabled &&
        Boolean(u.encryptedEmail) &&
        Boolean(u.encryptedPassword),
    );
  }

  deleteUser(chatId: number): void {
    delete this.data.users[String(chatId)];
    const { userDir } = this.getUserPaths(chatId);
    if (fs.existsSync(userDir)) {
      fs.rmSync(userDir, { recursive: true, force: true });
    }
    this.save();
  }

  getDay(chatId: number, dateKey: string): DayRecord {
    const user = this.getUser(chatId);
    return user?.days[dateKey] ?? { status: 'PENDING' };
  }

  recordCheck(chatId: number, dateKey: string, now = new Date()): DayRecord {
    const user = this.getOrCreateUser(chatId, undefined, now);
    const updated: DayRecord = {
      ...this.getDay(chatId, dateKey),
      lastCheckedAt: now.toISOString(),
    };
    user.days[dateKey] = updated;
    this.save();
    return updated;
  }

  recordNudge(chatId: number, dateKey: string, now = new Date()): DayRecord {
    const user = this.getOrCreateUser(chatId, undefined, now);
    const updated: DayRecord = {
      ...this.getDay(chatId, dateKey),
      lastNudgedAt: now.toISOString(),
    };
    user.days[dateKey] = updated;
    this.save();
    return updated;
  }

  markDone(chatId: number, dateKey: string, isDryRun = false, now = new Date()): DayRecord {
    const user = this.getOrCreateUser(chatId, undefined, now);
    const current = this.getDay(chatId, dateKey);
    const updated: DayRecord = isDryRun
      ? { ...current, dryRunSubmittedAt: now.toISOString() }
      : { ...current, status: 'DONE', submittedAt: now.toISOString() };
    user.days[dateKey] = updated;
    this.save();
    return updated;
  }

  markSkipped(
    chatId: number,
    dateKey: string,
    reason = 'Manual skip',
    now = new Date(),
  ): DayRecord {
    const user = this.getOrCreateUser(chatId, undefined, now);
    const updated: DayRecord = {
      ...this.getDay(chatId, dateKey),
      status: 'SKIPPED',
      skipReason: reason,
      lastCheckedAt: now.toISOString(),
    };
    user.days[dateKey] = updated;
    this.save();
    return updated;
  }

  resetDay(chatId: number, dateKey: string): void {
    const user = this.getOrCreateUser(chatId);
    user.days[dateKey] = { status: 'PENDING' };
    this.save();
  }

  getActiveSession(chatId: number): ActiveSession | undefined {
    return this.getUser(chatId)?.activeSession;
  }

  setActiveSession(
    chatId: number,
    session: Omit<ActiveSession, 'updatedAt'>,
    now = new Date(),
  ): ActiveSession {
    const user = this.getOrCreateUser(chatId, undefined, now);
    const full: ActiveSession = {
      ...session,
      updatedAt: now.toISOString(),
    };
    user.activeSession = full;
    user.updatedAt = now.toISOString();
    this.save();
    return full;
  }

  clearActiveSession(chatId: number): void {
    const user = this.getUser(chatId);
    if (!user) return;
    delete user.activeSession;
    this.save();
  }
}

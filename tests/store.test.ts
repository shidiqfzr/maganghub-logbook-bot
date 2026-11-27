import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveEncryptionKey, SecretBox } from '../src/security/crypto.js';
import { UserStore } from '../src/state/userStore.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maganghub-multi-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SecretBox (AES-256-GCM)', () => {
  it('encrypts and decrypts secrets with unique IVs per call', () => {
    const box = new SecretBox('super-secret-passphrase-2026');
    const c1 = box.encrypt('my-password-123');
    const c2 = box.encrypt('my-password-123');

    expect(c1).not.toBe(c2);
    expect(c1).not.toContain('my-password-123');
    expect(box.decrypt(c1)).toBe('my-password-123');
    expect(box.decrypt(c2)).toBe('my-password-123');
  });

  it('auto-generates and reuses a secret key file when envKey is omitted', () => {
    const dir = makeTempDir();
    const k1 = resolveEncryptionKey(dir);
    const k2 = resolveEncryptionKey(dir);
    expect(k1.length).toBeGreaterThanOrEqual(32);
    expect(k2).toBe(k1);
  });
});

describe('UserStore (Multi-User)', () => {
  it('isolates credentials, modes, and daily statuses across multiple users', () => {
    const dir = makeTempDir();
    const box = new SecretBox('test-encryption-key-1234');
    const usersFile = path.join(dir, 'users.json');
    const usersDir = path.join(dir, 'users');

    const store1 = new UserStore(usersFile, usersDir, box, {
      reminderHour: 17,
      reminderMinute: 0,
    });

    // User 1 (host, same office -> auto)
    store1.getOrCreateUser(101, { username: 'host_user', authorized: true });
    store1.setCredentials(101, 'host@example.com', 'hostPass!');
    store1.setMode(101, 'auto');
    store1.markDone(101, '2026-11-27', false);

    // User 2 (friend, different office -> draft_only, custom 17:30)
    store1.getOrCreateUser(202, { username: 'friend_user', authorized: true });
    store1.setCredentials(202, 'friend@example.com', 'friendPass!');
    store1.setMode(202, 'draft_only');
    store1.setReminderTime(202, 17, 30);

    // Verify raw JSON on disk does NOT contain plaintext emails or passwords
    const rawFile = fs.readFileSync(usersFile, 'utf-8');
    expect(rawFile).not.toContain('hostPass!');
    expect(rawFile).not.toContain('friendPass!');
    expect(rawFile).not.toContain('friend@example.com');

    // Reload from disk and verify isolation
    const store2 = new UserStore(usersFile, usersDir, box, {
      reminderHour: 17,
      reminderMinute: 0,
    });

    expect(store2.listActiveScheduledUsers()).toHaveLength(2);
    expect(store2.getDecryptedCredentials(101)).toEqual({
      email: 'host@example.com',
      password: 'hostPass!',
    });
    expect(store2.getDecryptedCredentials(202)).toEqual({
      email: 'friend@example.com',
      password: 'friendPass!',
    });
    expect(store2.getDay(101, '2026-11-27').status).toBe('DONE');
    expect(store2.getDay(202, '2026-11-27').status).toBe('PENDING');
    expect(store2.getUser(202)?.reminderMinute).toBe(30);
    expect(store2.getUserPaths(101).storageStatePath).not.toBe(
      store2.getUserPaths(202).storageStatePath,
    );
  });

  it('wipes user data and per-user session directory on deleteUser', () => {
    const dir = makeTempDir();
    const box = new SecretBox('test-encryption-key-1234');
    const store = new UserStore(path.join(dir, 'users.json'), path.join(dir, 'users'), box, {
      reminderHour: 17,
      reminderMinute: 0,
    });

    store.getOrCreateUser(303, { authorized: true });
    store.setCredentials(303, 'u3@example.com', 'secret');
    const paths = store.getUserPaths(303);
    fs.mkdirSync(paths.screenshotsDir, { recursive: true });
    fs.writeFileSync(paths.storageStatePath, '{}', 'utf-8');

    store.deleteUser(303);

    expect(store.getUser(303)).toBeUndefined();
    expect(fs.existsSync(paths.userDir)).toBe(false);
  });
});

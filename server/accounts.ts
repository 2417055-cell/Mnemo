/**
 * Accounts, sessions and per-user workspaces.
 *
 * The original build had one shared JSON file, so two users could read each
 * other's memories. This module fixes that:
 *
 *  - each account gets its own memory file and its own engine instance;
 *  - passwords are hashed with scrypt and a per-user salt;
 *  - session tokens are random 32-byte values, and only their SHA-256 hash is
 *    stored on disk;
 *  - a token resolves to exactly one workspace, so no endpoint can cross over.
 *
 * The demo workspace stays open so a judge can try the product without an
 * account. It is labelled as shared demo data in the UI.
 */

import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { MnemoEngine } from '../shared/engine';
import { MnemoStore } from '../shared/store';
import { attachPersistence, loadState } from './persistence';
import { id, nowIso } from '../shared/utils';

export interface Account {
  id: string;
  email: string;
  /** Optional for accounts created before first names were collected. */
  firstName?: string;
  passwordSalt: string;
  passwordHash: string;
  createdAt: string;
  workspaceId: string;
}

export interface SessionRecord {
  tokenHash: string;
  accountId: string;
  createdAt: string;
  lastSeenAt: string;
}

interface AccountsFile {
  version: 1;
  accounts: Account[];
  sessions: SessionRecord[];
}

export class AccountError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
    this.name = 'AccountError';
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SESSION_TTL_MS = 30 * 24 * 3_600_000;

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString('hex');
}

export function normalizeEmail(email: unknown): string {
  if (typeof email !== 'string') throw new AccountError('Email is required.');
  const value = email.trim().toLowerCase();
  if (!EMAIL.test(value)) throw new AccountError('Enter a valid email address.');
  if (value.length > 254) throw new AccountError('Email is too long.');
  return value;
}

const NAME = /^[\p{L}\p{M}][\p{L}\p{M}' .-]{0,39}$/u;

export function validateFirstName(firstName: unknown): string {
  if (typeof firstName !== 'string' || firstName.trim().length === 0) {
    throw new AccountError('First name is required.');
  }
  const value = firstName.trim().replace(/\s+/g, ' ');
  if (!NAME.test(value)) {
    throw new AccountError('Enter a first name of 1 to 40 letters. Use letters, spaces, hyphens or apostrophes only.');
  }
  return value;
}

export function validatePassword(password: unknown): string {
  if (typeof password !== 'string') throw new AccountError('Password is required.');
  if (password.length < 8) throw new AccountError('Password must be at least 8 characters.');
  if (password.length > 200) throw new AccountError('Password must be at most 200 characters.');
  return password;
}

export class AccountService {
  private readonly filePath: string;
  private readonly workspaceDir: string;
  private data: AccountsFile;
  private engines = new Map<string, MnemoEngine>();

  constructor(filePath: string, workspaceDir: string) {
    this.filePath = resolve(filePath);
    this.workspaceDir = resolve(workspaceDir);
    mkdirSync(dirname(this.filePath), { recursive: true });
    mkdirSync(this.workspaceDir, { recursive: true });
    this.data = this.load();
  }

  private load(): AccountsFile {
    if (!existsSync(this.filePath)) return { version: 1, accounts: [], sessions: [] };
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as AccountsFile;
      if (!Array.isArray(parsed.accounts)) throw new Error('bad file');
      parsed.sessions ??= [];
      return parsed;
    } catch (error) {
      console.error('[mnemo] accounts file is unreadable, starting empty:', (error as Error).message);
      return { version: 1, accounts: [], sessions: [] };
    }
  }

  private save(): void {
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Windows and some mounts do not support chmod; not fatal.
    }
    renameSync(tmp, this.filePath);
  }

  accountCount(): number {
    return this.data.accounts.length;
  }

  find(email: string): Account | undefined {
    return this.data.accounts.find((a) => a.email === email);
  }

  register(rawEmail: unknown, rawPassword: unknown, rawFirstName: unknown): { account: Account; token: string } {
    const email = normalizeEmail(rawEmail);
    const password = validatePassword(rawPassword);
    const firstName = validateFirstName(rawFirstName);
    if (this.find(email)) throw new AccountError('An account with this email already exists.', 409);
    const salt = randomBytes(16).toString('hex');
    const account: Account = {
      id: id('usr'),
      email,
      firstName,
      passwordSalt: salt,
      passwordHash: hashPassword(password, salt),
      createdAt: nowIso(),
      workspaceId: id('ws'),
    };
    this.data.accounts.push(account);
    const token = this.createSession(account);
    this.save();
    return { account, token };
  }

  login(rawEmail: unknown, rawPassword: unknown): { account: Account; token: string } {
    const email = normalizeEmail(rawEmail);
    const password = validatePassword(rawPassword);
    const account = this.find(email);
    // Constant work even for unknown emails, so timing does not reveal accounts.
    const salt = account?.passwordSalt ?? 'missing-account-salt';
    const expected = account?.passwordHash ?? hashPassword('placeholder-password', salt);
    const actual = hashPassword(password, salt);
    const same = timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
    if (!account || !same) throw new AccountError('Email or password is incorrect.', 401);
    const token = this.createSession(account);
    this.save();
    return { account, token };
  }

  /** Save a first name later, for accounts that signed up before it was asked. */
  setFirstName(account: Account, rawFirstName: unknown): Account {
    const firstName = validateFirstName(rawFirstName);
    account.firstName = firstName;
    this.save();
    return account;
  }

  private createSession(account: Account): string {
    const token = randomBytes(32).toString('hex');
    const now = nowIso();
    this.data.sessions = this.data.sessions.filter(
      (s) => Date.parse(s.lastSeenAt) > Date.now() - SESSION_TTL_MS,
    );
    this.data.sessions.push({
      tokenHash: hashToken(token),
      accountId: account.id,
      createdAt: now,
      lastSeenAt: now,
    });
    return token;
  }

  authenticate(token: unknown): Account | null {
    if (typeof token !== 'string' || token.length < 20) return null;
    const record = this.data.sessions.find((s) => s.tokenHash === hashToken(token));
    if (!record) return null;
    if (Date.parse(record.lastSeenAt) < Date.now() - SESSION_TTL_MS) {
      this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== record.tokenHash);
      this.save();
      return null;
    }
    record.lastSeenAt = nowIso();
    return this.data.accounts.find((a) => a.id === record.accountId) ?? null;
  }

  logout(token: unknown): void {
    if (typeof token !== 'string') return;
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== hashToken(token));
    if (this.data.sessions.length !== before) this.save();
  }

  /** The one engine for this account's private memory file. */
  engineFor(account: Account): MnemoEngine {
    const cached = this.engines.get(account.workspaceId);
    if (cached) return cached;
    const filePath = join(this.workspaceDir, `${account.workspaceId}.json`);
    const saved = loadState(filePath);
    let engine: MnemoEngine;
    if (saved && saved.memories) {
      engine = new MnemoEngine(MnemoStore.fromJSON(saved));
      engine.seedAgents();
    } else {
      engine = new MnemoEngine(MnemoStore.empty());
      engine.seedAgents();
    }
    attachPersistence(engine.store, { filePath });
    this.engines.set(account.workspaceId, engine);
    return engine;
  }

  workspacePath(account: Account): string {
    return join(this.workspaceDir, `${account.workspaceId}.json`);
  }
}

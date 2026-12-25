import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountError, AccountService } from '../server/accounts';

function setup(): { service: AccountService; dir: string; accountsFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'mnemo-accounts-'));
  const accountsFile = join(dir, 'accounts.json');
  const service = new AccountService(accountsFile, join(dir, 'workspaces'));
  return { service, dir, accountsFile };
}

describe('accounts, sessions and user isolation', () => {
  it('registers an account with a hashed password and a hashed session token', () => {
    const { service, dir, accountsFile } = setup();
    try {
      const { account, token } = service.register('Aarav@Example.com', 'correct horse battery');
      expect(account.email).toBe('aarav@example.com');
      expect(account.passwordHash).toMatch(/^[a-f0-9]{128}$/);
      expect(account.passwordHash).not.toContain('correct horse battery');
      expect(token).toMatch(/^[a-f0-9]{64}$/);

      const raw = readFileSync(accountsFile, 'utf8');
      expect(raw).not.toContain(token);
      expect(raw).not.toContain('correct horse battery');
      expect(raw).toContain(account.workspaceId);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects weak passwords, bad emails and duplicate accounts', () => {
    const { service, dir } = setup();
    try {
      expect(() => service.register('not-an-email', 'longenoughpassword')).toThrow(AccountError);
      expect(() => service.register('a@b.co', 'short')).toThrow(/at least 8/);
      service.register('a@b.co', 'longenoughpassword');
      expect(() => service.register('a@b.co', 'anotherlongpassword')).toThrow(/already exists/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('logs in with the right password only', () => {
    const { service, dir } = setup();
    try {
      service.register('a@b.co', 'longenoughpassword');
      expect(() => service.login('a@b.co', 'wrongpassword')).toThrow(/incorrect/);
      expect(() => service.login('nobody@b.co', 'longenoughpassword')).toThrow(/incorrect/);
      const { token, account } = service.login('A@B.co', 'longenoughpassword');
      expect(service.authenticate(token)?.id).toBe(account.id);
      expect(service.authenticate('0'.repeat(64))).toBeNull();
      expect(service.authenticate(undefined)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ends a session on logout', () => {
    const { service, dir } = setup();
    try {
      const { token } = service.register('a@b.co', 'longenoughpassword');
      expect(service.authenticate(token)).not.toBeNull();
      service.logout(token);
      expect(service.authenticate(token)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives every account a separate memory workspace', () => {
    const { service, dir } = setup();
    try {
      const alice = service.register('alice@example.com', 'alicepassword1');
      const bob = service.register('bob@example.com', 'bobpassword123');

      const aliceEngine = service.engineFor(alice.account);
      const bobEngine = service.engineFor(bob.account);

      aliceEngine.addMemory({ content: 'I live in Mumbai.', category: 'location', subject: 'user.location' });

      expect(aliceEngine.state.memories).toHaveLength(1);
      expect(bobEngine.state.memories).toHaveLength(0);

      const bobAnswer = bobEngine.retrieve({ query: 'where do I live', agentId: 'owner' });
      expect(bobAnswer.results).toHaveLength(0);

      // Each workspace is a different file.
      expect(service.workspacePath(alice.account)).not.toBe(service.workspacePath(bob.account));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

import { describe, expect, it } from 'vitest';
import { MnemoEngine } from '../shared/engine';
import { SCHEMA_VERSION } from '../shared/types';
import { MnemoStore } from '../shared/store';
import {
  buildPassport,
  decryptPassport,
  encryptPassport,
  importPassport,
  previewImport,
} from '../shared/passport';

function engine(): MnemoEngine {
  const e = new MnemoEngine(MnemoStore.empty());
  e.seedAgents();
  return e;
}

describe('memory passport', () => {
  it('exports a versioned, checksummed package', () => {
    const source = engine();
    source.addMemory({ content: 'I always book window seats on trains.', category: 'preference' });
    const pkg = buildPassport(source);
    expect(pkg.kind).toBe('mnemo.memory.passport');
    expect(pkg.schemaVersion).toBe(SCHEMA_VERSION);
    expect(pkg.memories).toHaveLength(1);
    expect(pkg.checksum).toMatch(/^[0-9a-f]{16}$/);
    expect(pkg.memories[0].contentHash).toMatch(/^[0-9a-f]{16}$/);
    expect(pkg.agents.length).toBeGreaterThan(0);
  });

  it('imports into another instance and keeps the memory retrievable', async () => {
    const source = engine();
    source.addMemory({ content: 'I always book window seats on trains.', category: 'preference', subject: 'user.travel_preference' });
    const pkg = buildPassport(source);

    const target = engine();
    const report = await importPassport(target, pkg);
    expect(report.imported).toBe(1);
    const response = target.retrieve({ query: 'which seat do I book on trains', agentId: 'owner' });
    expect(response.results[0].memory.content).toContain('window seats');
  });

  it('skips duplicates on a second import', async () => {
    const source = engine();
    source.addMemory({ content: 'I always book window seats on trains.', category: 'preference' });
    const pkg = buildPassport(source);
    const target = engine();
    await importPassport(target, pkg);
    const second = await importPassport(target, pkg);
    expect(second.imported).toBe(0);
    expect(second.skipped).toBe(1);
  });

  it('previews without changing state', async () => {
    const source = engine();
    source.addMemory({ content: 'I keep my notes in Obsidian.', category: 'general' });
    const pkg = buildPassport(source);
    const target = engine();
    const preview = await previewImport(target, pkg);
    expect(preview.valid).toBe(true);
    expect(preview.add).toHaveLength(1);
    expect(target.state.memories).toHaveLength(0);
  });

  it('rejects an invalid package', async () => {
    const target = engine();
    const preview = await previewImport(target, { kind: 'something-else' });
    expect(preview.valid).toBe(false);
    expect(preview.errors.length).toBeGreaterThan(0);
    await expect(importPassport(target, { nope: true })).rejects.toThrow();
  });

  it('encrypts and decrypts a package with WebCrypto', async () => {
    const source = engine();
    source.addMemory({ content: 'I keep my notes in Obsidian.', category: 'general' });
    const pkg = buildPassport(source);
    const encrypted = await encryptPassport(pkg, 'correct horse battery');
    expect(encrypted.kind).toBe('mnemo.memory.passport.encrypted');
    expect(JSON.stringify(encrypted)).not.toContain('Obsidian');

    const decrypted = await decryptPassport(encrypted, 'correct horse battery');
    expect(decrypted.memories[0].content).toContain('Obsidian');

    await expect(decryptPassport(encrypted, 'wrong passphrase')).rejects.toThrow();
  });

  it('imports an encrypted package when the passphrase is given', async () => {
    const source = engine();
    source.addMemory({ content: 'I always book window seats on trains.', category: 'preference' });
    const pkg = buildPassport(source);
    const encrypted = await encryptPassport(pkg, 'passphrase-123');
    const target = engine();
    const report = await importPassport(target, encrypted, { passphrase: 'passphrase-123' });
    expect(report.imported).toBe(1);
  });
});

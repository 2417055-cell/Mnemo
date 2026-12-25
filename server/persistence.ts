/**
 * JSON file persistence for the memory store.
 * The store interface is deliberately small so a SQL or vector-backed
 * implementation can replace this file without touching the engine.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { EngineState } from '../shared/types';
import { MnemoStore } from '../shared/store';

export interface PersistenceOptions {
  filePath: string;
  debounceMs?: number;
}

export function loadState(filePath: string): EngineState | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as EngineState;
    if (!Array.isArray(parsed.memories)) return null;
    return parsed;
  } catch (error) {
    console.error('[mnemo] could not read the data file, starting empty:', (error as Error).message);
    return null;
  }
}

/** Flushers of every attached store, run when the process stops. */
const pendingFlushes = new Set<() => void>();
let exitBound = false;

function bindExitFlush(): void {
  if (exitBound) return;
  exitBound = true;
  const flushAll = (): void => {
    for (const flush of [...pendingFlushes]) flush();
  };
  // A write that is still waiting for the debounce must not be lost when the
  // server stops or exits, otherwise a restart shows an older memory state.
  process.once('exit', flushAll);
  const onSignal = (): void => {
    flushAll();
    process.exit(0);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
}

export function attachPersistence(store: MnemoStore, opts: PersistenceOptions): () => void {
  const filePath = resolve(opts.filePath);
  mkdirSync(dirname(filePath), { recursive: true });
  let timer: NodeJS.Timeout | null = null;
  let pending = false;

  const write = (): void => {
    pending = false;
    try {
      const tmp = `${filePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(store.state, null, 2), 'utf8');
      renameSync(tmp, filePath);
    } catch (error) {
      console.error('[mnemo] could not write the data file:', (error as Error).message);
    }
  };

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) write();
  };

  const unsubscribe = store.subscribe(() => {
    pending = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      write();
    }, opts.debounceMs ?? 250);
  });

  pendingFlushes.add(flush);
  bindExitFlush();

  return () => {
    pendingFlushes.delete(flush);
    unsubscribe();
    flush();
  };
}

export function readEnvFile(path = resolve('.env')): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentsFile } from '@principia/shared';

export interface ServerConfig {
  host: '127.0.0.1';
  port: number;
  dataDir: string;
  localDir: string;
  metaDir: string;
  papersDir: string;
  chatsDir: string;
  tokenPath: string;
  indexPath: string;
  agentsPath: string;
  readingProgressPath: string;
  syncStatePath: string;
  googleOAuthPath: string;
  taxonomyPath: string;
}

export const DEFAULT_AGENTS_FILE: AgentsFile = {
  defaultAgentId: 'codex',
  agents: [
    {
      id: 'codex',
      name: 'Codex (codex-acp)',
      command: 'npx',
      args: ['-y', '@agentclientprotocol/codex-acp'],
      env: {},
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      command: 'gemini',
      args: ['--acp'],
      env: {},
    },
    {
      id: 'agy',
      name: 'Antigravity (agy)',
      command: 'agy',
      args: ['acp'],
      env: {},
    },
  ],
};

export function resolveConfig(overrides?: { dataDir?: string; port?: number }): ServerConfig {
  const rawDir =
    overrides?.dataDir ??
    process.env.PRINCIPIA_DATA_DIR ??
    path.join(os.homedir(), 'PrincipiaLibrary');
  const dataDir = path.resolve(expandHomePath(rawDir));
  const port = overrides?.port ?? (Number(process.env.PRINCIPIA_PORT) || 4177);

  const localDir = path.join(dataDir, '.local');
  const metaDir = path.join(dataDir, '.meta');
  const papersDir = path.join(dataDir, 'papers');

  return {
    host: '127.0.0.1',
    port,
    dataDir,
    localDir,
    metaDir,
    papersDir,
    chatsDir: path.join(localDir, 'chats'),
    tokenPath: path.join(localDir, 'server-token'),
    indexPath: path.join(localDir, 'index.sqlite'),
    agentsPath: path.join(localDir, 'agents.json'),
    readingProgressPath: path.join(localDir, 'reading-progress.json'),
    syncStatePath: path.join(localDir, 'sync-state.json'),
    googleOAuthPath: path.join(localDir, 'google-oauth.json'),
    taxonomyPath: path.join(metaDir, 'taxonomy.json'),
  };
}

export function expandHomePath(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith(`~${path.sep}`)) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export async function ensureOrCreateServerToken(tokenPath: string): Promise<string> {
  try {
    const existing = (await fs.readFile(tokenPath, 'utf8')).trim();
    if (existing.length >= 32) {
      await fs.chmod(tokenPath, 0o600).catch(() => {});
      return existing;
    }
  } catch {
    // create new token below
  }

  const token = crypto.randomBytes(32).toString('hex');
  await fs.mkdir(path.dirname(tokenPath), { recursive: true });
  await fs.writeFile(tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.chmod(tokenPath, 0o600).catch(() => {});
  return token;
}

export function constantTimeTokenEquals(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

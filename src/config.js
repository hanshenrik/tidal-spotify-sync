import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const envFile = join(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const REDIRECT_URI = process.env.REDIRECT_URI || 'http://127.0.0.1:8888/callback';

export function clientId(service) {
  const key = `${service.toUpperCase()}_CLIENT_ID`;
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set. Copy .env.example to .env and fill it in (see README).`);
  return value;
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, data, { secret = false } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', secret ? { mode: 0o600 } : undefined);
  if (secret) chmodSync(file, 0o600);
}

export const TOKENS_FILE = join(ROOT, '.tokens.json');
export const CACHE_FILE = join(ROOT, '.cache', 'matches.json');

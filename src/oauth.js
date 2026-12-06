// OAuth 2 Authorization Code + PKCE for a locally run CLI, plus a small
// authenticated JSON fetch helper with token refresh and rate-limit retry.
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { REDIRECT_URI, TOKENS_FILE, clientId, readJson, writeJson } from './config.js';

const PROVIDERS = {
  spotify: {
    authorizeUrl: 'https://accounts.spotify.com/authorize',
    tokenUrl: 'https://accounts.spotify.com/api/token',
    scopes: [
      'playlist-read-private',
      'playlist-read-collaborative',
      'playlist-modify-private',
      'playlist-modify-public',
      'user-read-private',
    ],
  },
  tidal: {
    authorizeUrl: 'https://login.tidal.com/authorize',
    tokenUrl: 'https://auth.tidal.com/v1/oauth2/token',
    scopes: ['user.read', 'playlists.read', 'playlists.write', 'search.read'],
  },
};

const b64url = (buf) => buf.toString('base64url');

function saveTokens(service, body, previous = {}) {
  const all = readJson(TOKENS_FILE, {});
  all[service] = {
    access_token: body.access_token,
    // Providers may omit the refresh token on refresh; keep the old one then.
    refresh_token: body.refresh_token || previous.refresh_token,
    expires_at: Date.now() + (body.expires_in ?? 3600) * 1000,
  };
  writeJson(TOKENS_FILE, all, { secret: true });
  return all[service];
}

async function tokenRequest(service, params) {
  const res = await fetch(PROVIDERS[service].tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId(service), ...params }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${service} token request failed (${res.status}): ${text}`);
  return JSON.parse(text);
}

function waitForCallback(expectedState) {
  const redirect = new URL(REDIRECT_URI);
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url, REDIRECT_URI);
      if (url.pathname !== redirect.pathname) {
        res.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const ok = !error && code && url.searchParams.get('state') === expectedState;
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(ok ? 'Logged in. You can close this tab.' : `Login failed: ${error || 'bad state'}`);
      server.close();
      server.closeAllConnections();
      if (ok) resolve(code);
      else reject(new Error(`Login failed: ${error || 'state mismatch'}`));
    });
    server.on('error', reject);
    server.listen(Number(redirect.port) || 80, redirect.hostname);
  });
}

export async function login(service) {
  const provider = PROVIDERS[service];
  if (!provider) throw new Error(`Unknown service "${service}" (use spotify or tidal)`);
  const verifier = b64url(randomBytes(48));
  const state = b64url(randomBytes(16));
  const url = new URL(provider.authorizeUrl);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId(service),
    redirect_uri: REDIRECT_URI,
    scope: provider.scopes.join(' '),
    code_challenge_method: 'S256',
    code_challenge: b64url(createHash('sha256').update(verifier).digest()),
    state,
  });

  const callback = waitForCallback(state);
  console.log(`Opening your browser to log in to ${service}. If nothing opens, visit:\n${url}\n`);
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  spawn(opener, [url.toString()], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();

  const code = await callback;
  const body = await tokenRequest(service, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });
  saveTokens(service, body);
}

async function accessToken(service, { force = false } = {}) {
  const tokens = readJson(TOKENS_FILE, {})[service];
  if (!tokens) throw new Error(`Not logged in to ${service}. Run: node src/cli.js login ${service}`);
  if (!force && tokens.expires_at - Date.now() > 60_000) return tokens.access_token;
  if (!tokens.refresh_token) throw new Error(`${service} session expired. Run: node src/cli.js login ${service}`);
  let body;
  try {
    body = await tokenRequest(service, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
  } catch (err) {
    throw new Error(`${err.message}\nRun: node src/cli.js login ${service}`);
  }
  return saveTokens(service, body, tokens).access_token;
}

export class ApiError extends Error {
  constructor(service, method, url, status, body) {
    super(`${service} ${method} ${url} → ${status}: ${body.slice(0, 500)}`);
    this.status = status;
  }
}

/** Returns `api(method, pathOrUrl, { query, body })` → parsed JSON (or null). */
export function createApi(service, baseUrl, { contentType = 'application/json', accept = 'application/json' } = {}) {
  return async function api(method, path, { query, body } = {}) {
    const url = new URL(path.startsWith('http') ? path : baseUrl + path);
    for (const [key, value] of Object.entries(query ?? {})) {
      for (const v of [].concat(value)) if (v != null) url.searchParams.append(key, v);
    }
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${await accessToken(service)}`,
          Accept: accept,
          ...(body ? { 'Content-Type': contentType } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        await accessToken(service, { force: true });
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 6) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const wait = retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt;
        if (wait > 120_000) {
          throw new Error(`${service} rate limit: asked to wait ${Math.round(wait / 60000)} min. Try again later.`);
        }
        await sleep(wait + 250);
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new ApiError(service, method, url.pathname + url.search, res.status, text);
      try {
        return text ? JSON.parse(text) : null;
      } catch {
        return null;
      }
    }
  };
}

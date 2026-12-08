import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

const RTDB_ADMIN_AUTH_URL =
  'https://asistencia-eceme-2026-default-rtdb.firebaseio.com/asistencia_eceme_lxxix_2026_admin_auth.json';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 10;

interface StoredCredential {
  username: string;
  saltHex: string;
  hashHex: string;
  source: 'env' | 'remote';
}

interface TokenPayload {
  id: string;
  u: string;
  fp: string;
  exp: number;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const rateLimitStore = new Map<string, RateLimitEntry>();
const revokedTokenIds = new Set<string>();
const ephemeralFallbackKey = crypto.randomBytes(32);

function normalizeUsername(raw: string): string {
  return raw.trim().toUpperCase();
}

function hashPassword(password: string, salt: Buffer): Buffer {
  return crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function verifyPassword(password: string, saltHex: string, hashHex: string): boolean {
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const derived = hashPassword(password, salt);
    if (derived.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function credentialFingerprint(cred: StoredCredential): string {
  return crypto
    .createHash('sha256')
    .update(`${cred.username}:${cred.saltHex}:${cred.hashHex}`)
    .digest('hex')
    .slice(0, 24);
}

function getSigningKey(cred: StoredCredential | null): Buffer {
  const envSecret = process.env.AUTH_SESSION_SECRET?.trim() ?? '';
  if (envSecret.length >= 32) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  if (cred) {
    return crypto
      .createHash('sha256')
      .update(`eceme-lxxix-session:${cred.saltHex}:${cred.hashHex}`)
      .digest();
  }
  return ephemeralFallbackKey;
}

function createSignedToken(cred: StoredCredential): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload: TokenPayload = {
    id: crypto.randomBytes(16).toString('base64url'),
    u: cred.username,
    fp: credentialFingerprint(cred),
    exp: expiresAt,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningKey(cred))
    .update(payloadB64)
    .digest('base64url');
  return { token: `${payloadB64}.${sig}`, expiresAt };
}

function verifySignedToken(
  authHeader: string | undefined,
  cred: StoredCredential | null
): TokenPayload | null {
  if (!cred || !authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const rawToken = authHeader.slice(7).trim();
  const dotIndex = rawToken.indexOf('.');
  if (dotIndex <= 0 || dotIndex >= rawToken.length - 1) {
    return null;
  }
  const payloadB64 = rawToken.slice(0, dotIndex);
  const providedSig = rawToken.slice(dotIndex + 1);
  const expectedSig = crypto
    .createHmac('sha256', getSigningKey(cred))
    .update(payloadB64)
    .digest('base64url');

  const sigBufA = Buffer.from(providedSig);
  const sigBufB = Buffer.from(expectedSig);
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as Partial<TokenPayload>;
    if (
      typeof parsed.id !== 'string' ||
      typeof parsed.u !== 'string' ||
      typeof parsed.fp !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp <= Date.now() || revokedTokenIds.has(parsed.id)) {
      return null;
    }
    if (!constantTimeStringEqual(parsed.fp, credentialFingerprint(cred))) {
      return null;
    }
    return parsed as TokenPayload;
  } catch {
    return null;
  }
}

function loadEnvCredential(): StoredCredential | null {
  const envUser = process.env.ADMIN_PANEL_USER?.trim() ?? '';
  const envPassword = process.env.ADMIN_PANEL_PASSWORD ?? '';
  if (envUser.length >= 3 && envPassword.length >= 8) {
    const salt = crypto
      .createHash('sha256')
      .update(`eceme-env-salt:${normalizeUsername(envUser)}`)
      .digest()
      .subarray(0, 16);
    const hash = hashPassword(envPassword, salt);
    return {
      username: normalizeUsername(envUser),
      saltHex: salt.toString('hex'),
      hashHex: hash.toString('hex'),
      source: 'env',
    };
  }
  return null;
}

async function loadRemoteCredential(): Promise<StoredCredential | null> {
  try {
    const resp = await fetch(RTDB_ADMIN_AUTH_URL, {
      method: 'GET',
      cache: 'no-store',
    });
    if (!resp.ok) {
      return null;
    }
    const parsed = (await resp.json()) as Partial<StoredCredential> | null;
    if (
      parsed &&
      typeof parsed.username === 'string' &&
      parsed.username.length >= 3 &&
      typeof parsed.saltHex === 'string' &&
      parsed.saltHex.length === 32 &&
      typeof parsed.hashHex === 'string' &&
      parsed.hashHex.length === 128
    ) {
      return {
        username: normalizeUsername(parsed.username),
        saltHex: parsed.saltHex,
        hashHex: parsed.hashHex,
        source: 'remote',
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function saveRemoteCredential(username: string, password: string): Promise<StoredCredential> {
  const normalizedUser = normalizeUsername(username);
  const salt = crypto.randomBytes(16);
  const hash = hashPassword(password, salt);
  const record: StoredCredential = {
    username: normalizedUser,
    saltHex: salt.toString('hex'),
    hashHex: hash.toString('hex'),
    source: 'remote',
  };
  const resp = await fetch(RTDB_ADMIN_AUTH_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: record.username,
      saltHex: record.saltHex,
      hashHex: record.hashHex,
      updatedAt: new Date().toISOString(),
    }),
  });
  if (!resp.ok) {
    throw new Error(`RTDB_WRITE_${resp.status}`);
  }
  return record;
}

async function resolveActiveCredential(): Promise<StoredCredential | null> {
  const envCred = loadEnvCredential();
  if (envCred) return envCred;
  return await loadRemoteCredential();
}

function getClientKey(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function checkRateLimit(req: IncomingMessage, res: ServerResponse): boolean {
  const now = Date.now();
  const key = getClientKey(req);
  const entry = rateLimitStore.get(key);
  if (entry && entry.resetAt > now) {
    if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      sendJson(res, 429, {
        error: 'DEMASIADOS INTENTOS. ESPERE UNOS MINUTOS ANTES DE REINTENTAR.',
      });
      return false;
    }
    entry.count += 1;
  } else {
    rateLimitStore.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  }
  return true;
}

function resetRateLimit(req: IncomingMessage): void {
  rateLimitStore.delete(getClientKey(req));
}

function validateCredentialsPayload(body: unknown): { username: string; password: string } | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (typeof record.username !== 'string' || typeof record.password !== 'string') {
    return null;
  }
  const username = normalizeUsername(record.username);
  const password = record.password;
  if (username.length < 3 || username.length > 64) return null;
  if (!/^[A-Z0-9._-]+$/.test(username)) return null;
  if (password.length < 8 || password.length > 128) return null;
  return { username, password };
}

function sendJson(res: ServerResponse, statusCode: number, data: Record<string, unknown>): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: IncomingMessage & { body?: unknown }): Promise<unknown> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      try {
        return JSON.parse(req.body);
      } catch {
        return null;
      }
    }
    return req.body;
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 16384) {
      return null;
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

export default async function handler(
  req: IncomingMessage & { body?: unknown; query?: Record<string, string | string[]> },
  res: ServerResponse
): Promise<void> {
  const urlPath = new URL(req.url || '/', 'http://localhost').pathname;
  const segments = urlPath.split('/').filter(Boolean);
  const rawAction =
    (typeof req.query?.action === 'string' ? req.query.action : '') ||
    segments[segments.length - 1] ||
    '';
  const action = rawAction.toLowerCase();
  const method = (req.method || 'GET').toUpperCase();

  if (action === 'status' && method === 'GET') {
    const cred = await resolveActiveCredential();
    sendJson(res, 200, {
      configured: cred !== null,
      source: cred ? cred.source : null,
    });
    return;
  }

  if (action === 'setup' && method === 'POST') {
    if (!checkRateLimit(req, res)) return;
    const existing = await resolveActiveCredential();
    if (existing !== null) {
      sendJson(res, 409, {
        error: 'LAS CREDENCIALES DE ACCESO YA SE ENCUENTRAN CONFIGURADAS.',
      });
      return;
    }
    const body = await readJsonBody(req);
    const parsed = validateCredentialsPayload(body);
    if (!parsed) {
      sendJson(res, 400, {
        error:
          'USUARIO (MÍNIMO 3 CARACTERES, LETRAS O NÚMEROS) Y CONTRASEÑA (MÍNIMO 8 CARACTERES) SON OBLIGATORIOS.',
      });
      return;
    }
    const rawBody = body as Record<string, unknown>;
    if (
      typeof rawBody.confirmPassword !== 'string' ||
      !constantTimeStringEqual(parsed.password, rawBody.confirmPassword)
    ) {
      sendJson(res, 400, { error: 'LA CONFIRMACIÓN DE CONTRASEÑA NO COINCIDE.' });
      return;
    }
    try {
      const saved = await saveRemoteCredential(parsed.username, parsed.password);
      resetRateLimit(req);
      const session = createSignedToken(saved);
      sendJson(res, 201, {
        authenticated: true,
        username: saved.username,
        token: session.token,
        expiresAt: session.expiresAt,
      });
    } catch {
      sendJson(res, 500, {
        error: 'NO SE PUDO REGISTRAR EL ACCESO INICIAL. REINTENTE NUEVAMENTE.',
      });
    }
    return;
  }

  if (action === 'login' && method === 'POST') {
    if (!checkRateLimit(req, res)) return;
    const cred = await resolveActiveCredential();
    if (cred === null) {
      sendJson(res, 409, {
        error: 'DEBE CONFIGURAR EL ACCESO INICIAL ANTES DE INICIAR SESIÓN.',
        needsSetup: true,
      });
      return;
    }
    const body = await readJsonBody(req);
    const parsed = validateCredentialsPayload(body);
    if (!parsed) {
      sendJson(res, 401, { error: 'USUARIO O CONTRASEÑA INCORRECTOS.' });
      return;
    }
    const userMatches = constantTimeStringEqual(parsed.username, cred.username);
    const passwordMatches = verifyPassword(parsed.password, cred.saltHex, cred.hashHex);
    if (!userMatches || !passwordMatches) {
      sendJson(res, 401, { error: 'USUARIO O CONTRASEÑA INCORRECTOS.' });
      return;
    }
    resetRateLimit(req);
    const session = createSignedToken(cred);
    sendJson(res, 200, {
      authenticated: true,
      username: cred.username,
      token: session.token,
      expiresAt: session.expiresAt,
    });
    return;
  }

  if (action === 'me' && method === 'GET') {
    const cred = await resolveActiveCredential();
    const session = verifySignedToken(req.headers.authorization, cred);
    if (!session) {
      sendJson(res, 401, { authenticated: false });
      return;
    }
    sendJson(res, 200, {
      authenticated: true,
      username: session.u,
      expiresAt: session.exp,
    });
    return;
  }

  if (action === 'logout' && method === 'POST') {
    const cred = await resolveActiveCredential();
    const session = verifySignedToken(req.headers.authorization, cred);
    if (session) {
      revokedTokenIds.add(session.id);
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (action === 'change-password' && method === 'POST') {
    if (!checkRateLimit(req, res)) return;
    const cred = await resolveActiveCredential();
    const session = verifySignedToken(req.headers.authorization, cred);
    if (!session) {
      sendJson(res, 401, { error: 'SESIÓN DE ADMINISTRADOR NO VÁLIDA O EXPIRADA.' });
      return;
    }
    if (!cred) {
      sendJson(res, 409, { error: 'NO EXISTEN CREDENCIALES CONFIGURADAS.' });
      return;
    }
    if (cred.source === 'env') {
      sendJson(res, 409, {
        error:
          'LAS CREDENCIALES DE ADMINISTRADOR ESTÁN DEFINIDAS EN LAS VARIABLES DE ENTORNO DEL SERVIDOR.',
      });
      return;
    }
    const body = (await readJsonBody(req)) as Record<string, unknown> | null;
    if (
      !body ||
      typeof body.currentPassword !== 'string' ||
      typeof body.newPassword !== 'string' ||
      typeof body.confirmNewPassword !== 'string'
    ) {
      sendJson(res, 400, { error: 'COMPLETE TODOS LOS CAMPOS DE CONTRASEÑA.' });
      return;
    }
    if (!verifyPassword(body.currentPassword, cred.saltHex, cred.hashHex)) {
      sendJson(res, 401, { error: 'LA CONTRASEÑA ACTUAL ES INCORRECTA.' });
      return;
    }
    if (body.newPassword.length < 8 || body.newPassword.length > 128) {
      sendJson(res, 400, {
        error: 'LA NUEVA CONTRASEÑA DEBE TENER ENTRE 8 Y 128 CARACTERES.',
      });
      return;
    }
    if (!constantTimeStringEqual(body.newPassword, body.confirmNewPassword)) {
      sendJson(res, 400, { error: 'LA CONFIRMACIÓN DE LA NUEVA CONTRASEÑA NO COINCIDE.' });
      return;
    }
    try {
      const updated = await saveRemoteCredential(cred.username, body.newPassword);
      resetRateLimit(req);
      const refreshed = createSignedToken(updated);
      sendJson(res, 200, {
        ok: true,
        username: updated.username,
        token: refreshed.token,
        expiresAt: refreshed.expiresAt,
      });
    } catch {
      sendJson(res, 500, {
        error: 'NO SE PUDO ACTUALIZAR LA CONTRASEÑA DE ADMINISTRADOR. REINTENTE.',
      });
    }
    return;
  }

  sendJson(res, 404, { error: 'RUTA DE AUTENTICACIÓN NO ENCONTRADA.' });
}

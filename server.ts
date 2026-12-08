import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const CREDENTIALS_FILE = path.resolve(process.cwd(), '.auth-credentials.json');
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 10;

interface StoredCredential {
  username: string;
  saltHex: string;
  hashHex: string;
  source: 'env' | 'local';
}

interface SessionRecord {
  id: string;
  username: string;
  expiresAt: number;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const sessionSigningKey: Buffer =
  process.env.AUTH_SESSION_SECRET && process.env.AUTH_SESSION_SECRET.trim().length >= 32
    ? crypto.createHash('sha256').update(process.env.AUTH_SESSION_SECRET.trim()).digest()
    : crypto.randomBytes(32);

const activeSessions = new Map<string, SessionRecord>();
const rateLimitStore = new Map<string, RateLimitEntry>();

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

function loadEnvCredential(): StoredCredential | null {
  const envUser = process.env.ADMIN_PANEL_USER?.trim() ?? '';
  const envPassword = process.env.ADMIN_PANEL_PASSWORD ?? '';
  if (envUser.length >= 3 && envPassword.length >= 8) {
    const salt = crypto.randomBytes(16);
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

function loadLocalCredential(): StoredCredential | null {
  try {
    if (!fs.existsSync(CREDENTIALS_FILE)) {
      return null;
    }
    const raw = fs.readFileSync(CREDENTIALS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredCredential>;
    if (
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
        source: 'local',
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveLocalCredential(username: string, password: string): StoredCredential {
  const normalizedUser = normalizeUsername(username);
  const salt = crypto.randomBytes(16);
  const hash = hashPassword(password, salt);
  const record: StoredCredential = {
    username: normalizedUser,
    saltHex: salt.toString('hex'),
    hashHex: hash.toString('hex'),
    source: 'local',
  };
  fs.writeFileSync(
    CREDENTIALS_FILE,
    JSON.stringify(
      {
        username: record.username,
        saltHex: record.saltHex,
        hashHex: record.hashHex,
        createdAt: new Date().toISOString(),
      },
      null,
      2
    ),
    { mode: 0o600 }
  );
  return record;
}

let activeCredential: StoredCredential | null = loadEnvCredential() ?? loadLocalCredential();

function signSessionId(sessionId: string): string {
  const signature = crypto
    .createHmac('sha256', sessionSigningKey)
    .update(sessionId)
    .digest('base64url');
  return `${sessionId}.${signature}`;
}

function createSession(username: string): { token: string; expiresAt: number } {
  const id = crypto.randomBytes(24).toString('base64url');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  activeSessions.set(id, { id, username, expiresAt });
  return { token: signSessionId(id), expiresAt };
}

function verifyBearerToken(authHeader: string | undefined): SessionRecord | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const rawToken = authHeader.slice(7).trim();
  const dotIndex = rawToken.indexOf('.');
  if (dotIndex <= 0 || dotIndex >= rawToken.length - 1) {
    return null;
  }
  const sessionId = rawToken.slice(0, dotIndex);
  const providedSig = rawToken.slice(dotIndex + 1);
  const expectedSig = crypto
    .createHmac('sha256', sessionSigningKey)
    .update(sessionId)
    .digest('base64url');

  const sigBufA = Buffer.from(providedSig);
  const sigBufB = Buffer.from(expectedSig);
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return null;
  }

  const record = activeSessions.get(sessionId);
  if (!record) {
    return null;
  }
  if (record.expiresAt <= Date.now()) {
    activeSessions.delete(sessionId);
    return null;
  }
  return record;
}

function getClientKey(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(req: Request, res: Response, next: NextFunction): void {
  const now = Date.now();
  const key = getClientKey(req);
  const entry = rateLimitStore.get(key);

  if (entry && entry.resetAt > now) {
    if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'DEMASIADOS INTENTOS. ESPERE UNOS MINUTOS ANTES DE REINTENTAR.',
      });
      return;
    }
    entry.count += 1;
  } else {
    rateLimitStore.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  }
  next();
}

function resetRateLimit(req: Request): void {
  rateLimitStore.delete(getClientKey(req));
}

function validateCredentialsPayload(body: unknown): { username: string; password: string } | null {
  if (!body || typeof body !== 'object') {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (typeof record.username !== 'string' || typeof record.password !== 'string') {
    return null;
  }
  const username = normalizeUsername(record.username);
  const password = record.password;
  if (username.length < 3 || username.length > 64) {
    return null;
  }
  if (!/^[A-Z0-9._-]+$/.test(username)) {
    return null;
  }
  if (password.length < 8 || password.length > 128) {
    return null;
  }
  return { username, password };
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  function computeLiveAppVersion(): string {
    const hash = crypto.createHash('sha256');
    const sourceFiles = ['index.html', 'src/pwa.ts', 'src/exportLists.ts'];
    let hashedAny = false;
    for (const rel of sourceFiles) {
      const abs = path.resolve(process.cwd(), rel);
      if (fs.existsSync(abs)) {
        hash.update(fs.readFileSync(abs));
        hashedAny = true;
      }
    }
    if (!hashedAny) {
      const distHtml = path.resolve(process.cwd(), 'dist', 'index.html');
      if (fs.existsSync(distHtml)) {
        hash.update(fs.readFileSync(distHtml));
      }
    }
    return hash.digest('hex').slice(0, 12);
  }

  app.get('/api/version', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.json({ version: computeLiveAppVersion() });
  });

  app.use('/api/auth', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/auth/status', (_req: Request, res: Response) => {
    res.json({
      configured: activeCredential !== null,
      source: activeCredential ? activeCredential.source : null,
    });
  });

  app.post('/api/auth/setup', checkRateLimit, (req: Request, res: Response) => {
    if (activeCredential !== null) {
      res.status(409).json({
        error: 'LAS CREDENCIALES DE ACCESO YA SE ENCUENTRAN CONFIGURADAS.',
      });
      return;
    }

    const parsed = validateCredentialsPayload(req.body);
    if (!parsed) {
      res.status(400).json({
        error:
          'USUARIO (MÍNIMO 3 CARACTERES, LETRAS O NÚMEROS) Y CONTRASEÑA (MÍNIMO 8 CARACTERES) SON OBLIGATORIOS.',
      });
      return;
    }

    const rawBody = req.body as Record<string, unknown>;
    if (
      typeof rawBody.confirmPassword !== 'string' ||
      !constantTimeStringEqual(parsed.password, rawBody.confirmPassword)
    ) {
      res.status(400).json({
        error: 'LA CONFIRMACIÓN DE CONTRASEÑA NO COINCIDE.',
      });
      return;
    }

    try {
      activeCredential = saveLocalCredential(parsed.username, parsed.password);
      resetRateLimit(req);
      const session = createSession(activeCredential.username);
      res.status(201).json({
        authenticated: true,
        username: activeCredential.username,
        token: session.token,
        expiresAt: session.expiresAt,
      });
    } catch {
      res.status(500).json({
        error: 'NO SE PUDO REGISTRAR EL ACCESO INICIAL. REINTENTE NUEVAMENTE.',
      });
    }
  });

  app.post('/api/auth/login', checkRateLimit, (req: Request, res: Response) => {
    if (activeCredential === null) {
      res.status(409).json({
        error: 'DEBE CONFIGURAR EL ACCESO INICIAL ANTES DE INICIAR SESIÓN.',
        needsSetup: true,
      });
      return;
    }

    const parsed = validateCredentialsPayload(req.body);
    if (!parsed) {
      res.status(401).json({
        error: 'USUARIO O CONTRASEÑA INCORRECTOS.',
      });
      return;
    }

    const userMatches = constantTimeStringEqual(parsed.username, activeCredential.username);
    const passwordMatches = verifyPassword(
      parsed.password,
      activeCredential.saltHex,
      activeCredential.hashHex
    );

    if (!userMatches || !passwordMatches) {
      res.status(401).json({
        error: 'USUARIO O CONTRASEÑA INCORRECTOS.',
      });
      return;
    }

    resetRateLimit(req);
    const session = createSession(activeCredential.username);
    res.json({
      authenticated: true,
      username: activeCredential.username,
      token: session.token,
      expiresAt: session.expiresAt,
    });
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const session = verifyBearerToken(req.headers.authorization);
    if (!session) {
      res.status(401).json({ authenticated: false });
      return;
    }
    res.json({
      authenticated: true,
      username: session.username,
      expiresAt: session.expiresAt,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const session = verifyBearerToken(req.headers.authorization);
    if (session) {
      activeSessions.delete(session.id);
    }
    res.json({ ok: true });
  });

  app.post('/api/auth/change-password', checkRateLimit, (req: Request, res: Response) => {
    const session = verifyBearerToken(req.headers.authorization);
    if (!session) {
      res.status(401).json({ error: 'SESIÓN DE ADMINISTRADOR NO VÁLIDA O EXPIRADA.' });
      return;
    }
    if (!activeCredential) {
      res.status(409).json({ error: 'NO EXISTEN CREDENCIALES CONFIGURADAS.' });
      return;
    }
    if (activeCredential.source === 'env') {
      res.status(409).json({
        error:
          'LAS CREDENCIALES DE ADMINISTRADOR ESTÁN DEFINIDAS EN LAS VARIABLES DE ENTORNO DEL SERVIDOR.',
      });
      return;
    }

    const body = req.body as Record<string, unknown> | null;
    if (
      !body ||
      typeof body.currentPassword !== 'string' ||
      typeof body.newPassword !== 'string' ||
      typeof body.confirmNewPassword !== 'string'
    ) {
      res.status(400).json({ error: 'COMPLETE TODOS LOS CAMPOS DE CONTRASEÑA.' });
      return;
    }

    if (
      !verifyPassword(
        body.currentPassword,
        activeCredential.saltHex,
        activeCredential.hashHex
      )
    ) {
      res.status(401).json({ error: 'LA CONTRASEÑA ACTUAL ES INCORRECTA.' });
      return;
    }

    if (body.newPassword.length < 8 || body.newPassword.length > 128) {
      res.status(400).json({
        error: 'LA NUEVA CONTRASEÑA DEBE TENER ENTRE 8 Y 128 CARACTERES.',
      });
      return;
    }

    if (!constantTimeStringEqual(body.newPassword, body.confirmNewPassword)) {
      res.status(400).json({ error: 'LA CONFIRMACIÓN DE LA NUEVA CONTRASEÑA NO COINCIDE.' });
      return;
    }

    try {
      activeCredential = saveLocalCredential(activeCredential.username, body.newPassword);
      for (const [id] of activeSessions.entries()) {
        if (id !== session.id) {
          activeSessions.delete(id);
        }
      }
      resetRateLimit(req);
      res.json({ ok: true, username: activeCredential.username });
    } catch {
      res.status(500).json({
        error: 'NO SE PUDO ACTUALIZAR LA CONTRASEÑA DE ADMINISTRADOR. REINTENTE.',
      });
    }
  });

  // Periodic cleanup of expired sessions & rate-limit windows
  setInterval(() => {
    const now = Date.now();
    for (const [id, session] of activeSessions.entries()) {
      if (session.expiresAt <= now) {
        activeSessions.delete(id);
      }
    }
    for (const [key, entry] of rateLimitStore.entries()) {
      if (entry.resetAt <= now) {
        rateLimitStore.delete(key);
      }
    }
  }, 10 * 60 * 1000).unref();

  if (process.env.NODE_ENV !== 'production') {
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript');
      res.send(`
export class ErrorOverlay extends HTMLElement {}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(id) { return id; }
export function removeStyle(id) {
  const el = document.querySelector(\`style[data-vite-dev-id="\${id}"]\`);
  if (el) el.remove();
}
export function updateStyle(id, content) {
  let el = document.querySelector(\`style[data-vite-dev-id="\${id}"]\`);
  if (!el) {
    el = document.createElement('style');
    el.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(el);
  }
  el.textContent = content;
}
`);
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          const base = path.basename(filePath).toLowerCase();
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registersw.js' ||
            base === 'manifest.webmanifest' ||
            base.startsWith('workbox-')
          ) {
            res.setHeader(
              'Cache-Control',
              'no-store, no-cache, must-revalidate, proxy-revalidate'
            );
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader(
        'Cache-Control',
        'no-store, no-cache, must-revalidate, proxy-revalidate'
      );
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Servidor institucional activo en http://${HOST}:${PORT}`);
  });
}

startServer().catch((err: unknown) => {
  console.error('Error al iniciar el servidor:', err);
  process.exit(1);
});

require('dotenv').config();

const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
app.disable('x-powered-by');
// Hostinger Web/Cloud expects Node applications to listen on port 3000 unless
// its deployment environment injects another PORT value.
const rawPort = process.env.PORT || '3000';
const port = Number(rawPort);
const isProduction = process.env.NODE_ENV === 'production';
const REMEMBER_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const sessionSecret = process.env.SESSION_SECRET;
const adminSessionSecret = crypto.createHmac('sha256', sessionSecret || 'development-only-change-this-secret')
  .update('cascade-superadmin-session-v1').digest('hex');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`PORT must be an integer between 1 and 65535; received "${rawPort}"`);
}
if (isProduction && (!sessionSecret || sessionSecret.length < 32)) {
  throw new Error('SESSION_SECRET must contain at least 32 characters in production');
}
// A distributed example/placeholder must never become the live secret, even when it is long enough.
if (isProduction && /replace[_-]?me|change[_-]?me|gere-um-segredo|generate_a_unique/i.test(sessionSecret)) {
  throw new Error('SESSION_SECRET is still a placeholder value; set a unique random secret in the hosting panel');
}

const configuredDatabasePath = process.env.DATABASE_PATH || path.join('data', 'cascade.sqlite');
const databasePath = path.isAbsolute(configuredDatabasePath)
  ? configuredDatabasePath
  : path.resolve(__dirname, configuredDatabasePath);
let db;
try {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  // Fail early with a readable message if the (persistent) directory is not writable by this process.
  fs.accessSync(path.dirname(databasePath), fs.constants.R_OK | fs.constants.W_OK);
  db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  const enterpriseUnlimitedMigration = '2026-12-03-enterprise-unlimited-capabilities';
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE migration_key = ?').get(enterpriseUnlimitedMigration)) {
    db.transaction(() => {
      db.prepare(`UPDATE plan_catalog SET limits_json = ? WHERE plan_key = 'enterprise'`)
        .run(JSON.stringify({ workspaces_per_organization: null, projects_per_workspace: null, collaborators_per_workspace: null }));
      db.prepare('INSERT INTO schema_migrations (migration_key) VALUES (?)').run(enterpriseUnlimitedMigration);
    })();
  }
  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some(column => column.name === 'tree_layout')) {
    db.exec("ALTER TABLE users ADD COLUMN tree_layout TEXT NOT NULL DEFAULT 'vertical' CHECK (tree_layout IN ('vertical', 'horizontal'))");
  }
  if (!userColumns.some(column => column.name === 'admin_totp_secret')) db.exec('ALTER TABLE users ADD COLUMN admin_totp_secret TEXT');
  if (!userColumns.some(column => column.name === 'admin_totp_enabled')) db.exec('ALTER TABLE users ADD COLUMN admin_totp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (admin_totp_enabled IN (0, 1))');
  if (!userColumns.some(column => column.name === 'admin_totp_last_counter')) db.exec('ALTER TABLE users ADD COLUMN admin_totp_last_counter INTEGER NOT NULL DEFAULT 0');
  const workspaceColumns = db.prepare('PRAGMA table_info(workspaces)').all();
  const hasColumn = name => workspaceColumns.some(column => column.name === name);
  if (!hasColumn('organization_id')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_workspaces_organization ON workspaces(organization_id, created_at DESC)');
  if (!hasColumn('state_version')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN state_version INTEGER NOT NULL DEFAULT 1');
  }
  if (!hasColumn('updated_at')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN updated_at TEXT');
    db.exec("UPDATE workspaces SET updated_at = COALESCE(updated_at, datetime('now'))");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      state_json TEXT NOT NULL,
      changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (workspace_id, version)
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_versions_workspace
      ON workspace_versions(workspace_id, version DESC);
  `);
} catch (error) {
  console.error(`Could not open SQLite database at ${databasePath}:`, error);
  throw error;
}

class SQLiteSessionStore extends session.Store {
  constructor(database, tableName = 'sessions') {
    super();
    if (!['sessions', 'admin_sessions'].includes(tableName)) throw new Error('Invalid session table');
    this.tableName = tableName;
    this.getStatement = database.prepare(`SELECT session_json, expires_at FROM ${tableName} WHERE sid = ?`);
    this.setStatement = database.prepare(`
      INSERT INTO ${tableName} (sid, session_json, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET session_json = excluded.session_json, expires_at = excluded.expires_at
    `);
    this.touchStatement = database.prepare(`UPDATE ${tableName} SET expires_at = ? WHERE sid = ?`);
    this.destroyStatement = database.prepare(`DELETE FROM ${tableName} WHERE sid = ?`);
    this.deleteExpiredStatement = database.prepare(`DELETE FROM ${tableName} WHERE expires_at <= ?`);
  }

  get(sid, callback) {
    try {
      const row = this.getStatement.get(sid);
      if (!row) return callback(null, null);
      if (row.expires_at <= Date.now()) {
        this.destroyStatement.run(sid);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.session_json));
    } catch (error) {
      callback(error);
    }
  }

  set(sid, sessionData, callback) {
    try {
      const expiresAt = sessionData.cookie?.expires
        ? new Date(sessionData.cookie.expires).getTime()
        : Date.now() + (sessionData.cookie?.originalMaxAge || 7 * 24 * 60 * 60 * 1000);
      this.setStatement.run(sid, JSON.stringify(sessionData), expiresAt);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  touch(sid, sessionData, callback) {
    try {
      const expiresAt = sessionData.cookie?.expires
        ? new Date(sessionData.cookie.expires).getTime()
        : Date.now() + (sessionData.cookie?.originalMaxAge || 7 * 24 * 60 * 60 * 1000);
      this.touchStatement.run(expiresAt, sid);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  destroy(sid, callback) {
    try {
      this.destroyStatement.run(sid);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  clearExpired() {
    this.deleteExpiredStatement.run(Date.now());
  }
}

const sessionStore = new SQLiteSessionStore(db);
const adminSessionStore = new SQLiteSessionStore(db, 'admin_sessions');
const expiredSessionCleanup = setInterval(() => {
  sessionStore.clearExpired();
  adminSessionStore.clearExpired();
}, 60 * 60 * 1000);
expiredSessionCleanup.unref();

app.use(express.json({ limit: '5mb' }));
if (isProduction) app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  next();
});
const clientSessionMiddleware = session({
  name: 'cascade.sid',
  secret: sessionSecret || 'development-only-change-this-secret',
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    path: '/'
  }
});
const adminSessionMiddleware = session({
  name: 'cascade.admin.sid',
  secret: adminSessionSecret,
  store: adminSessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'strict',
    secure: isProduction,
    maxAge: 2 * 60 * 60 * 1000,
    path: '/'
  }
});
app.use((req, res, next) => {
  const adminSurface = req.path.startsWith('/superadmin') || req.path.startsWith('/api/superadmin') || req.path.startsWith('/api/admin');
  (adminSurface ? adminSessionMiddleware : clientSessionMiddleware)(req, res, next);
});

function publicUser(row) {
  return row ? { id: row.id, name: row.name, email: row.email, globalRole: row.global_role } : null;
}

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Authentication required' });
  next();
}

function requireGlobalAdmin(req, res, next) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId);
  if (!user || user.global_role !== 'admin') return res.status(403).json({ error: 'Global administrator access required' });
  if (!user.admin_totp_enabled || req.session.adminMfaAuthenticated !== true) {
    return res.status(403).json({ code: 'SUPERADMIN_MFA_REQUIRED', error: 'Complete Superadmin multi-factor authentication first' });
  }
  next();
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buffer) {
  let bits = '';
  for (const byte of buffer) bits += byte.toString(2).padStart(8, '0');
  let result = '';
  for (let i = 0; i < bits.length; i += 5) result += BASE32_ALPHABET[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return result;
}
function base32Decode(value) {
  const bits = String(value).replace(/=+$/g, '').toUpperCase().split('').map(c => {
    const i = BASE32_ALPHABET.indexOf(c);
    if (i < 0) throw new Error('Invalid base32 secret');
    return i.toString(2).padStart(5, '0');
  }).join('');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
function encryptAdminSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(adminSessionSecret, 'hex'), iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${encrypted.toString('base64url')}`;
}
function decryptAdminSecret(value) {
  const [version, iv, tag, encrypted] = String(value || '').split(':');
  if (version !== 'v1' || !iv || !tag || !encrypted) throw new Error('Invalid encrypted TOTP secret');
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(adminSessionSecret, 'hex'), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64url')), decipher.final()]).toString('utf8');
}
function totpCounterForCode(secret, suppliedCode, lastCounter = -1) {
  if (!/^\d{6}$/.test(String(suppliedCode || ''))) return null;
  const current = Math.floor(Date.now() / 30000);
  for (const counter of [current - 1, current, current + 1]) {
    if (counter <= lastCounter) continue;
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(counter));
    const digest = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const binary = ((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) |
      ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff);
    if (String(binary % 1_000_000).padStart(6, '0') === String(suppliedCode)) return counter;
  }
  return null;
}

function membership(workspaceId, userId) {
  return db.prepare(
    'SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?'
  ).get(workspaceId, userId);
}

function organizationMembership(organizationId, userId) {
  return db.prepare(
    'SELECT * FROM organization_members WHERE organization_id = ? AND user_id = ?'
  ).get(organizationId, userId);
}

function workspaceScope(workspaceId) {
  return db.prepare(`
    SELECT w.id, w.organization_id AS organizationId, o.status AS organizationStatus
    FROM workspaces w LEFT JOIN organizations o ON o.id = w.organization_id WHERE w.id = ?
  `).get(workspaceId);
}

function canRead(req, workspaceId) {
  const scope = workspaceScope(workspaceId);
  if (!scope) return false;
  const member = membership(workspaceId, req.session.userId);
  if (!scope.organizationId) return !!member;
  const organizationMember = organizationMembership(scope.organizationId, req.session.userId);
  if (!organizationMember) return false;
  return true;
}

function canWrite(req, workspaceId) {
  const scope = workspaceScope(workspaceId);
  if (!scope || scope.organizationStatus === 'suspended') return false;
  const member = membership(workspaceId, req.session.userId);
  if (!scope.organizationId) return !!member && member.role !== 'viewer';
  const organizationMember = organizationMembership(scope.organizationId, req.session.userId);
  if (!organizationMember) return false;
  return ['owner', 'admin', 'editor'].includes(organizationMember.role);
}

function canManage(req, workspaceId) {
  const scope = workspaceScope(workspaceId);
  if (!scope || scope.organizationStatus === 'suspended') return false;
  const member = membership(workspaceId, req.session.userId);
  if (!scope.organizationId) return !!member && ['owner', 'admin'].includes(member.role);
  const organizationMember = organizationMembership(scope.organizationId, req.session.userId);
  if (!organizationMember) return false;
  return ['owner', 'admin'].includes(organizationMember.role) || (!!member && ['owner', 'admin'].includes(member.role));
}

const FREE_LIMIT_KEYS = ['workspaces_per_owner', 'workspaces_per_organization', 'projects_per_workspace', 'collaborators_per_workspace'];
function freeLimits() {
  const rows = db.prepare("SELECT resource, max_value AS maxValue FROM plan_limits WHERE plan = 'free'").all();
  return Object.fromEntries(rows.map(row => [row.resource, row.maxValue]));
}
function limitsForPlan(planKey = 'free') {
  if (planKey === 'free') return freeLimits();
  const plan = db.prepare('SELECT limits_json FROM plan_catalog WHERE plan_key = ? AND active = 1').get(planKey);
  if (!plan) return freeLimits();
  try { return { ...freeLimits(), ...JSON.parse(plan.limits_json) }; } catch (_) { return freeLimits(); }
}
function limitsForWorkspace(workspaceId) {
  const scope = workspaceScope(workspaceId);
  if (!scope?.organizationId) return freeLimits();
  const subscription = db.prepare('SELECT plan_key AS planKey FROM organization_subscriptions WHERE organization_id = ?').get(scope.organizationId);
  return limitsForPlan(subscription?.planKey || 'free');
}
function freeLimitReached(res, resource, current, maximum) {
  return res.status(403).json({
    code: 'FREE_LIMIT_REACHED', resource, current, maximum,
    error: `Free limit reached for ${resource.replaceAll('_', ' ')} (${maximum}). Existing data remains available; remove items or contact your administrator about plan options.`
  });
}
function isLimitReached(current, maximum) {
  return Number.isFinite(maximum) && current >= maximum;
}
function workspaceProjectGrowthExceeded(currentStateJson, nextState, maximum) {
  if (!Number.isFinite(maximum)) return false;
  const currentCount = JSON.parse(currentStateJson).projects?.length || 0;
  return nextState.projects.length > Math.max(currentCount, maximum);
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(error => error ? reject(error) : resolve());
  });
}

function configureClientSession(req, rememberMe) {
  req.session.keepSignedIn = rememberMe === true;
  if (req.session.keepSignedIn) req.session.cookie.maxAge = REMEMBER_SESSION_MS;
}

app.get('/healthz', (req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok' });
  } catch (error) {
    console.error('Health check failed:', error);
    res.status(503).json({ status: 'error' });
  }
});

app.get('/readyz', (req, res) => {
  try {
    const database = db.prepare('PRAGMA integrity_check').get();
    if (!database || database.integrity_check !== 'ok') throw new Error('SQLite integrity check failed');
    res.json({ status: 'ready', database: 'ok' });
  } catch (error) {
    console.error('Readiness check failed:', error);
    res.status(503).json({ status: 'not_ready', database: 'error' });
  }
});

app.post('/api/auth/register', async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (name.length < 2) return res.status(400).json({ error: 'Name must contain at least 2 characters' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Invalid email address' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must contain at least 8 characters' });

  const passwordHash = await bcrypt.hash(password, 12);
  let userId;
  try {
    userId = db.transaction(() => {
      // Registration is public; never grant global privileges based on registration order
      // or an unverified email address. Bootstrap global administrators out of band.
      const result = db.prepare(
        'INSERT INTO users (name, email, password_hash, global_role) VALUES (?, ?, ?, ?)'
      ).run(name, email, passwordHash, 'user');

      const newUserId = Number(result.lastInsertRowid);
      const workspace = db.prepare(
        'INSERT INTO workspaces (name, owner_id) VALUES (?, ?)'
      ).run(`${name}'s Workspace`, newUserId);
      db.prepare(
        'INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)'
      ).run(workspace.lastInsertRowid, newUserId, 'owner');
      return newUserId;
    })();
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'Email is already registered' });
    }
    throw error;
  }

  await regenerateSession(req);
  req.session.userId = userId;
  configureClientSession(req, req.body?.rememberMe === true);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  res.status(201).json({ user: publicUser(user) });
});

app.post('/api/auth/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  await regenerateSession(req);
  req.session.userId = user.id;
  configureClientSession(req, req.body?.rememberMe === true);
  res.json({ user: publicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(error => {
    if (error) return res.status(500).json({ error: 'Could not end session' });
    res.clearCookie('cascade.sid', {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction
    });
    res.json({ ok: true });
  });
});

app.get('/api/me', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId);
  res.json({ user: publicUser(user), preferences: { treeLayout: user.tree_layout || 'vertical' } });
});
app.post('/api/auth/change-password', requireAuth, async (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  const confirmPassword = String(req.body?.confirmPassword || '');
  if (newPassword.length < 8 || newPassword.length > 128) {
    return res.status(400).json({ error: 'New password must contain 8 to 128 characters' });
  }
  if (newPassword !== confirmPassword) return res.status(400).json({ error: 'New passwords do not match' });
  const user = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(req.session.userId);
  if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  if (await bcrypt.compare(newPassword, user.password_hash)) {
    return res.status(400).json({ error: 'Choose a password different from the current password' });
  }
  const keepSignedIn = req.session.keepSignedIn === true;
  const passwordHash = await bcrypt.hash(newPassword, 12);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, user.id);

  // Revoke every client session, then issue a fresh session to the verified user.
  const deleteSession = db.prepare('DELETE FROM sessions WHERE sid = ?');
  for (const row of db.prepare('SELECT sid, session_json FROM sessions').all()) {
    try {
      if (JSON.parse(row.session_json).userId === user.id) deleteSession.run(row.sid);
    } catch (_) { /* Leave unreadable session records for normal expiry cleanup. */ }
  }
  await regenerateSession(req);
  req.session.userId = user.id;
  configureClientSession(req, keepSignedIn);
  res.json({ ok: true, sessionsRevoked: true });
});
app.patch('/api/me/preferences', requireAuth, (req, res) => {
  const treeLayout = req.body?.treeLayout;
  if (!['vertical', 'horizontal'].includes(treeLayout)) {
    return res.status(400).json({ error: 'treeLayout must be vertical or horizontal' });
  }
  db.prepare('UPDATE users SET tree_layout = ? WHERE id = ?').run(treeLayout, req.session.userId);
  res.json({ preferences: { treeLayout } });
});

app.get('/api/workspaces', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT w.*, CASE WHEN wm.role IS NOT NULL THEN wm.role
                     WHEN om.role = 'owner' THEN 'owner' WHEN om.role = 'admin' THEN 'admin'
                     WHEN om.role = 'editor' THEN 'member' WHEN om.role = 'reader' THEN 'viewer' END AS membership_role,
           (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = w.id) AS member_count
    FROM workspaces w
    LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ?
    LEFT JOIN organization_members om ON om.organization_id = w.organization_id AND om.user_id = ?
    WHERE wm.user_id IS NOT NULL OR om.user_id IS NOT NULL
    ORDER BY w.created_at DESC
  `).all(req.session.userId, req.session.userId);
  res.json({
    workspaces: rows.map(row => ({
      id: row.id,
      name: row.name,
      organizationId: row.organization_id,
      role: row.membership_role || 'admin',
      memberCount: row.member_count
    }))
  });
});

app.post('/api/workspaces', requireAuth, (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name || name.length > 80) return res.status(400).json({ error: 'Workspace name must be between 1 and 80 characters' });
  const result = db.transaction(() => {
    const maximum = freeLimits().workspaces_per_owner;
    const current = db.prepare('SELECT COUNT(*) AS count FROM workspaces WHERE owner_id = ? AND organization_id IS NULL').get(req.session.userId).count;
    if (current >= maximum) return { limited: true, current, maximum };
    const result = db.prepare('INSERT INTO workspaces (name, owner_id) VALUES (?, ?)')
      .run(name, req.session.userId);
    db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)')
      .run(result.lastInsertRowid, req.session.userId, 'owner');
    return { id: Number(result.lastInsertRowid) };
  })();
  if (result.limited) return freeLimitReached(res, 'workspaces_per_owner', result.current, result.maximum);
  res.status(201).json({ id: result.id, name, role: 'owner' });
});

app.patch('/api/workspaces/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const workspace = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(id);
  if (!workspace) return res.status(404).json({ error: 'Workspace not found' });
  if (!canManage(req, id)) return res.status(403).json({ error: 'Workspace management access required' });
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 80) return res.status(400).json({ error: 'Workspace name must be between 1 and 80 characters' });
  db.prepare("UPDATE workspaces SET name = ?, updated_at = datetime('now') WHERE id = ?").run(name, id);
  res.json({ id, name });
});

app.post('/api/workspaces/:id/duplicate', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const source = db.prepare('SELECT name, state_json, organization_id AS organizationId FROM workspaces WHERE id = ?').get(id);
  if (!source) return res.status(404).json({ error: 'Workspace not found' });
  if (!canManage(req, id)) return res.status(403).json({ error: 'Workspace management access required' });
  const requestedName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const name = requestedName || `Copy of ${source.name}`;
  if (name.length > 80) return res.status(400).json({ error: 'Workspace name must be between 1 and 80 characters' });
  const result = db.transaction(() => {
    const limits = limitsForWorkspace(id);
    const maximum = source.organizationId
      ? limits.workspaces_per_organization
      : freeLimits().workspaces_per_owner;
    const current = source.organizationId
      ? db.prepare('SELECT COUNT(*) AS count FROM workspaces WHERE organization_id = ?').get(source.organizationId).count
      : db.prepare('SELECT COUNT(*) AS count FROM workspaces WHERE owner_id = ? AND organization_id IS NULL').get(req.session.userId).count;
    if (isLimitReached(current, maximum)) return { limited: true, resource: source.organizationId ? 'workspaces_per_organization' : 'workspaces_per_owner', current, maximum };
    const projectMaximum = limits.projects_per_workspace;
    const copiedProjects = JSON.parse(source.state_json).projects?.length || 0;
    if (Number.isFinite(projectMaximum) && copiedProjects > projectMaximum) {
      return { limited: true, resource: 'projects_per_workspace', current: copiedProjects, maximum: projectMaximum };
    }
    const result = db.prepare(`
      INSERT INTO workspaces (name, owner_id, organization_id, state_json, state_version, updated_at)
      VALUES (?, ?, ?, ?, 1, datetime('now'))
    `).run(name, req.session.userId, source.organizationId, source.state_json);
    const newId = Number(result.lastInsertRowid);
    db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)')
      .run(newId, req.session.userId, 'owner');
    return { id: newId };
  })();
  if (result.limited) return freeLimitReached(res, result.resource || 'workspaces_per_owner', result.current, result.maximum);
  res.status(201).json({ id: result.id, name, role: 'owner' });
});

app.delete('/api/workspaces/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const workspace = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(id);
  if (!workspace) return res.status(404).json({ error: 'Workspace not found' });
  if (!canManage(req, id)) return res.status(403).json({ error: 'Workspace management access required' });
  db.prepare('DELETE FROM workspaces WHERE id = ?').run(id);
  res.json({ ok: true, id });
});

app.get('/api/workspaces/:id/state', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!canRead(req, id)) return res.status(403).json({ error: 'No access to this workspace' });
  const row = db.prepare('SELECT state_json, state_version, updated_at FROM workspaces WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Workspace not found' });
  const state = JSON.parse(row.state_json);
  res.setHeader('ETag', `W/"workspace-${id}-${row.state_version}"`);
  res.json({ ...state, _meta: { version: row.state_version, updatedAt: row.updated_at } });
});

app.put('/api/workspaces/:id/state', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!canWrite(req, id)) return res.status(403).json({ error: 'You do not have edit permission' });
  const workspace = db.prepare('SELECT id, state_json, state_version FROM workspaces WHERE id = ?').get(id);
  if (!workspace) return res.status(404).json({ error: 'Workspace not found' });
  const ifMatch = req.headers['if-match'];
  const matchVersion = ifMatch ? String(ifMatch).match(/(\d+)\"?$/) : null;
  const expectedVersion = req.body?.expectedVersion ?? (matchVersion ? Number(matchVersion[1]) : null);
  const { expectedVersion: ignoredExpectedVersion, ...nextState } = req.body || {};
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) ||
      !Array.isArray(nextState.projects) ||
      !(nextState.activeTitle === null || typeof nextState.activeTitle === 'string') ||
      typeof nextState.showHidden !== 'boolean') {
    return res.status(400).json({ error: 'Invalid workspace state' });
  }
  const stateJson = JSON.stringify(nextState);
  if (Buffer.byteLength(stateJson, 'utf8') > 2_000_000) {
    return res.status(413).json({ error: 'Workspace state is too large' });
  }
  if (expectedVersion === null || expectedVersion === undefined) {
    return res.status(428).json({ error: 'Expected workspace version is required' });
  }
  if (!Number.isSafeInteger(Number(expectedVersion)) || Number(expectedVersion) < 1) {
    return res.status(400).json({ error: 'Invalid expected workspace version' });
  }
  const result = db.transaction(() => {
    const current = db.prepare('SELECT state_json, state_version FROM workspaces WHERE id = ?').get(id);
    if (Number(expectedVersion) !== current.state_version) {
      return { conflict: true, currentVersion: current.state_version };
    }
    const maximum = limitsForWorkspace(id).projects_per_workspace;
    if (workspaceProjectGrowthExceeded(current.state_json, nextState, maximum)) {
      return { limited: true, current: JSON.parse(current.state_json).projects?.length || 0, maximum };
    }
    const nextVersion = current.state_version + 1;
    const updatedAt = new Date().toISOString();
    db.prepare('UPDATE workspaces SET state_json = ?, state_version = ?, updated_at = ? WHERE id = ?')
      .run(stateJson, nextVersion, updatedAt, id);
    db.prepare(`
      INSERT INTO workspace_versions (workspace_id, version, state_json, changed_by, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, nextVersion, stateJson, req.session.userId, updatedAt);
    return { conflict: false, version: nextVersion, updatedAt };
  })();
  if (result.conflict) {
    return res.status(409).json({ error: 'Workspace changed elsewhere', currentVersion: result.currentVersion });
  }
  if (result.limited) return freeLimitReached(res, 'projects_per_workspace', result.current, result.maximum);
  res.json({ ok: true, version: result.version, updatedAt: result.updatedAt });
});

app.get('/api/workspaces/:id/export', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!canRead(req, id)) return res.status(403).json({ error: 'No access to this workspace' });
  const workspace = db.prepare('SELECT id, name, state_json, state_version, updated_at FROM workspaces WHERE id = ?').get(id);
  if (!workspace) return res.status(404).json({ error: 'Workspace not found' });
  res.json({
    format: 'cascade-workspace',
    version: 1,
    exportedAt: new Date().toISOString(),
    workspace: { id: workspace.id, name: workspace.name },
    stateVersion: workspace.state_version,
    updatedAt: workspace.updated_at,
    state: JSON.parse(workspace.state_json)
  });
});

app.get('/api/workspaces/:id/versions', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!canRead(req, id)) return res.status(403).json({ error: 'No access to this workspace' });
  const versions = db.prepare(`
    SELECT version, changed_by AS changedBy, created_at AS createdAt,
           length(state_json) AS size
    FROM workspace_versions
    WHERE workspace_id = ?
    ORDER BY version DESC
    LIMIT 50
  `).all(id);
  res.json({ versions });
});

app.get('/api/workspaces/:id/versions/:version', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const version = Number(req.params.version);
  if (!canRead(req, id)) return res.status(403).json({ error: 'No access to this workspace' });
  const snapshot = db.prepare(`
    SELECT version, state_json, changed_by AS changedBy, created_at AS createdAt
    FROM workspace_versions WHERE workspace_id = ? AND version = ?
  `).get(id, version);
  if (!snapshot) return res.status(404).json({ error: 'Workspace version not found' });
  res.json({ ...snapshot, state: JSON.parse(snapshot.state_json) });
});

app.post('/api/workspaces/:id/versions/:version/restore', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const version = Number(req.params.version);
  if (!canWrite(req, id)) return res.status(403).json({ error: 'You do not have edit permission' });
  const expectedVersion = Number(req.body?.expectedVersion);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return res.status(428).json({ error: 'Expected workspace version is required' });
  }
  const snapshot = db.prepare('SELECT state_json FROM workspace_versions WHERE workspace_id = ? AND version = ?')
    .get(id, version);
  if (!snapshot) return res.status(404).json({ error: 'Workspace version not found' });
  const result = db.transaction(() => {
    const current = db.prepare('SELECT state_json, state_version FROM workspaces WHERE id = ?').get(id);
    if (!current) return { missing: true };
    if (current.state_version !== expectedVersion) return { conflict: true, currentVersion: current.state_version };
    const maximum = limitsForWorkspace(id).projects_per_workspace;
    const restoredState = JSON.parse(snapshot.state_json);
    if (workspaceProjectGrowthExceeded(current.state_json, restoredState, maximum)) {
      return { limited: true, current: JSON.parse(current.state_json).projects?.length || 0, maximum };
    }
    const nextVersion = current.state_version + 1;
    const updatedAt = new Date().toISOString();
    db.prepare('UPDATE workspaces SET state_json = ?, state_version = ?, updated_at = ? WHERE id = ?')
      .run(snapshot.state_json, nextVersion, updatedAt, id);
    db.prepare(`
      INSERT INTO workspace_versions (workspace_id, version, state_json, changed_by, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, nextVersion, snapshot.state_json, req.session.userId, updatedAt);
    return { version: nextVersion, updatedAt };
  })();
  if (result?.missing) return res.status(404).json({ error: 'Workspace not found' });
  if (result?.conflict) return res.status(409).json({ error: 'Workspace changed elsewhere', currentVersion: result.currentVersion });
  if (result?.limited) return freeLimitReached(res, 'projects_per_workspace', result.current, result.maximum);
  res.json({ ok: true, restoredFrom: version, ...result });
});

app.get('/api/workspaces/:id/members', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!canManage(req, id)) return res.status(403).json({ error: 'Workspace management access required' });
  const members = db.prepare(`
    SELECT u.id, u.name, u.email, wm.role
    FROM workspace_members wm
    JOIN users u ON u.id = wm.user_id
    WHERE wm.workspace_id = ?
    ORDER BY u.name
  `).all(id);
  res.json({ members });
});

app.post('/api/workspaces/:id/members', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!canManage(req, id)) return res.status(403).json({ error: 'Workspace management access required' });
  const email = String(req.body.email || '').trim().toLowerCase();
  const role = String(req.body.role || 'member');
  if (!['admin', 'member', 'viewer'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
  const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (!user) return res.status(404).json({ error: 'No user found with that email' });
  const existing = membership(id, user.id);
  const result = db.transaction(() => {
    if (!existing) {
      const maximum = limitsForWorkspace(id).collaborators_per_workspace;
      const current = db.prepare(`
        SELECT COUNT(*) AS count FROM workspace_members wm
        JOIN workspaces w ON w.id = wm.workspace_id
        WHERE wm.workspace_id = ? AND wm.user_id <> w.owner_id
      `).get(id).count;
      const pending = db.prepare(`
        SELECT COUNT(*) AS count FROM workspace_invites
        WHERE workspace_id = ? AND used_at IS NULL AND expires_at > ?
      `).get(id, new Date().toISOString()).count;
      if (isLimitReached(current + pending, maximum)) return { limited: true, current: current + pending, maximum };
      db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)')
        .run(id, user.id, role);
    } else {
      db.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?')
        .run(role, id, user.id);
    }
    return { ok: true };
  })();
  if (result.limited) return freeLimitReached(res, 'collaborators_per_workspace', result.current, result.maximum);
  res.json({ ok: true });
});

app.post('/api/workspaces/:id/invites', requireAuth, (req, res) => {
  const workspaceId = Number(req.params.id);
  const workspace = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(workspaceId);
  if (!workspace) return res.status(404).json({ error: 'Workspace not found' });

  const requestedRole = String(req.body.role || 'member');
  const roleAliases = { editor: 'member', reader: 'viewer' };
  const role = roleAliases[requestedRole] || requestedRole;
  if (!['admin', 'member', 'viewer'].includes(role)) {
    return res.status(400).json({ error: 'Role must be admin, editor, or reader' });
  }
  const member = membership(workspaceId, req.session.userId);
  const rank = { viewer: 0, member: 1, admin: 2, owner: 3 };
  const scope = workspaceScope(workspaceId);
  const orgRole = scope?.organizationId ? organizationMembership(scope.organizationId, req.session.userId)?.role : null;
  const inviterRole = orgRole === 'owner' ? 'owner' : orgRole === 'admin' ? 'admin' : member?.role;
  if (!inviterRole) return res.status(403).json({ error: 'Workspace membership required to invite users' });
  if (rank[role] > rank[inviterRole]) {
    return res.status(403).json({ error: 'You cannot invite users with a higher role than your own' });
  }
  {
    const maximum = limitsForWorkspace(workspaceId).collaborators_per_workspace;
    const active = db.prepare(`
      SELECT COUNT(*) AS count FROM workspace_members wm
      JOIN workspaces w ON w.id = wm.workspace_id
      WHERE wm.workspace_id = ? AND wm.user_id <> w.owner_id
    `).get(workspaceId).count;
    const pending = db.prepare(`
      SELECT COUNT(*) AS count FROM workspace_invites
      WHERE workspace_id = ? AND used_at IS NULL AND expires_at > ?
    `).get(workspaceId, new Date().toISOString()).count;
    if (isLimitReached(active + pending, maximum)) return freeLimitReached(res, 'collaborators_per_workspace', active + pending, maximum);
  }

  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO workspace_invites (workspace_id, invited_by, token, role, expires_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(workspaceId, req.session.userId, token, role, expiresAt);
  res.status(201).json({ token, role, expiresAt });
});

app.get('/api/invites/:token', (req, res) => {
  const invite = db.prepare(`
    SELECT wi.workspace_id AS workspaceId, wi.role, wi.expires_at AS expiresAt,
           wi.used_at AS usedAt, w.name AS workspaceName
    FROM workspace_invites wi
    JOIN workspaces w ON w.id = wi.workspace_id
    WHERE wi.token = ?
  `).get(req.params.token);
  if (!invite) return res.status(404).json({ error: 'Invitation not found' });
  if (invite.usedAt) return res.status(410).json({ error: 'Invitation has already been used' });
  if (Date.parse(invite.expiresAt) <= Date.now()) {
    return res.status(410).json({ error: 'Invitation has expired' });
  }
  res.json({
    workspaceName: invite.workspaceName,
    role: invite.role,
    expiresAt: invite.expiresAt
  });
});

app.get('/api/workspaces/:id/invites', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!canManage(req, id)) return res.status(403).json({ error: 'Workspace management access required' });
  const invites = db.prepare(`
    SELECT id, role, token, expires_at AS expiresAt, created_at AS createdAt
    FROM workspace_invites
    WHERE workspace_id = ? AND used_at IS NULL AND expires_at > ?
    ORDER BY created_at DESC
  `).all(id, new Date().toISOString());
  res.json({ invites });
});

app.delete('/api/workspaces/:id/invites/:inviteId', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const inviteId = Number(req.params.inviteId);
  if (!canManage(req, id)) return res.status(403).json({ error: 'Workspace management access required' });
  const result = db.prepare('DELETE FROM workspace_invites WHERE id = ? AND workspace_id = ? AND used_at IS NULL').run(inviteId, id);
  if (!result.changes) return res.status(404).json({ error: 'Active invitation not found' });
  res.json({ ok: true });
});

app.post('/api/invites/:token/accept', requireAuth, (req, res) => {
  const acceptInvite = db.transaction(() => {
    const invite = db.prepare(`
      SELECT id, workspace_id AS workspaceId, role, expires_at AS expiresAt, used_at AS usedAt
      FROM workspace_invites
      WHERE token = ?
    `).get(req.params.token);
    if (!invite) return { error: 'Invitation not found', status: 404 };
    if (invite.usedAt) return { error: 'Invitation has already been used', status: 410 };
    if (Date.parse(invite.expiresAt) <= Date.now()) {
      return { error: 'Invitation has expired', status: 410 };
    }

    const scope = workspaceScope(invite.workspaceId);
    if (scope?.organizationStatus === 'suspended') {
      return { error: 'Organization is suspended', status: 423 };
    }
    const existing = membership(invite.workspaceId, req.session.userId);
    if (!existing) {
      const maximum = limitsForWorkspace(invite.workspaceId).collaborators_per_workspace;
      const current = db.prepare(`
        SELECT COUNT(*) AS count FROM workspace_members wm
        JOIN workspaces w ON w.id = wm.workspace_id
        WHERE wm.workspace_id = ? AND wm.user_id <> w.owner_id
      `).get(invite.workspaceId).count;
      if (isLimitReached(current, maximum)) {
        return { error: `Free limit reached for collaborators per workspace (${maximum}).`, status: 403, code: 'FREE_LIMIT_REACHED' };
      }
      db.prepare(`
        INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (?, ?, ?)
      `).run(invite.workspaceId, req.session.userId, invite.role);
    }
    db.prepare('UPDATE workspace_invites SET used_at = datetime(?) WHERE id = ?')
      .run(new Date().toISOString(), invite.id);
    const workspace = db.prepare('SELECT id, name FROM workspaces WHERE id = ?')
      .get(invite.workspaceId);
    return { workspaceId: workspace.id, workspaceName: workspace.name, role: existing?.role || invite.role };
  });

  const result = acceptInvite();
  if (result.error) return res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code, resource: 'collaborators_per_workspace' } : {}) });
  res.json(result);
});

app.patch('/api/workspaces/:id/members/:userId', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const userId = Number(req.params.userId);
  if (!canManage(req, id)) return res.status(403).json({ error: 'Workspace management access required' });
  const role = String(req.body.role || '');
  if (!['admin', 'member', 'viewer'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
  const member = membership(id, userId);
  if (!member) return res.status(404).json({ error: 'Member not found' });
  if (member.role === 'owner') return res.status(403).json({ error: 'The workspace owner cannot be downgraded' });
  db.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?')
    .run(role, id, userId);
  res.json({ ok: true });
});

app.delete('/api/workspaces/:id/members/:userId', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const userId = Number(req.params.userId);
  if (!canManage(req, id)) return res.status(403).json({ error: 'Workspace management access required' });
  const member = membership(id, userId);
  if (!member) return res.status(404).json({ error: 'Member not found' });
  if (member.role === 'owner') return res.status(403).json({ error: 'The workspace owner cannot be removed' });
  db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(id, userId);
  res.json({ ok: true });
});

function organizationRole(organizationId, userId) {
  return organizationMembership(organizationId, userId)?.role || null;
}

function auditOrganization(organizationId, actorUserId, action, targetType, targetId, details = {}) {
  db.prepare(`
    INSERT INTO organization_audit_logs (organization_id, actor_user_id, action, target_type, target_id, details_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(organizationId || null, actorUserId || null, action, targetType, String(targetId ?? ''), JSON.stringify(details));
}

function slugBase(value) {
  return String(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'organization';
}

function requireOrganizationMember(req, res, organizationId) {
  const role = organizationRole(organizationId, req.session.userId);
  if (!role) {
    res.status(403).json({ error: 'Organization membership required' });
    return null;
  }
  return role;
}

function requireOrganizationManager(req, res, organizationId, { allowSuspendedRead = false } = {}) {
  const role = requireOrganizationMember(req, res, organizationId);
  if (role && !['owner', 'admin'].includes(role)) {
    res.status(403).json({ error: 'Organization owner or administrator required' });
    return null;
  }
  if (role && !allowSuspendedRead && db.prepare('SELECT status FROM organizations WHERE id = ?').get(organizationId)?.status !== 'active') {
    res.status(423).json({ error: 'Organization is suspended; administrative mutations are disabled' });
    return null;
  }
  return role;
}

app.get('/api/organizations', requireAuth, (req, res) => {
  const organizations = db.prepare(`
    SELECT o.id, o.name, o.slug, o.status, om.role,
           s.plan_key AS planKey, s.status AS subscriptionStatus,
           (SELECT COUNT(*) FROM organization_members WHERE organization_id = o.id) AS memberCount,
           (SELECT COUNT(*) FROM workspaces WHERE organization_id = o.id) AS workspaceCount
    FROM organizations o
    JOIN organization_members om ON om.organization_id = o.id
    LEFT JOIN organization_subscriptions s ON s.organization_id = o.id
    WHERE om.user_id = ? ORDER BY o.name
  `).all(req.session.userId);
  res.json({ organizations });
});

app.post('/api/organizations', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Organization name must be 2–100 characters' });
  const organization = db.transaction(() => {
    const base = slugBase(name);
    let slug = base;
    let suffix = 2;
    while (db.prepare('SELECT 1 FROM organizations WHERE slug = ?').get(slug)) slug = `${base}-${suffix++}`;
    const created = db.prepare('INSERT INTO organizations (name, slug, owner_id) VALUES (?, ?, ?)')
      .run(name, slug, req.session.userId);
    const id = Number(created.lastInsertRowid);
    db.prepare("INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'owner')")
      .run(id, req.session.userId);
    db.prepare("INSERT INTO organization_subscriptions (organization_id, plan_key, status, updated_by) VALUES (?, 'free', 'active', ?)")
      .run(id, req.session.userId);
    auditOrganization(id, req.session.userId, 'organization.created', 'organization', id, { name, slug });
    return { id, name, slug, status: 'active', role: 'owner', planKey: 'free' };
  })();
  res.status(201).json({ organization });
});

app.get('/api/organizations/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const role = requireOrganizationMember(req, res, id);
  if (!role) return;
  const organization = db.prepare(`
    SELECT o.id, o.name, o.slug, o.status, o.created_at AS createdAt,
           s.plan_key AS planKey, s.status AS subscriptionStatus
    FROM organizations o LEFT JOIN organization_subscriptions s ON s.organization_id = o.id WHERE o.id = ?
  `).get(id);
  if (!organization) return res.status(404).json({ error: 'Organization not found' });
  const members = db.prepare(`
    SELECT u.id, u.name, ${['owner', 'admin'].includes(role) ? 'u.email,' : ''} om.role, om.created_at AS joinedAt
    FROM organization_members om JOIN users u ON u.id = om.user_id
    WHERE om.organization_id = ? ORDER BY CASE om.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.name
  `).all(id);
  res.json({ organization: { ...organization, role }, members });
});

app.post('/api/organizations/:id/workspaces', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  const role = requireOrganizationManager(req, res, organizationId);
  if (!role) return;
  const name = String(req.body?.name || '').trim();
  if (!name || name.length > 80) return res.status(400).json({ error: 'Workspace name must be between 1 and 80 characters' });
  const org = db.prepare('SELECT status FROM organizations WHERE id = ?').get(organizationId);
  if (!org) return res.status(404).json({ error: 'Organization not found' });
  if (org.status !== 'active') return res.status(423).json({ error: 'Organization is suspended' });
  const limits = (() => {
    const s = db.prepare('SELECT plan_key FROM organization_subscriptions WHERE organization_id = ?').get(organizationId);
    return limitsForPlan(s?.plan_key || 'free');
  })();
  const created = db.transaction(() => {
    const current = db.prepare('SELECT COUNT(*) AS count FROM workspaces WHERE organization_id = ?').get(organizationId).count;
    const maximum = limits.workspaces_per_organization;
    if (isLimitReached(current, maximum)) return { limited: true, current, maximum };
    const row = db.prepare('INSERT INTO workspaces (name, owner_id, organization_id) VALUES (?, ?, ?)')
      .run(name, req.session.userId, organizationId);
    const id = Number(row.lastInsertRowid);
    db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')")
      .run(id, req.session.userId);
    auditOrganization(organizationId, req.session.userId, 'workspace.created', 'workspace', id, { name });
    return { id, name, role: 'owner' };
  })();
  if (created.limited) return freeLimitReached(res, 'workspaces_per_organization', created.current, created.maximum);
  res.status(201).json({ workspace: created });
});

app.get('/api/organizations/:id/workspaces', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationMember(req, res, organizationId)) return;
  const rows = db.prepare(`
    SELECT w.id, w.name, w.owner_id AS ownerId, wm.role,
           (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = w.id) AS memberCount
    FROM workspaces w LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ?
    WHERE w.organization_id = ? ORDER BY w.created_at DESC
  `).all(req.session.userId, organizationId).filter(row => canRead(req, row.id));
  res.json({ workspaces: rows });
});

app.post('/api/organizations/:id/invites', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationManager(req, res, organizationId)) return;
  const email = String(req.body?.email || '').trim().toLowerCase();
  const role = String(req.body?.role || 'editor');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'A valid email is required' });
  if (!['admin', 'editor', 'reader'].includes(role)) return res.status(400).json({ error: 'Role must be admin, editor, or reader' });
  const existing = db.prepare(`
    SELECT om.user_id FROM organization_members om JOIN users u ON u.id = om.user_id
    WHERE om.organization_id = ? AND lower(u.email) = ?
  `).get(organizationId, email);
  if (existing) return res.status(409).json({ error: 'This account is already an organization member' });
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const result = db.transaction(() => {
    const limits = limitsForPlan(db.prepare('SELECT plan_key FROM organization_subscriptions WHERE organization_id = ?').get(organizationId)?.plan_key || 'free');
    const maximum = limits.collaborators_per_workspace;
    const current = db.prepare(`SELECT COUNT(*) AS count FROM organization_members om
      JOIN organizations o ON o.id=om.organization_id WHERE om.organization_id=? AND om.user_id<>o.owner_id`).get(organizationId).count;
    const pending = db.prepare(`SELECT COUNT(*) AS count FROM organization_invites
      WHERE organization_id=? AND used_at IS NULL AND expires_at>?`).get(organizationId, new Date().toISOString()).count;
    if (isLimitReached(current + pending, maximum)) return { limited: true, current: current + pending, maximum };
    const inserted = db.prepare(`INSERT INTO organization_invites (organization_id, email, invited_by, token_hash, role, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(organizationId, email, req.session.userId, tokenHash, role, expiresAt);
    auditOrganization(organizationId, req.session.userId, 'organization.invite.created', 'invite', inserted.lastInsertRowid, { email, role });
    return { id: Number(inserted.lastInsertRowid) };
  })();
  if (result.limited) return freeLimitReached(res, 'collaborators_per_workspace', result.current, result.maximum);
  res.status(201).json({ invite: { id: result.id, email, role, expiresAt, token } });
});

app.get('/api/organizations/:id/invites', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationManager(req, res, organizationId, { allowSuspendedRead: true })) return;
  const invites = db.prepare(`
    SELECT id, email, role, expires_at AS expiresAt, created_at AS createdAt
    FROM organization_invites WHERE organization_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC
  `).all(organizationId, new Date().toISOString());
  res.json({ invites });
});

app.delete('/api/organizations/:id/invites/:inviteId', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationManager(req, res, organizationId)) return;
  const result = db.prepare('DELETE FROM organization_invites WHERE id = ? AND organization_id = ? AND used_at IS NULL')
    .run(Number(req.params.inviteId), organizationId);
  if (!result.changes) return res.status(404).json({ error: 'Active invitation not found' });
  auditOrganization(organizationId, req.session.userId, 'organization.invite.revoked', 'invite', req.params.inviteId);
  res.json({ ok: true });
});

app.post('/api/organization-invites/:token/accept', requireAuth, (req, res) => {
  const tokenHash = crypto.createHash('sha256').update(String(req.params.token)).digest('hex');
  const result = db.transaction(() => {
    const invite = db.prepare(`
      SELECT oi.*, u.email AS accountEmail, o.status AS organizationStatus
      FROM organization_invites oi JOIN users u ON u.id = ? JOIN organizations o ON o.id = oi.organization_id
      WHERE oi.token_hash = ?
    `).get(req.session.userId, tokenHash);
    if (!invite) return { error: 'Invitation not found', status: 404 };
    if (invite.used_at) return { error: 'Invitation has already been used', status: 410 };
    if (Date.parse(invite.expires_at) <= Date.now()) return { error: 'Invitation has expired', status: 410 };
    if (invite.organizationStatus !== 'active') return { error: 'Organization is suspended', status: 423 };
    if (invite.email.toLowerCase() !== invite.accountEmail.toLowerCase()) return { error: 'Invitation is for a different email account', status: 403 };
    db.prepare('INSERT OR IGNORE INTO organization_members (organization_id, user_id, role) VALUES (?, ?, ?)')
      .run(invite.organization_id, req.session.userId, invite.role);
    db.prepare("UPDATE organization_invites SET used_at = datetime('now') WHERE id = ?").run(invite.id);
    auditOrganization(invite.organization_id, req.session.userId, 'organization.invite.accepted', 'member', req.session.userId, { role: invite.role });
    return { organizationId: invite.organization_id, role: invite.role };
  })();
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result);
});

app.patch('/api/organizations/:id/members/:userId', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  const actorRole = requireOrganizationManager(req, res, organizationId);
  if (!actorRole) return;
  if (actorRole !== 'owner') return res.status(403).json({ error: 'Only the organization owner can change member roles' });
  const userId = Number(req.params.userId);
  const role = String(req.body?.role || '');
  if (!['admin', 'editor', 'reader'].includes(role)) return res.status(400).json({ error: 'Invalid organization role' });
  const target = organizationMembership(organizationId, userId);
  if (!target) return res.status(404).json({ error: 'Organization member not found' });
  if (target.role === 'owner') return res.status(403).json({ error: 'Use ownership transfer to change the owner' });
  db.prepare('UPDATE organization_members SET role = ? WHERE organization_id = ? AND user_id = ?').run(role, organizationId, userId);
  auditOrganization(organizationId, req.session.userId, 'organization.member.role_changed', 'member', userId, { from: target.role, to: role });
  res.json({ ok: true });
});

app.delete('/api/organizations/:id/members/:userId', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  const actorRole = requireOrganizationManager(req, res, organizationId);
  if (!actorRole) return;
  const userId = Number(req.params.userId);
  const target = organizationMembership(organizationId, userId);
  if (!target) return res.status(404).json({ error: 'Organization member not found' });
  if (target.role === 'owner') return res.status(403).json({ error: 'Transfer ownership before removing the owner' });
  if (actorRole !== 'owner' && target.role === 'admin') return res.status(403).json({ error: 'Only the owner can remove another administrator' });
  db.prepare('DELETE FROM organization_members WHERE organization_id = ? AND user_id = ?').run(organizationId, userId);
  db.prepare('DELETE FROM team_members WHERE user_id = ? AND team_id IN (SELECT id FROM teams WHERE organization_id = ?)').run(userId, organizationId);
  auditOrganization(organizationId, req.session.userId, 'organization.member.removed', 'member', userId);
  res.json({ ok: true });
});

app.post('/api/organizations/:id/transfer-ownership', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  const actorRole = requireOrganizationManager(req, res, organizationId);
  if (!actorRole) return;
  if (actorRole !== 'owner') return res.status(403).json({ error: 'Only the current owner can transfer ownership' });
  const nextOwnerId = Number(req.body?.userId);
  const target = organizationMembership(organizationId, nextOwnerId);
  if (!target || nextOwnerId === req.session.userId) return res.status(400).json({ error: 'Choose another current organization member' });
  db.transaction(() => {
    db.prepare("UPDATE organization_members SET role = 'admin' WHERE organization_id = ? AND user_id = ?").run(organizationId, req.session.userId);
    db.prepare("UPDATE organization_members SET role = 'owner' WHERE organization_id = ? AND user_id = ?").run(organizationId, nextOwnerId);
    db.prepare('UPDATE organizations SET owner_id = ?, updated_at = datetime(\'now\') WHERE id = ?').run(nextOwnerId, organizationId);
    auditOrganization(organizationId, req.session.userId, 'organization.owner.transferred', 'member', nextOwnerId);
  })();
  res.json({ ok: true });
});

app.get('/api/organizations/:id/departments', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationMember(req, res, organizationId)) return;
  const departments = db.prepare('SELECT id, name, created_at AS createdAt FROM departments WHERE organization_id = ? ORDER BY name').all(organizationId);
  res.json({ departments });
});

app.post('/api/organizations/:id/departments', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationManager(req, res, organizationId)) return;
  const name = String(req.body?.name || '').trim();
  if (name.length < 2 || name.length > 80) return res.status(400).json({ error: 'Department name must be 2–80 characters' });
  try {
    const row = db.prepare('INSERT INTO departments (organization_id, name) VALUES (?, ?)').run(organizationId, name);
    auditOrganization(organizationId, req.session.userId, 'organization.department.created', 'department', row.lastInsertRowid, { name });
    res.status(201).json({ department: { id: Number(row.lastInsertRowid), name } });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Department already exists' });
    throw error;
  }
});

app.get('/api/organizations/:id/teams', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationMember(req, res, organizationId)) return;
  const teams = db.prepare(`
    SELECT t.id, t.name, t.department_id AS departmentId, d.name AS departmentName,
           (SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = t.id) AS memberCount
    FROM teams t LEFT JOIN departments d ON d.id = t.department_id
    WHERE t.organization_id = ? ORDER BY t.name
  `).all(organizationId);
  res.json({ teams });
});

app.post('/api/organizations/:id/teams', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationManager(req, res, organizationId)) return;
  const name = String(req.body?.name || '').trim();
  const departmentId = req.body?.departmentId == null ? null : Number(req.body.departmentId);
  if (name.length < 2 || name.length > 80) return res.status(400).json({ error: 'Team name must be 2–80 characters' });
  if (departmentId !== null && !db.prepare('SELECT 1 FROM departments WHERE id = ? AND organization_id = ?').get(departmentId, organizationId)) {
    return res.status(400).json({ error: 'Department must belong to this organization' });
  }
  try {
    const row = db.prepare('INSERT INTO teams (organization_id, department_id, name) VALUES (?, ?, ?)').run(organizationId, departmentId, name);
    auditOrganization(organizationId, req.session.userId, 'organization.team.created', 'team', row.lastInsertRowid, { name });
    res.status(201).json({ team: { id: Number(row.lastInsertRowid), name, departmentId } });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Team already exists' });
    throw error;
  }
});

app.post('/api/organizations/:id/teams/:teamId/members', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationManager(req, res, organizationId)) return;
  const teamId = Number(req.params.teamId);
  const userId = Number(req.body?.userId);
  if (!db.prepare('SELECT 1 FROM teams WHERE id = ? AND organization_id = ?').get(teamId, organizationId)) return res.status(404).json({ error: 'Team not found' });
  if (!organizationMembership(organizationId, userId)) return res.status(400).json({ error: 'Team members must belong to this organization' });
  db.prepare('INSERT OR IGNORE INTO team_members (team_id, user_id, added_by) VALUES (?, ?, ?)').run(teamId, userId, req.session.userId);
  auditOrganization(organizationId, req.session.userId, 'organization.team.member_added', 'team_member', `${teamId}:${userId}`);
  res.json({ ok: true });
});

app.get('/api/organizations/:id/billing', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationMember(req, res, organizationId)) return;
  const subscription = db.prepare(`
    SELECT s.plan_key AS planKey, s.status, s.starts_at AS startsAt, s.ends_at AS endsAt,
           p.name AS planName, p.description AS planDescription
    FROM organization_subscriptions s JOIN plan_catalog p ON p.plan_key = s.plan_key
    WHERE s.organization_id = ?
  `).get(organizationId);
  const plans = db.prepare('SELECT plan_key AS planKey, name, description FROM plan_catalog WHERE active = 1 ORDER BY plan_key').all();
  const requests = db.prepare(`
    SELECT id, requested_plan AS requestedPlan, status, message, created_at AS createdAt
    FROM upgrade_requests WHERE organization_id = ? ORDER BY created_at DESC LIMIT 20
  `).all(organizationId);
  res.json({ subscription, plans, upgradeRequests: requests });
});

app.post('/api/organizations/:id/upgrade-requests', requireAuth, (req, res) => {
  const organizationId = Number(req.params.id);
  if (!requireOrganizationManager(req, res, organizationId)) return;
  const requestedPlan = String(req.body?.planKey || '');
  const message = String(req.body?.message || '').trim();
  const plan = db.prepare('SELECT plan_key FROM plan_catalog WHERE plan_key = ? AND active = 1').get(requestedPlan);
  if (!plan || requestedPlan === 'free') return res.status(400).json({ error: 'Choose an active non-Free plan' });
  if (message.length > 1000) return res.status(400).json({ error: 'Message must be at most 1000 characters' });
  const row = db.prepare(`
    INSERT INTO upgrade_requests (organization_id, requested_by, requested_plan, message)
    VALUES (?, ?, ?, ?)
  `).run(organizationId, req.session.userId, requestedPlan, message);
  auditOrganization(organizationId, req.session.userId, 'plan.upgrade_requested', 'upgrade_request', row.lastInsertRowid, { requestedPlan });
  res.status(201).json({ requestId: Number(row.lastInsertRowid), status: 'pending', message: 'Request sent to the platform administrator; no payment has been initiated.' });
});

app.get('/api/limits', requireAuth, (req, res) => {
  res.json({ plan: 'free', limits: freeLimits() });
});
const superadminLoginAttempts = new Map();
const superadminMfaAttempts = new Map();
app.post('/api/superadmin/login', async (req, res) => {
  const ip = req.ip || 'unknown';
  const attempt = superadminLoginAttempts.get(ip);
  if (attempt && attempt.resetAt > Date.now() && attempt.count >= 8) {
    return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || user.global_role !== 'admin' || !(await bcrypt.compare(password, user.password_hash))) {
    const current = attempt && attempt.resetAt > Date.now() ? attempt : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
    current.count += 1;
    superadminLoginAttempts.set(ip, current);
    return res.status(401).json({ error: 'Invalid administrator credentials' });
  }
  superadminLoginAttempts.delete(ip);
  await regenerateSession(req);
  req.session.userId = user.id;
  req.session.adminMfaAuthenticated = false;
  req.session.adminMfaPending = !!user.admin_totp_enabled;
  res.json({ ok: true, requiresMfa: !!user.admin_totp_enabled, requiresSetup: !user.admin_totp_enabled });
});
app.get('/api/superadmin/me', (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Authentication required' });
  const user = db.prepare('SELECT id, name, email, global_role, admin_totp_enabled FROM users WHERE id = ?').get(req.session.userId);
  if (!user || user.global_role !== 'admin') return res.status(403).json({ error: 'Global administrator access required' });
  res.json({ user: publicUser(user), mfaEnabled: !!user.admin_totp_enabled, authenticated: req.session.adminMfaAuthenticated === true });
});
app.post('/api/superadmin/totp/setup', requireAuth, (req, res) => {
  const user = db.prepare('SELECT id, email, global_role, admin_totp_enabled FROM users WHERE id = ?').get(req.session.userId);
  if (!user || user.global_role !== 'admin') return res.status(403).json({ error: 'Global administrator access required' });
  if (user.admin_totp_enabled) return res.status(409).json({ error: 'MFA is already enabled; contact an administrator to reset it.' });
  const secret = base32Encode(crypto.randomBytes(20));
  db.prepare('UPDATE users SET admin_totp_secret = ? WHERE id = ?').run(encryptAdminSecret(secret), user.id);
  req.session.adminMfaSetupSecret = secret;
  res.json({ secret, otpauthUrl: `otpauth://totp/CASCADE%20Superadmin:${encodeURIComponent(user.email)}?secret=${secret}&issuer=CASCADE%20Superadmin&algorithm=SHA1&digits=6&period=30` });
});
app.post('/api/superadmin/totp/enable', requireAuth, (req, res) => {
  const user = db.prepare('SELECT id, global_role, admin_totp_last_counter FROM users WHERE id = ?').get(req.session.userId);
  if (!user || user.global_role !== 'admin' || !req.session.adminMfaSetupSecret) return res.status(403).json({ error: 'Start MFA setup first' });
  const counter = totpCounterForCode(req.session.adminMfaSetupSecret, req.body?.code, user.admin_totp_last_counter);
  if (counter === null) return res.status(400).json({ error: 'Invalid or expired authenticator code' });
  db.prepare('UPDATE users SET admin_totp_secret = ?, admin_totp_enabled = 1, admin_totp_last_counter = ? WHERE id = ?')
    .run(encryptAdminSecret(req.session.adminMfaSetupSecret), counter, user.id);
  delete req.session.adminMfaSetupSecret;
  req.session.adminMfaAuthenticated = true;
  res.json({ ok: true, mfaEnabled: true });
});
app.post('/api/superadmin/mfa/verify', requireAuth, (req, res) => {
  if (req.session.adminMfaPending !== true) return res.status(403).json({ error: 'MFA challenge not active' });
  const user = db.prepare('SELECT id, global_role, admin_totp_secret, admin_totp_enabled, admin_totp_last_counter FROM users WHERE id = ?').get(req.session.userId);
  if (!user || user.global_role !== 'admin' || !user.admin_totp_enabled) return res.status(403).json({ error: 'MFA is not configured' });
  const attemptKey = `${req.ip || 'unknown'}:${user.id}`;
  const priorAttempt = superadminMfaAttempts.get(attemptKey);
  if (priorAttempt && priorAttempt.resetAt > Date.now() && priorAttempt.count >= 5) {
    return res.status(429).json({ error: 'Too many MFA attempts. Try again later.' });
  }
  let secret;
  try { secret = decryptAdminSecret(user.admin_totp_secret); } catch (_) { return res.status(500).json({ error: 'Unable to read administrator MFA secret' }); }
  const counter = totpCounterForCode(secret, req.body?.code, user.admin_totp_last_counter);
  if (counter === null) {
    const nextAttempt = priorAttempt && priorAttempt.resetAt > Date.now() ? priorAttempt : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
    nextAttempt.count += 1;
    superadminMfaAttempts.set(attemptKey, nextAttempt);
    return res.status(401).json({ error: 'Invalid or expired authenticator code' });
  }
  const changed = db.prepare('UPDATE users SET admin_totp_last_counter = ? WHERE id = ? AND admin_totp_last_counter < ?').run(counter, user.id, counter);
  if (!changed.changes) return res.status(401).json({ error: 'Authenticator code already used' });
  superadminMfaAttempts.delete(attemptKey);
  req.session.adminMfaAuthenticated = true;
  delete req.session.adminMfaPending;
  res.json({ ok: true, authenticated: true });
});
app.post('/api/superadmin/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('cascade.admin.sid', { path: '/', sameSite: 'strict', secure: isProduction });
    res.json({ ok: true });
  });
});

app.get('/api/admin/free-limits', requireAuth, requireGlobalAdmin, (req, res) => {
  res.json({ plan: 'free', limits: freeLimits() });
});
app.patch('/api/admin/free-limits', requireAuth, requireGlobalAdmin, (req, res) => {
  const limits = req.body?.limits;
  if (!limits || typeof limits !== 'object' || Array.isArray(limits) ||
      Object.keys(limits).some(key => !FREE_LIMIT_KEYS.includes(key)) ||
      Object.entries(limits).some(([key, value]) => !Number.isSafeInteger(value) || value < (key === 'workspaces_per_owner' ? 1 : 0) || value > 100000)) {
    return res.status(400).json({ error: 'Provide integer limits from 0 (1 for workspaces_per_owner) to 100000 for supported resources.' });
  }
  const update = db.transaction(() => {
    for (const [resource, maximum] of Object.entries(limits)) {
      db.prepare(`
        INSERT INTO plan_limits (plan, resource, max_value, updated_at)
        VALUES ('free', ?, ?, datetime('now'))
        ON CONFLICT(plan, resource) DO UPDATE SET max_value = excluded.max_value, updated_at = excluded.updated_at
      `).run(resource, maximum);
    }
    const currentLimits = Object.fromEntries(db.prepare("SELECT resource, max_value AS maxValue FROM plan_limits WHERE plan = 'free'").all().map(row => [row.resource, row.maxValue]));
    db.prepare("UPDATE plan_catalog SET limits_json = ?, updated_at = datetime('now') WHERE plan_key = 'free'").run(JSON.stringify(currentLimits));
  });
  update();
  res.json({ plan: 'free', limits: freeLimits() });
});
app.get('/api/admin/summary', requireAuth, requireGlobalAdmin, (req, res) => {
  res.json({ users: db.prepare('SELECT COUNT(*) AS count FROM users').get().count,
    organizations: db.prepare("SELECT COUNT(*) AS count FROM organizations WHERE status = 'active'").get().count,
    pendingUpgrades: db.prepare("SELECT COUNT(*) AS count FROM upgrade_requests WHERE status = 'pending'").get().count });
});
app.get('/api/admin/plans', requireAuth, requireGlobalAdmin, (req, res) => {
  res.json({ plans: db.prepare('SELECT plan_key AS planKey, name, description, limits_json AS limitsJson, active FROM plan_catalog ORDER BY plan_key').all().map(p => ({ ...p, limits: JSON.parse(p.limitsJson) })) });
});
app.put('/api/admin/plans/:planKey', requireAuth, requireGlobalAdmin, (req, res) => {
  const key = String(req.params.planKey || '');
  const { name, description = '', limits = {}, active = true } = req.body || {};
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(key) || !String(name || '').trim() || String(name).length > 80 || String(description).length > 500 ||
      typeof active !== 'boolean' || !limits || typeof limits !== 'object' || Array.isArray(limits) ||
      Object.keys(limits).some(k => !FREE_LIMIT_KEYS.includes(k)) || Object.values(limits).some(v => v !== null && (!Number.isSafeInteger(v) || v < 0 || v > 100000)) ||
      (key === 'enterprise' && ['workspaces_per_organization', 'projects_per_workspace', 'collaborators_per_workspace'].some(resource => limits[resource] !== null))) {
    return res.status(400).json({ error: 'Invalid plan fields or limits' });
  }
  if (!active && db.prepare("SELECT 1 FROM organization_subscriptions WHERE plan_key = ? AND status IN ('active','trialing') LIMIT 1").get(key)) {
    return res.status(409).json({ error: 'Cannot deactivate a plan currently assigned to organizations' });
  }
  db.prepare(`INSERT INTO plan_catalog (plan_key, name, description, limits_json, active, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now')) ON CONFLICT(plan_key) DO UPDATE SET name=excluded.name,
    description=excluded.description, limits_json=excluded.limits_json, active=excluded.active, updated_at=datetime('now')`)
    .run(key, String(name).trim(), String(description), JSON.stringify(limits), active ? 1 : 0);
  res.json({ ok: true, planKey: key });
});
app.get('/api/admin/organizations', requireAuth, requireGlobalAdmin, (req, res) => {
  const organizations = db.prepare(`SELECT o.id, o.name, o.slug, o.status, o.created_at AS createdAt,
    u.email AS ownerEmail, s.plan_key AS planKey, s.status AS subscriptionStatus,
    (SELECT COUNT(*) FROM organization_members m WHERE m.organization_id=o.id) AS memberCount
    FROM organizations o JOIN users u ON u.id=o.owner_id LEFT JOIN organization_subscriptions s ON s.organization_id=o.id
    ORDER BY o.created_at DESC LIMIT 500`).all();
  res.json({ organizations });
});
app.patch('/api/admin/organizations/:id/status', requireAuth, requireGlobalAdmin, (req, res) => {
  const id = Number(req.params.id); const status = req.body?.status;
  if (!Number.isSafeInteger(id) || !['active','suspended'].includes(status)) return res.status(400).json({ error: 'Invalid organization status' });
  const changed = db.prepare("UPDATE organizations SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, id);
  if (!changed.changes) return res.status(404).json({ error: 'Organization not found' });
  auditOrganization(id, req.session.userId, 'organization.status_changed', 'organization', id, { status });
  res.json({ ok: true });
});
app.get('/api/admin/upgrade-requests', requireAuth, requireGlobalAdmin, (req, res) => {
  res.json({ requests: db.prepare(`SELECT r.id, r.organization_id AS organizationId, o.name AS organizationName,
    r.requested_plan AS requestedPlan, r.status, r.message, r.created_at AS createdAt, u.email AS requestedByEmail
    FROM upgrade_requests r JOIN organizations o ON o.id=r.organization_id JOIN users u ON u.id=r.requested_by
    ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 500`).all() });
});
app.patch('/api/admin/upgrade-requests/:id', requireAuth, requireGlobalAdmin, (req, res) => {
  const id = Number(req.params.id); const status = req.body?.status;
  const note = String(req.body?.note || '');
  if (!Number.isSafeInteger(id) || !['approved','rejected'].includes(status) || note.length > 1000) return res.status(400).json({ error: 'Invalid resolution' });
  const request = db.prepare("SELECT * FROM upgrade_requests WHERE id = ? AND status = 'pending'").get(id);
  if (!request) return res.status(404).json({ error: 'Pending upgrade request not found' });
  const plan = db.prepare('SELECT plan_key FROM plan_catalog WHERE plan_key=? AND active=1').get(request.requested_plan);
  if (status === 'approved' && !plan) return res.status(409).json({ error: 'Requested plan is not active' });
  const update = db.transaction(() => {
    const changed = db.prepare("UPDATE upgrade_requests SET status=?, resolution_note=?, resolved_by=?, resolved_at=datetime('now') WHERE id=? AND status='pending'").run(status, note, req.session.userId, id);
    if (!changed.changes) throw new Error('Request was already resolved');
    if (status === 'approved') db.prepare(`INSERT INTO organization_subscriptions (organization_id, plan_key, status, updated_by, updated_at)
      VALUES (?, ?, 'active', ?, datetime('now')) ON CONFLICT(organization_id) DO UPDATE SET plan_key=excluded.plan_key,
      status='active', updated_by=excluded.updated_by, updated_at=datetime('now')`).run(request.organization_id, request.requested_plan, req.session.userId);
    auditOrganization(request.organization_id, req.session.userId, `plan.upgrade_${status}`, 'upgrade_request', id, { plan: request.requested_plan });
  });
  update();
  res.json({ ok: true, paymentInitiated: false });
});
app.get('/api/admin/audit-logs', requireAuth, requireGlobalAdmin, (req, res) => {
  const rows = db.prepare(`SELECT l.id, l.organization_id AS organizationId, o.name AS organizationName,
    l.actor_user_id AS actorUserId, l.action, l.target_type AS targetType, l.target_id AS targetId,
    l.details_json AS detailsJson, l.created_at AS createdAt FROM organization_audit_logs l
    LEFT JOIN organizations o ON o.id=l.organization_id ORDER BY l.created_at DESC LIMIT 500`).all();
  res.json({ logs: rows.map(r => ({ ...r, details: JSON.parse(r.detailsJson) })) });
});
app.get('/api/admin/users', requireAuth, requireGlobalAdmin, (req, res) => {
  const users = db.prepare(`
    SELECT id, name, email, global_role AS globalRole, created_at AS createdAt
    FROM users ORDER BY created_at DESC
  `).all();
  res.json({ users });
});

app.patch('/api/admin/users/:id', requireAuth, requireGlobalAdmin, (req, res) => {
  const id = Number(req.params.id);
  const role = String(req.body.globalRole || '');
  if (!['user', 'admin'].includes(role)) return res.status(400).json({ error: 'Invalid global role' });
  if (id === req.session.userId && role !== 'admin') {
    return res.status(403).json({ error: 'You cannot remove your own administrator role' });
  }
  db.prepare('UPDATE users SET global_role = ? WHERE id = ?').run(role, id);
  res.json({ ok: true });
});

app.get('/api/admin/workspaces', requireAuth, requireGlobalAdmin, (req, res) => {
  const workspaces = db.prepare(`
    SELECT w.id, w.name, w.owner_id AS ownerId, u.name AS ownerName,
           (SELECT COUNT(*) FROM workspace_members WHERE workspace_id = w.id) AS memberCount
    FROM workspaces w JOIN users u ON u.id = w.owner_id
    ORDER BY w.created_at DESC
  `).all();
  res.json({ workspaces });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API route not found' });
});

// Only Vite's hashed build assets are exposed; source files and private project files stay server-side.
app.use('/assets', express.static(path.join(__dirname, 'dist', 'assets'), {
  dotfiles: 'deny', index: false, fallthrough: true, maxAge: isProduction ? '1y' : 0, immutable: isProduction
}));

// Public brand assets only; private project and deployment files remain unavailable.
for (const asset of ['logo.png', 'favicon.png', 'favicon.ico']) {
  app.get(`/${asset}`, (req, res, next) => {
    res.sendFile(asset, { root: __dirname }, error => {
      if (error) next(error);
    });
  });
}
function serveApp(req, res, next) {
  const builtIndex = path.join(__dirname, 'dist', 'index.html');
  const sourceIndex = path.join(__dirname, 'legacy', 'index.html');
  res.sendFile(fs.existsSync(builtIndex) ? builtIndex : sourceIndex, error => {
    if (error) next(error);
  });
}
app.get('/legacy', (req, res, next) => {
  res.sendFile(path.join(__dirname, 'legacy', 'index.html'), error => {
    if (error) next(error);
  });
});
app.get('/superadmin', (req, res, next) => {
  res.sendFile('superadmin.html', { root: __dirname }, error => {
    if (error) next(error);
  });
});
app.get('/organization', (req, res, next) => {
  res.sendFile('organization.html', { root: __dirname }, error => {
    if (error) next(error);
  });
});
app.get('/', serveApp);
app.get('/index.html', serveApp);

app.use((req, res) => {
  res.status(404).send('Not found');
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  console.error('Request failed:', error);
  if (req.path.startsWith('/api/')) {
    if (error instanceof SyntaxError && 'body' in error) {
      return res.status(400).json({ error: 'Invalid JSON request body' });
    }
    return res.status(500).json({ error: 'Internal server error' });
  }
  res.status(500).send('Internal server error');
});

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`CASCADE is listening on 0.0.0.0:${port}`);
  console.log(`CASCADE config: NODE_ENV=${process.env.NODE_ENV || 'development'} node=${process.version} database_dir=${path.dirname(databasePath)}`);
});

// Without this handler a bind failure (EADDRINUSE/EACCES) is an unhandled 'error' event that is easy to miss in logs.
server.on('error', error => {
  console.error(`CASCADE could not listen on 0.0.0.0:${port} (${error.code || error.message}). ` +
    'Use the PORT provided by the hosting platform and make sure no other CASCADE process is running.');
  process.exit(1);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`CASCADE received ${signal}; shutting down.`);
  const forceExit = setTimeout(() => process.exit(1), 10000);
  forceExit.unref();
  server.close(() => {
    try { db.close(); } catch (error) { console.error('Failed to close SQLite database:', error); }
    process.exit(0);
  });
  server.closeIdleConnections?.();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Make crashes visible in the runtime logs (a silent exit is what the proxy reports as 503).
process.on('uncaughtException', error => {
  console.error('Uncaught exception:', error);
  process.exit(1);
});
process.on('unhandledRejection', reason => {
  console.error('Unhandled promise rejection:', reason);
});

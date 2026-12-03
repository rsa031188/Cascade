const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const serverPath = path.join(__dirname, '..', 'server.js');
let tempDir;
let databasePath;
let port;
let server;

async function unusedPort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port: assignedPort } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return assignedPort;
}

async function startServer() {
  server = spawn(process.execPath, [serverPath], {
    cwd: path.dirname(serverPath),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SESSION_SECRET: 'test-session-secret-with-at-least-32-characters',
      CASCADE_ADMIN_EMAIL: 'bootstrap@example.test',
      DATABASE_PATH: databasePath
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let output = '';
  server.stdout.on('data', chunk => { output += chunk; });
  server.stderr.on('data', chunk => { output += chunk; });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Server exited during startup:\n${output}`);
    try {
      const response = await fetch(`${baseUrl}/healthz`);
      if (response.ok) return baseUrl;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  server.kill();
  throw new Error(`Server did not become healthy:\n${output}`);
}

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  server.kill();
  await once(server, 'exit');
  server = null;
}

async function jsonRequest(baseUrl, route, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('x-forwarded-proto', 'https');
  const response = await fetch(`${baseUrl}${route}`, { ...options, headers });
  const data = (response.headers.get('content-type') || '').includes('application/json')
    ? await response.json()
    : null;
  return { response, data };
}

function jsonBody(value) {
  return {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value)
  };
}

function sessionCookie(response) {
  const setCookie = response.headers.get('set-cookie');
  assert.ok(setCookie, 'registration should establish a session cookie');
  return setCookie.split(';')[0];
}

function currentTotp(secret, stepOffset = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map(c => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + stepOffset));
  const digest = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  const num = ((digest[offset] & 127) << 24) | ((digest[offset + 1] & 255) << 16) | ((digest[offset + 2] & 255) << 8) | (digest[offset + 3] & 255);
  return String(num % 1000000).padStart(6, '0');
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-test-'));
  databasePath = path.join(tempDir, 'data', 'cascade.sqlite');
  port = await unusedPort();
});

after(async () => {
  await stopServer();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('server starts, isolates private files, and supports persistent invite-based workspaces', async () => {
  let baseUrl = await startServer();

  const health = await jsonRequest(baseUrl, '/healthz');
  assert.equal(health.response.status, 200);
  assert.equal(health.data.status, 'ok');
  assert.equal(health.response.headers.get('x-powered-by'), null);
  const readiness = await jsonRequest(baseUrl, '/readyz');
  assert.equal(readiness.response.status, 200);
  assert.equal(readiness.data.status, 'ready');

  const page = await fetch(baseUrl);
  assert.equal(page.status, 200);
  const pageHtml = await page.text();
  assert.match(pageHtml, /<title>CASCADE — Think\. Connect\. Organize\.<\/title>/);
  assert.match(pageHtml, /Think\. Connect\. Organize\./);
  const bundlePath = pageHtml.match(/src="([^"]+\.js)"/)?.[1];
  assert.ok(bundlePath && bundlePath.startsWith('/assets/'), 'production app should load a Vite-built React bundle');
  const bundleResponse = await fetch(`${baseUrl}${bundlePath}`);
  assert.equal(bundleResponse.status, 200);
  const legacyPage = await fetch(`${baseUrl}/legacy`);
  assert.equal(legacyPage.status, 200);
  assert.match(await legacyPage.text(), /id="canvas"/, 'legacy editor should remain available as a rollback path');
  const organizationPage = await fetch(`${baseUrl}/organization`);
  assert.equal(organizationPage.status, 200);
  assert.match(await organizationPage.text(), /Portal institucional/);
  const superadminPage = await fetch(`${baseUrl}/superadmin`);
  assert.equal(superadminPage.status, 200);
  assert.match(await superadminPage.text(), /SUPERADMIN/);
  for (const [asset, contentType] of [
    ['/logo.png', 'image/png'], ['/favicon.png', 'image/png'], ['/favicon.ico', 'image/vnd.microsoft.icon']
  ]) {
    const response = await fetch(`${baseUrl}${asset}`);
    assert.equal(response.status, 200, `${asset} should be publicly served`);
    assert.match(response.headers.get('content-type') || '', new RegExp(contentType.replace('/', '\\/')));
  }
  for (const privatePath of [
    '/server.js', '/schema.sql', '/package.json', '/.env', '/.env.example',
    '/cascade.sqlite', '/cascade.sqlite-wal'
  ]) {
    const response = await fetch(`${baseUrl}${privatePath}`);
    assert.equal(response.status, 404, `${privatePath} must not be public`);
  }

  const timestamp = Date.now();
  const ownerRegistration = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    ...jsonBody({ name: 'Owner', email: `owner-${timestamp}@example.test`, password: 'password123' })
  });
  assert.equal(ownerRegistration.response.status, 201);
  assert.equal(ownerRegistration.data.user.globalRole, 'user');
  let ownerCookie = sessionCookie(ownerRegistration.response);
  let ownerHeaders = { cookie: ownerCookie };
  assert.doesNotMatch(ownerRegistration.response.headers.get('set-cookie') || '', /expires=/i, 'default login should use a browser-session cookie');
  const ownerRememberedLogin = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST', ...jsonBody({ email: `owner-${timestamp}@example.test`, password: 'password123', rememberMe: true })
  });
  assert.equal(ownerRememberedLogin.response.status, 200);
  assert.match(ownerRememberedLogin.response.headers.get('set-cookie') || '', /expires=/i, 'remember-me should set a persistent cookie');
  const rememberedExpiry = Date.parse((ownerRememberedLogin.response.headers.get('set-cookie') || '').match(/expires=([^;]+)/i)?.[1] || '');
  assert.ok(rememberedExpiry > Date.now() + 29 * 24 * 60 * 60 * 1000 && rememberedExpiry <= Date.now() + 31 * 24 * 60 * 60 * 1000, 'remember-me expiration should be approximately 30 days');
  const rememberedOwnerCookie = sessionCookie(ownerRememberedLogin.response);
  const rotated = await jsonRequest(baseUrl, '/api/auth/change-password', {
    method: 'POST', headers: { cookie: rememberedOwnerCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'password123', newPassword: 'new-password-456', confirmPassword: 'new-password-456' })
  });
  assert.equal(rotated.response.status, 200);
  assert.equal(rotated.data.sessionsRevoked, true);
  assert.equal((await jsonRequest(baseUrl, '/api/me', { headers: { cookie: rememberedOwnerCookie } })).response.status, 401, 'password change should revoke the prior client session');
  const ownerReLogin = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST', ...jsonBody({ email: `owner-${timestamp}@example.test`, password: 'new-password-456' })
  });
  assert.equal(ownerReLogin.response.status, 200, 'new password should authenticate');
  ownerCookie = sessionCookie(ownerReLogin.response);
  ownerHeaders = { cookie: ownerCookie };
  const claimedAdmin = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST', ...jsonBody({ name: 'Unverified Admin', email: 'bootstrap@example.test', password: 'password123' })
  });
  assert.equal(claimedAdmin.response.status, 201);
  assert.equal(claimedAdmin.data.user.globalRole, 'user');
  const fixtureDb = new Database(databasePath);
  fixtureDb.prepare("UPDATE users SET global_role = 'admin' WHERE email = ?").run('bootstrap@example.test');
  fixtureDb.close();
  assert.match(ownerRegistration.response.headers.get('set-cookie'), /;\s*secure/i);
  const clientAdminHeaders = { cookie: sessionCookie(claimedAdmin.response) };
  const clientCookieAdminAttempt = await jsonRequest(baseUrl, '/api/admin/free-limits', { headers: clientAdminHeaders });
  assert.equal(clientCookieAdminAttempt.response.status, 401, 'client cookie must not authenticate the Superadmin API');
  const adminLogin = await jsonRequest(baseUrl, '/api/superadmin/login', {
    method: 'POST', ...jsonBody({ email: 'bootstrap@example.test', password: 'password123' })
  });
  assert.equal(adminLogin.response.status, 200);
  assert.equal(adminLogin.data.requiresSetup, true);
  const adminCookie = sessionCookie(adminLogin.response);
  const adminHeaders = { cookie: adminCookie };
  const setupMfa = await jsonRequest(baseUrl, '/api/superadmin/totp/setup', { method: 'POST', ...jsonBody({}), headers: { cookie: adminCookie, 'content-type': 'application/json' } });
  assert.equal(setupMfa.response.status, 200);
  const enabledMfa = await jsonRequest(baseUrl, '/api/superadmin/totp/enable', {
    method: 'POST', headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ code: currentTotp(setupMfa.data.secret) })
  });
  assert.equal(enabledMfa.response.status, 200);
  const challengedLogin = await jsonRequest(baseUrl, '/api/superadmin/login', {
    method: 'POST', ...jsonBody({ email: 'bootstrap@example.test', password: 'password123' })
  });
  assert.equal(challengedLogin.data.requiresMfa, true);
  const challengedHeaders = { cookie: sessionCookie(challengedLogin.response) };
  const mfaVerified = await jsonRequest(baseUrl, '/api/superadmin/mfa/verify', {
    method: 'POST', headers: { ...challengedHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ code: currentTotp(setupMfa.data.secret, 1) })
  });
  assert.equal(mfaVerified.response.status, 200);
  const authenticatedMe = await jsonRequest(baseUrl, '/api/superadmin/me', { headers: challengedHeaders });
  assert.equal(authenticatedMe.data.authenticated, true);
  const throttleLogin = await jsonRequest(baseUrl, '/api/superadmin/login', {
    method: 'POST', ...jsonBody({ email: 'bootstrap@example.test', password: 'password123' })
  });
  const throttleHeaders = { cookie: sessionCookie(throttleLogin.response) };
  for (let i = 0; i < 5; i += 1) {
    const failedMfa = await jsonRequest(baseUrl, '/api/superadmin/mfa/verify', {
      method: 'POST', headers: { ...throttleHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'bad' })
    });
    assert.equal(failedMfa.response.status, 401);
  }
  const rateLimitedMfa = await jsonRequest(baseUrl, '/api/superadmin/mfa/verify', {
    method: 'POST', headers: { ...throttleHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'bad' })
  });
  assert.equal(rateLimitedMfa.response.status, 429);
  const deniedLimitConfig = await jsonRequest(baseUrl, '/api/admin/free-limits', {
    method: 'PATCH', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ limits: { projects_per_workspace: 2 } })
  });
  assert.equal(deniedLimitConfig.response.status, 401);
  const configuredLimits = await jsonRequest(baseUrl, '/api/admin/free-limits', {
    method: 'PATCH', headers: { ...adminHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ limits: { projects_per_workspace: 2, collaborators_per_workspace: 2 } })
  });
  assert.equal(configuredLimits.response.status, 200);
  assert.equal(configuredLimits.data.limits.projects_per_workspace, 2);
  const publicLimits = await jsonRequest(baseUrl, '/api/limits', { headers: ownerHeaders });
  assert.equal(publicLimits.data.limits.collaborators_per_workspace, 2);
  const ownerPrefs = await jsonRequest(baseUrl, '/api/me', { headers: ownerHeaders });
  assert.equal(ownerPrefs.data.preferences.treeLayout, 'vertical');
  const changedPrefs = await jsonRequest(baseUrl, '/api/me/preferences', {
    method: 'PATCH', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ treeLayout: 'horizontal' })
  });
  assert.equal(changedPrefs.response.status, 200);
  const ownerPrefsReloaded = await jsonRequest(baseUrl, '/api/me', { headers: ownerHeaders });
  assert.equal(ownerPrefsReloaded.data.preferences.treeLayout, 'horizontal');
  const otherPrefs = await jsonRequest(baseUrl, '/api/me', { headers: { cookie: sessionCookie(claimedAdmin.response) } });
  assert.equal(otherPrefs.data.preferences.treeLayout, 'vertical');
  const invalidPrefs = await jsonRequest(baseUrl, '/api/me/preferences', {
    method: 'PATCH', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ treeLayout: 'diagonal' })
  });
  assert.equal(invalidPrefs.response.status, 400);
  const unauthPrefs = await jsonRequest(baseUrl, '/api/me/preferences', {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ treeLayout: 'horizontal' })
  });
  assert.equal(unauthPrefs.response.status, 401);

  const enterprisePlan = await jsonRequest(baseUrl, '/api/admin/plans/enterprise', {
    method: 'PUT', headers: { ...adminHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Enterprise', description: 'Unlimited plan test', limits: { workspaces_per_organization: null, projects_per_workspace: null, collaborators_per_workspace: null }, active: true })
  });
  assert.equal(enterprisePlan.response.status, 200);
  const restrictedEnterprisePlan = await jsonRequest(baseUrl, '/api/admin/plans/enterprise', {
    method: 'PUT', headers: { ...adminHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Enterprise', limits: { workspaces_per_organization: 2, projects_per_workspace: 10, collaborators_per_workspace: 10 }, active: true })
  });
  assert.equal(restrictedEnterprisePlan.response.status, 400, 'Enterprise capacity limits remain unlimited');
  const orgCreated = await jsonRequest(baseUrl, '/api/organizations', {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Northwind Institution' })
  });
  assert.equal(orgCreated.response.status, 201);
  const orgId = orgCreated.data.organization.id;
  const orgWorkspace = await jsonRequest(baseUrl, `/api/organizations/${orgId}/workspaces`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Institutional space' })
  });
  assert.equal(orgWorkspace.response.status, 201);
  const dept = await jsonRequest(baseUrl, `/api/organizations/${orgId}/departments`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Research' })
  });
  assert.equal(dept.response.status, 201);
  const team = await jsonRequest(baseUrl, `/api/organizations/${orgId}/teams`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Data team', departmentId: dept.data.department.id })
  });
  assert.equal(team.response.status, 201);
  const orgInvite = await jsonRequest(baseUrl, `/api/organizations/${orgId}/invites`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'bootstrap@example.test', role: 'reader' })
  });
  assert.equal(orgInvite.response.status, 201);
  const readerJoined = await jsonRequest(baseUrl, `/api/organization-invites/${orgInvite.data.invite.token}/accept`, {
    method: 'POST', headers: { ...clientAdminHeaders, 'content-type': 'application/json' }, body: JSON.stringify({})
  });
  assert.equal(readerJoined.response.status, 200);
  const readerWriteDenied = await jsonRequest(baseUrl, `/api/organizations/${orgId}/workspaces`, {
    method: 'POST', headers: { ...clientAdminHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Not allowed' })
  });
  assert.equal(readerWriteDenied.response.status, 403);
  const upgradeRequest = await jsonRequest(baseUrl, `/api/organizations/${orgId}/upgrade-requests`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ planKey: 'enterprise', message: 'Please review' })
  });
  assert.equal(upgradeRequest.response.status, 201);
  const approval = await jsonRequest(baseUrl, `/api/admin/upgrade-requests/${upgradeRequest.data.requestId}`, {
    method: 'PATCH', headers: { ...adminHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'approved' })
  });
  assert.equal(approval.response.status, 200);
  assert.equal(approval.data.paymentInitiated, false);
  const billingAfterApproval = await jsonRequest(baseUrl, `/api/organizations/${orgId}/billing`, { headers: ownerHeaders });
  assert.equal(billingAfterApproval.data.subscription.planKey, 'enterprise');
  for (const name of ['Enterprise space 2', 'Enterprise space 3']) {
    const additionalWorkspace = await jsonRequest(baseUrl, `/api/organizations/${orgId}/workspaces`, {
      method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ name })
    });
    assert.equal(additionalWorkspace.response.status, 201, 'Enterprise organization workspace count is unlimited');
  }
  const enterpriseDuplicate = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/duplicate`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({})
  });
  assert.equal(enterpriseDuplicate.response.status, 201, 'Enterprise workspace quota exceeds the Free default');
  const initialEnterpriseState = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/state`, { headers: ownerHeaders });
  const savedEnterpriseState = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/state`, {
    method: 'PUT', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ ...initialEnterpriseState.data, _meta: undefined, projects: Array.from({ length: 6 }, (_, i) => ({ id: `enterprise-${i}` })), expectedVersion: initialEnterpriseState.data._meta.version })
  });
  assert.equal(savedEnterpriseState.response.status, 200, 'Enterprise project quota exceeds the Free default');
  const sixProjectState = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/state`, { headers: ownerHeaders });
  const enterpriseDuplicateManyProjects = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/duplicate`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({})
  });
  assert.equal(enterpriseDuplicateManyProjects.response.status, 201, 'Enterprise project cap is unlimited during workspace duplication');
  const reducedEnterpriseState = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/state`, {
    method: 'PUT', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ ...sixProjectState.data, _meta: undefined, projects: [{ id: 'small' }], expectedVersion: sixProjectState.data._meta.version })
  });
  const restoredEnterpriseState = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/versions/2/restore`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion: reducedEnterpriseState.data.version })
  });
  assert.equal(restoredEnterpriseState.response.status, 200, 'Enterprise project limit applies to restore');
  assert.equal((await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/state`, { headers: ownerHeaders })).data.projects.length, 6);
  const editorRegistration = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST', ...jsonBody({ name: 'Institutional editor', email: `editor-${timestamp}@example.test`, password: 'password123' })
  });
  const editorHeaders = { cookie: sessionCookie(editorRegistration.response) };
  const editorInvite = await jsonRequest(baseUrl, `/api/organizations/${orgId}/invites`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ email: `editor-${timestamp}@example.test`, role: 'editor' })
  });
  assert.equal(editorInvite.response.status, 201);
  assert.equal((await jsonRequest(baseUrl, `/api/organization-invites/${editorInvite.data.invite.token}/accept`, { method: 'POST', headers: editorHeaders })).response.status, 200);
  const editorWorkspace = (await jsonRequest(baseUrl, '/api/workspaces', { headers: editorHeaders })).data.workspaces.find(item => item.id === orgWorkspace.data.workspace.id);
  assert.equal(editorWorkspace.role, 'member');
  const editorReadable = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/state`, { headers: editorHeaders });
  assert.equal(editorReadable.response.status, 200);
  const editorWritable = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/state`, {
    method: 'PUT', headers: { ...editorHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ ...editorReadable.data, _meta: undefined, showHidden: true, expectedVersion: editorReadable.data._meta.version })
  });
  assert.equal(editorWritable.response.status, 200);
  const readerWorkspace = (await jsonRequest(baseUrl, '/api/workspaces', { headers: clientAdminHeaders })).data.workspaces.find(item => item.id === orgWorkspace.data.workspace.id);
  assert.equal(readerWorkspace.role, 'viewer');
  assert.equal((await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/state`, { headers: clientAdminHeaders })).response.status, 200);
  const readerWorkspaceWrite = await jsonRequest(baseUrl, `/api/workspaces/${orgWorkspace.data.workspace.id}/state`, {
    method: 'PUT', headers: { ...clientAdminHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ ...initialEnterpriseState.data, _meta: undefined, showHidden: true, expectedVersion: initialEnterpriseState.data._meta.version })
  });
  assert.equal(readerWorkspaceWrite.response.status, 403);
  const secondOrg = await jsonRequest(baseUrl, '/api/organizations', {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Second tenant' })
  });
  assert.equal(secondOrg.response.status, 201);
  const crossTenantDenied = await jsonRequest(baseUrl, `/api/organizations/${secondOrg.data.organization.id}`, { headers: clientAdminHeaders });
  assert.equal(crossTenantDenied.response.status, 403);
  const secondOrgId = secondOrg.data.organization.id;
  const freeOrgWorkspace = await jsonRequest(baseUrl, `/api/organizations/${secondOrgId}/workspaces`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Free tenant workspace' })
  });
  assert.equal(freeOrgWorkspace.response.status, 201);
  const blockedOrgDuplicate = await jsonRequest(baseUrl, `/api/workspaces/${freeOrgWorkspace.data.workspace.id}/duplicate`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({})
  });
  assert.equal(blockedOrgDuplicate.response.status, 403);
  assert.equal(blockedOrgDuplicate.data.resource, 'workspaces_per_organization');
  const suspendedInvite = await jsonRequest(baseUrl, `/api/organizations/${secondOrgId}/invites`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'bootstrap@example.test' })
  });
  assert.equal(suspendedInvite.response.status, 201);
  for (const email of [`free-a-${timestamp}@example.test`]) {
    const invite = await jsonRequest(baseUrl, `/api/organizations/${secondOrgId}/invites`, {
      method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ email })
    });
    assert.equal(invite.response.status, 201);
  }
  const overOrganizationCollaboratorLimit = await jsonRequest(baseUrl, `/api/organizations/${secondOrgId}/invites`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ email: `free-b-${timestamp}@example.test` })
  });
  assert.equal(overOrganizationCollaboratorLimit.response.status, 403);
  assert.equal(overOrganizationCollaboratorLimit.data.resource, 'collaborators_per_workspace');
  const suspendOrgFixture = new Database(databasePath);
  suspendOrgFixture.prepare("UPDATE organizations SET status='suspended' WHERE id=?").run(secondOrgId);
  suspendOrgFixture.close();
  assert.equal((await jsonRequest(baseUrl, `/api/workspaces/${freeOrgWorkspace.data.workspace.id}/state`, { headers: ownerHeaders })).response.status, 200);
  for (const [url, body] of [
    [`/api/organizations/${secondOrgId}/workspaces`, { name: 'Blocked' }],
    [`/api/organizations/${secondOrgId}/invites`, { email: `suspended-${timestamp}@example.test` }],
    [`/api/organizations/${secondOrgId}/departments`, { name: 'Blocked' }],
    [`/api/organizations/${secondOrgId}/teams`, { name: 'Blocked' }]
  ]) {
    const blocked = await jsonRequest(baseUrl, url, { method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(blocked.response.status, 423, `${url} should be disabled while suspended`);
  }
  assert.equal((await jsonRequest(baseUrl, `/api/organizations/${secondOrgId}/invites`, { headers: ownerHeaders })).response.status, 200);
  assert.equal((await jsonRequest(baseUrl, `/api/organization-invites/${suspendedInvite.data.invite.token}/accept`, { method: 'POST', headers: clientAdminHeaders })).response.status, 423);

  const ownerWorkspaces = await jsonRequest(baseUrl, '/api/workspaces', { headers: ownerHeaders });
  const personalWorkspaces = ownerWorkspaces.data.workspaces.filter(workspace => workspace.organizationId === null);
  assert.equal(personalWorkspaces.length, 1);
  const workspaceId = personalWorkspaces[0].id;
  const overWorkspaceLimit = await jsonRequest(baseUrl, '/api/workspaces', {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Extra workspace' })
  });
  assert.equal(overWorkspaceLimit.response.status, 403);
  assert.equal(overWorkspaceLimit.data.code, 'FREE_LIMIT_REACHED');
  const raiseWorkspaceLimit = await jsonRequest(baseUrl, '/api/admin/free-limits', {
    method: 'PATCH', headers: { ...adminHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ limits: { workspaces_per_owner: 2 } })
  });
  assert.equal(raiseWorkspaceLimit.response.status, 200);
  const invalidZeroWorkspaces = await jsonRequest(baseUrl, '/api/admin/free-limits', {
    method: 'PATCH', headers: { ...adminHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ limits: { workspaces_per_owner: 0 } })
  });
  assert.equal(invalidZeroWorkspaces.response.status, 400);

  const initialState = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    headers: ownerHeaders
  });
  assert.equal(initialState.response.status, 200);
  assert.equal(initialState.data._meta.version, 1);
  assert.match(initialState.response.headers.get('etag'), /workspace-/);
  const missingVersion = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    method: 'PUT', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ projects: [], activeTitle: null, showHidden: false })
  });
  assert.equal(missingVersion.response.status, 428);
  const savedState = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    method: 'PUT',
    headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({
      projects: [], activeTitle: null, showHidden: false,
      expectedVersion: initialState.data._meta.version
    })
  });
  assert.equal(savedState.response.status, 200);
  assert.equal(savedState.data.version, 2);
  const staleState = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    method: 'PUT',
    headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ projects: [], activeTitle: null, showHidden: true, expectedVersion: 1 })
  });
  assert.equal(staleState.response.status, 409);
  const exported = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/export`, { headers: ownerHeaders });
  assert.equal(exported.response.status, 200);
  assert.equal(exported.data.format, 'cascade-workspace');
  const versions = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/versions`, { headers: ownerHeaders });
  assert.equal(versions.response.status, 200);
  assert.ok(versions.data.versions.some(item => item.version === 2));
  const snapshotPreview = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/versions/2`, { headers: ownerHeaders });
  assert.equal(snapshotPreview.response.status, 200);
  assert.deepEqual(snapshotPreview.data.state.projects, []);
  const restoreWithoutVersion = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/versions/2/restore`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({})
  });
  assert.equal(restoreWithoutVersion.response.status, 428);
  const staleRestore = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/versions/2/restore`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion: 1 })
  });
  assert.equal(staleRestore.response.status, 409);
  const restored = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/versions/2/restore`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion: 2 })
  });
  assert.equal(restored.response.status, 200);
  assert.equal(restored.data.restoredFrom, 2);
  const overProjectLimit = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    method: 'PUT', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ projects: [{}, {}, {}], activeTitle: null, showHidden: false, expectedVersion: 3 })
  });
  assert.equal(overProjectLimit.response.status, 403);
  assert.equal(overProjectLimit.data.code, 'FREE_LIMIT_REACHED');
  const preservedState = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, { headers: ownerHeaders });
  assert.deepEqual(preservedState.data.projects, []);
  assert.equal(preservedState.data._meta.version, 3);

  const inviteResult = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/invites`, {
    method: 'POST',
    headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'editor' })
  });
  assert.equal(inviteResult.response.status, 201);
  const pendingInvites = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/invites`, { headers: ownerHeaders });
  assert.equal(pendingInvites.response.status, 200);
  assert.ok(pendingInvites.data.invites.some(invite => invite.token === inviteResult.data.token));
  const token = inviteResult.data.token;

  const invitePreview = await jsonRequest(baseUrl, `/api/invites/${token}`);
  assert.equal(invitePreview.response.status, 200);
  assert.equal(invitePreview.data.role, 'member');

  const guestRegistration = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    ...jsonBody({ name: 'Guest', email: `guest-${timestamp}@example.test`, password: 'password123' })
  });
  assert.equal(guestRegistration.response.status, 201);
  assert.equal(guestRegistration.data.user.globalRole, 'user');
  const guestHeaders = { cookie: sessionCookie(guestRegistration.response) };
  const guestWorkspaces = await jsonRequest(baseUrl, '/api/workspaces', { headers: guestHeaders });
  const guestWorkspaceId = guestWorkspaces.data.workspaces[0].id;
  assert.notEqual(guestWorkspaceId, workspaceId);
  const foreignRead = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, { headers: guestHeaders });
  assert.equal(foreignRead.response.status, 403);
  const foreignWrite = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    method: 'PUT', headers: { ...guestHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ projects: [], activeTitle: null, showHidden: true, expectedVersion: 3 })
  });
  assert.equal(foreignWrite.response.status, 403);
  const unrelatedWorkspaceHistory = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/versions`, { headers: guestHeaders });
  assert.equal(unrelatedWorkspaceHistory.response.status, 403);
  const acceptedInvite = await jsonRequest(baseUrl, `/api/invites/${token}/accept`, {
    method: 'POST',
    headers: guestHeaders
  });
  assert.equal(acceptedInvite.response.status, 200);
  assert.equal(acceptedInvite.data.role, 'member');
  const sharedOwnerState = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, { headers: ownerHeaders });
  const sharedGuestState = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, { headers: guestHeaders });
  assert.equal(sharedOwnerState.response.status, 200);
  assert.equal(sharedGuestState.response.status, 200);
  assert.deepEqual(sharedGuestState.data.projects, sharedOwnerState.data.projects);
  const sharedOwnerPrefs = await jsonRequest(baseUrl, '/api/me', { headers: ownerHeaders });
  const sharedGuestPrefs = await jsonRequest(baseUrl, '/api/me', { headers: guestHeaders });
  assert.equal(sharedOwnerPrefs.data.preferences.treeLayout, 'horizontal');
  assert.equal(sharedGuestPrefs.data.preferences.treeLayout, 'vertical');
  const savedGuestPrefs = await jsonRequest(baseUrl, '/api/me/preferences', {
    method: 'PATCH', headers: { ...guestHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ treeLayout: 'vertical' })
  });
  assert.equal(savedGuestPrefs.response.status, 200);
  const ownerPrefsAfterGuestChange = await jsonRequest(baseUrl, '/api/me', { headers: ownerHeaders });
  assert.equal(ownerPrefsAfterGuestChange.data.preferences.treeLayout, 'horizontal');
  const reusedInvite = await jsonRequest(baseUrl, `/api/invites/${token}/accept`, {
    method: 'POST',
    headers: guestHeaders
  });
  assert.equal(reusedInvite.response.status, 410);
  const activeInvitesAfterAcceptance = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/invites`, {
    headers: ownerHeaders
  });
  assert.equal(activeInvitesAfterAcceptance.data.invites.some(invite => invite.token === token), false);
  const revokeInvite = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/invites`, {
    method: 'POST',
    headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'reader' })
  });
  assert.equal(revokeInvite.response.status, 201);
  const overCollaboratorLimit = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/invites`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'reader' })
  });
  assert.equal(overCollaboratorLimit.response.status, 403);
  assert.equal(overCollaboratorLimit.data.code, 'FREE_LIMIT_REACHED');
  const pendingAgain = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/invites`, {
    headers: ownerHeaders
  });
  const revokeTarget = pendingAgain.data.invites.find(invite => invite.token === revokeInvite.data.token);
  assert.ok(revokeTarget);
  const revokeResponse = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/invites/${revokeTarget.id}`, {
    method: 'DELETE',
    headers: ownerHeaders
  });
  assert.equal(revokeResponse.response.status, 200);

  const invalidState = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    method: 'PUT',
    headers: { ...guestHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ projects: 'not-an-array', activeTitle: null, showHidden: false })
  });
  assert.equal(invalidState.response.status, 400);

  const readerInvite = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/invites`, {
    method: 'POST',
    headers: { ...guestHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'reader' })
  });
  assert.equal(readerInvite.response.status, 201);

  const readerRegistration = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    ...jsonBody({ name: 'Reader', email: `reader-${timestamp}@example.test`, password: 'password123' })
  });
  assert.equal(readerRegistration.response.status, 201);
  const readerHeaders = { cookie: sessionCookie(readerRegistration.response) };
  const readerAccepted = await jsonRequest(baseUrl, `/api/invites/${readerInvite.data.token}/accept`, {
    method: 'POST',
    headers: readerHeaders
  });
  assert.equal(readerAccepted.data.role, 'viewer');
  const readerCanRead = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    headers: readerHeaders
  });
  assert.equal(readerCanRead.response.status, 200);
  const readerCannotWrite = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    method: 'PUT',
    headers: { ...readerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ projects: [], activeTitle: null, showHidden: false })
  });
  assert.equal(readerCannotWrite.response.status, 403);

  const blockedInvite = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/invites`, {
    method: 'POST',
    headers: { ...guestHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'admin' })
  });
  assert.equal(blockedInvite.response.status, 403);

  const memberCannotRenameWorkspace = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}`, {
    method: 'PATCH', headers: { ...guestHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Unauthorized rename' })
  });
  assert.equal(memberCannotRenameWorkspace.response.status, 403);
  const memberCannotDuplicateWorkspace = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/duplicate`, {
    method: 'POST', headers: { ...guestHeaders, 'content-type': 'application/json' }, body: JSON.stringify({})
  });
  assert.equal(memberCannotDuplicateWorkspace.response.status, 403);
  const memberCannotDeleteWorkspace = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}`, {
    method: 'DELETE', headers: guestHeaders
  });
  assert.equal(memberCannotDeleteWorkspace.response.status, 403);

  const copyQuotaFixture = new Database(databasePath);
  const originalCopyState = copyQuotaFixture.prepare('SELECT state_json FROM workspaces WHERE id = ?').get(workspaceId).state_json;
  copyQuotaFixture.prepare('UPDATE workspaces SET state_json = ? WHERE id = ?')
    .run(JSON.stringify({ projects: [{}, {}, {}], activeTitle: null, showHidden: false }), workspaceId);
  copyQuotaFixture.close();
  const duplicateOverProjectLimit = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/duplicate`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({})
  });
  assert.equal(duplicateOverProjectLimit.response.status, 403);
  assert.equal(duplicateOverProjectLimit.data.resource, 'projects_per_workspace');
  const resetCopyFixture = new Database(databasePath);
  resetCopyFixture.prepare('UPDATE workspaces SET state_json = ? WHERE id = ?').run(originalCopyState, workspaceId);
  resetCopyFixture.close();
  const sourceState = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, { headers: ownerHeaders });
  const duplicatedWorkspace = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/duplicate`, {
    method: 'POST', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({})
  });
  assert.equal(duplicatedWorkspace.response.status, 201);
  assert.equal(duplicatedWorkspace.data.name, `Copy of ${personalWorkspaces[0].name}`);
  const duplicatedState = await jsonRequest(baseUrl, `/api/workspaces/${duplicatedWorkspace.data.id}/state`, { headers: ownerHeaders });
  assert.equal(duplicatedState.response.status, 200);
  assert.deepEqual(duplicatedState.data.projects, sourceState.data.projects);
  assert.equal(duplicatedState.data.activeTitle, sourceState.data.activeTitle);
  assert.equal(duplicatedState.data.showHidden, sourceState.data.showHidden);
  assert.equal(duplicatedState.data._meta.version, 1);
  const memberCannotSeeDuplicate = await jsonRequest(baseUrl, '/api/workspaces', { headers: guestHeaders });
  assert.equal(memberCannotSeeDuplicate.data.workspaces.some(workspace => workspace.id === duplicatedWorkspace.data.id), false);

  const renamedWorkspace = await jsonRequest(baseUrl, `/api/workspaces/${duplicatedWorkspace.data.id}`, {
    method: 'PATCH', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Renamed copy' })
  });
  assert.equal(renamedWorkspace.response.status, 200);
  assert.equal(renamedWorkspace.data.name, 'Renamed copy');
  const invalidWorkspaceName = await jsonRequest(baseUrl, `/api/workspaces/${duplicatedWorkspace.data.id}`, {
    method: 'PATCH', headers: { ...ownerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ name: '  ' })
  });
  assert.equal(invalidWorkspaceName.response.status, 400);
  const deletedWorkspace = await jsonRequest(baseUrl, `/api/workspaces/${duplicatedWorkspace.data.id}`, {
    method: 'DELETE', headers: ownerHeaders
  });
  assert.equal(deletedWorkspace.response.status, 200);
  assert.equal(deletedWorkspace.data.ok, true);
  const deletedWorkspaceState = await jsonRequest(baseUrl, `/api/workspaces/${duplicatedWorkspace.data.id}/state`, { headers: ownerHeaders });
  assert.equal(deletedWorkspaceState.response.status, 403);
  const workspacesAfterDelete = await jsonRequest(baseUrl, '/api/workspaces', { headers: ownerHeaders });
  assert.equal(workspacesAfterDelete.data.workspaces.some(workspace => workspace.id === duplicatedWorkspace.data.id), false);

  const quotaOwner = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST', ...jsonBody({ name: 'Quota owner', email: `quota-owner-${timestamp}@example.test`, password: 'password123' })
  });
  const quotaOwnerHeaders = { cookie: sessionCookie(quotaOwner.response) };
  const quotaWorkspace = (await jsonRequest(baseUrl, '/api/workspaces', { headers: quotaOwnerHeaders })).data.workspaces[0];
  const raiseInviteQuota = await jsonRequest(baseUrl, '/api/admin/free-limits', {
    method: 'PATCH', headers: { ...adminHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ limits: { collaborators_per_workspace: 3 } })
  });
  assert.equal(raiseInviteQuota.response.status, 200);
  const quotaInvites = [];
  for (const email of [`quota-a-${timestamp}@example.test`, `quota-b-${timestamp}@example.test`, 'bootstrap@example.test']) {
    const result = await jsonRequest(baseUrl, `/api/workspaces/${quotaWorkspace.id}/invites`, {
      method: 'POST', headers: { ...quotaOwnerHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ role: 'reader', email })
    });
    assert.equal(result.response.status, 201);
    quotaInvites.push(result.data.token);
  }
  const quotaA = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST', ...jsonBody({ name: 'Quota A', email: `quota-a-${timestamp}@example.test`, password: 'password123' })
  });
  const quotaB = await jsonRequest(baseUrl, '/api/auth/register', {
    method: 'POST', ...jsonBody({ name: 'Quota B', email: `quota-b-${timestamp}@example.test`, password: 'password123' })
  });
  for (const [registration, token] of [[quotaA, quotaInvites[0]], [quotaB, quotaInvites[1]]]) {
    const accepted = await jsonRequest(baseUrl, `/api/invites/${token}/accept`, { method: 'POST', headers: { cookie: sessionCookie(registration.response) } });
    assert.equal(accepted.response.status, 200);
  }
  const lowerInviteQuota = await jsonRequest(baseUrl, '/api/admin/free-limits', {
    method: 'PATCH', headers: { ...adminHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ limits: { collaborators_per_workspace: 2 } })
  });
  assert.equal(lowerInviteQuota.response.status, 200);
  const globalAdminOverQuota = await jsonRequest(baseUrl, `/api/invites/${quotaInvites[2]}/accept`, {
    method: 'POST', headers: clientAdminHeaders
  });
  assert.equal(globalAdminOverQuota.response.status, 403, 'Global role must not bypass workspace collaborator quotas');
  assert.equal(globalAdminOverQuota.data.code, 'FREE_LIMIT_REACHED');

  const invalidJson = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{invalid'
  });
  assert.equal(invalidJson.response.status, 400);
  assert.match(invalidJson.data.error, /Invalid JSON/);

  await stopServer();
  baseUrl = await startServer();
  const overQuotaFixture = new Database(databasePath);
  overQuotaFixture.prepare('UPDATE workspaces SET state_json = ?, state_version = 100 WHERE id = ?')
    .run(JSON.stringify({ projects: [{ id: 'legacy-1' }, { id: 'legacy-2' }, { id: 'legacy-3' }], activeTitle: null, showHidden: false }), workspaceId);
  overQuotaFixture.close();
  const readableOverQuota = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, { headers: ownerHeaders });
  assert.equal(readableOverQuota.response.status, 200);
  assert.equal(readableOverQuota.data.projects.length, 3);
  const editableOverQuota = await jsonRequest(baseUrl, `/api/workspaces/${workspaceId}/state`, {
    method: 'PUT', headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ ...readableOverQuota.data, _meta: undefined, expectedVersion: 100, showHidden: true })
  });
  assert.equal(editableOverQuota.response.status, 200);
  const persistentSession = await jsonRequest(baseUrl, '/api/workspaces', {
    headers: ownerHeaders
  });
  assert.equal(persistentSession.response.status, 200);
  assert.ok(persistentSession.data.workspaces.some(workspace => workspace.id === workspaceId));

  const ownerLogout = await jsonRequest(baseUrl, '/api/auth/logout', {
    method: 'POST',
    headers: ownerHeaders
  });
  assert.equal(ownerLogout.response.status, 200);
  const loggedOut = await jsonRequest(baseUrl, '/api/workspaces', {
    headers: ownerHeaders
  });
  assert.equal(loggedOut.response.status, 401);
});

test('legacy database migration preserves account, workspace state, and applies additive defaults', async () => {
  await stopServer();
  databasePath = path.join(tempDir, 'legacy', 'cascade.sqlite');
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const legacyState = { projects: [{ id: 'preserved-project', name: 'Legacy project' }], activeTitle: 'legacy-title', showHidden: true };
  const legacyDb = new Database(databasePath);
  legacyDb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, global_role TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE workspaces (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      state_json TEXT NOT NULL DEFAULT '{"projects":[],"activeTitle":null,"showHidden":false}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE workspace_members (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      user_id INTEGER NOT NULL REFERENCES users(id), role TEXT NOT NULL DEFAULT 'member',
      created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (workspace_id, user_id)
    );
  `);
  legacyDb.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)')
    .run('Legacy user', 'legacy@example.test', 'legacy-password-hash');
  legacyDb.prepare('INSERT INTO workspaces (name, owner_id, state_json) VALUES (?, ?, ?)')
    .run('Legacy workspace', 1, JSON.stringify(legacyState));
  legacyDb.prepare("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (1, 1, 'owner')").run();
  legacyDb.close();

  await startServer();
  const migrated = new Database(databasePath, { readonly: true });
  const usersColumns = migrated.prepare('PRAGMA table_info(users)').all().map(column => column.name);
  const workspaceColumns = migrated.prepare('PRAGMA table_info(workspaces)').all().map(column => column.name);
  assert.ok(usersColumns.includes('tree_layout'));
  assert.ok(usersColumns.includes('admin_totp_secret'));
  assert.ok(usersColumns.includes('admin_totp_enabled'));
  assert.ok(workspaceColumns.includes('state_version'));
  assert.ok(workspaceColumns.includes('updated_at'));
  assert.ok(workspaceColumns.includes('organization_id'));
  assert.equal(migrated.prepare('SELECT tree_layout FROM users WHERE id = 1').get().tree_layout, 'vertical');
  assert.deepEqual(JSON.parse(migrated.prepare('SELECT state_json FROM workspaces WHERE id = 1').get().state_json), legacyState);
  assert.deepEqual(migrated.prepare("SELECT resource, max_value AS maxValue FROM plan_limits WHERE plan = 'free' ORDER BY resource").all(), [
    { resource: 'collaborators_per_workspace', maxValue: 3 },
    { resource: 'projects_per_workspace', maxValue: 5 },
    { resource: 'workspaces_per_organization', maxValue: 1 },
    { resource: 'workspaces_per_owner', maxValue: 1 }
  ]);
  migrated.close();
  await stopServer();
});

test('startup rejects invalid PORT and missing production SESSION_SECRET', async () => {
  const cases = [
    {
      env: { NODE_ENV: 'production', PORT: 'not-a-port', SESSION_SECRET: 'valid-session-secret-with-32-characters' },
      expected: 'PORT must be an integer'
    },
    {
      env: { NODE_ENV: 'production', PORT: '4173' },
      expected: 'SESSION_SECRET must contain at least 32 characters'
    }
  ];

  for (const testCase of cases) {
    const env = {
      ...process.env,
      ...testCase.env,
      DATABASE_PATH: path.join(tempDir, 'startup-check.sqlite')
    };
    if (!Object.hasOwn(testCase.env, 'SESSION_SECRET')) delete env.SESSION_SECRET;
    const child = spawn(process.execPath, [serverPath], {
      cwd: tempDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const [exitCode] = await once(child, 'exit');
    assert.notEqual(exitCode, 0);
    assert.match(output, new RegExp(testCase.expected));
  }
});

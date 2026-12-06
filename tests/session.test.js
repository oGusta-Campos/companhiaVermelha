const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { initializeDatabase } = require('../server/database.js');
const { createApp } = require('../server/app.js');

const SECRET = 'segredo-compartilhado-entre-instancias-de-teste';

// Simula uma instância do servidor (como cada cópia da função no Vercel):
// banco próprio e memória própria, mas o mesmo segredo de sessão.
async function startInstance(t, { secret = SECRET } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'companhia-sessao-'));
  const publicDir = path.join(root, 'public');
  const adminDir = path.join(root, 'admin');
  fs.mkdirSync(adminDir, { recursive: true });
  fs.mkdirSync(path.join(publicDir, 'assets', 'images'), { recursive: true });
  fs.writeFileSync(path.join(adminDir, 'admin.html'), '<h1>painel privado</h1>');
  const { db } = (await initializeDatabase(path.join(root, 'db.sqlite'),
    path.resolve(__dirname, '../data/seed-cards.json'), { adminPassword: 'admin123' }));
  const app = createApp({ db, sessionSecret: secret, publicDir, adminDir });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    (await db.close());
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { db, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function login(baseUrl, username, password) {
  const response = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

test('login do admin continua valendo quando a próxima requisição cai em outra instância', async (t) => {
  const a = await startInstance(t);
  const b = await startInstance(t);
  const cookie = await login(a.baseUrl, 'admin', 'admin123');

  const panel = await fetch(`${b.baseUrl}/admin`, { headers: { cookie }, redirect: 'manual' });
  assert.equal(panel.status, 200, 'o painel não deve mandar de volta para o login');
  assert.equal((await fetch(`${b.baseUrl}/api/admin/users`, { headers: { cookie } })).status, 200);
  const session = await fetch(`${b.baseUrl}/api/session`, { headers: { cookie } }).then((r) => r.json());
  assert.deepEqual(session, { authenticated: true, username: 'admin', role: 'admin' });
});

test('cookie adulterado, de outro segredo ou de outro usuário com o mesmo id é recusado', async (t) => {
  const a = await startInstance(t);
  const b = await startInstance(t);
  const other = await startInstance(t, { secret: 'outro-segredo-completamente-diferente' });

  (await a.db.createUser({ username: 'ana', password: '1', role: 'admin' }));
  (await b.db.createUser({ username: 'bruno', password: '1', role: 'admin' }));
  const anaCookie = await login(a.baseUrl, 'ana', '1');

  // Mesmo id, outra pessoa: não pode herdar o acesso.
  assert.equal((await fetch(`${b.baseUrl}/api/admin/users`, { headers: { cookie: anaCookie } })).status, 401);
  // Outro segredo: assinatura inválida.
  assert.equal((await fetch(`${other.baseUrl}/api/admin/users`, { headers: { cookie: anaCookie } })).status, 401);
  // Conteúdo trocado sem refazer a assinatura.
  const [name, value] = anaCookie.split('=');
  const [payload, signature] = value.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), u: 'admin', uid: 1 }))
    .toString('base64url');
  assert.equal((await fetch(`${a.baseUrl}/api/admin/users`, { headers: { cookie: `${name}=${forged}.${signature}` } })).status, 401);
});

test('sessão expirada é recusada e o logout apaga o cookie', async (t) => {
  const a = await startInstance(t);
  const cookie = await login(a.baseUrl, 'admin', 'admin123');
  const logout = await fetch(`${a.baseUrl}/api/logout`, { method: 'POST', headers: { cookie } });
  assert.match(logout.headers.get('set-cookie'), /companhia\.sid=;/);

  const { signSession } = require('../server/session.js');
  const expired = signSession({ uid: 1, u: 'admin', iat: Date.now() - 5 * 3600e3, exp: Date.now() - 1000 }, SECRET);
  assert.equal((await fetch(`${a.baseUrl}/api/admin/users`, { headers: { cookie: `companhia.sid=${expired}` } })).status, 401);
});

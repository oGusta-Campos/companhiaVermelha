// Testes do banco Postgres (o mesmo tipo de banco do Supabase).
// Rodam só quando TEST_DATABASE_URL aponta para um Postgres de teste, por exemplo:
//   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres npm test
// Cada teste cria um banco novo e o apaga no final.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { test } = require('node:test');

const ADMIN_URL = process.env.TEST_DATABASE_URL;
const skip = ADMIN_URL ? false : 'defina TEST_DATABASE_URL para testar com Postgres';
const SEED_PATH = path.resolve(__dirname, '../data/seed-cards.json');

async function freshDatabase(t) {
  const { Client } = require('pg');
  const name = `cv_test_${crypto.randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  t.after(async () => {
    const cleanup = new Client({ connectionString: ADMIN_URL });
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await cleanup.end();
  });
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

async function open(t, databaseUrl, adminPassword = 'senha-admin-teste') {
  const { openDatabase } = require('../server/database.js');
  const opened = await openDatabase({ databaseUrl, seedPath: SEED_PATH, adminPassword });
  t.after(() => opened.db.close());
  return opened;
}

test('Postgres: cria tabelas, seed e admin uma vez só, mesmo com duas cópias abrindo juntas', { skip }, async (t) => {
  const url = await freshDatabase(t);
  const [first, second] = await Promise.all([open(t, url), open(t, url)]);
  const seedCount = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8')).length;
  const cards = [...await first.db.listCards('destination'), ...await first.db.listCards('article')];
  assert.equal(cards.length, seedCount);
  assert.deepEqual((await second.db.listUsers()).map((user) => user.username), ['admin']);
  assert.equal(typeof cards[0].id, 'number');
  assert.ok(Array.isArray(cards[0].tags));

  // Dados gravados por uma cópia aparecem na outra: é isso que corrige o Vercel.
  const created = await first.db.createUser({ username: 'Maria', password: 'x', role: 'user' });
  assert.equal((await second.db.getUserById(created.id)).username, 'Maria');
  assert.equal((await second.db.getUserByUsername('maria')).id, created.id);
  await assert.rejects(second.db.createUser({ username: 'MARIA', password: 'y', role: 'user' }), { code: 'DUPLICATE_USER' });
});

test('Postgres: cards, usuários e último admin', { skip }, async (t) => {
  const { db } = await open(t, await freshDatabase(t));
  const card = await db.createCard({
    type: 'article', title: 'Novo', category: 'Cuba', summary: 'Resumo', details: 'Detalhes',
    tags: ['a', 'b'], image: null, sortOrder: 99
  });
  assert.deepEqual(card.tags, ['a', 'b']);
  assert.equal((await db.updateCard(card.id, { ...card, title: 'Editado' })).title, 'Editado');
  assert.equal(await db.updateCard(999999, { ...card }), null);
  assert.equal(await db.deleteCard(card.id), true);
  assert.equal(await db.deleteCard(card.id), false);

  const admin = await db.getUserByUsername('admin');
  await assert.rejects(db.deleteUser(admin.id), { code: 'LAST_ADMIN' });
  const other = await db.createUser({ username: 'segundo', password: '2', role: 'admin' });
  assert.equal(await db.deleteUser(other.id), true);
  assert.equal(await db.getUserById(other.id), null);
});

test('Postgres: chat completo e RLS ligado nas tabelas', { skip }, async (t) => {
  const url = await freshDatabase(t);
  const { db } = await open(t, url);
  const { token, conversation } = await db.createConversation({ name: 'Ana', message: 'Olá' });
  assert.equal(conversation.status, 'aguardando');
  assert.match(conversation.createdAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal((await db.addAdminMessage(conversation.id, 'admin', 'Oi')).status, 'respondida');
  assert.equal((await db.addVisitorMessage(token, 'Valeu')).status, 'aguardando');
  const list = await db.listConversations();
  assert.equal(list[0].messageCount, 3);
  assert.equal(list[0].lastMessage, 'Valeu');
  const closed = await db.closeConversationByToken(token);
  assert.equal(closed.closedBy, 'visitor');
  await assert.rejects(db.addVisitorMessage(token, 'mais'), { code: 'CHAT_CLOSED' });

  const { Client } = require('pg');
  const client = new Client({ connectionString: url });
  await client.connect();
  const { rows } = await client.query(
    "SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND NOT relrowsecurity"
  );
  await client.end();
  assert.deepEqual(rows, [], 'todas as tabelas devem ter RLS ligado');
});

test('Postgres: login e chat pela API', { skip }, async (t) => {
  const { lazyDatabase, openDatabase } = require('../server/database.js');
  const { createApp } = require('../server/app.js');
  const databaseUrl = await freshDatabase(t);
  const db = lazyDatabase(() => openDatabase({ databaseUrl, seedPath: SEED_PATH, adminPassword: 'senha-admin-teste' }));
  t.after(() => db.close());
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-pg-public-'));
  t.after(() => fs.rmSync(publicDir, { recursive: true, force: true }));
  const app = createApp({ db, sessionSecret: 'test-only-session-secret-32-bytes-minimum', publicDir });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body, headers = {}) => fetch(base + url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
  });

  const login = await post('/api/login', { username: 'admin', password: 'senha-admin-teste' });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/api/admin/users', { username: 'aluno', password: '1', role: 'user' }, { cookie })).status, 201);
  const duplicate = await post('/api/admin/users', { username: 'Aluno', password: '1', role: 'user' }, { cookie });
  assert.equal(duplicate.status, 409);

  const started = await (await post('/api/chat', { message: 'Oi' })).json();
  const reply = await post(`/api/admin/chats/${started.conversation.id}/messages`, { message: 'Olá!' }, { cookie });
  assert.equal(reply.status, 201);
  const seen = await (await fetch(`${base}/api/chat`, { headers: { 'x-chat-token': started.token } })).json();
  assert.equal(seen.messages.at(-1).body, 'Olá!');
});

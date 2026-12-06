const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { initializeDatabase } = require('../server/database.js');
const { createApp } = require('../server/app.js');

async function tempDatabase(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'companhia-chat-test-'));
  const { db } = (await initializeDatabase(
    path.join(root, 'data', 'test.sqlite'),
    path.resolve(__dirname, '../data/seed-cards.json'),
    { adminPassword: 'senha-admin-teste' }
  ));
  t.after(async () => {
    (await db.close());
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { db, root };
}

async function startServer(t) {
  const { db, root } = await tempDatabase(t);
  const publicDir = path.join(root, 'public');
  fs.mkdirSync(path.join(publicDir, 'assets', 'images'), { recursive: true });
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<body><h1>público</h1></body>');
  const app = createApp({ db, sessionSecret: 'test-only-session-secret-32-bytes-minimum', publicDir });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { db, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

function json(method, body, headers = {}) {
  return { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

async function adminCookie(baseUrl) {
  const response = await fetch(`${baseUrl}/api/login`, json('POST', { username: 'admin', password: 'senha-admin-teste' }));
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

test('conversa muda de status: aguardando → respondida → aguardando → encerrada', async (t) => {
  const { db } = await tempDatabase(t);
  const { token, conversation } = (await db.createConversation({ name: '  Ana ', message: ' Olá, tudo bem? ' }));
  assert.ok(token.length >= 30);
  assert.equal(conversation.visitorName, 'Ana');
  assert.equal(conversation.status, 'aguardando');
  assert.deepEqual(conversation.messages.map((m) => [m.sender, m.body]), [['visitor', 'Olá, tudo bem?']]);

  const answered = (await db.addAdminMessage(conversation.id, 'admin', 'Oi, Ana!'));
  assert.equal(answered.status, 'respondida');
  assert.equal(answered.messages.at(-1).authorName, 'admin');

  const again = (await db.addVisitorMessage(token, 'Obrigada!'));
  assert.equal(again.status, 'aguardando');
  assert.equal((await db.getConversationByToken(token)).messages.length, 3);

  const closed = (await db.closeConversation(conversation.id));
  assert.equal(closed.status, 'encerrada');
  await assert.rejects(async () => (await db.addVisitorMessage(token, 'Mais uma')), { code: 'CHAT_CLOSED' });
  await assert.rejects(async () => (await db.addAdminMessage(conversation.id, 'admin', 'Mais uma')), { code: 'CHAT_CLOSED' });
});

test('chat valida mensagens e não aceita token desconhecido', async (t) => {
  const { db } = await tempDatabase(t);
  await assert.rejects(async () => (await db.createConversation({ message: '   ' })), TypeError);
  await assert.rejects(async () => (await db.createConversation({ message: 'x'.repeat(1001) })), TypeError);
  await assert.rejects(async () => (await db.createConversation({ name: 'n'.repeat(61), message: 'oi' })), TypeError);
  assert.equal((await db.createConversation({ message: 'oi' })).conversation.visitorName, 'Visitante');
  assert.equal((await db.getConversationByToken('token-inexistente')), null);
  assert.equal((await db.addVisitorMessage('token-inexistente', 'oi')), null);
  assert.equal((await db.getConversation(9999)), null);
});

test('API do chat: visitante envia, admin responde e visitante vê a resposta', async (t) => {
  const { baseUrl } = await startServer(t);

  const created = await fetch(`${baseUrl}/api/chat`, json('POST', { name: 'Bruno', message: 'Quanto tempo para a China?' }));
  assert.equal(created.status, 201);
  const { token, conversation } = await created.json();
  assert.equal(conversation.status, 'aguardando');
  assert.equal(conversation.token_hash, undefined);

  assert.equal((await fetch(`${baseUrl}/api/chat`)).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/chat`, { headers: { 'x-chat-token': 'errado' } })).status, 404);

  assert.equal((await fetch(`${baseUrl}/api/admin/chats`)).status, 401);
  const cookie = await adminCookie(baseUrl);
  const list = await fetch(`${baseUrl}/api/admin/chats`, { headers: { cookie } }).then((r) => r.json());
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'aguardando');
  assert.equal(list[0].lastMessage, 'Quanto tempo para a China?');

  const answer = await fetch(`${baseUrl}/api/admin/chats/${conversation.id}/messages`,
    json('POST', { message: 'Recomendamos de 10 a 14 dias.' }, { cookie }));
  assert.equal(answer.status, 201);
  assert.equal((await answer.json()).status, 'respondida');

  const seen = await fetch(`${baseUrl}/api/chat`, { headers: { 'x-chat-token': token } }).then((r) => r.json());
  assert.equal(seen.status, 'respondida');
  assert.deepEqual(seen.messages.map((m) => m.sender), ['visitor', 'admin']);

  const followUp = await fetch(`${baseUrl}/api/chat/messages`, json('POST', { message: 'Valeu!' }, { 'x-chat-token': token }));
  assert.equal(followUp.status, 201);
  assert.equal((await followUp.json()).status, 'aguardando');

  const empty = await fetch(`${baseUrl}/api/chat/messages`, json('POST', { message: '' }, { 'x-chat-token': token }));
  assert.equal(empty.status, 400);

  const closed = await fetch(`${baseUrl}/api/admin/chats/${conversation.id}/close`, { method: 'POST', headers: { cookie } });
  assert.equal((await closed.json()).status, 'encerrada');
  const afterClose = await fetch(`${baseUrl}/api/chat/messages`, json('POST', { message: 'Oi?' }, { 'x-chat-token': token }));
  assert.equal(afterClose.status, 409);

  assert.equal((await fetch(`${baseUrl}/api/admin/chats/abc`, { headers: { cookie } })).status, 400);
  assert.equal((await fetch(`${baseUrl}/api/admin/chats/999`, { headers: { cookie } })).status, 404);
});

test('páginas servidas pelo Express recebem o script do chat', async (t) => {
  const { baseUrl } = await startServer(t);
  const html = await fetch(`${baseUrl}/`).then((r) => r.text());
  assert.match(html, /src="\/js\/chat\.js"/);
});

test('visitante pode encerrar a própria conversa', async (t) => {
  const { baseUrl } = await startServer(t);
  const { token } = await fetch(`${baseUrl}/api/chat`, json('POST', { message: 'Oi' })).then((r) => r.json());
  assert.equal((await fetch(`${baseUrl}/api/chat/close`, { method: 'POST' })).status, 404);
  const closed = await fetch(`${baseUrl}/api/chat/close`, { method: 'POST', headers: { 'x-chat-token': token } });
  assert.equal(closed.status, 200);
  const body = await closed.json();
  assert.equal(body.status, 'encerrada');
  assert.equal(body.closedBy, 'visitor');
  const after = await fetch(`${baseUrl}/api/chat/messages`, json('POST', { message: 'Mais uma' }, { 'x-chat-token': token }));
  assert.equal(after.status, 409);
  const cookie = await adminCookie(baseUrl);
  const list = await fetch(`${baseUrl}/api/admin/chats`, { headers: { cookie } }).then((r) => r.json());
  assert.equal(list[0].status, 'encerrada');
});

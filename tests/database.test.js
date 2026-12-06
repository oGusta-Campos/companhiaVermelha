const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let databaseModule = null;
try {
  databaseModule = require('../server/database.js');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}

function makeSeedCards() {
  const destinations = ['Cuba', 'China', 'Vietnã'].map((country, index) => ({
    type: 'destination',
    title: country,
    category: country,
    summary: `Resumo de ${country}`,
    details: `Detalhes de ${country}`,
    tags: ['cultura', 'turismo'],
    image: `assets/images/${['cuba', 'china', 'vietna'][index]}.jpg`,
    sortOrder: index
  }));
  const articles = ['Havana', 'Pequim', 'Vietnã', 'Acadêmica', 'China atual'].map((title, index) => ({
    type: 'article',
    title,
    category: 'Cultura',
    summary: `Resumo de ${title}`,
    details: `Detalhes de ${title}`,
    tags: ['cultura'],
    image: null,
    sortOrder: index
  }));
  return [...destinations, ...articles];
}

async function openDatabase(t) {
  assert.ok(databaseModule, 'server/database.js deve exportar o armazenamento SQLite');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'companhia-db-test-'));
  const dbPath = path.join(directory, 'data', 'test.sqlite');
  const seedPath = path.join(directory, 'seed.json');
  fs.writeFileSync(seedPath, JSON.stringify(makeSeedCards()));
  const opened = (await databaseModule.initializeDatabase(dbPath, seedPath));
  let cleanupDatabase = opened.db;
  t.after(async () => {
    await cleanupDatabase.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return {
    ...opened,
    dbPath,
    seedPath,
    replaceCleanupDatabase(database) { cleanupDatabase = database; }
  };
}

test('cria admin inicial, semeia os oito cards e não reaplica o seed ao reabrir', async (t) => {
  const opened = await openDatabase(t);
  const { db, initialAdminPassword } = opened;

  assert.equal((await db.listCards('destination')).length, 3);
  assert.equal((await db.listCards('article')).length, 5);
  assert.equal((await db.listCards('destination'))[0].title, 'Cuba');
  assert.equal(typeof initialAdminPassword, 'string');
  assert.ok(initialAdminPassword.length >= 24);

  const admin = (await db.getUserByUsername('admin'));
  assert.equal(admin.role, 'admin');
  assert.notEqual(admin.passwordHash, initialAdminPassword);
  assert.ok(admin.passwordSalt);
  assert.equal(databaseModule.verifyPassword(admin, initialAdminPassword), true);
  assert.equal(databaseModule.verifyPassword(admin, 'senha-incorreta'), false);

  const card = (await db.listCards('destination'))[0];
  (await db.updateCard(card.id, { ...card, title: 'Cuba editada' }));
  (await db.close());

  const reopened = (await databaseModule.initializeDatabase(opened.dbPath, opened.seedPath));
  opened.replaceCleanupDatabase(reopened.db);
  assert.equal(reopened.initialAdminPassword, null);
  assert.equal((await reopened.db.getUserByUsername('admin')).username, 'admin');
  assert.equal((await reopened.db.listCards('destination'))[0].title, 'Cuba editada');
  assert.equal((await reopened.db.listCards('destination')).length, 3);
});

test('cria, edita e apaga cards mantendo tags e ordem', async (t) => {
  const { db } = await openDatabase(t);
  const created = (await db.createCard({
    type: 'article',
    title: 'Novo artigo',
    category: 'História',
    summary: 'Resumo novo',
    details: 'Texto detalhado',
    tags: ['história', 'cultura'],
    image: null,
    sortOrder: 20
  }));

  assert.equal(created.title, 'Novo artigo');
  assert.deepEqual(created.tags, ['história', 'cultura']);
  assert.equal((await db.listCards('article')).at(-1).id, created.id);

  const updated = (await db.updateCard(created.id, { ...created, title: 'Artigo revisado' }));
  assert.equal(updated.title, 'Artigo revisado');
  assert.equal((await db.deleteCard(created.id)), true);
  assert.equal((await db.listCards('article')).some((card) => card.id === created.id), false);
  assert.equal((await db.deleteCard(created.id)), false);
});

test('recusa tipo de card e papel de usuário inválidos', async (t) => {
  const { db } = await openDatabase(t);

  await assert.rejects(async () => (await db.createCard({
    type: 'user', title: 'x', category: 'x', summary: 'x', details: 'x', tags: []
  })), /tipo|type/i);
  await assert.rejects(async () => (await db.createUser({
    username: 'alice', password: 'senha-segura-123', role: 'owner'
  })), /papel|role/i);
  assert.equal((await db.getUserByUsername('alice')), null);
});

test('persiste usuários e lista apenas informações seguras', async (t) => {
  const { db } = await openDatabase(t);
  const created = (await db.createUser({
    username: 'maria',
    password: 'senha-forte-123',
    role: 'user'
  }));

  assert.equal(created.username, 'maria');
  assert.equal(created.role, 'user');
  assert.equal(typeof created.id, 'number');
  assert.deepEqual((await db.listUsers()).map(({ username, role }) => ({ username, role })), [
    { username: 'admin', role: 'admin' },
    { username: 'maria', role: 'user' }
  ]);
  assert.equal(Object.hasOwn((await db.listUsers())[1], 'passwordHash'), false);
});

test('apaga contas de usuários e administradores preservando o último admin', async (t) => {
  const { db } = await openDatabase(t);
  const admin = (await db.getUserByUsername('admin'));
  await assert.rejects(async () => (await db.deleteUser(admin.id)), { code: 'LAST_ADMIN' });
  assert.ok((await db.getUserById(admin.id)));
  const user = (await db.createUser({ username: 'removivel', password: '1', role: 'user' }));
  const otherAdmin = (await db.createUser({ username: 'segundo-admin', password: '2', role: 'admin' }));
  assert.equal((await db.deleteUser(user.id)), true);
  assert.equal((await db.getUserById(user.id)), null);
  assert.equal((await db.getUserByUsername('removivel')), null);
  assert.equal((await db.deleteUser(user.id)), false);
  assert.equal((await db.deleteUser(otherAdmin.id)), true);
  await assert.rejects(async () => (await db.deleteUser(admin.id)), { code: 'LAST_ADMIN' });
  assert.deepEqual((await db.listUsers()).map((saved) => saved.id), [admin.id]);
});

test('não restaura o seed depois que todos os cards são apagados', async (t) => {
  const opened = await openDatabase(t);
  const { db } = opened;
  const cards = [...(await db.listCards('destination')), ...(await db.listCards('article'))];
  for (const card of cards) assert.equal((await db.deleteCard(card.id)), true);
  assert.equal((await db.listCards('destination')).length + (await db.listCards('article')).length, 0);
  (await db.close());

  const reopened = (await databaseModule.initializeDatabase(opened.dbPath, opened.seedPath));
  opened.replaceCleanupDatabase(reopened.db);
  assert.equal((await reopened.db.listCards('destination')).length + (await reopened.db.listCards('article')).length, 0);
  assert.equal(reopened.initialAdminPassword, null);
});

test('persiste cards e usuários criados pelo administrador após reabrir', async (t) => {
  const opened = await openDatabase(t);
  const card = (await opened.db.createCard({
    type: 'article', title: 'Card persistente', category: 'Cuba', summary: 'Resumo',
    details: 'Detalhes', tags: ['cultura'], image: null, sortOrder: 50
  }));
  (await opened.db.createUser({ username: 'persistente', password: 'senha-forte-123', role: 'user' }));
  (await opened.db.close());

  const reopened = (await databaseModule.initializeDatabase(opened.dbPath, opened.seedPath));
  opened.replaceCleanupDatabase(reopened.db);
  assert.ok((await reopened.db.listCards('article')).some((saved) => saved.id === card.id && saved.title === card.title));
  assert.equal((await reopened.db.getUserByUsername('persistente')).role, 'user');
});

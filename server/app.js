const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const { createAuthMiddleware } = require('./auth');

const PUBLIC_PAGES = [
  'index.html', 'destinos.html', 'experiencias.html', 'roteiros.html', 'caderno.html', 'faq.html', 'contato.html'
];
const CARD_TYPES = new Set(['destination', 'article']);
const AUTH_SCRIPT = '<script src="/js/auth.js" defer></script>';
const PUBLIC_CARD_SCRIPT = '<script src="/js/public-cards.js" defer></script>';
const CHAT_SCRIPT = '<script src="/js/chat.js" defer></script>';

function sendPublicPage(publicDir, page) {
  return (req, res) => {
    fs.readFile(path.join(publicDir, page), 'utf8', (error, markup) => {
      if (error) return res.status(error.code === 'ENOENT' ? 404 : 500).send('Página não encontrada.');
      const scripts = [];
      if (!markup.includes('/js/auth.js') && !markup.includes('js/auth.js')) scripts.push(AUTH_SCRIPT);
      if ((page === 'destinos.html' || page === 'caderno.html') && !markup.includes('/js/public-cards.js')) {
        scripts.push(PUBLIC_CARD_SCRIPT);
      }
      if (!markup.includes('/js/chat.js')) scripts.push(CHAT_SCRIPT);
      if (scripts.length) {
        const injected = scripts.join('\n');
        markup = /<\/body\s*>/i.test(markup)
          ? markup.replace(/<\/body\s*>/i, `${injected}\n</body>`)
          : `${markup}\n${injected}`;
      }
      return res.type('html').send(markup);
    });
  };
}

function makeCardInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('Envie os dados do card em JSON.');
  }
  const image = body.image === undefined || body.image === null || body.image === '' ? null : body.image;
  if (image !== null && typeof image !== 'string') throw new TypeError('Imagem inválida.');
  const sortOrder = body.sortOrder === undefined ? 0 : body.sortOrder;
  if (!Number.isInteger(sortOrder) || sortOrder < 0) throw new TypeError('Ordem inválida.');
  return {
    type: body.type,
    title: body.title,
    category: body.category,
    summary: body.summary,
    details: body.details,
    tags: body.tags,
    image,
    sortOrder
  };
}

function validateImageAsset(image, publicDir) {
  if (image === null || image === undefined || image === '') return null;
  if (typeof image !== 'string' || !/^assets\/images\/[a-zA-Z0-9_.-]+$/.test(image)) {
    throw new TypeError('Escolha uma imagem existente dentro de assets/images.');
  }
  let imagesRoot;
  let imagePath;
  try {
    imagesRoot = fs.realpathSync(path.join(publicDir, 'assets', 'images'));
    imagePath = fs.realpathSync(path.resolve(publicDir, image));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw new TypeError('Escolha uma imagem existente dentro de assets/images.');
    }
    throw error;
  }
  const prefix = imagesRoot.endsWith(path.sep) ? imagesRoot : `${imagesRoot}${path.sep}`;
  if (!imagePath.startsWith(prefix) || !fs.statSync(imagePath).isFile()) {
    throw new TypeError('Escolha uma imagem existente dentro de assets/images.');
  }
  return path.relative(publicDir, imagePath).split(path.sep).join('/');
}

function sendError(res, error) {
  if (error instanceof TypeError) {
    return res.status(400).json({ error: error.message });
  }
  if (error && /UNIQUE constraint failed/i.test(error.message)) {
    return res.status(409).json({ error: 'Já existe um registro com esses dados.' });
  }
  return res.status(500).json({ error: 'Não foi possível concluir a operação.' });
}

function parseId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function sendChatError(res, error) {
  if (error && (error.code === 'CHAT_CLOSED' || error.code === 'CHAT_LIMIT')) {
    return res.status(409).json({ error: error.message });
  }
  return sendError(res, error);
}

function createApp({ db, sessionSecret, publicDir, adminDir = path.join(publicDir, 'admin'), secureCookies = false }) {
  if (!db || !sessionSecret || !publicDir) throw new TypeError('Banco, segredo de sessão e pasta pública são obrigatórios.');

  const app = express();
  const auth = createAuthMiddleware(db);
  app.disable('x-powered-by');
  if (secureCookies) app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));
  app.use(session({
    name: 'companhia.sid',
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'strict',
      secure: secureCookies,
      maxAge: 4 * 60 * 60 * 1000
    }
  }));

  app.get('/', sendPublicPage(publicDir, 'index.html'));
  PUBLIC_PAGES.forEach((page) => {
    app.get(`/${page}`, sendPublicPage(publicDir, page));
  });
  app.get('/login.html', (req, res) => res.sendFile(path.join(publicDir, 'login.html')));
  for (const folder of ['css', 'js', 'assets']) {
    app.use(`/${folder}`, express.static(path.join(publicDir, folder), { index: false, dotfiles: 'deny' }));
  }

  app.get('/admin', (req, res, next) => {
    if (!req.session.userId) return res.redirect('/login.html?next=%2Fadmin');
    return auth.requireAdmin(req, res, next);
  }, (req, res) => {
    res.sendFile(path.join(adminDir, 'admin.html'), (error) => {
      if (error && !res.headersSent) res.status(error.statusCode || 404).send('Painel administrativo não encontrado.');
    });
  });

  app.get('/api/session', (req, res) => {
    const user = req.session && req.session.userId ? db.getUserById(req.session.userId) : null;
    if (!user) return res.json({ authenticated: false, username: null, role: null });
    return res.json({ authenticated: true, username: user.username, role: user.role });
  });

  app.post('/api/login', (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const user = auth.authenticate(username, password);
    if (!user) return res.status(401).json({ error: 'Usuário ou senha inválidos.' });
    req.session.regenerate((error) => {
      if (error) return res.status(500).json({ error: 'Não foi possível iniciar a sessão.' });
      req.session.userId = user.id;
      return res.json({ authenticated: true, username: user.username, role: user.role });
    });
  });

  app.post('/api/logout', (req, res) => {
    if (!req.session) return res.json({ authenticated: false });
    req.session.destroy((error) => {
      if (error) return res.status(500).json({ error: 'Não foi possível encerrar a sessão.' });
      res.clearCookie('companhia.sid', { httpOnly: true, sameSite: 'strict', secure: secureCookies });
      return res.json({ authenticated: false });
    });
  });

  app.get('/api/cards', (req, res) => {
    const type = req.query.type;
    if (!CARD_TYPES.has(type)) return res.status(400).json({ error: 'Tipo de card inválido.' });
    return res.json(db.listCards(type));
  });

  app.get('/api/admin/users', auth.requireAdmin, (req, res) => res.json(db.listUsers()));
  app.post('/api/admin/users', auth.requireAdmin, (req, res) => {
    try {
      const created = db.createUser(req.body);
      return res.status(201).json(created);
    } catch (error) {
      if (error && /UNIQUE constraint failed/i.test(error.message)) {
        return res.status(409).json({ error: 'Já existe um usuário com esse nome. Escolha outro nome de acesso.' });
      }
      return sendError(res, error);
    }
  });

  app.delete('/api/admin/users/:id', auth.requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Identificador de usuário inválido.' });
    if (id === req.user.id) return res.status(409).json({ error: 'Você não pode apagar a conta que está usando.' });
    try {
      if (!db.deleteUser(id)) return res.status(404).json({ error: 'Usuário não encontrado.' });
      return res.json({ deleted: true });
    } catch (error) {
      if (error.code === 'LAST_ADMIN') return res.status(409).json({ error: error.message });
      return sendError(res, error);
    }
  });

  app.get('/api/admin/cards', auth.requireAdmin, (req, res) => {
    const type = req.query.type;
    if (type && !CARD_TYPES.has(type)) return res.status(400).json({ error: 'Tipo de card inválido.' });
    try {
      return res.json(type ? db.listCards(type) : [...db.listCards('destination'), ...db.listCards('article')]);
    } catch (error) {
      return sendError(res, error);
    }
  });

  app.post('/api/admin/cards', auth.requireAdmin, (req, res) => {
    try {
      const card = makeCardInput(req.body);
      card.image = validateImageAsset(card.image, publicDir);
      return res.status(201).json(db.createCard(card));
    } catch (error) {
      return sendError(res, error);
    }
  });

  app.patch('/api/admin/cards/:id', auth.requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Identificador de card inválido.' });
    try {
      const card = makeCardInput(req.body);
      card.image = validateImageAsset(card.image, publicDir);
      const updated = db.updateCard(id, card);
      if (!updated) return res.status(404).json({ error: 'Card não encontrado.' });
      return res.json(updated);
    } catch (error) {
      return sendError(res, error);
    }
  });

  app.delete('/api/admin/cards/:id', auth.requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Identificador de card inválido.' });
    if (!db.deleteCard(id)) return res.status(404).json({ error: 'Card não encontrado.' });
    return res.json({ deleted: true });
  });

  /* ---------- chat do balão (visitante) ---------- */
  app.post('/api/chat', (req, res) => {
    try {
      const user = req.session && req.session.userId ? db.getUserById(req.session.userId) : null;
      const created = db.createConversation({
        name: req.body?.name,
        message: req.body?.message,
        userId: user ? user.id : null,
        fallbackName: user ? user.username : 'Visitante'
      });
      return res.status(201).json(created);
    } catch (error) {
      return sendChatError(res, error);
    }
  });

  app.get('/api/chat', (req, res) => {
    const conversation = db.getConversationByToken(req.get('x-chat-token'));
    if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
    return res.json(conversation);
  });

  app.post('/api/chat/messages', (req, res) => {
    try {
      const conversation = db.addVisitorMessage(req.get('x-chat-token'), req.body?.message);
      if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
      return res.status(201).json(conversation);
    } catch (error) {
      return sendChatError(res, error);
    }
  });

  /* ---------- chat do balão (administração) ---------- */
  app.get('/api/admin/chats', auth.requireAdmin, (req, res) => res.json(db.listConversations()));

  app.get('/api/admin/chats/:id', auth.requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Identificador de conversa inválido.' });
    const conversation = db.getConversation(id);
    if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
    return res.json(conversation);
  });

  app.post('/api/admin/chats/:id/messages', auth.requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Identificador de conversa inválido.' });
    try {
      const conversation = db.addAdminMessage(id, req.user.username, req.body?.message);
      if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
      return res.status(201).json(conversation);
    } catch (error) {
      return sendChatError(res, error);
    }
  });

  app.post('/api/admin/chats/:id/close', auth.requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Identificador de conversa inválido.' });
    const conversation = db.closeConversation(id);
    if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
    return res.json(conversation);
  });

  app.use((req, res) => res.status(404).json({ error: 'Página não encontrada.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof SyntaxError && error.status === 400) {
      return res.status(400).json({ error: 'JSON inválido.' });
    }
    return sendError(res, error);
  });

  return app;
}

module.exports = { createApp, validateImageAsset };

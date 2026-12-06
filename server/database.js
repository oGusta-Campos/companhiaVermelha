const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const CARD_TYPES = new Set(['destination', 'article']);
const USER_ROLES = new Set(['user', 'admin']);
const MAX_TAGS = 12;
const CHAT_MAX_MESSAGE = 1000;
const CHAT_MAX_NAME = 60;
const CHAT_MAX_MESSAGES_PER_CONVERSATION = 100;

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { passwordHash, passwordSalt: salt };
}

function verifyPassword(user, password) {
  if (!user || typeof password !== 'string' || !user.passwordHash || !user.passwordSalt) return false;
  const candidate = crypto.scryptSync(password, user.passwordSalt, 64);
  const expected = Buffer.from(user.passwordHash, 'hex');
  return expected.length === candidate.length && crypto.timingSafeEqual(candidate, expected);
}

function validateCard(card) {
  if (!card || typeof card !== 'object' || !CARD_TYPES.has(card.type)) {
    throw new TypeError('Tipo de card inválido.');
  }
  const limits = { title: 140, category: 80, summary: 600, details: 8000 };
  for (const [field, maxLength] of Object.entries(limits)) {
    if (typeof card[field] !== 'string' || !card[field].trim() || card[field].length > maxLength) {
      throw new TypeError(`Campo ${field} inválido.`);
    }
  }
  if (!Array.isArray(card.tags) || card.tags.length > MAX_TAGS || card.tags.some((tag) =>
    typeof tag !== 'string' || !tag.trim() || tag.length > 40
  )) {
    throw new TypeError('Tags inválidas.');
  }
  if (card.image !== null && card.image !== undefined &&
      (typeof card.image !== 'string' || !/^assets\/images\/[\w.-]+$/.test(card.image))) {
    throw new TypeError('Caminho de imagem inválido.');
  }
  if (card.sortOrder !== undefined && (!Number.isInteger(card.sortOrder) || card.sortOrder < 0)) {
    throw new TypeError('Ordem inválida.');
  }
  return {
    type: card.type,
    title: card.title.trim(),
    category: card.category.trim(),
    summary: card.summary.trim(),
    details: card.details.trim(),
    tags: card.tags.map((tag) => tag.trim()),
    image: card.image || null,
    sortOrder: card.sortOrder || 0
  };
}

function toCard(row) {
  if (!row) return null;
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    category: row.category,
    summary: row.summary,
    details: row.details,
    tags: JSON.parse(row.tags_json),
    image: row.image,
    sortOrder: row.sort_order
  };
}

function toUser(row, includePassword = false) {
  if (!row) return null;
  const user = {
    id: row.id,
    username: row.username,
    role: row.role,
    createdAt: row.created_at
  };
  if (includePassword) {
    user.passwordHash = row.password_hash;
    user.passwordSalt = row.password_salt;
  }
  return user;
}

function validateUser({ username, password, role }) {
  if (typeof username !== 'string' || !/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    throw new TypeError('Nome de usuário inválido. Use de 3 a 32 letras, números, ponto, hífen ou sublinhado.');
  }
  if (typeof password !== 'string') {
    throw new TypeError('A senha deve ser um texto.');
  }
  if (!USER_ROLES.has(role)) throw new TypeError('Papel de usuário inválido.');
}

function hashChatToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function validateChatMessage(message) {
  if (typeof message !== 'string' || !message.trim()) {
    throw new TypeError('Escreva uma mensagem antes de enviar.');
  }
  if (message.length > CHAT_MAX_MESSAGE) {
    throw new TypeError(`A mensagem pode ter no máximo ${CHAT_MAX_MESSAGE} caracteres.`);
  }
  return message.trim();
}

function validateChatName(name) {
  if (name === undefined || name === null || name === '') return '';
  if (typeof name !== 'string' || name.length > CHAT_MAX_NAME) {
    throw new TypeError(`O nome pode ter no máximo ${CHAT_MAX_NAME} caracteres.`);
  }
  return name.trim();
}

function chatError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function toChatMessage(row) {
  return {
    id: row.id,
    sender: row.sender,
    authorName: row.author_name,
    body: row.body,
    createdAt: row.created_at
  };
}

function initializeDatabase(dbPath, seedPath, { adminPassword } = {}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const connection = new DatabaseSync(dbPath);
  connection.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK (type IN ('destination', 'article')),
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      summary TEXT NOT NULL,
      details TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      image TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      visitor_name TEXT NOT NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'aguardando' CHECK (status IN ('aguardando', 'respondida', 'encerrada')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
      sender TEXT NOT NULL CHECK (sender IN ('visitor', 'admin')),
      author_name TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS chat_messages_conversation ON chat_messages (conversation_id, id);
  `);
  const chatColumns = connection.prepare('PRAGMA table_info(chat_conversations)').all().map((column) => column.name);
  if (!chatColumns.includes('closed_by')) {
    connection.exec("ALTER TABLE chat_conversations ADD COLUMN closed_by TEXT CHECK (closed_by IN ('visitor', 'admin'))");
  }

  const seedMarker = connection.prepare("SELECT value FROM app_meta WHERE key = 'cards_seed_initialized'").get();
  if (!seedMarker) {
    const existingCards = connection.prepare('SELECT COUNT(*) AS total FROM cards').get().total;
    if (existingCards === 0) {
      const seedCards = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
      if (!Array.isArray(seedCards)) throw new TypeError('O arquivo de seed precisa conter uma lista de cards.');
      const insert = connection.prepare(`
        INSERT INTO cards (type, title, category, summary, details, tags_json, image, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      connection.exec('BEGIN');
      try {
        seedCards.forEach((card, index) => {
          const valid = validateCard({ ...card, sortOrder: card.sortOrder ?? index });
          insert.run(valid.type, valid.title, valid.category, valid.summary, valid.details,
            JSON.stringify(valid.tags), valid.image, valid.sortOrder);
        });
        connection.prepare("INSERT INTO app_meta (key, value) VALUES ('cards_seed_initialized', '1')").run();
        connection.exec('COMMIT');
      } catch (error) {
        connection.exec('ROLLBACK');
        connection.close();
        throw error;
      }
    } else {
      connection.prepare("INSERT INTO app_meta (key, value) VALUES ('cards_seed_initialized', '1')").run();
    }
  }

  let initialAdminPassword = null;
  const adminCount = connection.prepare("SELECT COUNT(*) AS total FROM users WHERE role = 'admin'").get().total;
  if (adminCount === 0) {
    const password = typeof adminPassword === 'string' && adminPassword ? adminPassword : crypto.randomBytes(24).toString('base64url');
    if (password !== adminPassword) initialAdminPassword = password;
    const { passwordHash, passwordSalt } = hashPassword(password);
    connection.prepare(`
      INSERT INTO users (username, password_hash, password_salt, role)
      VALUES (?, ?, ?, 'admin')
    `).run('admin', passwordHash, passwordSalt);
  }

  const cardQuery = connection.prepare('SELECT * FROM cards WHERE type = ? ORDER BY sort_order, id');
  const getCard = connection.prepare('SELECT * FROM cards WHERE id = ?');
  const usersQuery = connection.prepare('SELECT id, username, role, created_at FROM users ORDER BY id');
  const getUser = connection.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE');
  const getUserById = connection.prepare('SELECT id, username, role, created_at FROM users WHERE id = ?');
  const chatByToken = connection.prepare('SELECT * FROM chat_conversations WHERE token_hash = ?');
  const chatById = connection.prepare('SELECT * FROM chat_conversations WHERE id = ?');
  const chatMessages = connection.prepare('SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY id');
  const chatMessageCount = connection.prepare('SELECT COUNT(*) AS total FROM chat_messages WHERE conversation_id = ?');
  const insertChatMessage = connection.prepare(`
    INSERT INTO chat_messages (conversation_id, sender, author_name, body) VALUES (?, ?, ?, ?)
  `);
  const setChatStatus = connection.prepare(`
    UPDATE chat_conversations SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `);

  function toConversation(row) {
    if (!row) return null;
    return {
      id: row.id,
      visitorName: row.visitor_name,
      status: row.status,
      closedBy: row.closed_by || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messages: chatMessages.all(row.id).map(toChatMessage)
    };
  }

  function addChatMessage(row, sender, authorName, body) {
    if (row.status === 'encerrada') {
      throw chatError('CHAT_CLOSED', 'Esta conversa foi encerrada. Inicie uma nova conversa.');
    }
    if (chatMessageCount.get(row.id).total >= CHAT_MAX_MESSAGES_PER_CONVERSATION) {
      throw chatError('CHAT_LIMIT', 'Esta conversa atingiu o limite de mensagens. Inicie uma nova conversa.');
    }
    connection.exec('BEGIN');
    try {
      insertChatMessage.run(row.id, sender, authorName, body);
      setChatStatus.run(sender === 'admin' ? 'respondida' : 'aguardando', row.id);
      connection.exec('COMMIT');
    } catch (error) {
      connection.exec('ROLLBACK');
      throw error;
    }
    return toConversation(chatById.get(row.id));
  }

  const db = {
    listCards(type) {
      if (!CARD_TYPES.has(type)) throw new TypeError('Tipo de card inválido.');
      return cardQuery.all(type).map(toCard);
    },
    createCard(card) {
      const valid = validateCard(card);
      const result = connection.prepare(`
        INSERT INTO cards (type, title, category, summary, details, tags_json, image, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(valid.type, valid.title, valid.category, valid.summary, valid.details,
        JSON.stringify(valid.tags), valid.image, valid.sortOrder);
      return toCard(getCard.get(Number(result.lastInsertRowid)));
    },
    updateCard(id, card) {
      const valid = validateCard(card);
      const result = connection.prepare(`
        UPDATE cards SET type = ?, title = ?, category = ?, summary = ?, details = ?,
          tags_json = ?, image = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(valid.type, valid.title, valid.category, valid.summary, valid.details,
        JSON.stringify(valid.tags), valid.image, valid.sortOrder, id);
      return result.changes ? toCard(getCard.get(id)) : null;
    },
    deleteCard(id) {
      return connection.prepare('DELETE FROM cards WHERE id = ?').run(id).changes > 0;
    },
    listUsers() {
      return usersQuery.all().map((row) => toUser(row));
    },
    getUserByUsername(username) {
      return toUser(getUser.get(username), true);
    },
    getUserById(id) {
      return toUser(getUserById.get(id));
    },
    createUser(user) {
      validateUser(user);
      const { passwordHash, passwordSalt } = hashPassword(user.password);
      const result = connection.prepare(`
        INSERT INTO users (username, password_hash, password_salt, role) VALUES (?, ?, ?, ?)
      `).run(user.username.trim(), passwordHash, passwordSalt, user.role);
      return toUser(getUserById.get(Number(result.lastInsertRowid)));
    },
    deleteUser(id) {
      const result = connection.prepare(`
        DELETE FROM users WHERE id = ? AND (
          role <> 'admin' OR (SELECT COUNT(*) FROM users WHERE role = 'admin') > 1
        )
      `).run(id);
      if (result.changes > 0) return true;
      if (getUserById.get(id)?.role === 'admin') {
        const error = new Error('Não é possível apagar o último administrador.');
        error.code = 'LAST_ADMIN';
        throw error;
      }
      return false;
    },
    createConversation({ name, message, userId = null, fallbackName = 'Visitante' }) {
      const body = validateChatMessage(message);
      const visitorName = validateChatName(name) || fallbackName;
      const token = crypto.randomBytes(24).toString('base64url');
      connection.exec('BEGIN');
      let conversationId;
      try {
        const result = connection.prepare(`
          INSERT INTO chat_conversations (token_hash, visitor_name, user_id) VALUES (?, ?, ?)
        `).run(hashChatToken(token), visitorName, userId);
        conversationId = Number(result.lastInsertRowid);
        insertChatMessage.run(conversationId, 'visitor', visitorName, body);
        connection.exec('COMMIT');
      } catch (error) {
        connection.exec('ROLLBACK');
        throw error;
      }
      return { token, conversation: toConversation(chatById.get(conversationId)) };
    },
    getConversationByToken(token) {
      if (typeof token !== 'string' || !token || token.length > 100) return null;
      return toConversation(chatByToken.get(hashChatToken(token)));
    },
    addVisitorMessage(token, message) {
      const body = validateChatMessage(message);
      const row = typeof token === 'string' && token.length <= 100 ? chatByToken.get(hashChatToken(token)) : null;
      if (!row) return null;
      return addChatMessage(row, 'visitor', row.visitor_name, body);
    },
    listConversations() {
      return connection.prepare(`
        SELECT c.id, c.visitor_name, c.status, c.created_at, c.updated_at,
          (SELECT COUNT(*) FROM chat_messages m WHERE m.conversation_id = c.id) AS message_count,
          (SELECT body FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_body,
          (SELECT sender FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_sender
        FROM chat_conversations c
        ORDER BY CASE c.status WHEN 'aguardando' THEN 0 WHEN 'respondida' THEN 1 ELSE 2 END, c.updated_at DESC, c.id DESC
      `).all().map((row) => ({
        id: row.id,
        visitorName: row.visitor_name,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        messageCount: row.message_count,
        lastMessage: row.last_body,
        lastSender: row.last_sender
      }));
    },
    getConversation(id) {
      return toConversation(chatById.get(id));
    },
    addAdminMessage(id, adminName, message) {
      const body = validateChatMessage(message);
      const row = chatById.get(id);
      if (!row) return null;
      return addChatMessage(row, 'admin', adminName, body);
    },
    closeConversation(id, closedBy = 'admin') {
      const row = chatById.get(id);
      if (!row) return null;
      if (row.status !== 'encerrada') {
        connection.prepare(`
          UPDATE chat_conversations SET status = 'encerrada', closed_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
        `).run(closedBy === 'visitor' ? 'visitor' : 'admin', id);
      }
      return toConversation(chatById.get(id));
    },
    closeConversationByToken(token) {
      const row = typeof token === 'string' && token && token.length <= 100 ? chatByToken.get(hashChatToken(token)) : null;
      if (!row) return null;
      return this.closeConversation(row.id, 'visitor');
    },
    close() {
      connection.close();
    }
  };

  return { db, initialAdminPassword };
}

module.exports = { initializeDatabase, verifyPassword };

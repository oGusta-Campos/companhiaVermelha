const crypto = require('node:crypto');

// Sessão guardada no próprio cookie, assinada com HMAC.
//
// Antes, a sessão ficava na memória do processo (express-session). No Vercel
// cada requisição pode cair em uma cópia diferente da função, que não conhece
// aquela memória; o painel recebia 401 e mandava de volta para o login.
// Com o cookie assinado, qualquer cópia que tenha o mesmo segredo reconhece o
// login, e o servidor continua conferindo no banco se a conta ainda existe.

const COOKIE_NAME = 'companhia.sid';
const MAX_AGE_MS = 4 * 60 * 60 * 1000;
const REFRESH_AFTER_MS = 30 * 60 * 1000;

function hmac(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

function signSession(data, secret) {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${payload}.${hmac(payload, secret)}`;
}

function verifySession(value, secret, now = Date.now()) {
  if (typeof value !== 'string' || value.length > 1024) return null;
  const [payload, signature, extra] = value.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(hmac(payload, secret));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return null;
  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (error) {
    return null;
  }
  if (!data || !Number.isSafeInteger(data.uid) || typeof data.u !== 'string' ||
      typeof data.exp !== 'number' || data.exp <= now) {
    return null;
  }
  return data;
}

function readCookie(header, name) {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > -1 && part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch (error) {
        return null;
      }
    }
  }
  return null;
}

function createSessionMiddleware({ secret, secure = false }) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new TypeError('O segredo de sessão precisa ter pelo menos 16 caracteres.');
  }
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure, path: '/' };

  function writeCookie(res, user) {
    const now = Date.now();
    const value = signSession({ uid: user.id, u: user.username, iat: now, exp: now + MAX_AGE_MS }, secret);
    res.cookie(COOKIE_NAME, value, { ...cookieOptions, maxAge: MAX_AGE_MS });
  }

  return function session(req, res, next) {
    const data = verifySession(readCookie(req.headers.cookie, COOKIE_NAME), secret);
    req.session = {
      userId: data ? data.uid : null,
      username: data ? data.u : null,
      // Grava o login no cookie (usado em POST /api/login).
      login(user) {
        this.userId = user.id;
        this.username = user.username;
        writeCookie(res, user);
      },
      // Apaga o cookie (logout, conta removida ou cookie inválido).
      clear() {
        this.userId = null;
        this.username = null;
        res.clearCookie(COOKIE_NAME, cookieOptions);
      },
      // Renova o prazo de quem continua usando o site.
      touch(user) {
        if (data && Date.now() - data.iat > REFRESH_AFTER_MS) writeCookie(res, user);
      }
    };
    return next();
  };
}

module.exports = { COOKIE_NAME, MAX_AGE_MS, createSessionMiddleware, signSession, verifySession };

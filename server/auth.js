const { verifyPassword } = require('./database');

function createAuthMiddleware(db) {
  // Confere no banco a conta indicada pelo cookie. O nome também precisa bater,
  // para que um id reaproveitado em outro banco não herde o acesso de outra pessoa.
  async function currentUser(req) {
    const session = req.session;
    if (!session || !session.userId) return null;
    const user = await db.getUserById(session.userId);
    if (!user || user.username !== session.username) {
      session.clear();
      return null;
    }
    session.touch(user);
    return user;
  }

  async function requireLogin(req, res, next) {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: 'Autenticação necessária.' });
    req.user = user;
    return next();
  }

  function requireAdmin(req, res, next) {
    return requireLogin(req, res, () => {
      if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Acesso restrito a administradores.' });
      }
      return next();
    });
  }

  async function authenticate(username, password) {
    const user = await db.getUserByUsername(username);
    if (!user || !verifyPassword(user, password)) return null;
    return { id: user.id, username: user.username, role: user.role };
  }

  return { authenticate, currentUser, requireLogin, requireAdmin };
}

module.exports = { createAuthMiddleware };

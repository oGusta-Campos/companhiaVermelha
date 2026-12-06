const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('./server/app');
const { lazyDatabase, openDatabase } = require('./server/database');
const { startLocalServer } = require('./server/startup');

// No Vercel o código roda como função serverless: o disco do projeto é somente
// leitura (só o diretório temporário aceita escrita) e não existe porta para abrir.
const IS_VERCEL = Boolean(process.env.VERCEL);
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const ADMIN_DIR = path.join(__dirname, 'admin');
const SEED_PATH = path.join(__dirname, 'data', 'seed-cards.json');
const DB_PATH = process.env.DB_PATH || (IS_VERCEL
  ? path.join(os.tmpdir(), 'companhia-vermelha.sqlite')
  : path.join(__dirname, 'data', 'companhia-vermelha.sqlite'));

// Senha padrão simples, pois este site é só um projeto de teste.
// Defina ADMIN_PASSWORD para usar outra. Ela só vale quando o banco ainda não tem admin.
const DEFAULT_ADMIN_PASSWORD = 'admin123';

// Com DATABASE_URL (ou POSTGRES_URL, criada pela integração Supabase do Vercel)
// os dados ficam no Postgres do Supabase e não se perdem. Sem ela, usa SQLite.
const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
if (IS_VERCEL && !DATABASE_URL) {
  console.warn('DATABASE_URL não definida: usando SQLite temporário. Os dados somem quando o Vercel reinicia a função.');
}

const db = lazyDatabase(() => openDatabase({
  databaseUrl: DATABASE_URL,
  dbPath: DB_PATH,
  seedPath: SEED_PATH,
  adminPassword: process.env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD
}));
// O segredo assina o cookie de login. No Vercel cada cópia da função precisa usar
// o MESMO segredo, senão o login feito em uma cópia não vale na outra e o painel
// volta para a tela de login. O ideal é definir SESSION_SECRET nas variáveis de
// ambiente; sem ela, o segredo é derivado da senha do admin, que é igual em todas
// as cópias. Localmente, sem SESSION_SECRET, um segredo novo é gerado a cada início.
function resolveSessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!IS_VERCEL) return crypto.randomBytes(48).toString('hex');
  console.warn('SESSION_SECRET não definida: usando um segredo derivado da senha do admin. Defina SESSION_SECRET no Vercel.');
  const adminPassword = process.env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD;
  return crypto.createHash('sha256').update(`companhia-vermelha:sessao:${adminPassword}`).digest('hex');
}

const app = createApp({
  db,
  sessionSecret: resolveSessionSecret(),
  publicDir: PUBLIC_DIR,
  adminDir: ADMIN_DIR,
  secureCookies: IS_VERCEL
});

if (IS_VERCEL) {
  module.exports = app;
} else {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    console.error('PORT precisa ser um número entre 1 e 65535.');
    process.exit(1);
  }

  db.ready().then(({ initialAdminPassword }) => startServer(initialAdminPassword), (error) => {
    console.error(`Não foi possível abrir o banco de dados: ${error.message}`);
    process.exitCode = 1;
  });
}

function startServer(initialAdminPassword) {
  const server = startLocalServer(app, {
    port: PORT,
    initialAdminPassword,
    logger: console,
    onError(error) {
      if (error.code === 'EADDRINUSE') {
        console.error(`A porta ${PORT} já está em uso. No PowerShell, tente $env:PORT=3001; npm start.`);
      } else {
        console.error(`Não foi possível iniciar o servidor: ${error.message}`);
      }
      db.close();
      process.exitCode = 1;
    }
  });

  const shutdown = () => {
    server.close(() => {
      db.close().finally(() => process.exit(0));
    });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

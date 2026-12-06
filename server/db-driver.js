const fs = require('node:fs');
const path = require('node:path');

// Duas formas de guardar os dados, com a mesma interface assíncrona:
// - SQLite (arquivo local), usado no computador e nos testes;
// - Postgres (Supabase), usado no Vercel quando DATABASE_URL ou POSTGRES_URL existe.
// As consultas são escritas com "?" e o driver do Postgres troca por $1, $2...

const SQLITE_NOW = 'CURRENT_TIMESTAMP';
const POSTGRES_NOW = "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')";

function createSqliteDriver(dbPath) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const connection = new DatabaseSync(dbPath);
  connection.exec('PRAGMA foreign_keys = ON;');

  const query = {
    dialect: 'sqlite',
    now: SQLITE_NOW,
    async all(sql, params = []) {
      return connection.prepare(sql).all(...params);
    },
    async get(sql, params = []) {
      return connection.prepare(sql).get(...params) ?? null;
    },
    async run(sql, params = []) {
      return { changes: Number(connection.prepare(sql).run(...params).changes) };
    },
    async exec(sql) {
      connection.exec(sql);
    }
  };

  // Uma transação por vez: as consultas são assíncronas, então duas requisições
  // poderiam tentar abrir BEGIN ao mesmo tempo na mesma conexão.
  let queue = Promise.resolve();
  return {
    ...query,
    transaction(fn) {
      const run = queue.then(async () => {
        connection.exec('BEGIN');
        try {
          const result = await fn(query);
          connection.exec('COMMIT');
          return result;
        } catch (error) {
          connection.exec('ROLLBACK');
          throw error;
        }
      });
      queue = run.catch(() => {});
      return run;
    },
    async close() {
      await queue;
      connection.close();
    }
  };
}

function toPostgresParams(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

// O Supabase exige SSL. A string de conexão dele traz parâmetros (sslmode, supa)
// que o driver pg interpreta de forma mais rígida, então eles são removidos e o
// SSL é configurado aqui. Endereços locais (testes) seguem sem SSL.
function postgresConfig(connectionString) {
  const url = new URL(connectionString);
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  const wantsSsl = url.searchParams.get('sslmode') !== 'disable' && !local;
  for (const key of ['sslmode', 'supa', 'pgbouncer', 'sslrootcert']) url.searchParams.delete(key);
  return {
    connectionString: url.toString(),
    ssl: wantsSsl ? { rejectUnauthorized: false } : false,
    // Função serverless: poucas conexões por cópia, liberadas logo.
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000
  };
}

function createPostgresDriver(connectionString) {
  const { Pool } = require('pg');
  const pool = new Pool(postgresConfig(connectionString));
  pool.on('error', (error) => console.error('Conexão com o Postgres perdida:', error.message));

  function wrap(client) {
    return {
      dialect: 'postgres',
      now: POSTGRES_NOW,
      async all(sql, params = []) {
        return (await client.query(toPostgresParams(sql), params)).rows;
      },
      async get(sql, params = []) {
        return (await client.query(toPostgresParams(sql), params)).rows[0] ?? null;
      },
      async run(sql, params = []) {
        return { changes: (await client.query(toPostgresParams(sql), params)).rowCount };
      },
      async exec(sql) {
        await client.query(sql);
      }
    };
  }

  return {
    ...wrap(pool),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    }
  };
}

function isUniqueViolation(error) {
  return Boolean(error) && (error.code === '23505' || /UNIQUE constraint failed/i.test(error.message || ''));
}

module.exports = { createSqliteDriver, createPostgresDriver, isUniqueViolation, postgresConfig, toPostgresParams };

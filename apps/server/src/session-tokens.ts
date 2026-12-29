import type { DBAdapter, DBTransactionAdapter, Where } from 'better-auth';
import { hashSecret } from './tokens.js';

// better-auth keeps a session's token as it is in the cookie. The cookie also carries a
// signature made with the installation's key, but whoever reads the database, a backup of it
// or a replica may have the key as well. So the database gets the SHA-256, as it does of every
// other token of ours, and better-auth goes on seeing the token it asked with.

const MODEL = 'session';

type Asked = { model: string; where?: Where[] };

function hashed<T extends Asked>(asked: T): T {
  if (asked.model !== MODEL || !asked.where) return asked;
  const where = asked.where.map((one) => {
    if (one.field !== 'token') return one;
    if (typeof one.value === 'string') return { ...one, value: hashSecret(one.value) };
    return Array.isArray(one.value)
      ? { ...one, value: one.value.map((value) => hashSecret(String(value))) }
      : one;
  });
  return { ...asked, where };
}

/** The row with the token it was asked by: better-auth signs the cookie anew from it. */
function named<T>(asked: Asked, row: T): T {
  if (asked.model !== MODEL || typeof row !== 'object' || row === null) return row;
  const tokens = (asked.where ?? [])
    .filter(({ field }) => field === 'token')
    .flatMap(({ value }) => (Array.isArray(value) ? value.map(String) : [String(value)]));
  const stored = (row as { token?: unknown }).token;
  const token = tokens.find((one) => hashSecret(one) === stored);
  return token === undefined ? row : { ...row, token };
}

function wrapped<A extends DBTransactionAdapter>(adapter: A): A {
  return {
    ...adapter,
    create: async (asked: Parameters<A['create']>[0]) => {
      const token: unknown = asked.data.token;
      if (asked.model !== MODEL || typeof token !== 'string') return adapter.create(asked);
      const row = await adapter.create({
        ...asked,
        data: { ...asked.data, token: hashSecret(token) },
      });
      return { ...row, token };
    },
    findOne: async (asked: Parameters<A['findOne']>[0]) =>
      named(asked, await adapter.findOne(hashed(asked))),
    findMany: async (asked: Parameters<A['findMany']>[0]) =>
      (await adapter.findMany(hashed(asked))).map((row) => named(asked, row)),
    count: (asked: Parameters<A['count']>[0]) => adapter.count(hashed(asked)),
    update: async (asked: Parameters<A['update']>[0]) =>
      named(asked, await adapter.update(hashed(asked))),
    updateMany: (asked: Parameters<A['updateMany']>[0]) => adapter.updateMany(hashed(asked)),
    delete: (asked: Parameters<A['delete']>[0]) => adapter.delete(hashed(asked)),
    deleteMany: (asked: Parameters<A['deleteMany']>[0]) => adapter.deleteMany(hashed(asked)),
    consumeOne: async (asked: Parameters<A['consumeOne']>[0]) =>
      named(asked, await adapter.consumeOne(hashed(asked))),
    incrementOne: async (asked: Parameters<A['incrementOne']>[0]) =>
      named(asked, await adapter.incrementOne(hashed(asked))),
  } as A;
}

/** The adapter with the sessions' tokens hashed, inside its transactions too. */
export const hashingSessionTokens = (adapter: DBAdapter): DBAdapter => ({
  ...wrapped(adapter),
  transaction: (run) => adapter.transaction((inner) => run(wrapped(inner))),
});

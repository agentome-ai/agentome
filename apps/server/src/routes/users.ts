import {
  accounts,
  and,
  apiTokens,
  type Db,
  eq,
  inArray,
  isNull,
  runs,
  seats,
  sessions,
  sql,
  users,
} from '@agentome/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { verifyPassword } from 'better-auth/crypto';
import { Locale } from '@agentome/shared';
import { z } from 'zod';
import { transferAgentsOf } from '../agents/ownership.js';
import { browserOnly, hasPassword } from '../auth.js';
import { AppError, postgresCode } from '../errors.js';
import { lockAdmins, revokeInvitationsOf } from '../roles.js';
import { requestStop } from '../runs/service.js';
import { Name } from './validators.js';

export const Role = z.enum(['admin', 'member']);
// Lower-cased on the way in: users.email must be lower case.
export const Email = z.email().max(254).toLowerCase();
export { Name } from './validators.js';
const Handed = z.object({ id: z.uuid(), name: z.string() });
export const User = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: Role,
  locale: Locale.nullable(),
});
const Person = User.extend({ disabledAt: z.string().nullable(), createdAt: z.string() });

type UserRow = typeof users.$inferSelect;
export const toUser = ({ id, name, email, role, locale }: UserRow) => ({
  id,
  name,
  email,
  role,
  locale,
});
const toPerson = (row: UserRow) => ({
  ...toUser(row),
  disabledAt: row.disabledAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

/**
 * Creates a person who signs in with email and password, the rows better-auth's sign-up
 * writes, in the caller's transaction. Hash the password before the transaction starts.
 */
export async function insertUser(
  tx: Pick<Db, 'insert'>,
  user: {
    name: string;
    email: string;
    role: z.infer<typeof Role>;
    passwordHash: string;
    /** Somebody vouched for the address: the setup, or an invitation made out to it. */
    emailVerified: boolean;
  },
): Promise<UserRow> {
  let created: UserRow | undefined;
  try {
    [created] = await tx
      .insert(users)
      .values({
        name: user.name,
        email: user.email,
        role: user.role,
        emailVerified: user.emailVerified,
      })
      .returning();
  } catch (error) {
    if (postgresCode(error) !== '23505') throw error;
    throw new AppError(
      'email_taken',
      'Someone already has an account with this email. Sign in instead, or use another email.',
    );
  }
  if (!created) throw new Error('The insert returned no user');
  await tx.insert(accounts).values({
    userId: created.id,
    accountId: created.id,
    providerId: 'credential',
    password: user.passwordHash,
  });
  return created;
}

export const userRoutes: FastifyPluginAsyncZod<{ db: Db; passwordSignIn: boolean }> = async (
  app,
  { db, passwordSignIn },
) => {
  app.get(
    '/api/me',
    {
      onRequest: app.requireSession,
      schema: { summary: 'The signed-in person', response: { 200: User } },
    },
    async (request) => {
      // The session carries who the person is; their language is read here, where it is shown.
      const [row] = await db.select().from(users).where(eq(users.id, request.user.id));
      if (!row) throw new AppError('not_found', 'There is no such person');
      return toUser(row);
    },
  );

  // What the Account page shows of the second step: someone who signs in through Keycloak
  // alone has Keycloak's, and nothing here to turn on.
  app.get(
    '/api/me/two-factor',
    {
      onRequest: app.requireSession,
      schema: {
        summary: "Whether the signed-in person's password sign-in asks for a code",
        response: { 200: z.object({ available: z.boolean(), enabled: z.boolean() }) },
      },
    },
    async (request) => {
      const [me] = await db
        .select({ enabled: users.twoFactorEnabled })
        .from(users)
        .where(eq(users.id, request.user.id));
      return {
        available: passwordSignIn && (await hasPassword(db, request.user.id)),
        enabled: me?.enabled ?? false,
      };
    },
  );

  // The web app says the person is at work: a visible tab that has had input lately. Their place
  // on the server takes runs only while this is recent. A session in the browser only: a token,
  // an agent's among them, must not keep its person present.
  app.post(
    '/api/me/presence',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'Marks the signed-in person as present, for their place on the server',
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      browserOnly(request);
      await db
        .update(users)
        .set({ presentAt: sql`now()` })
        .where(eq(users.id, request.user.id));
      return reply.code(204).send(null);
    },
  );

  // The name, the language and the email a person signs in with. A new email asks for the password
  // too: an open session alone must not be enough to take the account's sign-in. Nor is it a way to
  // guess the password past sign-in's own limit: tries count for the person, from any address. The
  // password itself changes through better-auth (POST /api/auth/change-password).
  const passwordTries = app.createRateLimit({
    max: 10,
    timeWindow: 60_000,
    keyGenerator: (request) => request.user.id,
  });
  app.patch(
    '/api/me',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'Renames the signed-in person, changes their language or their email',
        body: z.object({
          name: Name.optional(),
          // null goes back to the browser's language.
          locale: Locale.nullable().optional(),
          email: Email.optional(),
          currentPassword: z.string().max(128).optional(),
        }),
        response: { 200: User },
      },
    },
    async (request) => {
      const { name, locale, email, currentPassword } = request.body;
      const me = request.user;
      const newEmail = email !== undefined && email !== me.email ? email : undefined;
      if (newEmail !== undefined) {
        const tries = await passwordTries(request);
        if (!tries.isAllowed && tries.isExceeded) {
          throw new AppError('rate_limited', 'Too many tries: wait a minute, then try again.');
        }
        const [account] = await db
          .select({ hash: accounts.password })
          .from(accounts)
          .where(and(eq(accounts.userId, me.id), eq(accounts.providerId, 'credential')));
        const right =
          account?.hash != null &&
          currentPassword !== undefined &&
          (await verifyPassword({ hash: account.hash, password: currentPassword }));
        if (!right) {
          throw new AppError(
            'invalid_password',
            'The current password is wrong. Check it, then try again.',
          );
        }
      }
      let row: UserRow | undefined;
      try {
        [row] = await db
          .update(users)
          // A new address is the person's word only: it no longer joins a Keycloak sign-in,
          // or anyone could take another person's address and catch their sign-in.
          .set({
            // A request that changes nothing still sets something: an empty SET is no SQL.
            updatedAt: new Date(),
            name,
            locale,
            email: newEmail,
            ...(newEmail !== undefined && { emailVerified: false }),
          })
          .where(eq(users.id, me.id))
          .returning();
      } catch (error) {
        if (postgresCode(error) !== '23505') throw error;
        throw new AppError('email_taken', 'Someone already has an account with this email.');
      }
      if (!row) throw new AppError('not_found', 'There is no such person');
      return toUser(row);
    },
  );

  app.get(
    '/api/users',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary: 'Everyone with an account',
        response: { 200: z.object({ users: z.array(Person) }) },
      },
    },
    async () => {
      const rows = await db.select().from(users).orderBy(users.createdAt);
      return { users: rows.map(toPerson) };
    },
  );

  app.get(
    '/api/people',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'The names of the people who can be given an agent: everyone not disabled',
        response: {
          200: z.object({ people: z.array(z.object({ id: z.uuid(), name: z.string() })) }),
        },
      },
    },
    async () => ({
      people: await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(isNull(users.disabledAt))
        .orderBy(users.name),
    }),
  );

  app.post(
    '/api/users/:id/transfer-agents',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary:
          'Transfers everything a person owns to a successor, for good; what they had for a time goes back to its owner',
        params: z.object({ id: z.uuid() }),
        body: z.object({ to: z.uuid() }),
        response: {
          200: z.object({
            transferred: z.array(Handed),
            returned: z.array(Handed),
            to: Handed,
          }),
        },
      },
    },
    async (request) => transferAgentsOf(db, request.params.id.toLowerCase(), request.body.to),
  );

  app.patch(
    '/api/users/:id',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary:
          'Disables or enables a person, or changes their role; disabling signs them out everywhere',
        params: z.object({ id: z.uuid() }),
        body: z
          .object({ disabled: z.boolean().optional(), role: Role.optional() })
          .refine(({ disabled, role }) => disabled !== undefined || role !== undefined, {
            error: 'Name what to change: disabled or role',
          }),
        response: { 200: Person },
      },
    },
    async (request) => {
      // PostgreSQL reads a uuid in either case; the comparison below must too.
      const id = request.params.id.toLowerCase();
      const { disabled, role } = request.body;
      // A role outlives the personal token that would give it.
      if (role !== undefined) browserOnly(request);
      // So that an installation always keeps an admin who can sign in.
      if (id === request.user.id) {
        throw new AppError(
          'forbidden',
          role !== undefined
            ? "You can't change your own role"
            : "You can't disable your own account",
        );
      }
      const person = await db.transaction(async (tx) => {
        // Read again under the lock: the other admin may have taken this one's role meanwhile.
        if (!(await lockAdmins(tx)).includes(request.user.id)) {
          throw new AppError('forbidden', 'Only admins can do this');
        }
        const [row] = await tx
          .update(users)
          .set({
            // A column left undefined keeps its value.
            role,
            disabledAt: disabled === undefined ? undefined : disabled ? new Date() : null,
          })
          .where(eq(users.id, id))
          .returning();
        if (row && (disabled || role === 'member')) await revokeInvitationsOf(tx, id);
        if (row && disabled) {
          await tx.delete(sessions).where(eq(sessions.userId, id));
          // A run on their computer stops, and its tokens with it: the computer of someone
          // who left must not go on calling tools or pushing.
          const theirs = tx.select({ id: seats.id }).from(seats).where(eq(seats.ownerUserId, id));
          await requestStop(tx, inArray(runs.seatId, theirs));
          // What they held outside the server goes for good, so that enabling them again after
          // an incident revives nothing: they make new tokens and connect their computers anew.
          // Their place on the server and a server seat hold theirs here, and wake with them.
          await tx
            .update(apiTokens)
            .set({ revokedAt: new Date() })
            .where(and(eq(apiTokens.userId, id), isNull(apiTokens.revokedAt)));
          await tx
            .update(seats)
            .set({ status: 'revoked' })
            .where(and(eq(seats.ownerUserId, id), eq(seats.kind, 'subscription-laptop')));
        }
        return row;
      });
      if (!person) throw new AppError('not_found', 'There is no such person');
      if (role !== undefined) {
        request.log.info({ userId: id, role, by: request.user.id }, 'A role was changed');
      }
      return toPerson(person);
    },
  );
};

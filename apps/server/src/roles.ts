import {
  accounts,
  and,
  asc,
  type Db,
  eq,
  inArray,
  invitations,
  isNull,
  ne,
  users,
} from '@agentome/db';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import type { Tx } from './runs/service.js';

/**
 * The ids of the admins who can sign in, locked until the transaction ends. Whatever takes an
 * admin away asks this first: two admins who demote or disable each other at the same moment
 * would leave the installation with none. The lock lets rows that point at a person be written:
 * those are written in any order, and a stronger one could wait on them in a circle.
 */
export async function lockAdmins(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'admin'), isNull(users.disabledAt)))
    .orderBy(asc(users.id))
    .for('no key update');
  return rows.map((row) => row.id);
}

/** Their unused invitations stop working: who is no longer an admin keeps no way back to it. */
export async function revokeInvitationsOf(tx: Tx, userId: string): Promise<void> {
  await tx
    .update(invitations)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(invitations.createdBy, userId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    );
}

const Groups = z.array(z.string()).catch([]);

/** The realm's word on a person, and the settings it is read by. */
type Realm = {
  groups: unknown;
  adminGroup: string | undefined;
  userGroup: string | undefined;
  passwordSignIn: boolean;
};
const inGroup = (realm: Realm, group: string | undefined) =>
  group !== undefined && Groups.parse(realm.groups).includes(group);

/**
 * Whether nobody else who is an admin could sign in: an installation without an admin could not
 * be put right from inside. Without passwords, an admin who never came through Keycloak cannot.
 */
async function isLastAdmin(tx: Tx, userId: string, passwordSignIn: boolean): Promise<boolean> {
  const admins = await lockAdmins(tx);
  if (!admins.includes(userId)) return false;
  const others = admins.filter((id) => id !== userId);
  if (passwordSignIn || others.length === 0) return others.length === 0;
  const able = await tx
    .select({ id: accounts.userId })
    .from(accounts)
    .where(and(inArray(accounts.userId, others), eq(accounts.providerId, 'keycloak')));
  return able.length === 0;
}

/**
 * Whether the realm's groups let a person in: those of the group of users or of admins, once the
 * company names one of users. Asked before an account is made, joined or signed in to. A token
 * without the claim is in no group: Keycloak leaves the claim away then.
 *
 * Who is refused at a sign-in of theirs loses the admin's role as they would have inside: an admin
 * who left would otherwise keep it for a password or a token, and two whose groups are mistyped
 * would each be refused for the other's sake, so that nobody got in. An account that is about to be
 * joined is another matter: the realm's person is not known to be its owner yet, so they take no
 * role from it, and come in as the only admin only where there is no password to come in with.
 */
export async function mayComeIn(
  db: Db,
  { userId, action }: { userId: string | undefined; action: string },
  realm: Realm,
  log: Pick<FastifyBaseLogger, 'info' | 'warn'>,
): Promise<boolean> {
  if (realm.userGroup === undefined) return true;
  if (inGroup(realm, realm.userGroup) || inGroup(realm, realm.adminGroup)) return true;
  const context = { userId, userGroup: realm.userGroup, claim: realm.groups !== undefined };
  const known = action === 'sign-in';
  if (userId !== undefined && known) await setRoleFromGroup(db, userId, realm, log);
  const last =
    userId !== undefined &&
    (known || (action === 'link-account' && !realm.passwordSignIn)) &&
    (await db.transaction((tx) => isLastAdmin(tx, userId, realm.passwordSignIn)));
  if (last) log.warn(context, 'The only admin signed in without a Keycloak group that may come in');
  else log.info(context, 'A sign-in was refused: the person is in no Keycloak group that may');
  return last;
}

/**
 * The person's role as the realm's group has it, at each sign-in: in the group an admin, out of
 * it a member. The only admin who can sign in stays one, whatever the realm says.
 */
export async function setRoleFromGroup(
  db: Db,
  userId: string,
  realm: Realm,
  log: Pick<FastifyBaseLogger, 'info' | 'warn'>,
): Promise<void> {
  if (realm.adminGroup === undefined) return;
  const role = inGroup(realm, realm.adminGroup) ? 'admin' : 'member';
  const context = { userId, adminGroup: realm.adminGroup, claim: realm.groups !== undefined };
  await db.transaction(async (tx) => {
    const last = await isLastAdmin(tx, userId, realm.passwordSignIn);
    if (role === 'member' && last) {
      log.warn(
        context,
        'The only admin signed in without the Keycloak group of admins and stays an admin',
      );
      return;
    }
    const changed = await tx
      .update(users)
      .set({ role })
      .where(and(eq(users.id, userId), ne(users.role, role)))
      .returning({ id: users.id });
    if (changed.length === 0) return;
    if (role === 'member') await revokeInvitationsOf(tx, userId);
    log.info({ ...context, role }, 'A role was changed by the Keycloak group of admins');
  });
}

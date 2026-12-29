import { isIPv6 } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { AppError } from './errors.js';

// What stands between a sign-in and someone who guesses: how many wrong passwords one address
// may give for one account, how many an account takes in all, how often one address may try at
// all, and that a code from an authenticator app opens one session only. Everything is in
// memory, as the server is one process: a restart forgives one more window at most.

const MINUTE = 60_000;

/** Wrong passwords one address may give for one account in 15 minutes. */
export const WRONG_PER_ADDRESS = 10;
/** Wrong passwords an account takes in an hour before only known addresses may go on. */
export const WRONG_PER_ACCOUNT = 100;
/** Tries at the sign-in routes in a minute, from one address. */
export const TRIES_PER_ADDRESS = 20;
/**
 * The same from a proxy that `AGENTOME_TRUST_PROXY` does not name: its address stands for
 * everyone behind it, so at the ordinary limit one person could lock the company out.
 */
export const TRIES_PER_UNNAMED_PROXY = 300;
/** Passwords a signed-in person may give in a minute where theirs is asked again. */
const TRIES_PER_PERSON = 10;
/** A code works in its own 30 seconds and in those before and after. */
const CODE_LIFE = 2 * MINUTE;
/** What one tally may hold: a flood of made-up names must not take the server's memory. */
const MAX_KEYS = 50_000;

/** Counts by key, each forgotten a window after it began. */
export class Tally {
  readonly #counts = new Map<string, { count: number; until: number }>();
  constructor(readonly window: number) {}

  count(key: string): number {
    const found = this.#counts.get(key);
    return found && found.until > Date.now() ? found.count : 0;
  }

  /** The count with this one in it. */
  add(key: string): number {
    const count = this.count(key);
    if (count > 0) {
      const found = this.#counts.get(key);
      if (found) found.count += 1;
      return count + 1;
    }
    // Out and in again: the map keeps the order in which the windows began and so end.
    this.#counts.delete(key);
    for (const [old, { until }] of this.#counts) {
      if (until > Date.now() && this.#counts.size < MAX_KEYS) break;
      this.#counts.delete(old);
    }
    this.#counts.set(key, { count: 1, until: Date.now() + this.window });
    return 1;
  }

  /** Takes one back, for a try that turned out right. */
  takeBack(key: string): void {
    const found = this.#counts.get(key);
    if (found) found.count = Math.max(0, found.count - 1);
  }

  forget(key?: string): void {
    if (key === undefined) this.#counts.clear();
    else this.#counts.delete(key);
  }
}

/** The codes that opened a session a moment ago, by person. Whoever saw one typed is late. */
export const usedCodes = new Tally(CODE_LIFE);

/** Whether this is the first use of the person's code; from now on it is a used one. */
export const useCode = (userId: string, code: string) =>
  usedCodes.add(`${userId} ${code.replace(/\D/g, '')}`) === 1;

/**
 * One client's address: an IPv6 one by its /64, which a single computer has to itself, written
 * the way better-auth writes it in the sessions.
 */
export function clientOf(request: FastifyRequest): string {
  const { ip } = request;
  if (!isIPv6(ip)) return ip;
  if (ip.includes('.')) return ip.slice(ip.lastIndexOf(':') + 1);
  const [head = '', tail = ''] = (ip.split('%', 1)[0] ?? '').split('::');
  const [first, last] = [head, tail].map((part) => (part === '' ? [] : part.split(':')));
  const groups = [...(first ?? [])];
  while (groups.length < 8 - (last?.length ?? 0)) groups.push('0');
  const network = [...groups, ...(last ?? [])].slice(0, 4).map((group) => group.padStart(4, '0'));
  return [...network, '0000', '0000', '0000', '0000'].join(':').toLowerCase();
}

/** Whether a proxy names its client here and the server was not told to believe it. */
const unnamedProxy = (request: FastifyRequest) =>
  request.headers['x-forwarded-for'] !== undefined && request.ip === request.socket.remoteAddress;

const wait = (time: string) =>
  new AppError('rate_limited', `Too many tries: wait ${time}, then try again`);

/**
 * The guard of the sign-in routes. `signedInAt` says whether the account behind an email has a
 * session from this address: a crowd that guesses at an account must not keep its owner out.
 */
export function signInGuard(signedInAt: (email: string, address: string) => Promise<boolean>) {
  const addresses = new Tally(MINUTE);
  const people = new Tally(MINUTE);
  const pairs = new Tally(15 * MINUTE);
  const accounts = new Tally(60 * MINUTE);
  let warned = false;
  return {
    /** Counts a try at any of the sign-in routes and refuses an address past its own. */
    address(request: FastifyRequest): void {
      const unnamed = unnamedProxy(request);
      if (unnamed && !warned) {
        warned = true;
        request.log.warn(
          { proxy: request.ip },
          'A sign-in came through a proxy that AGENTOME_TRUST_PROXY does not name: everyone behind it shares one address here. Set it to the proxy’s address, network or host name',
        );
      }
      const max = unnamed ? TRIES_PER_UNNAMED_PROXY : TRIES_PER_ADDRESS;
      if (addresses.add(clientOf(request)) > max) throw wait('a minute');
    },
    /** Counts a password of a person who is signed in already. */
    person(userId: string): void {
      if (people.add(userId) > TRIES_PER_PERSON) throw wait('a minute');
    },
    /**
     * Counts a password for an account as a wrong one, before it is checked, so that many sent
     * at once do not pass together. `right` takes it back.
     */
    async password(request: FastifyRequest, email: string): Promise<{ right: () => void }> {
      const account = email.toLowerCase();
      const pair = `${clientOf(request)} ${account}`;
      if (pairs.count(pair) >= WRONG_PER_ADDRESS) throw wait('15 minutes');
      if (
        accounts.count(account) >= WRONG_PER_ACCOUNT &&
        !(await signedInAt(account, clientOf(request)))
      )
        throw wait('an hour');
      pairs.add(pair);
      if (accounts.add(account) === WRONG_PER_ACCOUNT) {
        request.log.warn(
          { address: request.ip },
          'An account took a hundred wrong passwords: for up to an hour it signs in only from an address where it is signed in already',
        );
      }
      return {
        right: () => {
          pairs.forget(pair);
          accounts.takeBack(account);
        },
      };
    },
  };
}

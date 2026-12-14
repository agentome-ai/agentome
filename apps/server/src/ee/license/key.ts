// SPDX-License-Identifier: LicenseRef-Agentome-Enterprise
// Copyright 2026 Vasilii Matveev. Agentome Enterprise, under src/ee/LICENSE, not Apache 2.0.

import { createPublicKey, type KeyObject, verify } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../errors.js';
import type { LicenseTerms } from '../../license/edition.js';
import { forgetLicense } from '../../license/service.js';
import { PREFIX } from './sign.js';

// Reading a license key: the owner's signature over what it licenses. The grace, the peak of
// agents and what Free allows are the core's (license/service.ts); whether a key is ours is here.

/** The owner's public key; the private half never leaves the owner's machine. */
// A public key, so the release's secret scan is told to pass it.
const OWNER_KEY = 'MCowBQYDK2VwAyEAO77iJmyvCRlUWW7VjFDt+LAQeNEdUvScVt5k0YUh6rs='; // gitleaks:allow
/**
 * The public half of the pair agentome.ai signs trial keys with. Its private half is a secret of
 * the site's Worker, so it signs nothing but a trial: one installation, at most TRIAL_DAYS.
 */
const TRIAL_KEY = 'MCowBQYDK2VwAyEAV93DCHKGzeHXmV8IShWhpElcy4/GJiz72tQHQDzyqWg='; // gitleaks:allow

const DAY_MS = 86_400_000;
/** The longest a trial key may run, from its issue: 30 days and a day of clocks apart. */
const TRIAL_DAYS = 31;

const Payload = z.object({
  id: z.string().min(1),
  company: z.string().min(1),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  agents: z.number().int().positive().nullable(),
  // The installation the key is for; a key without one works anywhere.
  installation: z.string().min(1).optional(),
  trial: z.boolean().optional(),
});

export const publicKeyOf = (base64Der: string) =>
  createPublicKey({ key: Buffer.from(base64Der, 'base64'), format: 'der', type: 'spki' });

let ownerKey = publicKeyOf(OWNER_KEY);
let trialKey = publicKeyOf(TRIAL_KEY);

/**
 * The keys licenses are checked against: the owner's, and the one trial keys are. Tests sign
 * with pairs of their own and pass them here; never the environment, which would be a way around
 * the license for anyone.
 */
export function useLicenseKey(key: KeyObject, trial?: KeyObject): void {
  ownerKey = key;
  if (trial) trialKey = trial;
  forgetLicense();
}

const invalid = (message: string) => new AppError('invalid_license', message);

/** What a key licenses, or invalid_license saying what is wrong with it. */
export function readLicense(key: string): LicenseTerms {
  const [prefix, body = '', signature = '', ...rest] = key.trim().split('.');
  if (prefix !== PREFIX || rest.length > 0) {
    throw invalid('This is not an Agentome license key. Paste the whole key you were given.');
  }
  // A signature of the wrong length throws rather than failing: both are a key that is not ours.
  const signedBy = (key: KeyObject) => {
    try {
      return verify(
        null,
        Buffer.from(`${PREFIX}.${body}`),
        key,
        Buffer.from(signature, 'base64url'),
      );
    } catch {
      return false;
    }
  };
  const byOwner = signedBy(ownerKey);
  if (!byOwner && !signedBy(trialKey)) {
    throw invalid('This license key was not issued for Agentome, or it was changed.');
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw invalid('This license key is damaged. Paste the whole key you were given.');
  }
  const parsed = Payload.safeParse(json);
  if (!parsed.success)
    throw invalid('This license key is damaged. Paste the whole key you were given.');
  // The trial pair lives on a server, not with the owner: what it signs is held to a trial.
  if (!byOwner) {
    const { trial, installation, issuedAt, expiresAt } = parsed.data;
    const days = (Date.parse(expiresAt) - Date.parse(issuedAt)) / DAY_MS;
    if (!trial || !installation || !(days <= TRIAL_DAYS)) {
      throw invalid('This license key was not issued for Agentome, or it was changed.');
    }
  }
  return parsed.data;
}

export { signLicense } from './sign.js';

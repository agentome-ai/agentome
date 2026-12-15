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

const Payload = z.object({
  id: z.string().min(1),
  company: z.string().min(1),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  agents: z.number().int().positive().nullable(),
  // The installation the key is for; a key without one works anywhere.
  installation: z.string().min(1).optional(),
});

export const publicKeyOf = (base64Der: string) =>
  createPublicKey({ key: Buffer.from(base64Der, 'base64'), format: 'der', type: 'spki' });

let ownerKey = publicKeyOf(OWNER_KEY);

/**
 * The key licenses are checked against. Tests sign with a pair of their own and pass it here;
 * never the environment, which would be a way around the license for anyone.
 */
export function useLicenseKey(key: KeyObject): void {
  ownerKey = key;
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
  const signed = (() => {
    try {
      return verify(
        null,
        Buffer.from(`${PREFIX}.${body}`),
        ownerKey,
        Buffer.from(signature, 'base64url'),
      );
    } catch {
      return false;
    }
  })();
  if (!signed) throw invalid('This license key was not issued for Agentome, or it was changed.');
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw invalid('This license key is damaged. Paste the whole key you were given.');
  }
  const parsed = Payload.safeParse(json);
  if (!parsed.success)
    throw invalid('This license key is damaged. Paste the whole key you were given.');
  return parsed.data;
}

export { signLicense } from './sign.js';

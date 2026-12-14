// SPDX-License-Identifier: LicenseRef-Agentome-Enterprise
// Copyright 2026 Vasilii Matveev. Agentome Enterprise, under src/ee/LICENSE, not Apache 2.0.

import { type KeyObject, sign } from 'node:crypto';

// Signing a license, apart from the rest of it: `agentome license sign` loads this, and the
// CLI runs without the workspace packages' build, so nothing here may import them.

export const PREFIX = 'agentome-license-v1';

export type LicensePayload = {
  id: string;
  company: string;
  issuedAt: string;
  expiresAt: string;
  agents: number | null;
  /** The installation it is made out to; without one the key works anywhere. */
  installation?: string;
  /** A trial key, signed by agentome.ai's trial pair rather than the owner's. */
  trial?: boolean;
};

/** A license key for the payload, signed with the owner's private key: `agentome license sign`. */
export function signLicense(privateKey: KeyObject, payload: LicensePayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = sign(null, Buffer.from(`${PREFIX}.${body}`), privateKey);
  return `${PREFIX}.${body}.${signature.toString('base64url')}`;
}

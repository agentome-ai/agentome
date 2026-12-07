import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkSignIn } from '../src/library/mcp-oauth.js';
import { listRemoteTools } from '../src/mcp/remote.js';

// An MCP server behind a company gateway whose certificate the company's own authority signs:
// here a certificate signed by nobody, which Node refuses the same way.
let server: Server;
let url: string;
const dir = mkdtempSync(join(tmpdir(), 'agentome-tls-'));

beforeAll(async () => {
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-keyout',
    join(dir, 'key.pem'),
    '-out',
    join(dir, 'cert.pem'),
  ]);
  server = createServer(
    { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) },
    (_request, response) => void response.writeHead(404).end(),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `https://localhost:${(server.address() as AddressInfo).port}/jira/mcp`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

// The gateway's guard refuses this machine's addresses: Node's own fetch stands in for it.
const realFetch = (input: string | URL, init?: RequestInit) => fetch(input, init);
const untrusted =
  /its certificate is signed by an authority this server does not trust \(DEPTH_ZERO_SELF_SIGNED_CERT\): an admin adds the company's root certificate with NODE_EXTRA_CA_CERTS$/;

describe('an MCP server with a certificate this server does not trust', () => {
  it('says so when OAuth is looked for, not that it publishes no sign-in', async () => {
    const error = await checkSignIn({ name: 'jira', url }, realFetch).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^jira could not be reached: /);
    expect((error as Error).message).toMatch(untrusted);
  });

  it('says so when it is checked with a token', async () => {
    const error = await listRemoteTools({ url, authorization: 'Bearer s3cret' }, realFetch).catch(
      (e: unknown) => e,
    );
    expect((error as Error).message).toMatch(/^localhost:\d+ did not answer as an MCP server: /);
    expect((error as Error).message).toMatch(untrusted);
  });
});

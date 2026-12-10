# Agentome Enterprise (`ee/`)

This folder is the Enterprise edition of the Agentome server. It is **not** under the Apache
License 2.0 like the rest of the repository: it is under the [Agentome Enterprise License](LICENSE).
Using it without a license key, as Free, is allowed; what a key unlocks needs a subscription.

## What is here

| Folder or file    | What it does                                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `license/key.ts`  | Reads a license key: checks the owner's signature and what the key licenses.                                                 |
| `license/sign.ts` | Signs a key (`agentome license sign`), with the owner's private key.                                                         |
| `budgets.ts`      | Holds runs to monthly budgets: warns owners at 80%, refuses runs at the limit.                                               |
| `quality/`        | Agent quality in full (`GET /api/agents/:id/quality`) and an agent's review of its own work (`POST /api/agents/:id/review`). |
| `test/`           | The tests of all of the above.                                                                                               |

`index.ts` puts them together as the Enterprise edition.

## How the core finds it

The core never imports this folder by name. At start the server looks for `ee/index.js` beside
it (`src/license/edition.ts`). When the folder is there, the server runs as the Enterprise
edition; when it is deleted, it runs as the Community edition: Free's limits, no license keys,
and the Enterprise routes answer `license_required`. The core builds, type-checks and passes its
own tests without this folder; suites that go past Free need it.

What the core keeps, and the Enterprise edition only switches on with a key: more than 5 agents,
more than one team, agents on the server, setting monthly budgets, and sign-in with Keycloak.
The gates are in `src/license/service.ts`.

// SPDX-License-Identifier: LicenseRef-Agentome-Enterprise
// Copyright 2026 Vasilii Matveev. Agentome Enterprise, under src/ee/LICENSE, not Apache 2.0.

import type { Edition } from '../license/edition.js';
import { notifyBudget, requireAgentBudget, requireBudget } from './budgets.js';
import { readLicense } from './license/key.js';
import { qualityRoutes } from './quality/routes.js';

// The Enterprise edition: what the core finds when this folder is there (license/edition.ts).
// It reads license keys, holds runs to monthly budgets, and serves agent quality. Without a key
// that holds it behaves as Free, exactly as the Community edition does.

export const edition: Edition = {
  name: 'enterprise',
  readLicense,
  requireBudget,
  requireAgentBudget,
  notifyBudget,
  routes: qualityRoutes,
};

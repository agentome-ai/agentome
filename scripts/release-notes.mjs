#!/usr/bin/env node
// Prints what CHANGELOG.md says of one release, as its GitHub Release says it:
//
//   node scripts/release-notes.mjs 0.4.8
//
// It fails when the release has no section, or an empty one: nothing goes out without notes.
/* global console, process, URL */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = 'https://github.com/agentome-ai/agentome';
const [version] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('usage: node scripts/release-notes.mjs <version>, such as 0.4.8');
  process.exit(1);
}

const changelog = readFileSync(fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)), 'utf8');
const section = changelog.split(/^(?=## )/m).find((part) => part.startsWith(`## [${version}] `));
const body = section
  ?.split('\n')
  .slice(1)
  .filter((line) => !/^\[[^\]]+\]: /.test(line));
if (!body?.some((line) => line.trim() !== '')) {
  console.error(`CHANGELOG.md says nothing of ${version}`);
  process.exit(1);
}

// A release page breaks its text where the file does, so a wrapped line is joined to the one
// before it; a heading, a list item, a table, a quote and a code block begin their own.
const lines = [];
let fenced = false;
for (const line of body) {
  const fence = /^\s*```/.test(line);
  const own = fenced || fence || line.trim() === '' || /^\s*(#|[-*] |\d+\. |\||>)/.test(line);
  const before = lines.at(-1) ?? '';
  if (own || before.trim() === '' || /^\s*(#|\||```)/.test(before)) lines.push(line);
  else lines[lines.length - 1] = `${before} ${line.trim()}`;
  if (fence) fenced = !fenced;
}

// The file's links are to its neighbours, which the release page has none of.
const text = lines
  .join('\n')
  .replace(/\]\((?![a-z]+:|#)([^)]+)\)/g, `](${REPO}/blob/v${version}/$1)`)
  .trim();
const compare = new RegExp(`^\\[${version.replaceAll('.', '\\.')}\\]: (\\S+)$`, 'm').exec(
  changelog,
);
const whole = compare?.[1]?.includes('/compare/') ? `\n\n[All changes](${compare[1]})` : '';
console.log(`${text}${whole}`);

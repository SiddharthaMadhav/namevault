#!/usr/bin/env node
// `namevault <command>`: one entry point for the installed package. Each command is an existing script;
// the CLI only rewrites process.argv so the script sees its own arguments, then imports it.
// Keys and per-name data stay in the folder you run it in: ./.env and ./instance (or NAMEVAULT_DIR).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const COMMANDS: Record<string, { file: string; help: string }> = {
  'add-release': { file: '../scripts/add-release', help: '<site.html | build-dir> --version v1.0.0 [--allow 0x..,0x..] [--manifest out.json --car out.car] [--hotfix]  official release' },
  setup: { file: './setup', help: '[--adopt] [--copy-text k1,k2]  create vault, resolver, roles; register or adopt PROTECTED_NAME' },
  verify: { file: './verify', help: 'check every security invariant (✅/❌)' },
  guard: { file: './guard/index', help: '[--once]  run the guard + dashboard (http://localhost:8787)' },
  balances: { file: '../scripts/balances', help: 'show Sepolia balances of the keys in .env' },
  'enable-hotfix': { file: '../scripts/enable-hotfix', help: 'opt in to the two-key hotfix path (once per name)' },
  hotfix: { file: '../scripts/hotfix', help: '--version vX [--yes]  ship an official hotfix release now (Owner signs, Broadcaster submits)' },
};

function usage() {
  console.log(`namevault: an AI guard for your ENS name (Sepolia)

usage: namevault <command> [options]

  init            write a .env template and the instance folder here
${Object.entries(COMMANDS).map(([k, c]) => `  ${k.padEnd(15)} ${c.help}`).join('\n')}

Reads ./.env (or NAMEVAULT_ENV) and keeps per-name data in ./instance (or NAMEVAULT_DIR).`);
}

function init() {
  const env = resolve(process.cwd(), '.env');
  let root = import.meta.dirname; // the package root holds .env.example (src/ in the repo, dist/src/ when installed)
  while (!existsSync(resolve(root, 'package.json')) && dirname(root) !== root) root = dirname(root);
  const template = readFileSync(resolve(root, '.env.example'), 'utf8');
  if (existsSync(env)) console.log('• .env already exists: left unchanged');
  else { writeFileSync(env, template); console.log('✅ wrote .env: fill in the RPC URL, four throwaway keys and PROTECTED_NAME'); }
  const gi = resolve(process.cwd(), '.gitignore');
  const ignore = ['.env', '**/guard-state.json'];
  const have = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  const missing = ignore.filter((l) => !have.split(/\r?\n/).includes(l));
  if (missing.length) { writeFileSync(gi, have + (have && !have.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n'); console.log(`✅ .gitignore: added ${missing.join(', ')}`); }
  const dir = resolve(process.cwd(), process.env.NAMEVAULT_DIR?.trim() || 'instance');
  mkdirSync(dir, { recursive: true });
  console.log(`✅ instance folder: ${dir}
next:
  namevault balances                                   # fund Owner + Broadcaster with Sepolia ETH
  namevault add-release ./dist --version v1.0.0 --allow 0x...
  namevault setup                                      # or: namevault setup --adopt
  namevault verify
  namevault guard`);
}

process.env.NAMEVAULT_CLI = '1'; // scripts then print `namevault <cmd>` in their hints
const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') usage();
else if (cmd === 'init') init();
else if (!COMMANDS[cmd]) { console.error(`unknown command: ${cmd}\n`); usage(); process.exitCode = 1; }
else {
  const file = fileURLToPath(new URL(COMMANDS[cmd].file + ext, import.meta.url));
  process.argv = [process.argv[0], file, ...rest];
  await import(new URL(COMMANDS[cmd].file + ext, import.meta.url).href);
}

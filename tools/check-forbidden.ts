/**
 * Repository guard, run in CI:
 * - the production API host never appears in code (only in docs that explain the guard);
 * - `allowProduction: true` only appears in the guard's own test;
 * - no secrets (private keys, JWTs, live API keys).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter(
    (f) => f && !f.startsWith('node_modules/') && !/\.(png|jpe?g|gif|webp|ico|woff2?)$/.test(f),
  );

const PROD_HOST = atob('ZGVwaXguZXVsZW4uYXBw'); // base64, so this file never spells it out
const rules: { name: string; re: RegExp; allow: (f: string) => boolean }[] = [
  {
    name: 'production API host',
    re: new RegExp(PROD_HOST.replace(/\./g, '\\.'), 'i'),
    allow: () => false,
  },
  {
    // The operator's name may appear only inside links to its public docs.
    name: 'third-party company name',
    re: new RegExp(`(?<!docs\\.)${PROD_HOST.split('.')[1]}`, 'i'),
    allow: () => false,
  },
  {
    name: 'allowProduction: true',
    re: /allowProduction:\s*true/,
    allow: (f) =>
      [
        'packages/sdk/test/client.test.ts',
        'packages/sdk/src/guard.ts',
        'tools/check-forbidden.ts',
      ].includes(f) || f.endsWith('.md'),
  },
  { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, allow: () => false },
  {
    name: 'JWT',
    re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
    allow: () => false,
  },
  {
    name: 'cloud/API key',
    re: /\b(AKIA[0-9A-Z]{16}|sk_live_[0-9a-zA-Z]{10,}|ghp_[0-9A-Za-z]{30,})\b/,
    allow: () => false,
  },
];

const problems: string[] = [];
for (const file of files) {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const lines = text.split('\n');
  for (const rule of rules) {
    if (rule.allow(file)) continue;
    lines.forEach((line, i) => {
      if (rule.re.test(line)) problems.push(`${file}:${i + 1}: ${rule.name}`);
    });
  }
}

if (problems.length) {
  console.error(`check-forbidden: ${problems.length} problem(s)\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`check-forbidden: ${files.length} files clean`);

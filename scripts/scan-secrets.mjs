#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);

const errors = [];
for (const file of tracked) {
  if (/(^|\/)\.env($|\.)/.test(file) && !file.endsWith('.env.example')) {
    errors.push(`${file}: environment file is tracked`);
  }
}

const secretPatterns = [
  [/sk_live_[0-9A-Za-z]{20,}/, 'Stripe live secret key'],
  [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, 'private key'],
  [/\bSUPABASE_SERVICE_ROLE_KEY\s*[:=]\s*['"]?[A-Za-z0-9._-]{20,}/, 'Supabase service-role key'],
  [/\bFIREBASE_PRIVATE_KEY\s*[:=]\s*['"]?-----BEGIN/, 'Firebase private key'],
  [/\bAWS_SECRET_ACCESS_KEY\s*[:=]\s*['"]?[A-Za-z0-9/+=]{20,}/, 'AWS secret key'],
];

for (const file of tracked) {
  if (/\.(png|jpg|jpeg|gif|webp|avif|ico|woff2?|ttf|mp4|zip)$/i.test(file)) continue;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const [pattern, label] of secretPatterns) {
    if (pattern.test(text)) errors.push(`${file}: ${label}`);
  }
}

if (errors.length) {
  console.error('[secret-scan] potential committed secrets:');
  for (const error of errors) console.error(` - ${error}`);
  process.exit(1);
}
console.log('[secret-scan] no tracked env files or live secret patterns found');

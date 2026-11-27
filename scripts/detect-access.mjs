#!/usr/bin/env node
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localDir = path.join(root, '.local');
const inputFile = path.join(localDir, 'production-input.json');
// 検証対象はアプリ自身のHTTPS URL。環境変数 FUTARI_APP_URL で指定する。
const appUrl = (process.env.FUTARI_APP_URL ?? '').trim().replace(/\/$/, '');
if (!/^https:\/\/[a-z0-9.-]+$/i.test(appUrl)) {
  console.error('Set FUTARI_APP_URL to the app\'s HTTPS URL (e.g. https://futari-home.<your-subdomain>.workers.dev).');
  process.exit(2);
}
const target = `${appUrl}/`;

function finish(detected, exitCode = 0) {
  console.log(`accessDetected: ${detected}`);
  process.exit(exitCode);
}

let response;
try {
  response = await fetch(target, {
    method: 'GET',
    redirect: 'manual',
    cache: 'no-store',
    headers: { accept: 'text/html', 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(10000),
  });
} catch {
  finish(false, 2);
}

if (response.status !== 302) finish(false);
const location = response.headers.get('location');
if (!location) finish(false);

let loginUrl;
try { loginUrl = new URL(location); }
catch { finish(false); }
const hostMatch = /^([a-z0-9-]+)\.cloudflareaccess\.com$/i.exec(loginUrl.hostname);
const expectedPath = `/cdn-cgi/access/login/${new URL(appUrl).hostname}`;
const kids = loginUrl.searchParams.getAll('kid');
if (loginUrl.protocol !== 'https:' || !hostMatch || loginUrl.username || loginUrl.password
    || loginUrl.port || loginUrl.hash || loginUrl.pathname !== expectedPath
    || kids.length !== 1 || !/^[a-f0-9]{64}$/i.test(kids[0])) {
  finish(false);
}

let inputStat;
let input;
let original;
try {
  const dirStat = lstatSync(localDir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) finish(false, 2);
  inputStat = lstatSync(inputFile);
  if (!inputStat.isFile() || inputStat.isSymbolicLink() || (inputStat.mode & 0o777) !== 0o600
      || (typeof process.getuid === 'function' && inputStat.uid !== process.getuid())) finish(false, 2);
  original = readFileSync(inputFile, 'utf8');
  input = JSON.parse(original);
} catch {
  finish(false, 2);
}

const allowedKeys = new Set(['ALLOW_EMAIL_A', 'ALLOW_EMAIL_B', 'TEAM_DOMAIN', 'POLICY_AUD']);
if (!input || Array.isArray(input) || typeof input !== 'object'
    || Object.keys(input).some((key) => !allowedKeys.has(key))
    || typeof input.ALLOW_EMAIL_A !== 'string' || typeof input.ALLOW_EMAIL_B !== 'string'
    || !input.ALLOW_EMAIL_A.trim() || !input.ALLOW_EMAIL_B.trim()
    || input.ALLOW_EMAIL_A.trim().toLowerCase() === input.ALLOW_EMAIL_B.trim().toLowerCase()
    || Object.hasOwn(input, 'TEAM_DOMAIN') !== Object.hasOwn(input, 'POLICY_AUD')) {
  finish(false, 2);
}

const detectedTeam = `https://${hostMatch[1].toLowerCase()}.cloudflareaccess.com`;
const detectedAud = kids[0].toLowerCase();
if (Object.hasOwn(input, 'TEAM_DOMAIN')) {
  const existingTeam = typeof input.TEAM_DOMAIN === 'string' ? input.TEAM_DOMAIN.replace(/\/$/, '') : '';
  if (existingTeam !== detectedTeam || input.POLICY_AUD !== detectedAud) finish(false, 2);
  finish(true);
}

const updated = { ...input, TEAM_DOMAIN: detectedTeam, POLICY_AUD: detectedAud };
const temporary = path.join(localDir, `.production-input.${process.pid}.tmp`);
try {
  const current = lstatSync(inputFile);
  if (!current.isFile() || current.isSymbolicLink() || current.ino !== inputStat.ino
      || current.size !== inputStat.size || current.mtimeMs !== inputStat.mtimeMs
      || readFileSync(inputFile, 'utf8') !== original) finish(false, 2);
  writeFileSync(temporary, `${JSON.stringify(updated, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  renameSync(temporary, inputFile);
} catch {
  try { unlinkSync(temporary); } catch { /* No sensitive content is reported. */ }
  finish(false, 2);
}
finish(true);

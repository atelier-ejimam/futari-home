#!/usr/bin/env node
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

process.umask(0o077);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localDir = path.join(root, '.local');
const inputFile = path.join(localDir, 'production-input.json');
const vapidFile = path.join(localDir, 'vapid.json');
const wranglerBin = path.join(root, 'node_modules/wrangler/bin/wrangler.js');
// VAPIDの連絡先（subject）はアプリ自身のHTTPS URL。環境変数 FUTARI_APP_URL で指定する。
const subject = (process.env.FUTARI_APP_URL ?? '').trim().replace(/\/$/, '');
if (!/^https:\/\/[a-z0-9.-]+$/i.test(subject)) {
  console.error('Set FUTARI_APP_URL to the app\'s HTTPS URL (e.g. https://futari-home.<your-subdomain>.workers.dev).');
  process.exit(2);
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

try {
  if (!existsSync(localDir)) mkdirSync(localDir, { mode: 0o700 });
  if (!lstatSync(localDir).isDirectory() || lstatSync(localDir).isSymbolicLink()) {
    fail('The private .local directory must be a real directory.');
  }
  chmodSync(localDir, 0o700);
} catch {
  fail('The private .local directory is unavailable.');
}

function readPrivateJson(file, label) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()
        || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
      fail(`${label} must be a regular file owned by the current user.`);
    }
    chmodSync(file, 0o600);
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    fail(`${label} is missing or invalid; its contents were not displayed.`);
  }
}

const input = readPrivateJson(inputFile, '.local/production-input.json');
const expectedInputs = new Set(['ALLOW_EMAIL_A', 'ALLOW_EMAIL_B', 'TEAM_DOMAIN', 'POLICY_AUD']);
if (!input || Array.isArray(input) || typeof input !== 'object'
    || Object.keys(input).some((key) => !expectedInputs.has(key))
    || typeof input.ALLOW_EMAIL_A !== 'string' || typeof input.ALLOW_EMAIL_B !== 'string') {
  fail('production-input.json must contain the two approved email keys and optional paired Access settings.');
}
const emailA = input.ALLOW_EMAIL_A.trim();
const emailB = input.ALLOW_EMAIL_B.trim();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
if (!emailPattern.test(emailA) || !emailPattern.test(emailB)
    || emailA.toLowerCase() === emailB.toLowerCase()) {
  fail('The two approved email values must be valid and distinct.');
}

const hasTeam = Object.hasOwn(input, 'TEAM_DOMAIN');
const hasAud = Object.hasOwn(input, 'POLICY_AUD');
if (hasTeam !== hasAud) fail('TEAM_DOMAIN and POLICY_AUD must either both be provided or both be omitted.');
let teamDomain;
let policyAud;
if (hasTeam) {
  if (typeof input.TEAM_DOMAIN !== 'string'
      || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\/?$/i.test(input.TEAM_DOMAIN.trim())
      || typeof input.POLICY_AUD !== 'string' || !input.POLICY_AUD.trim()) {
    fail('Access settings are invalid; provide a Cloudflare Access team domain and non-empty application audience.');
  }
  teamDomain = input.TEAM_DOMAIN.trim().replace(/\/$/, '');
  policyAud = input.POLICY_AUD.trim();
}

let vapid;
if (existsSync(vapidFile)) {
  vapid = readPrivateJson(vapidFile, '.local/vapid.json');
} else {
  try {
    const require = createRequire(import.meta.url);
    const webpush = require('web-push');
    const generated = webpush.generateVAPIDKeys();
    vapid = { publicKey: generated.publicKey, privateKey: generated.privateKey };
    writeFileSync(vapidFile, `${JSON.stringify(vapid, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    chmodSync(vapidFile, 0o600);
  } catch {
    fail('VAPID keys could not be generated or saved securely; key material was not displayed.');
  }
}
if (!vapid || Object.keys(vapid).some((key) => !['publicKey', 'privateKey'].includes(key))
    || typeof vapid.publicKey !== 'string' || typeof vapid.privateKey !== 'string'
    || !/^[A-Za-z0-9_-]+$/.test(vapid.publicKey) || !/^[A-Za-z0-9_-]+$/.test(vapid.privateKey)
    || Buffer.from(vapid.publicKey, 'base64url').length !== 65
    || Buffer.from(vapid.privateKey, 'base64url').length !== 32) {
  fail('The saved VAPID key pair is invalid; existing key material was left untouched.');
}

const secrets = {
  ALLOW_EMAIL_A: emailA,
  ALLOW_EMAIL_B: emailB,
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: subject,
};
if (hasTeam) {
  secrets.TEAM_DOMAIN = teamDomain;
  secrets.POLICY_AUD = policyAud;
}

const node = process.execPath;
const child = spawnSync(node, [wranglerBin, 'secret', 'bulk'], {
  cwd: root,
  env: { ...process.env },
  input: JSON.stringify(secrets),
  encoding: 'utf8',
  maxBuffer: 1024 * 1024,
});
if (child.error || child.status !== 0) fail('Cloudflare secret configuration failed; secret values and CLI output were suppressed.');
console.log(`Configured secret keys: ${Object.keys(secrets).sort().join(', ')}`);
console.log(`accessReady: ${Boolean(hasTeam && teamDomain && policyAud)}`);

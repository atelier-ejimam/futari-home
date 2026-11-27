import { beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';
import { verifyAccess, type AuthEnv } from '../src/server/auth';

const env: AuthEnv = {
  TEAM_DOMAIN: 'https://futari.cloudflareaccess.com',
  POLICY_AUD: 'futari-policy-audience',
  ALLOW_EMAIL_A: 'one@example.test',
  ALLOW_EMAIL_B: 'two@example.test',
};
let privateKey: CryptoKey;
let publicKey: CryptoKey;
let resolver: JWTVerifyGetKey;

beforeAll(async () => {
  ({ privateKey, publicKey } = await generateKeyPair('RS256'));
  resolver = async () => publicKey;
});
async function token(claims: { email?: string; audience?: string; issuer?: string; expired?: boolean } = {}, signingKey = privateKey) {
  return new SignJWT({ email: claims.email ?? 'one@example.test' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(claims.issuer ?? env.TEAM_DOMAIN!)
    .setAudience(claims.audience ?? env.POLICY_AUD!)
    .setSubject('access-user-id')
    .setIssuedAt(claims.expired ? 0 : undefined)
    .setExpirationTime(claims.expired ? 1 : '2m')
    .sign(signingKey);
}

describe('Cloudflare Access JWT validation', () => {
  it('rejects a missing bearer assertion', async () => {
    await expect(verifyAccess('', env, resolver)).rejects.toMatchObject({ status: 401 });
  });

  it('accepts only the configured two email identities', async () => {
    expect(await verifyAccess(await token({ email: 'one@example.test' }), env, resolver)).toBe('a');
    expect(await verifyAccess(await token({ email: 'TWO@example.test' }), env, resolver)).toBe('b');
    await expect(verifyAccess(await token({ email: 'stranger@example.test' }), env, resolver)).rejects.toMatchObject({ status: 403 });
  });

  it('rejects a token signed by another key', async () => {
    const other = await generateKeyPair('RS256');
    await expect(verifyAccess(await token({}, other.privateKey), env, resolver)).rejects.toMatchObject({ status: 401 });
  });

  it('rejects an incorrect audience and issuer', async () => {
    await expect(verifyAccess(await token({ audience: 'wrong-audience' }), env, resolver)).rejects.toMatchObject({ status: 401 });
    await expect(verifyAccess(await token({ issuer: 'https://other.cloudflareaccess.com' }), env, resolver)).rejects.toMatchObject({ status: 401 });
  });

  it('rejects expired credentials', async () => {
    await expect(verifyAccess(await token({ expired: true }), env, resolver)).rejects.toMatchObject({ status: 401 });
  });
});

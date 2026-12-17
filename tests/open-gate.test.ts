import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkOpenPassword, makeOpenToken, openGate, openVisitorAllowed, verifyOpenToken, OPEN_SESSION_DAYS } from '@/lib/auth/open';

const PW = 'correct horse battery';
const env = (o: { open?: string; pw?: string; node?: string }) => {
  vi.stubEnv('PARAGE_OPEN_ACCESS', o.open ?? '');
  vi.stubEnv('PARAGE_OPEN_ACCESS_PASSWORD', o.pw ?? '');
  vi.stubEnv('NODE_ENV', o.node ?? 'test');
};
afterEach(() => vi.unstubAllEnvs());

describe('open-access gate state', () => {
  it('is off unless PARAGE_OPEN_ACCESS=1', () => { env({ pw: PW, node: 'production' }); expect(openGate()).toBe('off'); });
  it('production needs a password of 12+ characters, otherwise it refuses to serve', () => {
    env({ open: '1', node: 'production' }); expect(openGate()).toBe('misconfigured');
    env({ open: '1', pw: 'short', node: 'production' }); expect(openGate()).toBe('misconfigured');
    env({ open: '1', pw: PW, node: 'production' }); expect(openGate()).toBe('gated');
  });
  it('outside production no password means ungated, a password still gates', () => {
    env({ open: '1' }); expect(openGate()).toBe('ungated');
    env({ open: '1', pw: 'x' }); expect(openGate()).toBe('gated');
  });
});

describe('shared password and session cookie', () => {
  it('accepts only the exact password', async () => {
    expect(await checkOpenPassword(PW, PW)).toBe(true);
    expect(await checkOpenPassword(PW + ' ', PW)).toBe(false);
    expect(await checkOpenPassword('', PW)).toBe(false);
    expect(await checkOpenPassword('', '')).toBe(false);
  });
  it('a fresh token verifies; a tampered, expired, malformed or other-password token does not', async () => {
    const t = await makeOpenToken(PW);
    expect(await verifyOpenToken(t, PW)).toBe(true);
    const [exp, sig] = t.split('.');
    expect(await verifyOpenToken(`${Number(exp) + 1000}.${sig}`, PW)).toBe(false);   // expiry edited
    expect(await verifyOpenToken(`${exp}.${sig.slice(0, -1)}0`, PW)).toBe(false);    // signature edited
    expect(await verifyOpenToken(t, 'another password!')).toBe(false);               // password changed → everyone signed out
    const malformed: (string | null | undefined)[] = [undefined, null, '', 'abc', '.', `${exp}.`, `x.${sig}`];
    for (const bad of malformed) expect(await verifyOpenToken(bad, PW)).toBe(false);
  });
  it('expires after the session length', async () => {
    const now = Date.now(), t = await makeOpenToken(PW, now);
    expect(await verifyOpenToken(t, PW, now + (OPEN_SESSION_DAYS * 86_400_000) - 1000)).toBe(true);
    expect(await verifyOpenToken(t, PW, now + OPEN_SESSION_DAYS * 86_400_000 + 1000)).toBe(false);
  });
});

describe('who gets in', () => {
  it('gated: only a valid cookie', async () => {
    env({ open: '1', pw: PW, node: 'production' });
    expect(await openVisitorAllowed(undefined)).toBe(false);
    expect(await openVisitorAllowed('garbage')).toBe(false);
    expect(await openVisitorAllowed(await makeOpenToken(PW))).toBe(true);
  });
  it('misconfigured production: nobody, even with a cookie signed by some password', async () => {
    env({ open: '1', node: 'production' });
    expect(await openVisitorAllowed(await makeOpenToken(PW))).toBe(false);
    expect(await openVisitorAllowed(undefined)).toBe(false);
  });
  it('ungated (non-production, no password): everyone', async () => {
    env({ open: '1' });
    expect(await openVisitorAllowed(undefined)).toBe(true);
  });
  it('not open-access mode: this gate lets nobody in (normal Supabase login applies)', async () => {
    env({ pw: PW });
    expect(await openVisitorAllowed(await makeOpenToken(PW))).toBe(false);
  });
});

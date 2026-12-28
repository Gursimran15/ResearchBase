import { decodeJwt } from 'jose';
import { startTestIdp, type TestIdp } from './idp';

let idp: TestIdp;
beforeAll(async () => { idp = await startTestIdp(); });
afterAll(async () => { await idp.close(); });

it('issues a real ID token through the code flow with PKCE', async () => {
  const { idToken, nonce } = await idp.signIn('ada');
  const claims = decodeJwt(idToken);
  expect(claims).toMatchObject({ iss: idp.issuer, sub: 'ada', aud: 'researchbase-desktop', nonce, email: 'ada@example.org' });
});

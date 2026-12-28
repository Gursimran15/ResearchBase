import { createHash, createPrivateKey, webcrypto, X509Certificate } from 'node:crypto';
import * as oauth from 'oauth4webapi';
import { GUID, LOGIN, MicrosoftSignInError, tokenFetch, type GatewayWith } from './signIn';

/**
 * A program signing in as itself, for a group server whose files lie in SharePoint (REQ-MS-04): no person, no browser and
 * no refresh token. What it may do was given to the application by an administrator, best for one site alone.
 */
export interface AppRegistration { tenant: string; clientId: string }
/** Either the secret Microsoft showed once, or a PEM file with the private key and the certificate that was uploaded. */
export type AppCredential = { secret: string } | { certificate: string };

const EARLY_MS = 5 * 60_000;
const LASTS_S = 5 * 60;

export const appRegistrationProblem = (r: AppRegistration): string | null =>
  (!GUID.test(r.clientId) ? 'This is not an application identifier. It looks like 00000000-0000-0000-0000-000000000000.'
    : !GUID.test(r.tenant) ? 'This is not an organisation’s identifier. An application signs in to one organisation, so “common” does not do.' : null);

/** Also says at the start what is wrong with a certificate file, before anything is asked. */
export async function clientAuth(c: AppCredential, tokenAddress: string): Promise<oauth.ClientAuth> {
  if ('secret' in c) {
    if (!c.secret) throw new MicrosoftSignInError('not-set-up', 'The file with the application’s secret is empty. Put the secret in it, or choose another file.');
    return oauth.ClientSecretPost(c.secret);
  }
  let key: webcrypto.CryptoKey;
  let thumbprint: string;
  try {
    const certificate = new X509Certificate(c.certificate);
    const own = createPrivateKey(c.certificate);
    if (!certificate.checkPrivateKey(own)) throw new Error('another key');
    key = (await webcrypto.subtle.importKey('pkcs8', own.export({ type: 'pkcs8', format: 'der' }), { name: 'RSA-PSS', hash: 'SHA-256' }, false, ['sign']));
    thumbprint = createHash('sha256').update(certificate.raw).digest('base64url');
  } catch {
    throw new MicrosoftSignInError('not-set-up', 'Choose a certificate file that holds an RSA certificate and its private key, both as PEM and without a password.');
  }
  return oauth.PrivateKeyJwt(key, {
    [oauth.modifyAssertion]: (header, payload) => {
      Object.assign(header, { typ: 'JWT', 'x5t#S256': thumbprint });
      const now = payload.iat as number;
      Object.assign(payload, { aud: tokenAddress, exp: now + LASTS_S });
    },
  });
}

export interface AppSignInOptions {
  registration: AppRegistration;
  /** Asked at each renewal, so that a new secret is taken without a restart. */
  credential: () => AppCredential | Promise<AppCredential>;
  gateway: GatewayWith;
  now?: () => number;
}

const unaccepted = () => new MicrosoftSignInError('refused', 'Microsoft does not accept this application: its secret or certificate may have ended, or an administrator has not given it its permission. Ask an administrator to renew it or to give the permission.');

/** Access tokens for the application, one renewal at a time. */
export class AppSession {
  private now: { token: string; until: number } | null = null;
  private renewing: Promise<string> | null = null;

  constructor(private readonly o: AppSignInOptions) {
    const problem = appRegistrationProblem(o.registration);
    if (problem) throw new MicrosoftSignInError('not-set-up', problem);
  }

  async token(refused: string | null): Promise<string> {
    const t = this.now;
    if (t && t.token !== refused && t.until - EARLY_MS > (this.o.now ?? Date.now)()) return t.token;
    this.renewing ??= this.renew().finally(() => { this.renewing = null; });
    return this.renewing;
  }

  private async renew(): Promise<string> {
    const { tenant, clientId } = this.o.registration;
    const as: oauth.AuthorizationServer = { issuer: `${LOGIN}${tenant}/v2.0`, token_endpoint: `${LOGIN}${tenant}/oauth2/v2.0/token` };
    const client = { client_id: clientId };
    const auth = await clientAuth(await this.o.credential(), as.token_endpoint!);
    try {
      const res = await oauth.clientCredentialsGrantRequest(as, client, auth, { scope: 'https://graph.microsoft.com/.default' }, { [oauth.customFetch]: tokenFetch(this.o, as) });
      const t = await oauth.processClientCredentialsResponse(as, client, res);
      this.now = { token: t.access_token, until: (this.o.now ?? Date.now)() + (t.expires_in ?? 300) * 1000 };
      return t.access_token;
    } catch (e) {
      throw e instanceof MicrosoftSignInError ? e : unaccepted();
    }
  }
}

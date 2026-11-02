import { createHash, randomBytes, randomUUID } from 'crypto';
import axios from 'axios';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, SignJWT } from 'jose';

export class ParDpopError extends Error {
  constructor(step, message, { status, body } = {}) {
    super(message);
    this.name = 'ParDpopError';
    this.step = step;
    this.status = status;
    this.body = body;
  }
}

export const deriveParEndpoint = (tokenEndpoint) => {
  const token = (tokenEndpoint || '').trim().replace(/\/$/, '');
  const suffix = '/oauth/v2/token';
  if (token.endsWith(suffix)) return `${token.slice(0, -suffix.length)}/oauth/par`;
  return '';
};

export const parEndpoint = () => process.env.PAR_ENDPOINT || deriveParEndpoint(process.env.TOKEN_ENDPOINT);

export const parAudience = () => process.env.PAR_AUDIENCE || parEndpoint();

export const dpopSigningAlg = () => process.env.DPOP_SIGNING_ALG || 'RS256';

/** 18 digits, non-zero lead, so eSignet can read the nonce as a Java long. */
export const generateNonce = () => {
  const bytes = randomBytes(18);
  const digits = [...bytes].map((b) => b % 10);
  digits[0] = (bytes[0] % 9) + 1;
  return digits.join('');
};

export const generatePkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
};

export const calculateAth = (accessToken) => createHash('sha256').update(accessToken).digest('base64url');

export const endpointHtu = (url) => {
  const parts = new URL(url);
  return `${parts.origin}${parts.pathname}`;
};

const publicJwkFor = (exported, alg) => {
  if (alg === 'ES256') return { kty: 'EC', crv: 'P-256', x: exported.x, y: exported.y };
  return { kty: 'RSA', n: exported.n, e: exported.e };
};

export const generateDpopKeypair = async (alg = dpopSigningAlg()) => {
  if (!['RS256', 'PS256', 'ES256'].includes(alg)) {
    throw new ParDpopError('dpop_key', `Unsupported DPoP signing algorithm: ${alg}`);
  }
  const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true });
  const publicJwk = publicJwkFor(await exportJWK(publicKey), alg);
  const privateJwk = await exportJWK(privateKey);
  const jkt = await calculateJwkThumbprint(publicJwk);
  return { public: publicJwk, private: privateJwk, alg, jkt };
};

export const buildDpopProof = async (dpopKey, method, htu, { ath, nonce } = {}) => {
  const key = await importJWK(dpopKey.private, dpopKey.alg);
  const claims = { htm: method.toUpperCase(), htu };
  if (ath) claims.ath = ath;
  if (nonce) claims.nonce = nonce;
  return new SignJWT(claims)
    .setProtectedHeader({ typ: 'dpop+jwt', alg: dpopKey.alg, jwk: dpopKey.public })
    .setIssuedAt()
    .setJti(randomUUID())
    .sign(key);
};

export const buildAuthorizeUrl = (authorizeEndpoint, clientId, requestUri) => {
  const params = new URLSearchParams({ client_id: clientId, request_uri: requestUri });
  return `${authorizeEndpoint}?${params.toString()}`;
};

const headerValue = (response, name) => response.headers?.get?.(name) ?? response.headers?.[name.toLowerCase()];

const errorBody = (response) => {
  const data = response.data;
  if (data && typeof data === 'object') return data;
  if (typeof data === 'string' && data.trim()) {
    try {
      return JSON.parse(data);
    } catch {
      return { error: data.slice(0, 500) };
    }
  }
  return null;
};

const raiseForStatus = (step, response) => {
  const body = errorBody(response);
  const message = body?.error_description || body?.error || body?.message;
  throw new ParDpopError(step, `${step}: ${response.status} ${message || response.statusText || ''}`.trim(), {
    status: response.status,
    body,
  });
};

const needsNonceRetry = (response) => {
  if (![400, 401].includes(response.status)) return false;
  if (!headerValue(response, 'dpop-nonce')) return false;
  const www = headerValue(response, 'www-authenticate') || '';
  if (www.includes('use_dpop_nonce')) return true;
  const body = errorBody(response);
  if (body?.error === 'use_dpop_nonce') return true;
  return response.status === 400;
};

const serverHasNoDpopAlgs = (response) => {
  const body = errorBody(response);
  const text = `${body?.error_description || ''} ${body?.message || ''} ${headerValue(response, 'www-authenticate') || ''}`;
  return text.includes('supportedClaims') || text.includes('dpop_signing_alg_values_supported');
};

const requestWithDpop = async (step, method, url, dpopKey, headers, { ath, accessToken, data, responseType } = {}) => {
  const htu = endpointHtu(url);
  const once = async (nonce) => {
    const proof = await buildDpopProof(dpopKey, method, htu, { ath, nonce });
    return axios.request({
      method,
      url,
      data,
      responseType,
      timeout: 20000,
      validateStatus: () => true,
      headers: { ...headers, DPoP: proof },
    });
  };

  let response = await once();
  if (response.status >= 400 && serverHasNoDpopAlgs(response)) {
    console.warn(`${step}: authorization server has no dpop_signing_alg_values_supported; repeating the call without a DPoP proof`);
    const sent = { ...headers };
    if (accessToken && String(sent.Authorization || '').startsWith('DPoP ')) {
      sent.Authorization = `Bearer ${accessToken}`;
    }
    response = await axios.request({
      method,
      url,
      data,
      responseType,
      timeout: 20000,
      validateStatus: () => true,
      headers: sent,
    });
  } else if (needsNonceRetry(response)) {
    console.info(`${step}: retrying with DPoP-Nonce`);
    response = await once(headerValue(response, 'dpop-nonce'));
  }
  if (response.status >= 400) raiseForStatus(step, response);
  return response;
};

export const pushAuthorizationRequest = async (form, dpopKey) => {
  const endpoint = parEndpoint();
  if (!endpoint) throw new ParDpopError('config', 'PAR_ENDPOINT is not set and could not be derived from TOKEN_ENDPOINT');
  const response = await requestWithDpop('par', 'POST', endpoint, dpopKey, {
    'Content-Type': 'application/x-www-form-urlencoded',
  }, { data: new URLSearchParams(form).toString() });
  const body = errorBody(response);
  if (!body?.request_uri) {
    throw new ParDpopError('par', 'par: response did not include request_uri', { status: response.status, body });
  }
  return body;
};

const logToken = (data) => {
  let jkt = 'none';
  try {
    const payload = JSON.parse(Buffer.from(data.access_token.split('.')[1], 'base64url').toString());
    jkt = payload.cnf?.jkt || 'none';
  } catch {
    console.info(`Token ok token_type=${data.token_type}`);
    return;
  }
  console.info(`Token ok token_type=${data.token_type} cnf.jkt=${jkt} expires_in=${data.expires_in}`);
};

export const exchangeAuthorizationCode = async (form, dpopKey) => {
  const response = await requestWithDpop('token', 'POST', process.env.TOKEN_ENDPOINT, dpopKey, {
    'Content-Type': 'application/x-www-form-urlencoded',
  }, { data: new URLSearchParams(form).toString() });
  const body = errorBody(response);
  if (!body?.access_token) {
    throw new ParDpopError('token', 'token: response did not include access_token', { status: response.status, body });
  }
  logToken(body);
  return body;
};

export const fetchUserinfo = async (accessToken, dpopKey) => {
  const response = await requestWithDpop('userinfo', 'GET', process.env.USERINFO_ENDPOINT, dpopKey, {
    Authorization: `DPoP ${accessToken}`,
  }, { ath: calculateAth(accessToken), accessToken, responseType: 'text' });
  console.info('Userinfo fetched with DPoP');
  return response.data;
};

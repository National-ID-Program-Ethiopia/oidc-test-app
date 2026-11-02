import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import {
  buildAuthorizeUrl,
  buildDpopProof,
  calculateAth,
  deriveParEndpoint,
  endpointHtu,
  generateDpopKeypair,
} from './parDpop.js';

test('PAR endpoint is derived from the token endpoint', () => {
  assert.equal(
    deriveParEndpoint('https://esignet.ida.fayda.et/v1/esignet/oauth/v2/token'),
    'https://esignet.ida.fayda.et/v1/esignet/oauth/par',
  );
});

test('authorize URL carries only client_id and request_uri', () => {
  const url = new URL(buildAuthorizeUrl(
    'https://esignet.ida.fayda.et/authorize',
    'client-1',
    'urn:ietf:params:oauth:request_uri:abc',
  ));
  assert.deepEqual([...url.searchParams.keys()].sort(), ['client_id', 'request_uri']);
  assert.equal(url.searchParams.get('request_uri'), 'urn:ietf:params:oauth:request_uri:abc');
});

test('DPoP proof verifies and carries the thumbprint members', async () => {
  const key = await generateDpopKeypair('RS256');
  const htu = 'https://esignet.ida.fayda.et/v1/esignet/oauth/v2/token';
  const proof = await buildDpopProof(key, 'post', htu, { ath: calculateAth('access-token'), nonce: 'server-nonce' });
  const header = decodeProtectedHeader(proof);
  assert.equal(header.typ, 'dpop+jwt');
  assert.equal(header.alg, 'RS256');
  assert.equal(header.jwk.n, key.public.n);
  assert.equal(header.jwk.e, key.public.e);
  assert.equal(header.jwk.d, undefined);
  const { payload } = await jwtVerify(proof, await importJWK(key.public, 'RS256'));
  assert.equal(payload.htm, 'POST');
  assert.equal(payload.htu, htu);
  assert.equal(payload.ath, calculateAth('access-token'));
  assert.equal(payload.nonce, 'server-nonce');
  assert.equal(endpointHtu(`${htu}?x=1#frag`), htu);
});

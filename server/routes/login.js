import { randomBytes } from 'crypto';
import express from 'express';
import { generateSignedJwt } from '../utils/jwtGenerator.js';
import { toErrorResponse } from '../utils/appError.js';
import { saveLogin } from '../utils/loginStore.js';
import {
  buildAuthorizeUrl,
  dpopSigningAlg,
  generateDpopKeypair,
  generateNonce,
  generatePkce,
  parAudience,
  ParDpopError,
  pushAuthorizationRequest,
} from '../utils/parDpop.js';

const router = express.Router();

const USERINFO_CLAIMS = JSON.stringify({
  userinfo: {
    name: { essential: true },
    phone_number: { essential: true },
    email: { essential: true },
    picture: { essential: true },
    gender: { essential: true },
    birthdate: { essential: true },
    address: { essential: true },
    nationality: { essential: true },
    individual_id: { essential: true },
  },
  id_token: {},
});

const legacyAuthorizeUrl = (nonce, state, codeChallenge) => {
  const params = new URLSearchParams({
    client_id: process.env.CLIENT_ID,
    redirect_uri: process.env.REDIRECT_URI,
    response_type: 'code',
    scope: 'openid profile email',
    acr_values: 'mosip:idp:acr:generated-code mosip:idp:acr:linked-wallet mosip:idp:acr:biometrics',
    claims: USERINFO_CLAIMS,
    claims_locales: 'en',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    display: 'page',
    nonce,
    state,
    ui_locales: 'en',
  });
  return `${process.env.AUTHORIZATION_ENDPOINT}?${params.toString()}`;
};

router.post('/start', async (req, res) => {
  try {
    const nonce = generateNonce();
    const state = randomBytes(16).toString('base64url');
    const { verifier, challenge } = generatePkce();
    const dpopKey = await generateDpopKeypair(dpopSigningAlg());
    saveLogin(state, { nonce, codeVerifier: verifier, dpopKey });

    const form = {
      nonce,
      state,
      client_id: process.env.CLIENT_ID,
      redirect_uri: process.env.REDIRECT_URI,
      scope: 'openid profile email',
      response_type: 'code',
      acr_values: 'mosip:idp:acr:generated-code mosip:idp:acr:linked-wallet mosip:idp:acr:biometrics',
      claims: USERINFO_CLAIMS,
      claims_locales: 'en',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      display: 'page',
      ui_locales: 'en',
      client_assertion_type: process.env.CLIENT_ASSERTION_TYPE,
      client_assertion: await generateSignedJwt(parAudience()),
      dpop_jkt: dpopKey.jkt,
    };

    try {
      const par = await pushAuthorizationRequest(form, dpopKey);
      console.info(`PAR ok nonce=${nonce} dpop_jkt=${dpopKey.jkt} expires_in=${par.expires_in}`);
      return res.json({
        authorizeUrl: buildAuthorizeUrl(process.env.AUTHORIZATION_ENDPOINT, process.env.CLIENT_ID, par.request_uri),
        nonce,
        state,
      });
    } catch (err) {
      if (!(err instanceof ParDpopError) || !err.status || err.status < 500) throw err;
      console.warn(`PAR failed (${err.status}); continuing with the authorize query. ${err.message}`);
      return res.json({ authorizeUrl: legacyAuthorizeUrl(nonce, state, challenge), nonce, state });
    }
  } catch (err) {
    console.error(err.response?.data || err.message);
    const body = err instanceof ParDpopError
      ? { title: 'Could not start Fayda sign-in', message: err.message, detail: err.body ? JSON.stringify(err.body) : undefined }
      : toErrorResponse(err, 'Could not start Fayda sign-in');
    res.status(502).json(body);
  }
});

export default router;

import express from 'express';
import { generateSignedJwt } from '../utils/jwtGenerator.js';
import { toErrorResponse } from '../utils/appError.js';
import { takeLoginForToken } from '../utils/loginStore.js';
import { exchangeAuthorizationCode, ParDpopError } from '../utils/parDpop.js';

const router = express.Router();

router.post('/', async (req, res) => {
  const { code, state } = req.body;

  if (!code) return res.status(400).json({ error: 'Missing code' });
  if (!state) return res.status(400).json({ error: 'Missing state' });

  const login = takeLoginForToken(state);
  if (!login) {
    return res.status(400).json({
      title: 'Login session not found',
      message: 'This login was not started from this server, or the authorization code was already exchanged.',
      hint: 'Start a new login from the Sign In page. Refreshing the callback page reuses the old code.',
    });
  }

  try {
    const jwt = await generateSignedJwt();
    const params = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: process.env.REDIRECT_URI,
      client_id: process.env.CLIENT_ID,
      client_assertion_type: process.env.CLIENT_ASSERTION_TYPE,
      client_assertion: jwt,
      code_verifier: login.codeVerifier,
    };

    console.info(`Token request: grant_type=${params.grant_type} redirect_uri=${params.redirect_uri}`);
    const tokens = await exchangeAuthorizationCode(params, login.dpopKey);
    res.json({
      access_token: tokens.access_token,
      id_token: tokens.id_token,
    });
  } catch (err) {
    console.error(err.response?.data || err.body || err.message);
    if (err instanceof ParDpopError) {
      return res.status(502).json({
        title: 'Sign-in could not be completed',
        message: err.message,
        detail: err.body ? JSON.stringify(err.body) : undefined,
      });
    }
    res.status(500).json(toErrorResponse(err, 'Sign-in could not be completed'));
  }
});

export default router;

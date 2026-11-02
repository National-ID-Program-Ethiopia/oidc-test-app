import express from 'express';
import axios from 'axios';
import { decodeUserinfoToken } from '../utils/userinfoDecoder.js';
import { toErrorResponse } from '../utils/appError.js';
import { forgetLogin, getLogin } from '../utils/loginStore.js';
import { fetchUserinfo, ParDpopError } from '../utils/parDpop.js';

const router = express.Router();

router.post('/', async (req, res) => {
  const { access_token: accessToken, state } = req.body;

  if (!accessToken) return res.status(400).json({ error: 'Missing access token' });

  try {
    const login = state ? getLogin(state) : null;
    const raw = login?.dpopKey
      ? await fetchUserinfo(accessToken, login.dpopKey)
      : (await axios.get(process.env.USERINFO_ENDPOINT, {
        headers: { Authorization: `Bearer ${accessToken}` },
        responseType: 'text',
      })).data;

    const userInfo = await decodeUserinfoToken(raw);
    if (state) forgetLogin(state);
    res.json(userInfo);
  } catch (err) {
    console.error(err.response?.data || err.body || err.message);
    if (err instanceof ParDpopError) {
      return res.status(502).json({
        title: 'Could not load your profile',
        message: err.message,
        detail: err.body ? JSON.stringify(err.body) : undefined,
      });
    }
    res.status(500).json(toErrorResponse(err, 'Could not load your profile'));
  }
});

export default router;

import axios from 'axios';
import { toDisplayError } from './errors';

export const NONCE_STORAGE_KEY = 'oidc_nonce';

const API_BASE = 'http://localhost:5000/api';

/**
 * Ask the server to create a DPoP key, push the authorization request, and
 * return the Fayda URL. The browser only receives client_id and request_uri.
 */
export const startFaydaLogin = async (event) => {
  event?.preventDefault();
  try {
    const { data } = await axios.post(`${API_BASE}/login/start`);
    if (!data?.authorizeUrl || !data?.nonce) {
      throw new Error('The server did not return a Fayda login URL.');
    }
    localStorage.setItem(NONCE_STORAGE_KEY, data.nonce);
    window.location.assign(data.authorizeUrl);
  } catch (err) {
    const display = toDisplayError(err, 'Could not start Fayda sign-in');
    window.alert([display.title, display.message, display.hint].filter(Boolean).join('\n\n'));
  }
};

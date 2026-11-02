const TTL_MS = 15 * 60 * 1000;
const logins = new Map();

const live = (state) => {
  const row = logins.get(state);
  if (!row) return null;
  if (Date.now() - row.createdAt > TTL_MS) {
    logins.delete(state);
    return null;
  }
  return row;
};

export const saveLogin = (state, record) => {
  logins.set(state, { ...record, createdAt: Date.now(), codeUsed: false });
};

/** The code exchange runs once. The DPoP key stays until userinfo consumes it. */
export const takeLoginForToken = (state) => {
  const row = live(state);
  if (!row || row.codeUsed) return null;
  row.codeUsed = true;
  return row;
};

export const getLogin = (state) => live(state);

export const forgetLogin = (state) => {
  logins.delete(state);
};

// Spotify OAuth: Authorization Code with PKCE, entirely in the browser.
// No client secret: each user registers their own Spotify app and pastes its
// Client ID. Tokens stay in this browser's storage.

export const AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
export const TOKEN_URL = "https://accounts.spotify.com/api/token";
export const SCOPES = "playlist-modify-private playlist-modify-public playlist-read-private";
const TOKEN_KEY = "playlist-porter:token";
export const CLIENT_ID_KEY = "playlist-porter:client-id";

export class AuthError extends Error {}

const TIMEOUT = 30_000; // ms

/** fetch that gives up after `timeout` ms, answer included, or when `signal`
 *  aborts. Returns {status, headers, text}. When Spotify can't be reached it
 *  throws an Error with `offline: true`; an abort throws the signal's reason. */
export async function fetchText(fetch, url, init = {}, { signal, timeout = TIMEOUT } = {}) {
  signal?.throwIfAborted();
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal?.addEventListener("abort", abort);
  const timer = setTimeout(abort, timeout);
  try {
    const resp = await fetch(url, { ...init, signal: stop.signal });
    return { status: resp.status, headers: resp.headers, text: await resp.text() };
  } catch {
    signal?.throwIfAborted();
    const why = stop.signal.aborted ? "Spotify didn't answer in time." : "Couldn't reach Spotify.";
    throw Object.assign(new Error(`${why} Check your internet connection, then try again.`), { offline: true });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

// One refresh at a time per browser storage: the page makes an Auth whenever it
// needs one, and a refresh can replace the refresh token the other would use.
const refreshing = new WeakMap(); // storage -> promise of the new token

// Spotify Client IDs are 32 hexadecimal characters.
const CLIENT_ID_RE = /^[0-9a-f]{32}$/i;
export const CLIENT_ID_HELP =
  "That doesn't look like a Client ID. It's 32 letters and numbers (0–9 and a–f), shown on your app's Settings page in the Spotify Developer Dashboard. Don't paste the client secret.";

export function isValidClientId(id) {
  return CLIENT_ID_RE.test(String(id ?? "").trim());
}

/** The saved Client ID, or "" if none (or a malformed one) is stored. */
export function loadClientId(storage) {
  const id = (storage.getItem(CLIENT_ID_KEY) ?? "").trim();
  return isValidClientId(id) ? id : "";
}

/** Save a Client ID after checking its format. */
export function saveClientId(storage, id) {
  if (!isValidClientId(id)) throw new AuthError(CLIENT_ID_HELP);
  storage.setItem(CLIENT_ID_KEY, String(id).trim());
}

/** "Change app": forget the saved Client ID and its sign-in token. Returns a
 *  function that puts them back. */
export function forgetApp(storage) {
  const saved = [CLIENT_ID_KEY, TOKEN_KEY].map((key) => [key, storage.getItem(key)]).filter(([, value]) => value !== null);
  for (const [key] of saved) storage.removeItem(key);
  return () => saved.forEach(([key, value]) => storage.setItem(key, value));
}

function base64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function makeVerifier() {
  // 64 random bytes -> 86 url-safe chars, within PKCE's 43..128 range.
  return base64url(crypto.getRandomValues(new Uint8Array(64)));
}

export function makeState() {
  return base64url(crypto.getRandomValues(new Uint8Array(16)));
}

export async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export function authorizeUrl(clientId, redirectUri, challenge, state) {
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    code_challenge_method: "S256",
    code_challenge: challenge,
    scope: SCOPES,
    state,
  });
  return `${AUTHORIZE_URL}?${q}`;
}

export class Auth {
  constructor({ clientId, redirectUri, storage, fetch = globalThis.fetch.bind(globalThis), now = Date.now }) {
    this.clientId = clientId;
    this.redirectUri = redirectUri;
    this.storage = storage;
    this._fetch = fetch;
    this._now = () => now() / 1000; // seconds
  }

  load() {
    try {
      return JSON.parse(this.storage.getItem(TOKEN_KEY) || "null");
    } catch {
      return null;
    }
  }

  /** A token for this Client ID exists (it may still lack a newer scope). */
  hasToken() {
    const t = this.load();
    return !!t && t.client_id === this.clientId && !!t.refresh_token;
  }

  /** Signed in with every scope in SCOPES. Tokens from before a scope was added
   *  don't count, so the user signs in again and grants it. */
  isSignedIn() {
    if (!this.hasToken()) return false;
    const granted = (this.load().scope ?? "").split(" ");
    return SCOPES.split(" ").every((s) => granted.includes(s));
  }

  signOut() {
    this.storage.removeItem(TOKEN_KEY);
  }

  async _tokenRequest(form) {
    const resp = await fetchText(this._fetch, TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
    const { text } = resp;
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {}
    if (resp.status !== 200) throw Object.assign(new AuthError(this.tokenErrorMessage(resp.status, data, text)), { code: data.error });
    return data;
  }

  /** A plain explanation for a failed token request. */
  tokenErrorMessage(status, data, text) {
    const detail = data.error_description || data.error || text.slice(0, 200);
    if (/redirect.?uri/i.test(detail)) {
      return (
        `Spotify rejected the Redirect URI (${detail}). In your app's settings in the Spotify Developer Dashboard, ` +
        `add exactly ${this.redirectUri} (including the trailing /), save, then sign in again.`
      );
    }
    if (data.error === "invalid_client") {
      return (
        `Spotify doesn't recognise this Client ID (${detail}). Check it on your app's Settings page, ` +
        `then click Change app and paste it again.`
      );
    }
    return `Token request failed (${status}): ${detail}`;
  }

  _store(data, previous) {
    const token = {
      client_id: this.clientId,
      access_token: data.access_token,
      // Spotify may omit refresh_token on refresh; keep the old one then.
      refresh_token: data.refresh_token || previous?.refresh_token,
      // Spotify returns the granted scopes; if it ever omits them, assume ours.
      scope: data.scope ?? previous?.scope ?? SCOPES,
      expires_at: this._now() + Number(data.expires_in ?? 3600),
    };
    this.storage.setItem(TOKEN_KEY, JSON.stringify(token));
    return token;
  }

  async exchangeCode(code, verifier) {
    const data = await this._tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.redirectUri,
      client_id: this.clientId,
      code_verifier: verifier,
    });
    return this._store(data);
  }

  /** A new access token. Calls that overlap share one request. */
  refresh() {
    let running = refreshing.get(this.storage);
    if (!running) {
      running = this._refresh().finally(() => refreshing.delete(this.storage));
      refreshing.set(this.storage, running);
    }
    return running;
  }

  async _refresh() {
    const current = this.load();
    if (!current || current.client_id !== this.clientId || !current.refresh_token) {
      throw new AuthError("Not signed in. Sign in with Spotify first.");
    }
    let data;
    try {
      data = await this._tokenRequest({
        grant_type: "refresh_token",
        refresh_token: current.refresh_token,
        client_id: this.clientId,
      });
    } catch (e) {
      if (e.code !== "invalid_grant") throw e;
      // Another tab may have just refreshed, or signed in again: use its token.
      const latest = this.load();
      if (latest?.client_id === this.clientId && latest.refresh_token !== current.refresh_token) return latest;
      // A sign-in lasts 6 months, and refreshing doesn't extend it. Trying again can't help.
      this.signOut();
      throw new AuthError("Your Spotify sign-in has expired. Sign in again to continue.");
    }
    return this._store(data, current);
  }

  async accessToken() {
    let token = this.load();
    if (!token || token.client_id !== this.clientId) {
      throw new AuthError("Not signed in with this Client ID. Sign in with Spotify first.");
    }
    if (token.expires_at - 60 <= this._now()) token = await this.refresh();
    return token.access_token;
  }
}

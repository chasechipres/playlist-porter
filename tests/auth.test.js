import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Auth,
  AuthError,
  CLIENT_ID_HELP,
  CLIENT_ID_KEY,
  SCOPES,
  authorizeUrl,
  challengeFor,
  forgetApp,
  isValidClientId,
  loadClientId,
  makeVerifier,
  saveClientId,
} from "../docs/js/auth.js";
import { fakeFetch, memoryStorage } from "./helpers.js";

test("PKCE challenge is unpadded base64url SHA-256", async () => {
  // SHA-256("abc") is the standard test vector.
  assert.equal(await challengeFor("abc"), "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
});

test("verifier length and charset fit PKCE", () => {
  const v = makeVerifier();
  assert.ok(v.length >= 43 && v.length <= 128);
  assert.match(v, /^[A-Za-z0-9\-._~]+$/);
});

test("authorize URL has PKCE params, the playlist scopes, no secret", () => {
  const q = new URL(authorizeUrl("cid", "https://x.github.io/playlist-porter/", "ch", "st")).searchParams;
  assert.equal(q.get("client_id"), "cid");
  assert.equal(q.get("response_type"), "code");
  assert.equal(q.get("redirect_uri"), "https://x.github.io/playlist-porter/");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.equal(q.get("code_challenge"), "ch");
  assert.equal(q.get("state"), "st");
  assert.deepEqual(q.get("scope").split(" ").sort(), [
    "playlist-modify-private",
    "playlist-modify-public",
    "playlist-read-private",
  ]);
  assert.ok(![...q.keys()].some((k) => k.includes("secret")));
});

function make(responses, nowSeconds = 1000) {
  const fetch = fakeFetch(responses);
  const storage = memoryStorage();
  const auth = new Auth({ clientId: "cid", redirectUri: "https://r/", storage, fetch, now: () => nowSeconds * 1000 });
  return { auth, fetch, storage };
}

const saved = (auth) => auth.load();

test("exchangeCode posts the verifier (no secret) and stores the token", async () => {
  const { auth, fetch } = make([[200, { access_token: "a", refresh_token: "r", expires_in: 3600, scope: SCOPES }]]);
  await auth.exchangeCode("code123", "verif");
  const form = new URLSearchParams(fetch.calls[0].body);
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("code_verifier"), "verif");
  assert.equal(form.get("client_id"), "cid");
  assert.equal(form.has("client_secret"), false);
  assert.deepEqual(saved(auth), { client_id: "cid", access_token: "a", refresh_token: "r", scope: SCOPES, expires_at: 4600 });
  assert.equal(auth.isSignedIn(), true);
});

test("a token missing playlist-read-private needs a fresh sign-in", async () => {
  const { auth, storage } = make([]);
  // Saved before the scope was added: no `scope` field at all.
  storage.setItem("playlist-porter:token", JSON.stringify({ client_id: "cid", access_token: "a", refresh_token: "r", expires_at: 9e9 }));
  assert.deepEqual([auth.hasToken(), auth.isSignedIn()], [true, false]);
  auth._store({ access_token: "a", refresh_token: "r", scope: "playlist-modify-private playlist-modify-public" });
  assert.deepEqual([auth.hasToken(), auth.isSignedIn()], [true, false]);
  auth._store({ access_token: "a", refresh_token: "r", scope: SCOPES });
  assert.equal(auth.isSignedIn(), true);
});

test("expired token refreshes and keeps the old refresh token", async () => {
  const { auth, fetch } = make([[200, { access_token: "new", expires_in: 3600 }]]);
  auth._store({ access_token: "old", refresh_token: "r", expires_in: 30 });
  assert.equal(await auth.accessToken(), "new");
  const form = new URLSearchParams(fetch.calls[0].body);
  assert.equal(form.get("grant_type"), "refresh_token");
  assert.equal(form.get("refresh_token"), "r");
  assert.equal(saved(auth).refresh_token, "r");
});

test("fresh token is used from storage", async () => {
  const { auth, fetch } = make([]);
  auth._store({ access_token: "a", refresh_token: "r", expires_in: 3600 });
  assert.equal(await auth.accessToken(), "a");
  assert.equal(fetch.calls.length, 0);
});

test("a token for another Client ID is not used", async () => {
  const { auth, storage } = make([]);
  storage.setItem("playlist-porter:token", JSON.stringify({ client_id: "other", access_token: "a", refresh_token: "r", expires_at: 9e9 }));
  assert.equal(auth.isSignedIn(), false);
  await assert.rejects(auth.accessToken(), AuthError);
});

test("token errors are reported", async () => {
  const { auth } = make([[400, { error: "invalid_grant", error_description: "bad code" }]]);
  await assert.rejects(auth.exchangeCode("x", "y"), /bad code/);
});

test("sign out clears the token", async () => {
  const { auth } = make([]);
  auth._store({ access_token: "a", refresh_token: "r", expires_in: 3600 });
  auth.signOut();
  assert.equal(auth.isSignedIn(), false);
});

const ID = "0123456789abcdef0123456789abcdef";

test("Client ID format: 32 hex characters, surrounding spaces ignored", () => {
  assert.equal(isValidClientId(ID), true);
  assert.equal(isValidClientId(` ${ID.toUpperCase()}\n`), true);
  assert.equal(isValidClientId(""), false);
  assert.equal(isValidClientId(null), false);
  assert.equal(isValidClientId(ID.slice(1)), false); // 31 chars
  assert.equal(isValidClientId(ID + "0"), false); // 33 chars
  assert.equal(isValidClientId(ID.slice(1) + "g"), false); // not hex
  assert.equal(isValidClientId("https://developer.spotify.com/dashboard/" + ID), false);
});

test("Client ID starts blank and is saved to storage only when valid", () => {
  const storage = memoryStorage();
  assert.equal(loadClientId(storage), "");
  assert.throws(() => saveClientId(storage, "my-client-secret"), (e) => e instanceof AuthError && e.message === CLIENT_ID_HELP);
  assert.equal(storage.getItem(CLIENT_ID_KEY), null);
  saveClientId(storage, `  ${ID} `);
  assert.equal(storage.getItem(CLIENT_ID_KEY), ID);
  assert.equal(loadClientId(storage), ID);
});

test("a malformed stored Client ID is ignored", () => {
  const storage = memoryStorage();
  storage.setItem(CLIENT_ID_KEY, "not-an-id");
  assert.equal(loadClientId(storage), "");
});

test("Change app forgets the Client ID and its token, and can put them back", () => {
  const storage = memoryStorage();
  saveClientId(storage, ID);
  const auth = new Auth({ clientId: ID, redirectUri: "https://r/", storage, fetch: fakeFetch([]) });
  auth._store({ access_token: "a", refresh_token: "r", expires_in: 3600 });
  assert.equal(auth.isSignedIn(), true);
  const putBack = forgetApp(storage);
  assert.equal(loadClientId(storage), "");
  assert.equal(auth.isSignedIn(), false);
  putBack();
  assert.equal(loadClientId(storage), ID);
  assert.equal(auth.isSignedIn(), true);
});

test("a wrong Redirect URI gets a plain explanation naming the exact URI", async () => {
  const { auth } = make([[400, { error: "invalid_grant", error_description: "Invalid redirect URI" }]]);
  await assert.rejects(auth.exchangeCode("x", "y"), (e) => {
    assert.match(e.message, /Spotify rejected the Redirect URI/);
    assert.match(e.message, /add exactly https:\/\/r\/ \(including the trailing \/\)/);
    return true;
  });
});

test("a bad Client ID gets a plain explanation pointing to Change app", async () => {
  const { auth } = make([[400, { error: "invalid_client", error_description: "Invalid client" }]]);
  await assert.rejects(auth.exchangeCode("x", "y"), /doesn't recognise this Client ID.*Change app/);
});

test("an expired sign-in is forgotten, and says to sign in again", async () => {
  const { auth, fetch } = make([[400, { error: "invalid_grant", error_description: "Refresh token expired" }]]);
  auth._store({ access_token: "old", refresh_token: "r", expires_in: 0 });
  await assert.rejects(auth.accessToken(), (e) => e instanceof AuthError && /sign-in has expired\. Sign in again/.test(e.message));
  assert.deepEqual([auth.hasToken(), auth.isSignedIn(), fetch.calls.length], [false, false, 1]);
});

test("any other refresh problem keeps the sign-in", async () => {
  const { auth } = make([[503, null]]);
  auth._store({ access_token: "old", refresh_token: "r", expires_in: 0 });
  await assert.rejects(auth.accessToken(), /503/);
  assert.equal(auth.isSignedIn(), true);
});

test("overlapping refreshes share one request, even from separate Auth objects", async () => {
  const { auth, fetch, storage } = make([[200, { access_token: "new", refresh_token: "r2", expires_in: 3600 }], [200, { access_token: "newer", expires_in: 3600 }]]);
  auth._store({ access_token: "old", refresh_token: "r", expires_in: 0 });
  const other = new Auth({ clientId: "cid", redirectUri: "https://r/", storage, fetch, now: () => 1e6 });
  assert.deepEqual(await Promise.all([auth.accessToken(), other.accessToken(), auth.accessToken()]), ["new", "new", "new"]);
  assert.equal(fetch.calls.length, 1);
  await auth.refresh(); // a later one is a new request
  assert.equal(fetch.calls.length, 2);
});

test("a refresh another tab got to first uses that tab's token", async () => {
  const { auth, storage } = make([]);
  auth._store({ access_token: "old", refresh_token: "r", expires_in: 0 });
  auth._fetch = async () => {
    const t = auth.load();
    storage.setItem("playlist-porter:token", JSON.stringify({ ...t, access_token: "theirs", refresh_token: "r2", expires_at: 9e9 }));
    return { status: 400, text: async () => JSON.stringify({ error: "invalid_grant" }) };
  };
  assert.equal(await auth.accessToken(), "theirs");
  assert.equal(auth.isSignedIn(), true);
});

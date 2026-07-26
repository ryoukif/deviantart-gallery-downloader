"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const auth = require("../extension/src/auth.js");

test("accepts only numeric public DeviantArt client IDs", () => {
  assert.equal(auth.isValidClientId("123456"), true);
  assert.equal(auth.isValidClientId(" 123456 "), true);
  for (const invalid of ["", "client-1", "1.5", "1e5", "1".repeat(21)]) {
    assert.equal(auth.isValidClientId(invalid), false, invalid);
  }
});

test("creates PKCE S256 values from secure random bytes", async () => {
  const deterministicCrypto = {
    subtle: webcrypto.subtle,
    getRandomValues(bytes) {
      for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = index;
      }
      return bytes;
    }
  };
  const pkce = await auth.createPkce(deterministicCrypto);
  assert.match(pkce.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.match(pkce.challenge, /^[A-Za-z0-9_-]{43}$/);

  const digest = await webcrypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(pkce.verifier)
  );
  assert.equal(
    pkce.challenge,
    auth.base64Url(new Uint8Array(digest))
  );
});

test("builds a public-client authorization URL with only browse scope", () => {
  const url = new URL(auth.buildAuthorizationUrl({
    clientId: "12345",
    redirectUri: "https://example.extensions.allizom.org/",
    state: "s".repeat(32),
    challenge: "c".repeat(43)
  }));
  assert.equal(url.origin + url.pathname, auth.AUTHORIZE_URL);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), "12345");
  assert.equal(url.searchParams.get("scope"), "browse");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.has("client_secret"), false);
});

test("validates redirect URI and state before returning an authorization code", () => {
  const redirect = "https://example.extensions.allizom.org/";
  const state = "secure-state";
  assert.equal(
    auth.parseAuthorizationRedirect(
      `${redirect}?code=abc123&state=${state}`,
      redirect,
      state
    ),
    "abc123"
  );

  assert.throws(
    () => auth.parseAuthorizationRedirect(
      `${redirect}?code=abc123&state=wrong`,
      redirect,
      state
    ),
    /state or redirect/
  );
  assert.throws(
    () => auth.parseAuthorizationRedirect(
      `https://evil.example/?code=abc123&state=${state}`,
      redirect,
      state
    ),
    /state or redirect/
  );
});

test("normalizes expiry and retains no client secret", () => {
  const tokens = auth.normalizeTokenResponse({
    access_token: "access",
    refresh_token: "refresh",
    expires_in: 3600,
    token_type: "Bearer",
    scope: "browse"
  }, "123", 1000);
  assert.deepEqual(tokens, {
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: 3601000,
    tokenType: "Bearer",
    scope: "browse",
    clientId: "123"
  });
  assert.equal(auth.tokenIsUsable(tokens, "123", 1000), true);
  assert.equal(auth.tokenIsUsable(tokens, "other", 1000), false);
  assert.equal(Object.hasOwn(tokens, "clientSecret"), false);
});

(function initializeAuth(root, factory) {
  "use strict";

  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.DeviantArtDownloaderAuth = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createAuth() {
  "use strict";

  const AUTHORIZE_URL = "https://www.deviantart.com/oauth2/authorize";
  const TOKEN_URL = "https://www.deviantart.com/oauth2/token";
  const REVOKE_URL = "https://www.deviantart.com/oauth2/revoke";
  const CLIENT_ID_PATTERN = /^[0-9]{1,20}$/;

  function isValidClientId(value) {
    return typeof value === "string" && CLIENT_ID_PATTERN.test(value.trim());
  }

  function base64Url(bytes) {
    let binary = "";
    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }
    const encoded = typeof btoa === "function"
      ? btoa(binary)
      : Buffer.from(bytes).toString("base64");
    return encoded
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }

  function randomBytes(length, cryptoImpl = globalThis.crypto) {
    if (
      !cryptoImpl ||
      typeof cryptoImpl.getRandomValues !== "function" ||
      !Number.isInteger(length) ||
      length < 16
    ) {
      throw new Error("Secure random number generation is unavailable.");
    }
    const bytes = new Uint8Array(length);
    cryptoImpl.getRandomValues(bytes);
    return bytes;
  }

  async function createPkce(cryptoImpl = globalThis.crypto) {
    if (!cryptoImpl || !cryptoImpl.subtle) {
      throw new Error("Web Crypto is unavailable.");
    }
    const verifier = base64Url(randomBytes(64, cryptoImpl));
    const digest = await cryptoImpl.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier)
    );
    return {
      verifier,
      challenge: base64Url(new Uint8Array(digest))
    };
  }

  function createState(cryptoImpl = globalThis.crypto) {
    return base64Url(randomBytes(32, cryptoImpl));
  }

  function buildAuthorizationUrl({
    clientId,
    redirectUri,
    state,
    challenge
  }) {
    if (
      !isValidClientId(clientId) ||
      typeof redirectUri !== "string" ||
      !redirectUri ||
      typeof state !== "string" ||
      state.length < 20 ||
      typeof challenge !== "string" ||
      challenge.length < 40
    ) {
      throw new Error("Invalid OAuth authorization parameters.");
    }

    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", clientId.trim());
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", "browse");
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.href;
  }

  function parseAuthorizationRedirect(value, expectedRedirectUri, expectedState) {
    let actual;
    let expected;
    try {
      actual = new URL(value);
      expected = new URL(expectedRedirectUri);
    } catch {
      throw new Error("DeviantArt returned an invalid redirect URL.");
    }

    if (
      actual.origin !== expected.origin ||
      actual.pathname !== expected.pathname ||
      actual.searchParams.get("state") !== expectedState
    ) {
      throw new Error("OAuth state or redirect validation failed.");
    }

    const error = actual.searchParams.get("error");
    if (error) {
      throw new Error(
        actual.searchParams.get("error_description") ||
        `DeviantArt authorization failed: ${error}`
      );
    }

    const code = actual.searchParams.get("code");
    if (!code) {
      throw new Error("DeviantArt returned no authorization code.");
    }
    return code;
  }

  function normalizeTokenResponse(raw, clientId, now = Date.now()) {
    if (
      !raw ||
      typeof raw !== "object" ||
      typeof raw.access_token !== "string" ||
      !raw.access_token ||
      !Number.isFinite(Number(raw.expires_in))
    ) {
      return null;
    }

    return {
      accessToken: raw.access_token,
      refreshToken: typeof raw.refresh_token === "string"
        ? raw.refresh_token
        : "",
      expiresAt: now + Math.max(1, Number(raw.expires_in)) * 1000,
      tokenType: typeof raw.token_type === "string"
        ? raw.token_type
        : "Bearer",
      scope: typeof raw.scope === "string" ? raw.scope : "browse",
      clientId
    };
  }

  function tokenIsUsable(tokens, clientId, now = Date.now()) {
    return Boolean(
      tokens &&
      tokens.clientId === clientId &&
      typeof tokens.accessToken === "string" &&
      tokens.accessToken &&
      Number.isFinite(tokens.expiresAt) &&
      tokens.expiresAt > now + 60000
    );
  }

  return Object.freeze({
    AUTHORIZE_URL,
    REVOKE_URL,
    TOKEN_URL,
    base64Url,
    buildAuthorizationUrl,
    createPkce,
    createState,
    isValidClientId,
    normalizeTokenResponse,
    parseAuthorizationRedirect,
    tokenIsUsable
  });
});

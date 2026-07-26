"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../extension/src/core.js");
const apiModule = require("../extension/src/api.js");

function mockResponse(status, body, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        return headers[name] || headers[name.toLowerCase()] || null;
      }
    },
    async json() {
      return body;
    }
  };
}

function target() {
  return core.parseGalleryUrl(
    "https://www.deviantart.com/Artist/gallery/1234/Folder"
  );
}

test("requests a folder page with account session, pagination, and pinned API version", async () => {
  const calls = [];
  const client = apiModule.createClient({
    core,
    authProvider: {
      async getAccessToken(force) {
        assert.equal(force, false);
        return "access-token";
      }
    },
    async fetchImpl(url, options) {
      calls.push({ url, options });
      return mockResponse(200, {
        has_more: true,
        next_offset: 24,
        results: [{ deviationid: "dev-1" }]
      });
    }
  });

  const page = await client.listGalleryPage(target(), 0);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextOffset, 24);
  assert.equal(page.results.length, 1);

  const requestUrl = new URL(calls[0].url);
  assert.equal(requestUrl.pathname.endsWith("/gallery/1234"), true);
  assert.equal(requestUrl.searchParams.get("username"), "Artist");
  assert.equal(requestUrl.searchParams.get("limit"), "24");
  assert.equal(requestUrl.searchParams.get("with_session"), "true");
  assert.equal(calls[0].options.headers.Authorization, "Bearer access-token");
  assert.equal(
    calls[0].options.headers["dA-minor-version"],
    core.API_MINOR_VERSION
  );
});

test("refreshes once after HTTP 401 and replays the API request", async () => {
  const forceValues = [];
  let callCount = 0;
  const client = apiModule.createClient({
    core,
    authProvider: {
      async getAccessToken(force) {
        forceValues.push(force);
        return force ? "fresh" : "expired";
      }
    },
    async fetchImpl() {
      callCount += 1;
      return callCount === 1
        ? mockResponse(401, {
          error: "unauthorized",
          error_description: "Expired"
        })
        : mockResponse(200, {
          has_more: false,
          next_offset: null,
          results: []
        });
    }
  });

  await client.listGalleryPage(target(), 0);
  assert.deepEqual(forceValues, [false, true]);
  assert.equal(callCount, 2);
});

test("does not refresh repeatedly when a replay is transiently rate limited", async () => {
  const forceValues = [];
  let callCount = 0;
  const client = apiModule.createClient({
    core,
    maxRetries: 2,
    sleep: async () => {},
    authProvider: {
      async getAccessToken(force) {
        forceValues.push(force);
        return force ? "fresh" : "cached";
      }
    },
    async fetchImpl() {
      callCount += 1;
      if (callCount === 1) {
        return mockResponse(401, {});
      }
      if (callCount === 2) {
        return mockResponse(429, {});
      }
      return mockResponse(200, {
        has_more: false,
        next_offset: null,
        results: []
      });
    }
  });

  await client.listGalleryPage(target(), 0);
  assert.deepEqual(forceValues, [false, true, false]);
});

test("backs off after rate limiting and honors Retry-After", async () => {
  const sleeps = [];
  let callCount = 0;
  const client = apiModule.createClient({
    core,
    maxRetries: 1,
    sleep: async (milliseconds) => sleeps.push(milliseconds),
    authProvider: {
      async getAccessToken() {
        return "token";
      }
    },
    async fetchImpl() {
      callCount += 1;
      return callCount === 1
        ? mockResponse(429, {}, { "Retry-After": "3" })
        : mockResponse(200, {
          has_more: false,
          next_offset: null,
          results: []
        });
    }
  });

  await client.listGalleryPage(target(), 0);
  assert.deepEqual(sleeps, [3000]);
  assert.equal(callCount, 2);
});

test("accepts an arbitrary original format without an extension allowlist", async () => {
  let requestedUrl;
  const client = apiModule.createClient({
    core,
    authProvider: {
      async getAccessToken() {
        return "token";
      }
    },
    async fetchImpl(url) {
      requestedUrl = url;
      return mockResponse(200, {
        src: "https://downloads.example.test/signed/source.asset-type?token=1",
        filename: "source.asset-type",
        width: 0,
        height: 0,
        filesize: 987654
      });
    }
  });

  assert.deepEqual(await client.getOriginal("dev-123"), {
    src: "https://downloads.example.test/signed/source.asset-type?token=1",
    filename: "source.asset-type",
    filesize: 987654,
    width: 0,
    height: 0
  });
  assert.equal(
    new URL(requestedUrl).pathname.endsWith("/deviation/download/dev-123"),
    true
  );
});

test("maps download denial, rate limit, and malformed data to stable reasons", async () => {
  assert.equal(
    apiModule.reasonFromError(new apiModule.ApiError("No", {
      status: 400,
      errorCode: 2
    })),
    "not_downloadable"
  );
  assert.equal(
    apiModule.reasonFromError(new apiModule.ApiError("Slow", { status: 429 })),
    "rate_limited"
  );

  const client = apiModule.createClient({
    core,
    authProvider: {
      async getAccessToken() {
        return "token";
      }
    },
    async fetchImpl() {
      return mockResponse(200, {
        src: "http://downloads.example.test/insecure.zip",
        filename: "insecure.zip",
        filesize: 10
      });
    }
  });
  await assert.rejects(
    () => client.getOriginal("dev-123"),
    (error) => apiModule.reasonFromError(error) === "invalid_response"
  );
});

test("rejects a gallery response with nonconforming pagination", async () => {
  const client = apiModule.createClient({
    core,
    authProvider: {
      async getAccessToken() {
        return "token";
      }
    },
    async fetchImpl() {
      return mockResponse(200, {
        has_more: "yes",
        next_offset: "24",
        results: {}
      });
    }
  });
  await assert.rejects(
    () => client.listGalleryPage(target(), 0),
    (error) => apiModule.reasonFromError(error) === "invalid_response"
  );
});

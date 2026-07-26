"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const core = require("../extension/src/core.js");
const auth = require("../extension/src/auth.js");

const backgroundSource = fs.readFileSync(
  path.join(__dirname, "..", "extension", "src", "background.js"),
  "utf8"
);
const apiSource = fs.readFileSync(
  path.join(__dirname, "..", "extension", "src", "api.js"),
  "utf8"
);

class MemoryJobStore {
  constructor() {
    this.jobs = new Map();
    this.items = new Map();
  }

  async putJob(job) {
    this.jobs.set(job.id, job);
    return job;
  }

  async getJob(jobId) {
    return this.jobs.get(jobId) || null;
  }

  async latestJob() {
    return [...this.jobs.values()].sort(
      (left, right) => right.createdAt.localeCompare(left.createdAt)
    )[0] || null;
  }

  async putItems(items) {
    for (const item of items || []) {
      this.items.set(item.key, item);
    }
  }

  async putItem(item) {
    return this.putItems([item]);
  }

  async getItems(jobId) {
    return [...this.items.values()].filter((item) => item.jobId === jobId);
  }

  async resetForResume() {
    return 0;
  }

  async cancelPending() {
    return 0;
  }
}

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    async json() {
      return body;
    }
  };
}

function createFixture() {
  const extensionId = "test-extension";
  const settingsKey = "deviantArtSettings";
  const tokensKey = "deviantArtOAuthTokens";
  const storage = {
    [settingsKey]: { clientId: "12345" },
    [tokensKey]: {
      accessToken: "access",
      refreshToken: "refresh",
      expiresAt: Date.now() + 3600000,
      tokenType: "Bearer",
      scope: "browse",
      clientId: "12345"
    }
  };
  const downloadCalls = [];
  const apiCalls = [];
  let messageListener;
  let nextDownloadId = 1;

  const browser = {
    downloads: {
      onChanged: {
        addListener() {},
        removeListener() {}
      },
      async download(options) {
        downloadCalls.push(options);
        return nextDownloadId++;
      },
      async search({ id }) {
        return [{ id, state: "complete" }];
      },
      async cancel() {}
    },
    identity: {
      getRedirectURL() {
        return "https://test.extensions.allizom.org/";
      }
    },
    runtime: {
      id: extensionId,
      onInstalled: {
        addListener() {}
      },
      onMessage: {
        addListener(listener) {
          messageListener = listener;
        }
      },
      async openOptionsPage() {}
    },
    storage: {
      local: {
        async get(key) {
          return { [key]: storage[key] };
        },
        async set(values) {
          Object.assign(storage, values);
        },
        async remove(key) {
          delete storage[key];
        }
      }
    }
  };

  async function fetchImpl(url) {
    apiCalls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/gallery/all")) {
      return jsonResponse(200, {
        has_more: false,
        next_offset: null,
        results: [
          {
            deviationid: "downloadable-1",
            title: "Downloadable",
            url: "https://www.deviantart.com/artist/art/downloadable-1",
            published_time: "2026-07-26T00:00:00Z",
            is_downloadable: true
          },
          {
            deviationid: "unavailable-2",
            title: "Unavailable",
            url: "https://www.deviantart.com/artist/art/unavailable-2",
            published_time: "2026-07-25T00:00:00Z",
            is_downloadable: false
          }
        ]
      });
    }
    if (parsed.pathname.endsWith("/deviation/download/downloadable-1")) {
      return jsonResponse(200, {
        src: "https://download.example.test/original.custom-format?signature=1",
        filename: "original.custom-format",
        width: 0,
        height: 0,
        filesize: 4321
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }

  const context = {
    Blob,
    Date,
    Map,
    Set,
    TextEncoder,
    URL,
    URLSearchParams,
    browser,
    crypto: webcrypto,
    fetch: fetchImpl,
    setTimeout,
    clearTimeout,
    DeviantArtDownloaderCore: core,
    DeviantArtDownloaderAuth: auth,
    DeviantArtDownloaderDatabase: {
      JobStore: MemoryJobStore
    }
  };
  context.globalThis = context;
  vm.runInNewContext(apiSource, context);
  vm.runInNewContext(backgroundSource, context);

  const sender = {
    id: extensionId,
    url: "moz-extension://test/runner/runner.html"
  };
  return {
    apiCalls,
    downloadCalls,
    async send(message) {
      return messageListener(message, sender);
    }
  };
}

async function waitForTerminalJob(fixture, jobId) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const job = await fixture.send({ type: "GET_JOB", jobId });
    if (job && ["completed", "failed", "cancelled"].includes(job.phase)) {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("The mocked background job did not finish.");
}

test("runs a complete gallery job and creates both reports", async () => {
  const fixture = createFixture();
  const started = await fixture.send({
    type: "START_JOB",
    sourceUrl: "https://www.deviantart.com/Artist/gallery"
  });
  const job = await waitForTerminalJob(fixture, started.id);

  assert.equal(job.phase, "completed", JSON.stringify(job, null, 2));
  assert.deepEqual(JSON.parse(JSON.stringify(job.counts)), {
    total: 2,
    completed: 1,
    unavailable: 1,
    failed: 0,
    cancelled: 0,
    pending: 0
  });
  assert.equal(job.reports.html.completed, true);
  assert.equal(job.reports.csv.completed, true);

  assert.equal(
    fixture.apiCalls.filter((url) => url.includes("/gallery/all")).length,
    1
  );
  assert.equal(
    fixture.apiCalls.filter((url) => url.includes("/deviation/download/")).length,
    1,
    "Unavailable works must not call the original endpoint."
  );
  assert.equal(fixture.downloadCalls.length, 3);
  assert.equal(
    fixture.downloadCalls[0].filename,
    "DeviantArt/Artist/all/downloadable-1__original.custom-format"
  );
  assert.match(fixture.downloadCalls[1].filename, /download-report_.*\.html$/);
  assert.match(fixture.downloadCalls[2].filename, /download-report_.*\.csv$/);
  assert.equal(
    fixture.downloadCalls.some((call) => /preview|thumbnail/.test(call.url)),
    false
  );
});

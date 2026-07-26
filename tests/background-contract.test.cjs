"use strict";

const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const source = fs.readFileSync(
  path.join(__dirname, "..", "extension", "src", "background.js"),
  "utf8"
);

test("background exposes the planned control-message contract", () => {
  for (const message of [
    "AUTH_CONNECT",
    "AUTH_LOGOUT",
    "START_JOB",
    "GET_JOB",
    "PAUSE_JOB",
    "RESUME_JOB",
    "CANCEL_JOB"
  ]) {
    assert.match(source, new RegExp(`${message}:`));
  }
});

test("background resolves only official originals and never preview media", () => {
  assert.match(source, /api\.getOriginal\(item\.deviationId\)/);
  assert.doesNotMatch(source, /\.preview/);
  assert.doesNotMatch(source, /\.videos/);
  assert.doesNotMatch(source, /\.content\.src/);
  assert.match(source, /MAX_CONCURRENT_DOWNLOADS = 2/);
});

test("report creation waits for terminal Firefox download states", () => {
  assert.match(source, /browser\.downloads\.onChanged/);
  assert.match(source, /state === "completed"/);
  assert.match(source, /state === "interrupted"/);
  assert.match(source, /core\.buildReportHtml/);
  assert.match(source, /core\.buildReportCsv/);
});

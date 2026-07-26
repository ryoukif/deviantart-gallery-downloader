"use strict";

const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const manifest = JSON.parse(fs.readFileSync(
  path.join(__dirname, "..", "extension", "manifest.json"),
  "utf8"
));

test("manifest is Firefox MV3 with only the required privileges", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, [
    "downloads",
    "identity",
    "storage"
  ]);
  assert.deepEqual(manifest.host_permissions, [
    "https://www.deviantart.com/*"
  ]);

  const serialized = JSON.stringify(manifest);
  for (const forbidden of [
    "<all_urls>",
    "\"cookies\"",
    "\"history\"",
    "\"tabs\"",
    "\"webRequest\"",
    "\"scripting\""
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  assert.equal(Object.hasOwn(manifest, "content_scripts"), false);
});

test("manifest declares stable Firefox identity and no data collection", () => {
  const gecko = manifest.browser_specific_settings.gecko;
  assert.equal(manifest.version, "1.0.0");
  assert.equal(
    gecko.id,
    "{b4f14925-5bd4-4be9-9c63-2eb92410b5a6}"
  );
  assert.equal(gecko.strict_min_version, "142.0");
  assert.deepEqual(gecko.data_collection_permissions.required, ["none"]);
  assert.equal(manifest.options_ui.open_in_tab, true);
});

test("background loads pure modules before the job coordinator", () => {
  assert.deepEqual(manifest.background.scripts, [
    "src/core.js",
    "src/auth.js",
    "src/api.js",
    "src/database.js",
    "src/background.js"
  ]);
});

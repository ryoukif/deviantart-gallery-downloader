"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../extension/src/core.js");

test("parses only canonical DeviantArt all-gallery URLs", () => {
  assert.deepEqual(
    core.parseGalleryUrl(
      "https://www.deviantart.com/Example_User/gallery?order=5#ignored"
    ),
    {
      username: "Example_User",
      folderId: null,
      folderSlug: null,
      scopeLabel: "Gesamtgalerie",
      sourceUrl: "https://www.deviantart.com/Example_User/gallery"
    }
  );

  for (const invalid of [
    "http://www.deviantart.com/Example/gallery",
    "https://deviantart.com/Example/gallery",
    "https://www.deviantart.com.evil.example/Example/gallery",
    "https://www.deviantart.com/Example/art/work-1",
    "https://www.deviantart.com/Example/gallery/folder/name/extra",
    "javascript:alert(1)"
  ]) {
    assert.equal(core.parseGalleryUrl(invalid), null, invalid);
  }
});

test("parses a concrete gallery folder and preserves its scope", () => {
  assert.deepEqual(
    core.parseGalleryUrl(
      "https://www.deviantart.com/Artist-1/gallery/12345678/My-Works/"
    ),
    {
      username: "Artist-1",
      folderId: "12345678",
      folderSlug: "My-Works",
      scopeLabel: "My-Works",
      sourceUrl:
        "https://www.deviantart.com/Artist-1/gallery/12345678/My-Works"
    }
  );
});

test("sanitizes path traversal, Windows device names, and long filenames", () => {
  assert.equal(core.sanitizeOriginalFilename("../../CON").includes(".."), false);
  assert.equal(core.sanitizePathSegment("NUL.txt"), "_NUL.txt");
  assert.equal(core.sanitizePathSegment("a:b/c\\d?.zip"), "a_b_c_d_.zip");

  const longFilename = `${"a".repeat(200)}.photoshop`;
  const sanitized = core.sanitizeOriginalFilename(longFilename);
  assert.equal(sanitized.length, 160);
  assert.equal(sanitized.endsWith(".photoshop"), true);
});

test("builds a safe gallery path while retaining arbitrary original formats", () => {
  const target = core.parseGalleryUrl(
    "https://www.deviantart.com/Artist/gallery/abc-123/Resources"
  );
  assert.equal(
    core.buildDownloadPath(target, "deviation-123", "source.asset-format"),
    "DeviantArt/Artist/abc-123_Resources/" +
      "deviation-123__source.asset-format"
  );
  assert.equal(
    core.buildDownloadPath(target, "../escape", "image.png"),
    null
  );
});

test("normalizes public deviation data without requiring a media type", () => {
  assert.deepEqual(core.normalizeDeviation({
    deviationid: "82eaf8f3-1",
    title: "  An original work  ",
    url: "https://www.deviantart.com/artist/art/work-123#comments",
    published_time: "2026-07-26T10:20:00Z",
    is_downloadable: true,
    videos: [{ src: "ignored" }],
    content: { src: "ignored-preview" }
  }), {
    deviationId: "82eaf8f3-1",
    title: "An original work",
    url: "https://www.deviantart.com/artist/art/work-123",
    publishedTime: "2026-07-26T10:20:00Z",
    isDownloadable: true
  });
});

test("creates unavailable and queued records from API download status", () => {
  const base = {
    deviationId: "dev-1",
    title: "Work",
    url: "https://www.deviantart.com/artist/art/work-1",
    publishedTime: "",
    isDownloadable: false
  };
  const unavailable = core.createJobItem("job-1", base);
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.reason, "not_downloadable");

  const queued = core.createJobItem("job-1", {
    ...base,
    deviationId: "dev-2",
    isDownloadable: null
  });
  assert.equal(queued.status, "queued");
  assert.equal(queued.reason, "");
});

test("builds escaped HTML and semicolon CSV reports with stable columns", () => {
  const target = core.parseGalleryUrl(
    "https://www.deviantart.com/Artist/gallery"
  );
  const job = {
    target,
    finishedAt: "2026-07-26T12:00:00Z",
    issues: [{ reason: "api_limit_reached", title: "Grenze <erreicht>" }]
  };
  const completed = core.createJobItem("job-1", {
    deviationId: "done-1",
    title: "Downloaded",
    url: "https://www.deviantart.com/Artist/art/done-1",
    publishedTime: "",
    isDownloadable: true
  });
  completed.status = "completed";
  const failed = core.createJobItem("job-1", {
    deviationId: "bad-1",
    title: "A; \"quoted\" <work>",
    url: "https://www.deviantart.com/Artist/art/bad-1",
    publishedTime: "2026-01-01",
    isDownloadable: true
  });
  failed.status = "failed";
  failed.reason = "download_interrupted";
  failed.originalFilename = "asset.psd";
  failed.filesize = 2048;

  const html = core.buildReportHtml(job, [completed, failed]);
  assert.match(html, /A; &quot;quoted&quot; &lt;work&gt;/);
  assert.match(html, /Grenze &lt;erreicht&gt;/);
  assert.doesNotMatch(html, />Downloaded</);
  assert.match(html, /2\.00 KiB/);

  const csv = core.buildReportCsv(job, [completed, failed]);
  assert.equal(csv.startsWith("\ufeff"), true);
  assert.match(
    csv,
    /"status";"reason";"deviation_id";"title";"url";"published_time";"original_filename";"filesize"/
  );
  assert.match(csv, /"A; ""quoted"" <work>"/);
  assert.doesNotMatch(csv, /Downloaded/);
  assert.match(csv, /"api_limit_reached"/);
});

test("computes terminal and pending counts including job-level issues", () => {
  const deviation = {
    title: "Work",
    url: "https://www.deviantart.com/artist/art/work",
    publishedTime: "",
    isDownloadable: true
  };
  const items = ["completed", "unavailable", "failed", "cancelled", "queued"]
    .map((status, index) => {
      const item = core.createJobItem("job", {
        ...deviation,
        deviationId: `dev-${index}`
      });
      item.status = status;
      return item;
    });

  assert.deepEqual(
    core.computeCounts({ issues: [{ reason: "api_error" }] }, items),
    {
      total: 5,
      completed: 1,
      unavailable: 1,
      failed: 2,
      cancelled: 1,
      pending: 1
    }
  );
});

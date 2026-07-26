(function initializeCore(root, factory) {
  "use strict";

  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.DeviantArtDownloaderCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createCore() {
  "use strict";

  const API_MINOR_VERSION = "20240701";
  const PAGE_LIMIT = 24;
  const MAX_API_OFFSET = 50000;
  const MAX_SEGMENT_LENGTH = 120;
  const DEVIATION_ID_PATTERN = /^[A-Za-z0-9-]{1,80}$/;
  const USERNAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  const FOLDER_ID_PATTERN = /^[A-Za-z0-9-]{1,80}$/;
  const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
  const ITEM_STATUSES = Object.freeze([
    "queued",
    "resolving",
    "downloading",
    "completed",
    "unavailable",
    "failed",
    "cancelled"
  ]);
  const ITEM_STATUS_SET = new Set(ITEM_STATUSES);
  const REPORT_COLUMNS = Object.freeze([
    "status",
    "reason",
    "deviation_id",
    "title",
    "url",
    "published_time",
    "original_filename",
    "filesize"
  ]);

  function normalizeHttpsUrl(value) {
    if (typeof value !== "string" || value.trim() === "") {
      return null;
    }

    try {
      const url = new URL(value.trim());
      if (url.protocol !== "https:" || url.username || url.password) {
        return null;
      }
      url.hash = "";
      return url.href;
    } catch {
      return null;
    }
  }

  function isDeviantArtUrl(value) {
    const normalized = normalizeHttpsUrl(value);
    if (!normalized) {
      return false;
    }
    return new URL(normalized).hostname === "www.deviantart.com";
  }

  function decodePathSegment(value) {
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  }

  function parseGalleryUrl(value) {
    const normalized = normalizeHttpsUrl(value);
    if (!normalized) {
      return null;
    }

    const url = new URL(normalized);
    if (url.hostname !== "www.deviantart.com") {
      return null;
    }

    const rawSegments = url.pathname.split("/").filter(Boolean);
    if (rawSegments.length < 2 || rawSegments.length > 4) {
      return null;
    }

    const segments = rawSegments.map(decodePathSegment);
    if (segments.some((segment) => segment === null)) {
      return null;
    }

    const [username, gallerySegment, folderId = null, folderSlug = null] = segments;
    if (
      gallerySegment.toLowerCase() !== "gallery" ||
      !USERNAME_PATTERN.test(username) ||
      (folderId !== null && !FOLDER_ID_PATTERN.test(folderId))
    ) {
      return null;
    }

    if (rawSegments.length === 3 && !folderId) {
      return null;
    }

    if (folderSlug !== null && folderSlug.trim() === "") {
      return null;
    }

    const canonicalPath = folderId
      ? `/${username}/gallery/${folderId}${folderSlug ? `/${encodeURIComponent(folderSlug)}` : ""}`
      : `/${username}/gallery`;
    const sourceUrl = `https://www.deviantart.com${canonicalPath}`;
    const scopeLabel = folderId
      ? (folderSlug || `Ordner ${folderId}`)
      : "Gesamtgalerie";

    return Object.freeze({
      username,
      folderId,
      folderSlug,
      scopeLabel,
      sourceUrl
    });
  }

  function truncatePreservingExtension(value, maximumLength) {
    if (value.length <= maximumLength) {
      return value;
    }

    const dotIndex = value.lastIndexOf(".");
    const hasExtension = dotIndex > 0 && value.length - dotIndex <= 20;
    if (!hasExtension) {
      return value.slice(0, maximumLength);
    }

    const extension = value.slice(dotIndex);
    return `${value.slice(0, maximumLength - extension.length)}${extension}`;
  }

  function sanitizePathSegment(value, fallback = "item", maximumLength = MAX_SEGMENT_LENGTH) {
    const raw = typeof value === "string" ? value : "";
    let sanitized = raw
      .normalize("NFKC")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
      .replace(/\.\./g, "_")
      .replace(/\s+/g, " ")
      .replace(/[. ]+$/g, "")
      .trim();

    if (!sanitized) {
      sanitized = fallback;
    }
    if (WINDOWS_RESERVED_NAME.test(sanitized)) {
      sanitized = `_${sanitized}`;
    }

    return truncatePreservingExtension(sanitized, Math.max(16, maximumLength));
  }

  function sanitizeOriginalFilename(value) {
    return sanitizePathSegment(value, "original-file", 160);
  }

  function safeDeviationId(value) {
    return typeof value === "string" && DEVIATION_ID_PATTERN.test(value)
      ? value
      : null;
  }

  function buildOutputRoot(target) {
    if (!target || !USERNAME_PATTERN.test(target.username || "")) {
      return null;
    }

    const username = sanitizePathSegment(target.username, "artist", 64);
    const scope = target.folderId
      ? sanitizePathSegment(
        `${target.folderId}_${target.folderSlug || "folder"}`,
        target.folderId,
        100
      )
      : "all";

    return `DeviantArt/${username}/${scope}`;
  }

  function buildDownloadPath(target, deviationId, originalFilename) {
    const rootPath = buildOutputRoot(target);
    const safeId = safeDeviationId(deviationId);
    if (!rootPath || !safeId) {
      return null;
    }

    return `${rootPath}/${safeId}__${sanitizeOriginalFilename(originalFilename)}`;
  }

  function normalizeDeviation(raw) {
    if (!raw || typeof raw !== "object") {
      return null;
    }

    const deviationId = safeDeviationId(raw.deviationid);
    const url = normalizeHttpsUrl(raw.url);
    if (!deviationId || !url || new URL(url).hostname !== "www.deviantart.com") {
      return null;
    }

    return {
      deviationId,
      title: typeof raw.title === "string" && raw.title.trim()
        ? raw.title.trim().slice(0, 500)
        : deviationId,
      url,
      publishedTime: typeof raw.published_time === "string"
        ? raw.published_time
        : "",
      isDownloadable: typeof raw.is_downloadable === "boolean"
        ? raw.is_downloadable
        : null
    };
  }

  function createJobItem(jobId, deviation) {
    if (
      typeof jobId !== "string" ||
      !deviation ||
      !safeDeviationId(deviation.deviationId)
    ) {
      return null;
    }

    const unavailable = deviation.isDownloadable === false;
    return {
      key: `${jobId}:${deviation.deviationId}`,
      jobId,
      deviationId: deviation.deviationId,
      title: deviation.title,
      url: deviation.url,
      publishedTime: deviation.publishedTime,
      status: unavailable ? "unavailable" : "queued",
      reason: unavailable ? "not_downloadable" : "",
      originalFilename: "",
      filesize: null,
      downloadId: null,
      attempts: 0,
      updatedAt: Date.now()
    };
  }

  function validateJobItem(item) {
    return Boolean(
      item &&
      typeof item === "object" &&
      typeof item.jobId === "string" &&
      item.key === `${item.jobId}:${item.deviationId}` &&
      safeDeviationId(item.deviationId) &&
      ITEM_STATUS_SET.has(item.status)
    );
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function csvCell(value) {
    const stringValue = String(value == null ? "" : value);
    return `"${stringValue.replace(/"/g, "\"\"")}"`;
  }

  function reportRows(job, items) {
    const rows = [];
    const safeItems = Array.isArray(items) ? items : [];

    for (const item of safeItems) {
      if (!validateJobItem(item) || item.status === "completed") {
        continue;
      }
      rows.push({
        status: item.status,
        reason: item.reason || "",
        deviation_id: item.deviationId,
        title: item.title || "",
        url: item.url || "",
        published_time: item.publishedTime || "",
        original_filename: item.originalFilename || "",
        filesize: Number.isInteger(item.filesize) ? item.filesize : ""
      });
    }

    for (const issue of Array.isArray(job && job.issues) ? job.issues : []) {
      rows.push({
        status: "failed",
        reason: issue.reason || "api_error",
        deviation_id: "",
        title: issue.title || "Galerieverarbeitung",
        url: job && job.target ? job.target.sourceUrl : "",
        published_time: "",
        original_filename: "",
        filesize: ""
      });
    }

    return rows;
  }

  function computeCounts(job, items) {
    const counts = {
      total: 0,
      completed: 0,
      unavailable: 0,
      failed: 0,
      cancelled: 0,
      pending: 0
    };

    for (const item of Array.isArray(items) ? items : []) {
      if (!validateJobItem(item)) {
        continue;
      }
      counts.total += 1;
      if (item.status === "completed") {
        counts.completed += 1;
      } else if (item.status === "unavailable") {
        counts.unavailable += 1;
      } else if (item.status === "failed") {
        counts.failed += 1;
      } else if (item.status === "cancelled") {
        counts.cancelled += 1;
      } else {
        counts.pending += 1;
      }
    }

    counts.failed += Array.isArray(job && job.issues) ? job.issues.length : 0;
    return counts;
  }

  function buildReportCsv(job, items) {
    const lines = [
      REPORT_COLUMNS.map(csvCell).join(";")
    ];

    for (const row of reportRows(job, items)) {
      lines.push(REPORT_COLUMNS.map((column) => csvCell(row[column])).join(";"));
    }

    return `\ufeff${lines.join("\r\n")}\r\n`;
  }

  function formatBytes(value) {
    if (!Number.isFinite(value) || value < 0) {
      return "";
    }
    if (value < 1024) {
      return `${value} B`;
    }
    const units = ["KiB", "MiB", "GiB", "TiB"];
    let amount = value;
    let unit = "B";
    for (const candidate of units) {
      amount /= 1024;
      unit = candidate;
      if (amount < 1024) {
        break;
      }
    }
    return `${amount.toFixed(amount >= 10 ? 1 : 2)} ${unit}`;
  }

  function buildReportHtml(job, items) {
    const counts = computeCounts(job, items);
    const rows = reportRows(job, items);
    const target = job && job.target ? job.target : {};
    const finished = job && job.finishedAt ? job.finishedAt : new Date().toISOString();
    const detailRows = rows.length === 0
      ? '<tr><td colspan="8" class="empty">Keine problematischen Werke.</td></tr>'
      : rows.map((row) => {
        const link = normalizeHttpsUrl(row.url);
        const title = link
          ? `<a href="${escapeHtml(link)}">${escapeHtml(row.title)}</a>`
          : escapeHtml(row.title);
        return [
          "<tr>",
          `<td>${escapeHtml(row.status)}</td>`,
          `<td><code>${escapeHtml(row.reason)}</code></td>`,
          `<td>${escapeHtml(row.deviation_id)}</td>`,
          `<td>${title}</td>`,
          `<td>${escapeHtml(row.published_time)}</td>`,
          `<td>${escapeHtml(row.original_filename)}</td>`,
          `<td class="number">${escapeHtml(row.filesize)}</td>`,
          `<td>${escapeHtml(formatBytes(
            row.filesize === "" ? NaN : Number(row.filesize)
          ))}</td>`,
          "</tr>"
        ].join("");
      }).join("");

    return [
      "<!doctype html>",
      '<html lang="de"><head><meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      "<title>DeviantArt Downloadbericht</title>",
      "<style>",
      "body{font:14px/1.5 system-ui,sans-serif;margin:0;background:#f3f7f5;color:#14241f}",
      "main{max-width:1200px;margin:auto;padding:28px}",
      "h1{margin:0 0 6px}.meta{color:#566b63;margin:0 0 22px}",
      ".cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:18px 0}",
      ".card{background:#fff;border:1px solid #d8e4df;border-radius:12px;padding:14px}",
      ".card strong{display:block;font-size:24px}.card span{color:#60756d}",
      ".table{overflow:auto;background:#fff;border:1px solid #d8e4df;border-radius:12px}",
      "table{border-collapse:collapse;width:100%;min-width:940px}",
      "th,td{border-bottom:1px solid #e6eeea;padding:9px 10px;text-align:left;vertical-align:top}",
      "th{background:#eaf3ef}.number{text-align:right}.empty{text-align:center;color:#60756d}",
      "a{color:#08745e}code{font-size:12px}",
      "</style></head><body><main>",
      "<h1>DeviantArt Downloadbericht</h1>",
      `<p class="meta"><strong>${escapeHtml(target.username || "")}</strong> · ${escapeHtml(target.scopeLabel || "")}<br>`,
      `<a href="${escapeHtml(target.sourceUrl || "")}">${escapeHtml(target.sourceUrl || "")}</a><br>`,
      `Abgeschlossen: ${escapeHtml(finished)}</p>`,
      '<section class="cards" aria-label="Zusammenfassung">',
      `<div class="card"><strong>${counts.total}</strong><span>erfasst</span></div>`,
      `<div class="card"><strong>${counts.completed}</strong><span>heruntergeladen</span></div>`,
      `<div class="card"><strong>${counts.unavailable}</strong><span>nicht verfügbar</span></div>`,
      `<div class="card"><strong>${counts.failed}</strong><span>Fehler</span></div>`,
      `<div class="card"><strong>${counts.cancelled}</strong><span>abgebrochen</span></div>`,
      "</section>",
      "<h2>Nicht heruntergeladene Werke und Laufprobleme</h2>",
      '<div class="table"><table><thead><tr>',
      "<th>Status</th><th>Grund</th><th>Deviation-ID</th><th>Titel</th>",
      "<th>Veröffentlicht</th><th>Originaldatei</th><th>Bytes</th><th>Größe</th>",
      `</tr></thead><tbody>${detailRows}</tbody></table></div>`,
      "<p>Es wurden ausschließlich Originaldateien verwendet, die der offizielle DeviantArt-Download-Endpunkt für das autorisierte Konto bereitgestellt hat.</p>",
      "</main></body></html>"
    ].join("");
  }

  return Object.freeze({
    API_MINOR_VERSION,
    DEVIATION_ID_PATTERN,
    ITEM_STATUSES,
    MAX_API_OFFSET,
    PAGE_LIMIT,
    REPORT_COLUMNS,
    buildDownloadPath,
    buildOutputRoot,
    buildReportCsv,
    buildReportHtml,
    computeCounts,
    createJobItem,
    csvCell,
    escapeHtml,
    formatBytes,
    isDeviantArtUrl,
    normalizeDeviation,
    normalizeHttpsUrl,
    parseGalleryUrl,
    reportRows,
    safeDeviationId,
    sanitizeOriginalFilename,
    sanitizePathSegment,
    validateJobItem
  });
});

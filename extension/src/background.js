(function initializeBackground() {
  "use strict";

  const core = globalThis.DeviantArtDownloaderCore;
  const auth = globalThis.DeviantArtDownloaderAuth;
  const apiModule = globalThis.DeviantArtDownloaderApi;
  const { JobStore } = globalThis.DeviantArtDownloaderDatabase;
  const SETTINGS_KEY = "deviantArtSettings";
  const TOKENS_KEY = "deviantArtOAuthTokens";
  const MAX_CONCURRENT_DOWNLOADS = 2;
  const store = new JobStore();
  const controllers = new Map();
  let refreshPromise = null;

  class AuthenticationError extends Error {
    constructor(message) {
      super(message);
      this.name = "AuthenticationError";
    }
  }

  class DownloadError extends Error {
    constructor(message) {
      super(message);
      this.name = "DownloadError";
    }
  }

  function safeErrorMessage(error) {
    const message = error && error.message ? error.message : String(error);
    return message.replace(/\s+/g, " ").slice(0, 240);
  }

  async function getSettings() {
    const stored = await browser.storage.local.get(SETTINGS_KEY);
    const value = stored[SETTINGS_KEY];
    return {
      clientId: value && auth.isValidClientId(value.clientId)
        ? value.clientId.trim()
        : ""
    };
  }

  async function saveClientId(value) {
    const clientId = typeof value === "string" ? value.trim() : "";
    if (!auth.isValidClientId(clientId)) {
      throw new Error("Die DeviantArt-Client-ID muss ausschließlich aus Ziffern bestehen.");
    }

    const previous = await getSettings();
    await browser.storage.local.set({
      [SETTINGS_KEY]: { clientId }
    });
    if (previous.clientId && previous.clientId !== clientId) {
      await browser.storage.local.remove(TOKENS_KEY);
    }
    return { clientId };
  }

  async function getTokens() {
    const stored = await browser.storage.local.get(TOKENS_KEY);
    return stored[TOKENS_KEY] || null;
  }

  async function saveTokens(tokens) {
    await browser.storage.local.set({
      [TOKENS_KEY]: tokens
    });
    return tokens;
  }

  async function readJsonResponse(response) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  async function postTokenForm(values) {
    const response = await fetch(auth.TOKEN_URL, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams(values).toString()
    });
    const body = await readJsonResponse(response);
    if (!response.ok) {
      throw new AuthenticationError(
        body && body.error_description
          ? body.error_description
          : `DeviantArt-Anmeldung fehlgeschlagen (HTTP ${response.status}).`
      );
    }
    return body;
  }

  async function connectAccount() {
    const { clientId } = await getSettings();
    if (!clientId) {
      throw new AuthenticationError(
        "Bitte zuerst eine öffentliche DeviantArt-Client-ID einrichten."
      );
    }

    const redirectUri = browser.identity.getRedirectURL();
    const state = auth.createState();
    const pkce = await auth.createPkce();
    const authorizationUrl = auth.buildAuthorizationUrl({
      clientId,
      redirectUri,
      state,
      challenge: pkce.challenge
    });
    const finalUrl = await browser.identity.launchWebAuthFlow({
      url: authorizationUrl,
      interactive: true
    });
    const code = auth.parseAuthorizationRedirect(finalUrl, redirectUri, state);
    const response = await postTokenForm({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: pkce.verifier
    });
    const tokens = auth.normalizeTokenResponse(response, clientId);
    if (!tokens) {
      throw new AuthenticationError(
        "DeviantArt hat keine gültigen OAuth-Tokens zurückgegeben."
      );
    }
    await saveTokens(tokens);
    return { configured: true, authorized: true };
  }

  async function refreshAccessToken() {
    if (refreshPromise) {
      return refreshPromise;
    }

    refreshPromise = (async () => {
      const { clientId } = await getSettings();
      const current = await getTokens();
      if (
        !clientId ||
        !current ||
        current.clientId !== clientId ||
        typeof current.refreshToken !== "string" ||
        !current.refreshToken
      ) {
        throw new AuthenticationError(
          "Die DeviantArt-Freigabe ist abgelaufen. Bitte erneut verbinden."
        );
      }

      const response = await postTokenForm({
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: current.refreshToken
      });
      const normalized = auth.normalizeTokenResponse(response, clientId);
      if (!normalized) {
        throw new AuthenticationError(
          "DeviantArt hat beim Erneuern kein gültiges Token zurückgegeben."
        );
      }
      if (!normalized.refreshToken) {
        normalized.refreshToken = current.refreshToken;
      }
      await saveTokens(normalized);
      return normalized.accessToken;
    })();

    try {
      return await refreshPromise;
    } catch (error) {
      await browser.storage.local.remove(TOKENS_KEY);
      throw error;
    } finally {
      refreshPromise = null;
    }
  }

  async function getAccessToken(forceRefresh = false) {
    const { clientId } = await getSettings();
    const tokens = await getTokens();
    if (!clientId || !tokens || tokens.clientId !== clientId) {
      throw new AuthenticationError(
        "Bitte das Add-on mit DeviantArt verbinden."
      );
    }
    if (!forceRefresh && auth.tokenIsUsable(tokens, clientId)) {
      return tokens.accessToken;
    }
    return refreshAccessToken();
  }

  async function authenticationStatus() {
    const { clientId } = await getSettings();
    const tokens = await getTokens();
    return {
      configured: Boolean(clientId),
      authorized: Boolean(
        clientId &&
        tokens &&
        tokens.clientId === clientId &&
        tokens.refreshToken
      ),
      redirectUri: browser.identity.getRedirectURL()
    };
  }

  async function logout() {
    const tokens = await getTokens();
    await browser.storage.local.remove(TOKENS_KEY);
    if (!tokens) {
      return { configured: Boolean((await getSettings()).clientId), authorized: false };
    }

    const token = tokens.refreshToken || tokens.accessToken;
    if (token) {
      try {
        await fetch(auth.REVOKE_URL, {
          method: "POST",
          credentials: "omit",
          cache: "no-store",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: new URLSearchParams({ token }).toString()
        });
      } catch {
        // Local logout must still succeed if DeviantArt is temporarily offline.
      }
    }
    return { configured: Boolean((await getSettings()).clientId), authorized: false };
  }

  const api = apiModule.createClient({
    authProvider: { getAccessToken },
    core
  });

  function createController(jobId, job) {
    return {
      jobId,
      job,
      paused: false,
      cancelled: false,
      activeDownloadIds: new Set(),
      waiters: new Set()
    };
  }

  function wakeController(controller) {
    for (const resolve of controller.waiters) {
      resolve();
    }
    controller.waiters.clear();
  }

  async function waitUntilRunnable(controller) {
    while (controller.paused && !controller.cancelled) {
      await new Promise((resolve) => {
        controller.waiters.add(resolve);
      });
    }
    return !controller.cancelled;
  }

  function newJobId() {
    if (typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return `job-${Date.now()}-${auth.createState().slice(0, 12)}`;
  }

  function createJob(target) {
    const timestamp = new Date().toISOString();
    return {
      id: newJobId(),
      target,
      sourceUrl: target.sourceUrl,
      createdAt: timestamp,
      updatedAt: timestamp,
      finishedAt: null,
      phase: "queued",
      pausedFrom: null,
      enumerationComplete: false,
      nextOffset: 0,
      scanned: 0,
      issues: [],
      counts: {
        total: 0,
        completed: 0,
        unavailable: 0,
        failed: 0,
        cancelled: 0,
        pending: 0
      },
      reports: null,
      reportError: ""
    };
  }

  async function saveJob(job) {
    job.updatedAt = new Date().toISOString();
    await store.putJob(job);
    return job;
  }

  async function refreshCounts(job) {
    const items = await store.getItems(job.id);
    job.counts = core.computeCounts(job, items);
    await saveJob(job);
    return items;
  }

  function addJobIssue(job, reason, title) {
    const duplicate = job.issues.some((issue) => (
      issue.reason === reason && issue.title === title
    ));
    if (!duplicate) {
      job.issues.push({ reason, title });
    }
  }

  async function enumerateGallery(job, controller) {
    job.phase = "resolving";
    await saveJob(job);

    const existingItems = await store.getItems(job.id);
    const seen = new Set(existingItems.map((item) => item.deviationId));
    let offset = Number.isInteger(job.nextOffset) ? job.nextOffset : 0;

    while (!job.enumerationComplete) {
      if (!await waitUntilRunnable(controller)) {
        return;
      }

      const page = await api.listGalleryPage(job.target, offset);
      const additions = [];
      for (const rawDeviation of page.results) {
        const deviation = core.normalizeDeviation(rawDeviation);
        if (!deviation) {
          addJobIssue(
            job,
            "invalid_response",
            "Ein Galerieeintrag enthielt ungültige Daten."
          );
          continue;
        }
        if (seen.has(deviation.deviationId)) {
          continue;
        }

        const item = core.createJobItem(job.id, deviation);
        item.sequence = job.scanned;
        additions.push(item);
        seen.add(deviation.deviationId);
        job.scanned += 1;
      }
      await store.putItems(additions);

      if (!page.hasMore) {
        job.enumerationComplete = true;
        job.nextOffset = null;
        await refreshCounts(job);
        break;
      }

      if (
        !Number.isInteger(page.nextOffset) ||
        page.nextOffset <= offset
      ) {
        throw new apiModule.ApiError(
          "DeviantArt returned a non-advancing gallery offset.",
          { errorType: "invalid_response" }
        );
      }

      if (page.nextOffset > core.MAX_API_OFFSET) {
        addJobIssue(
          job,
          "api_limit_reached",
          "Die DeviantArt-API-Grenze von 50.000 Galerieeinträgen wurde erreicht."
        );
        job.enumerationComplete = true;
        job.nextOffset = null;
        await refreshCounts(job);
        break;
      }

      offset = page.nextOffset;
      job.nextOffset = offset;
      await refreshCounts(job);
    }
  }

  function terminalDownloadState(download) {
    if (!download) {
      return null;
    }
    if (download.state === "complete") {
      return { state: "completed", reason: "" };
    }
    if (download.state === "interrupted") {
      return {
        state: "interrupted",
        reason: download.error || "download_interrupted"
      };
    }
    return null;
  }

  function waitForDownload(downloadId) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) {
          return;
        }
        settled = true;
        browser.downloads.onChanged.removeListener(listener);
        resolve(result);
      };
      const listener = (delta) => {
        if (delta.id !== downloadId || !delta.state) {
          return;
        }
        if (delta.state.current === "complete") {
          finish({ state: "completed", reason: "" });
        } else if (delta.state.current === "interrupted") {
          finish({
            state: "interrupted",
            reason: delta.error && delta.error.current
              ? delta.error.current
              : "download_interrupted"
          });
        }
      };

      browser.downloads.onChanged.addListener(listener);
      void browser.downloads.search({ id: downloadId }).then((downloads) => {
        const result = terminalDownloadState(downloads[0]);
        if (result) {
          finish(result);
        }
      }).catch(() => {
        // The onChanged listener remains authoritative.
      });
    });
  }

  async function startBrowserDownload(
    original,
    filename,
    controller,
    onStarted
  ) {
    let downloadId;
    try {
      downloadId = await browser.downloads.download({
        url: original.src,
        filename,
        conflictAction: "uniquify",
        saveAs: false,
        allowHttpErrors: false
      });
    } catch (error) {
      throw new DownloadError(safeErrorMessage(error));
    }

    controller.activeDownloadIds.add(downloadId);
    try {
      if (typeof onStarted === "function") {
        await onStarted(downloadId);
      }
      return {
        ...await waitForDownload(downloadId),
        downloadId
      };
    } finally {
      controller.activeDownloadIds.delete(downloadId);
    }
  }

  async function setItemStatus(item, status, values = {}) {
    item.status = status;
    Object.assign(item, values);
    item.updatedAt = Date.now();
    await store.putItem(item);
  }

  async function downloadItem(job, item, controller) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!await waitUntilRunnable(controller)) {
        await setItemStatus(item, "cancelled", { reason: "cancelled" });
        return;
      }

      item.attempts = Number.isInteger(item.attempts) ? item.attempts + 1 : 1;
      await setItemStatus(item, "resolving", { reason: "" });

      try {
        const original = await api.getOriginal(item.deviationId);
        const filename = core.buildDownloadPath(
          job.target,
          item.deviationId,
          original.filename
        );
        if (!filename) {
          throw new apiModule.ApiError(
            "The original filename could not be made safe.",
            { errorType: "invalid_response" }
          );
        }

        item.originalFilename = core.sanitizeOriginalFilename(original.filename);
        item.filesize = original.filesize;
        await setItemStatus(item, "downloading");
        const result = await startBrowserDownload(
          original,
          filename,
          controller,
          async (downloadId) => {
            item.downloadId = downloadId;
            await store.putItem(item);
          }
        );

        if (result.state === "completed") {
          await setItemStatus(item, "completed", {
            reason: "",
            downloadId: result.downloadId
          });
          return;
        }
        if (controller.cancelled) {
          await setItemStatus(item, "cancelled", { reason: "cancelled" });
          return;
        }
        if (attempt === 0) {
          continue;
        }
        await setItemStatus(item, "failed", {
          reason: "download_interrupted"
        });
        return;
      } catch (error) {
        if (controller.cancelled) {
          await setItemStatus(item, "cancelled", { reason: "cancelled" });
          return;
        }
        if (error instanceof DownloadError && attempt === 0) {
          continue;
        }

        const reason = error instanceof DownloadError
          ? "download_interrupted"
          : apiModule.reasonFromError(error);
        await setItemStatus(
          item,
          reason === "not_downloadable" ? "unavailable" : "failed",
          { reason }
        );
        return;
      }
    }
  }

  async function downloadQueuedItems(job, controller) {
    job.phase = "downloading";
    await saveJob(job);
    const items = await store.getItems(job.id);
    const queue = items
      .filter((item) => item.status === "queued")
      .sort((left, right) => (left.sequence || 0) - (right.sequence || 0));
    let cursor = 0;

    async function worker() {
      while (cursor < queue.length) {
        if (!await waitUntilRunnable(controller)) {
          return;
        }
        const item = queue[cursor];
        cursor += 1;
        await downloadItem(job, item, controller);
        await refreshCounts(job);
      }
    }

    const workers = Array.from(
      { length: Math.min(MAX_CONCURRENT_DOWNLOADS, queue.length) },
      () => worker()
    );
    await Promise.all(workers);
  }

  function reportTimestamp(value) {
    return String(value || new Date().toISOString()).replace(/[:.]/g, "-");
  }

  async function downloadReportBlob(contents, type, filename) {
    const blob = new Blob([contents], { type });
    const url = URL.createObjectURL(blob);
    try {
      const downloadId = await browser.downloads.download({
        url,
        filename,
        conflictAction: "uniquify",
        saveAs: false,
        allowHttpErrors: false
      });
      const result = await waitForDownload(downloadId);
      if (result.state !== "completed") {
        throw new DownloadError(result.reason || "download_interrupted");
      }
      return downloadId;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function createReports(job) {
    const items = await store.getItems(job.id);
    job.counts = core.computeCounts(job, items);
    const rootPath = core.buildOutputRoot(job.target);
    if (!rootPath) {
      throw new Error("Der Berichtspfad konnte nicht erzeugt werden.");
    }

    const timestamp = reportTimestamp(job.finishedAt);
    const basePath = `${rootPath}/download-report_${timestamp}`;
    const htmlPath = `${basePath}.html`;
    const csvPath = `${basePath}.csv`;
    const results = {
      html: { path: htmlPath, completed: false },
      csv: { path: csvPath, completed: false }
    };

    try {
      await downloadReportBlob(
        core.buildReportHtml(job, items),
        "text/html;charset=utf-8",
        htmlPath
      );
      results.html.completed = true;
    } catch (error) {
      results.html.error = safeErrorMessage(error);
    }

    try {
      await downloadReportBlob(
        core.buildReportCsv(job, items),
        "text/csv;charset=utf-8",
        csvPath
      );
      results.csv.completed = true;
    } catch (error) {
      results.csv.error = safeErrorMessage(error);
    }

    return results;
  }

  async function finalizeJob(job, phase) {
    if (phase === "cancelled") {
      await store.cancelPending(job.id);
    }
    job.phase = phase;
    job.finishedAt = new Date().toISOString();
    await refreshCounts(job);

    try {
      job.reports = await createReports(job);
      if (!job.reports.html.completed || !job.reports.csv.completed) {
        job.reportError = "Mindestens ein Abschlussbericht konnte nicht gespeichert werden.";
      } else {
        job.reportError = "";
      }
    } catch (error) {
      job.reportError = safeErrorMessage(error);
    }
    await saveJob(job);
  }

  async function runJob(jobId) {
    if (controllers.has(jobId)) {
      return;
    }
    const job = await store.getJob(jobId);
    if (!job) {
      return;
    }

    const controller = createController(jobId, job);
    controllers.set(jobId, controller);
    try {
      if (!job.enumerationComplete) {
        await enumerateGallery(job, controller);
      }
      if (controller.cancelled) {
        await finalizeJob(job, "cancelled");
        return;
      }

      await downloadQueuedItems(job, controller);
      if (controller.cancelled) {
        await finalizeJob(job, "cancelled");
      } else {
        await finalizeJob(job, "completed");
      }
    } catch (error) {
      const reason = error instanceof AuthenticationError
        ? "access_denied"
        : apiModule.reasonFromError(error);
      addJobIssue(
        job,
        reason,
        `Galerielauf fehlgeschlagen: ${safeErrorMessage(error)}`
      );
      await finalizeJob(job, controller.cancelled ? "cancelled" : "failed");
    } finally {
      controllers.delete(jobId);
    }
  }

  async function startJob(sourceUrl) {
    if (controllers.size > 0) {
      throw new Error("Es läuft bereits ein DeviantArt-Galeriejob.");
    }
    const latest = await store.latestJob();
    if (
      latest &&
      !["completed", "cancelled", "failed"].includes(latest.phase)
    ) {
      throw new Error(
        "Es gibt einen nicht abgeschlossenen Galeriejob. Bitte diesen zuerst fortsetzen oder abbrechen."
      );
    }
    const target = core.parseGalleryUrl(sourceUrl);
    if (!target) {
      throw new Error("Die aktuelle URL ist keine unterstützte DeviantArt-Galerie.");
    }

    await getAccessToken();
    const job = createJob(target);
    await store.putJob(job);
    void runJob(job.id);
    return job;
  }

  async function pauseJob(jobId) {
    const controller = controllers.get(jobId);
    const job = controller ? controller.job : await store.getJob(jobId);
    if (!controller || !job || controller.cancelled) {
      throw new Error("Dieser Job kann nicht pausiert werden.");
    }
    if (!controller.paused) {
      controller.paused = true;
      job.pausedFrom = job.phase;
      job.phase = "paused";
      await saveJob(job);
    }
    return job;
  }

  async function reconcileInterruptedDownloads(jobId) {
    const items = await store.getItems(jobId);
    for (const item of items) {
      if (item.status !== "downloading" || !Number.isInteger(item.downloadId)) {
        continue;
      }

      let download = null;
      try {
        const matches = await browser.downloads.search({ id: item.downloadId });
        download = matches[0] || null;
      } catch {
        download = null;
      }

      if (download && download.state === "complete") {
        await setItemStatus(item, "completed", { reason: "" });
        continue;
      }
      if (download && download.state === "in_progress") {
        try {
          await browser.downloads.cancel(item.downloadId);
        } catch {
          // A terminal transition between search and cancel is reconciled below.
        }
        try {
          const matches = await browser.downloads.search({ id: item.downloadId });
          if (matches[0] && matches[0].state === "complete") {
            await setItemStatus(item, "completed", { reason: "" });
            continue;
          }
        } catch {
          // The item is safely restarted with a new original URL.
        }
      }

      await setItemStatus(item, "queued", {
        reason: "",
        downloadId: null
      });
    }
  }

  async function resumeJob(jobId) {
    const activeController = controllers.get(jobId);
    const job = activeController
      ? activeController.job
      : await store.getJob(jobId);
    if (!job) {
      throw new Error("Der gespeicherte Job wurde nicht gefunden.");
    }
    if (job.phase === "completed") {
      return job;
    }

    const controller = activeController;
    if (controller) {
      controller.paused = false;
      job.phase = job.pausedFrom || (
        job.enumerationComplete ? "downloading" : "resolving"
      );
      job.pausedFrom = null;
      await saveJob(job);
      wakeController(controller);
      return job;
    }

    await reconcileInterruptedDownloads(jobId);
    await store.resetForResume(jobId);
    job.phase = job.enumerationComplete ? "downloading" : "resolving";
    job.pausedFrom = null;
    job.finishedAt = null;
    job.reports = null;
    job.reportError = "";
    job.issues = job.issues.filter((issue) => (
      issue.reason === "api_limit_reached" ||
      issue.reason === "invalid_response"
    ));
    await saveJob(job);
    void runJob(jobId);
    return job;
  }

  async function cancelJob(jobId) {
    const activeController = controllers.get(jobId);
    const job = activeController
      ? activeController.job
      : await store.getJob(jobId);
    if (!job) {
      throw new Error("Der gespeicherte Job wurde nicht gefunden.");
    }
    const controller = activeController;
    if (!controller) {
      await finalizeJob(job, "cancelled");
      return job;
    }

    controller.cancelled = true;
    controller.paused = false;
    wakeController(controller);
    for (const downloadId of controller.activeDownloadIds) {
      try {
        await browser.downloads.cancel(downloadId);
      } catch {
        // An already completed download needs no further action.
      }
    }
    job.phase = "cancelling";
    await saveJob(job);
    return job;
  }

  async function getJob(jobId) {
    const job = jobId ? await store.getJob(jobId) : await store.latestJob();
    if (!job) {
      return null;
    }
    if (
      !controllers.has(job.id) &&
      ["queued", "resolving", "downloading", "paused", "cancelling"].includes(
        job.phase
      )
    ) {
      job.pausedFrom = job.phase === "paused"
        ? (job.pausedFrom || "downloading")
        : job.phase;
      job.phase = "interrupted";
      await saveJob(job);
    }
    const items = await store.getItems(job.id);
    job.counts = core.computeCounts(job, items);
    return job;
  }

  function isAllowedSender(sender) {
    if (!sender || sender.id !== browser.runtime.id) {
      return false;
    }
    try {
      return new URL(sender.url).protocol === "moz-extension:";
    } catch {
      return false;
    }
  }

  browser.runtime.onMessage.addListener((message, sender) => {
    if (!isAllowedSender(sender) || !message || typeof message.type !== "string") {
      return undefined;
    }

    const handlers = {
      AUTH_CONNECT: () => connectAccount(),
      AUTH_LOGOUT: () => logout(),
      AUTH_STATUS: () => authenticationStatus(),
      GET_CONFIG: async () => ({
        ...(await getSettings()),
        redirectUri: browser.identity.getRedirectURL()
      }),
      SAVE_CLIENT_ID: () => saveClientId(message.clientId),
      START_JOB: () => startJob(message.sourceUrl),
      GET_JOB: () => getJob(message.jobId),
      PAUSE_JOB: () => pauseJob(message.jobId),
      RESUME_JOB: () => resumeJob(message.jobId),
      CANCEL_JOB: () => cancelJob(message.jobId)
    };
    const handler = handlers[message.type];
    return handler ? handler() : undefined;
  });

  browser.runtime.onInstalled.addListener((details) => {
    if (details.reason !== "install") {
      return;
    }
    void getSettings().then((settings) => {
      if (!settings.clientId) {
        return browser.runtime.openOptionsPage();
      }
      return undefined;
    });
  });
})();

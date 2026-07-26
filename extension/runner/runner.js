(function initializeRunner() {
  "use strict";

  const core = globalThis.DeviantArtDownloaderCore;
  const sourceUrl = new URL(location.href).searchParams.get("source") || "";
  const target = core.parseGalleryUrl(sourceUrl);
  const targetTitle = document.getElementById("target-title");
  const targetLink = document.getElementById("target-link");
  const authState = document.getElementById("auth-state");
  const connectButton = document.getElementById("connect");
  const settingsButton = document.getElementById("settings");
  const logoutButton = document.getElementById("logout");
  const startButton = document.getElementById("start");
  const pauseButton = document.getElementById("pause");
  const resumeButton = document.getElementById("resume");
  const cancelButton = document.getElementById("cancel");
  const phaseElement = document.getElementById("phase");
  const jobIdElement = document.getElementById("job-id");
  const progressBar = document.getElementById("progress-bar");
  const reportState = document.getElementById("report-state");
  const statusElement = document.getElementById("status");
  const countElements = {
    total: document.getElementById("count-total"),
    completed: document.getElementById("count-completed"),
    unavailable: document.getElementById("count-unavailable"),
    failed: document.getElementById("count-failed"),
    pending: document.getElementById("count-pending")
  };
  const PHASE_LABELS = {
    queued: "Wartet auf Start",
    resolving: "Galerie wird erfasst",
    downloading: "Originaldateien werden geladen",
    paused: "Pausiert",
    cancelling: "Wird abgebrochen",
    cancelled: "Abgebrochen",
    completed: "Abgeschlossen",
    failed: "Mit Fehler beendet",
    interrupted: "Unterbrochen – Fortsetzen erforderlich"
  };
  let jobId = "";
  let authentication = { configured: false, authorized: false };
  let currentJob = null;
  let pollTimer = null;

  function setStatus(message, tone = "") {
    statusElement.textContent = message;
    if (tone) {
      statusElement.dataset.tone = tone;
    } else {
      delete statusElement.dataset.tone;
    }
  }

  function renderTarget() {
    if (!target) {
      targetTitle.textContent = "Nicht unterstützte Galerie-URL";
      targetLink.textContent = sourceUrl || "Keine URL übergeben";
      targetLink.removeAttribute("href");
      setStatus(
        "Öffne das Add-on aus einer DeviantArt-Gesamtgalerie oder einem Galerieordner.",
        "error"
      );
      return;
    }
    targetTitle.textContent = `${target.username} · ${target.scopeLabel}`;
    targetLink.href = target.sourceUrl;
    targetLink.textContent = target.sourceUrl;
  }

  function renderAuthentication() {
    if (!authentication.configured) {
      authState.textContent = "Öffentliche DeviantArt-Client-ID fehlt.";
    } else if (!authentication.authorized) {
      authState.textContent = "Client-ID eingerichtet, Konto noch nicht verbunden.";
    } else {
      authState.textContent = "DeviantArt-Konto verbunden.";
    }
    connectButton.disabled =
      !authentication.configured || authentication.authorized;
    logoutButton.disabled =
      !authentication.authorized || Boolean(currentJob && [
        "resolving",
        "downloading",
        "paused",
        "cancelling"
      ].includes(currentJob.phase));
  }

  function renderCounts(counts = {}) {
    for (const [name, element] of Object.entries(countElements)) {
      element.textContent = String(Number.isInteger(counts[name]) ? counts[name] : 0);
    }
    const total = Number(counts.total) || 0;
    const done =
      (Number(counts.completed) || 0) +
      (Number(counts.unavailable) || 0) +
      (Number(counts.failed) || 0) +
      (Number(counts.cancelled) || 0);
    const percent = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
    progressBar.style.width = `${percent}%`;
  }

  function renderReports(job) {
    if (!job || !job.reports) {
      reportState.textContent =
        "Nach Abschluss werden HTML und CSV im Galerieordner gespeichert.";
      return;
    }
    const html = job.reports.html && job.reports.html.completed;
    const csv = job.reports.csv && job.reports.csv.completed;
    if (html && csv) {
      reportState.textContent =
        `HTML und CSV wurden unter ${core.buildOutputRoot(job.target)} gespeichert.`;
    } else {
      reportState.textContent =
        job.reportError || "Mindestens ein Bericht konnte nicht gespeichert werden.";
    }
  }

  function renderJob(job) {
    currentJob = job;
    if (!job) {
      phaseElement.textContent = "Bereit";
      jobIdElement.textContent = "";
      renderCounts();
      startButton.disabled = !target || !authentication.authorized;
      pauseButton.disabled = true;
      resumeButton.disabled = true;
      cancelButton.disabled = true;
      renderReports(null);
      renderAuthentication();
      return;
    }

    phaseElement.textContent = PHASE_LABELS[job.phase] || job.phase;
    jobIdElement.textContent = job.id;
    renderCounts(job.counts);
    renderReports(job);

    const active = ["resolving", "downloading"].includes(job.phase);
    const resumable = [
      "paused",
      "cancelled",
      "failed",
      "interrupted"
    ].includes(job.phase);
    const terminal = ["completed", "cancelled", "failed"].includes(job.phase);
    startButton.disabled =
      !target ||
      !authentication.authorized ||
      !terminal;
    pauseButton.disabled = !active;
    resumeButton.disabled = !resumable || !authentication.authorized;
    cancelButton.disabled = !(
      active ||
      job.phase === "paused" ||
      job.phase === "interrupted" ||
      job.phase === "queued"
    );
    renderAuthentication();

    if (job.phase === "completed") {
      const hasProblems =
        (job.counts.unavailable || 0) + (job.counts.failed || 0) > 0;
      setStatus(
        hasProblems
          ? "Lauf abgeschlossen. Einzelheiten stehen in den Berichten."
          : "Alle erfassten Originaldateien wurden heruntergeladen.",
        hasProblems ? "" : "success"
      );
    } else if (job.phase === "failed") {
      setStatus("Der Lauf kann nach Behebung des Problems fortgesetzt werden.", "error");
    } else if (job.phase === "cancelled") {
      setStatus("Der Teillauf wurde berichtet und kann fortgesetzt werden.");
    }
  }

  async function refreshAuthentication() {
    authentication = await browser.runtime.sendMessage({
      type: "AUTH_STATUS"
    });
    renderAuthentication();
  }

  async function refreshJob() {
    if (!jobId) {
      return;
    }
    try {
      const job = await browser.runtime.sendMessage({
        type: "GET_JOB",
        jobId
      });
      if (job) {
        renderJob(job);
        if (["completed", "cancelled", "failed"].includes(job.phase)) {
          stopPolling();
        }
      }
    } catch (error) {
      setStatus(error.message || "Jobstatus konnte nicht gelesen werden.", "error");
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(() => {
      void refreshJob();
    }, 800);
  }

  function stopPolling() {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function load() {
    renderTarget();
    try {
      await refreshAuthentication();
      const latest = await browser.runtime.sendMessage({ type: "GET_JOB" });
      if (latest && target && latest.sourceUrl === target.sourceUrl) {
        jobId = latest.id;
        renderJob(latest);
        if (["queued", "resolving", "downloading", "paused", "cancelling"].includes(
          latest.phase
        )) {
          startPolling();
        }
      } else {
        renderJob(null);
      }
    } catch (error) {
      setStatus(error.message || "Downloader konnte nicht initialisiert werden.", "error");
      renderJob(null);
    }
  }

  connectButton.addEventListener("click", async () => {
    connectButton.disabled = true;
    setStatus("DeviantArt-Freigabe wird geöffnet …");
    try {
      await browser.runtime.sendMessage({ type: "AUTH_CONNECT" });
      await refreshAuthentication();
      renderJob(currentJob);
      setStatus("DeviantArt-Konto verbunden.", "success");
    } catch (error) {
      await refreshAuthentication();
      setStatus(error.message || "Verbindung wurde nicht hergestellt.", "error");
    }
  });

  settingsButton.addEventListener("click", () => {
    void browser.runtime.openOptionsPage();
  });

  logoutButton.addEventListener("click", async () => {
    try {
      await browser.runtime.sendMessage({ type: "AUTH_LOGOUT" });
      await refreshAuthentication();
      renderJob(currentJob);
      setStatus("DeviantArt-Freigabe entfernt.", "success");
    } catch (error) {
      setStatus(error.message || "Abmeldung fehlgeschlagen.", "error");
    }
  });

  startButton.addEventListener("click", async () => {
    if (!target) {
      return;
    }
    startButton.disabled = true;
    setStatus("Galerielauf wird angelegt …");
    try {
      const job = await browser.runtime.sendMessage({
        type: "START_JOB",
        sourceUrl: target.sourceUrl
      });
      jobId = job.id;
      renderJob(job);
      startPolling();
      setStatus("Galerie wird über die DeviantArt-API erfasst.");
    } catch (error) {
      renderJob(currentJob);
      setStatus(error.message || "Galerielauf konnte nicht starten.", "error");
    }
  });

  pauseButton.addEventListener("click", async () => {
    try {
      const job = await browser.runtime.sendMessage({
        type: "PAUSE_JOB",
        jobId
      });
      renderJob(job);
      setStatus("Neue API- und Downloadvorgänge sind pausiert.");
    } catch (error) {
      setStatus(error.message || "Pausieren fehlgeschlagen.", "error");
    }
  });

  resumeButton.addEventListener("click", async () => {
    try {
      const job = await browser.runtime.sendMessage({
        type: "RESUME_JOB",
        jobId
      });
      renderJob(job);
      startPolling();
      setStatus("Galerielauf wird fortgesetzt.");
    } catch (error) {
      setStatus(error.message || "Fortsetzen fehlgeschlagen.", "error");
    }
  });

  cancelButton.addEventListener("click", async () => {
    try {
      const job = await browser.runtime.sendMessage({
        type: "CANCEL_JOB",
        jobId
      });
      renderJob(job);
      startPolling();
      setStatus("Aktive Downloads werden beendet und der Teilbericht erstellt.");
    } catch (error) {
      setStatus(error.message || "Abbrechen fehlgeschlagen.", "error");
    }
  });

  window.addEventListener("beforeunload", stopPolling);
  void load();
})();

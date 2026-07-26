(function initializePopup() {
  "use strict";

  const core = globalThis.DeviantArtDownloaderCore;
  const targetDescription = document.getElementById("target-description");
  const authStatus = document.getElementById("auth-status");
  const openRunnerButton = document.getElementById("open-runner");
  const openOptionsButton = document.getElementById("open-options");
  const statusElement = document.getElementById("status");
  let target = null;

  function setStatus(message, tone = "") {
    statusElement.textContent = message;
    if (tone) {
      statusElement.dataset.tone = tone;
    } else {
      delete statusElement.dataset.tone;
    }
  }

  async function inspect() {
    try {
      const tabs = await browser.tabs.query({
        active: true,
        currentWindow: true
      });
      target = core.parseGalleryUrl(tabs[0] && tabs[0].url);
      if (!target) {
        targetDescription.textContent = "Keine unterstützte DeviantArt-Galerie";
        setStatus(
          "Öffne die Gesamtgalerie oder einen Galerieordner auf deviantart.com.",
          "error"
        );
      } else {
        targetDescription.textContent =
          `${target.username} · ${target.scopeLabel}`;
        setStatus("");
      }

      const authentication = await browser.runtime.sendMessage({
        type: "AUTH_STATUS"
      });
      if (!authentication.configured) {
        authStatus.textContent = "Client-ID noch nicht eingerichtet";
      } else if (!authentication.authorized) {
        authStatus.textContent = "DeviantArt noch nicht verbunden";
      } else {
        authStatus.textContent = "DeviantArt-Konto verbunden";
      }
      openRunnerButton.disabled = !target;
    } catch {
      targetDescription.textContent = "Galerie konnte nicht geprüft werden";
      authStatus.textContent = "Add-on-Status nicht verfügbar";
      setStatus("Firefox konnte die aktuelle Seite nicht lesen.", "error");
    }
  }

  openRunnerButton.addEventListener("click", async () => {
    if (!target) {
      return;
    }
    const runnerUrl = new URL(browser.runtime.getURL("runner/runner.html"));
    runnerUrl.searchParams.set("source", target.sourceUrl);
    await browser.tabs.create({ url: runnerUrl.href });
    window.close();
  });

  openOptionsButton.addEventListener("click", () => {
    void browser.runtime.openOptionsPage();
  });

  void inspect();
})();

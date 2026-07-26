(function initializeOptions() {
  "use strict";

  const form = document.getElementById("client-form");
  const clientIdInput = document.getElementById("client-id");
  const redirectInput = document.getElementById("redirect-uri");
  const authState = document.getElementById("auth-state");
  const connectButton = document.getElementById("connect");
  const logoutButton = document.getElementById("logout");
  const statusElement = document.getElementById("status");
  let configured = false;
  let authorized = false;

  function setStatus(message, tone = "") {
    statusElement.textContent = message;
    if (tone) {
      statusElement.dataset.tone = tone;
    } else {
      delete statusElement.dataset.tone;
    }
  }

  function renderAuth() {
    if (!configured) {
      authState.textContent = "Noch keine Client-ID gespeichert.";
    } else if (!authorized) {
      authState.textContent = "Client-ID gespeichert, Konto noch nicht verbunden.";
    } else {
      authState.textContent = "Das DeviantArt-Konto ist verbunden.";
    }
    connectButton.disabled = !configured || authorized;
    logoutButton.disabled = !authorized;
  }

  async function load() {
    try {
      const [config, authentication] = await Promise.all([
        browser.runtime.sendMessage({ type: "GET_CONFIG" }),
        browser.runtime.sendMessage({ type: "AUTH_STATUS" })
      ]);
      clientIdInput.value = config.clientId || "";
      redirectInput.value = config.redirectUri || "";
      configured = Boolean(authentication.configured);
      authorized = Boolean(authentication.authorized);
      renderAuth();
    } catch (error) {
      setStatus(error.message || "Einrichtung konnte nicht geladen werden.", "error");
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus("Client-ID wird gespeichert …");
    try {
      await browser.runtime.sendMessage({
        type: "SAVE_CLIENT_ID",
        clientId: clientIdInput.value
      });
      configured = true;
      authorized = false;
      renderAuth();
      setStatus("Client-ID gespeichert.", "success");
    } catch (error) {
      setStatus(error.message || "Client-ID konnte nicht gespeichert werden.", "error");
    }
  });

  connectButton.addEventListener("click", async () => {
    connectButton.disabled = true;
    setStatus("DeviantArt-Freigabe wird geöffnet …");
    try {
      await browser.runtime.sendMessage({ type: "AUTH_CONNECT" });
      configured = true;
      authorized = true;
      renderAuth();
      setStatus("DeviantArt-Konto erfolgreich verbunden.", "success");
    } catch (error) {
      renderAuth();
      setStatus(error.message || "Verbindung wurde nicht hergestellt.", "error");
    }
  });

  logoutButton.addEventListener("click", async () => {
    logoutButton.disabled = true;
    setStatus("Freigabe wird entfernt …");
    try {
      await browser.runtime.sendMessage({ type: "AUTH_LOGOUT" });
      authorized = false;
      renderAuth();
      setStatus("DeviantArt-Freigabe entfernt.", "success");
    } catch (error) {
      renderAuth();
      setStatus(error.message || "Abmeldung fehlgeschlagen.", "error");
    }
  });

  void load();
})();

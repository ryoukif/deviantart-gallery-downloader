(function initializeDatabase(root, factory) {
  "use strict";

  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.DeviantArtDownloaderDatabase = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createDatabase() {
  "use strict";

  const DATABASE_NAME = "deviantart-gallery-downloader";
  const DATABASE_VERSION = 1;

  function requestPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function transactionPromise(transaction) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  class JobStore {
    constructor(indexedDb = globalThis.indexedDB) {
      if (!indexedDb) {
        throw new Error("IndexedDB is unavailable.");
      }
      this.indexedDb = indexedDb;
      this.databasePromise = null;
    }

    open() {
      if (!this.databasePromise) {
        this.databasePromise = new Promise((resolve, reject) => {
          const request = this.indexedDb.open(DATABASE_NAME, DATABASE_VERSION);
          request.onupgradeneeded = () => {
            const database = request.result;
            if (!database.objectStoreNames.contains("jobs")) {
              const jobs = database.createObjectStore("jobs", { keyPath: "id" });
              jobs.createIndex("createdAt", "createdAt");
            }
            if (!database.objectStoreNames.contains("items")) {
              const items = database.createObjectStore("items", { keyPath: "key" });
              items.createIndex("jobId", "jobId");
              items.createIndex("jobStatus", ["jobId", "status"]);
            }
          };
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      }
      return this.databasePromise;
    }

    async putJob(job) {
      const database = await this.open();
      const transaction = database.transaction("jobs", "readwrite");
      transaction.objectStore("jobs").put(job);
      await transactionPromise(transaction);
      return job;
    }

    async getJob(jobId) {
      const database = await this.open();
      const transaction = database.transaction("jobs", "readonly");
      return requestPromise(transaction.objectStore("jobs").get(jobId));
    }

    async latestJob() {
      const database = await this.open();
      const transaction = database.transaction("jobs", "readonly");
      const index = transaction.objectStore("jobs").index("createdAt");
      return new Promise((resolve, reject) => {
        const request = index.openCursor(null, "prev");
        request.onsuccess = () => resolve(
          request.result ? request.result.value : null
        );
        request.onerror = () => reject(request.error);
      });
    }

    async putItems(items) {
      if (!Array.isArray(items) || items.length === 0) {
        return;
      }
      const database = await this.open();
      const transaction = database.transaction("items", "readwrite");
      const store = transaction.objectStore("items");
      for (const item of items) {
        store.put(item);
      }
      await transactionPromise(transaction);
    }

    async putItem(item) {
      return this.putItems([item]);
    }

    async getItems(jobId) {
      const database = await this.open();
      const transaction = database.transaction("items", "readonly");
      const index = transaction.objectStore("items").index("jobId");
      return requestPromise(index.getAll(jobId));
    }

    async resetForResume(jobId) {
      const items = await this.getItems(jobId);
      const resettable = new Set([
        "cancelled",
        "resolving",
        "downloading"
      ]);
      const updated = [];
      for (const item of items) {
        if (resettable.has(item.status)) {
          item.status = "queued";
          item.reason = "";
          item.downloadId = null;
          item.updatedAt = Date.now();
          updated.push(item);
        }
      }
      await this.putItems(updated);
      return updated.length;
    }

    async cancelPending(jobId) {
      const items = await this.getItems(jobId);
      const updated = [];
      for (const item of items) {
        if (["queued", "resolving", "downloading"].includes(item.status)) {
          item.status = "cancelled";
          item.reason = "cancelled";
          item.updatedAt = Date.now();
          updated.push(item);
        }
      }
      await this.putItems(updated);
      return updated.length;
    }
  }

  return Object.freeze({
    DATABASE_NAME,
    DATABASE_VERSION,
    JobStore,
    requestPromise,
    transactionPromise
  });
});

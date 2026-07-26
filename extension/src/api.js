(function initializeApi(root, factory) {
  "use strict";

  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.DeviantArtDownloaderApi = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createApiModule() {
  "use strict";

  const API_BASE = "https://www.deviantart.com/api/v1/oauth2";

  class ApiError extends Error {
    constructor(message, options = {}) {
      super(message);
      this.name = "ApiError";
      this.status = options.status || 0;
      this.errorType = options.errorType || "";
      this.errorCode = Number.isInteger(options.errorCode)
        ? options.errorCode
        : null;
    }
  }

  function defaultSleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function retryDelay(response, attempt) {
    const retryAfter = response && response.headers &&
      typeof response.headers.get === "function"
      ? Number(response.headers.get("Retry-After"))
      : NaN;
    if (Number.isFinite(retryAfter) && retryAfter >= 0) {
      return Math.min(60000, retryAfter * 1000);
    }
    return Math.min(8000, 1000 * (2 ** attempt));
  }

  async function responseBody(response) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  function reasonFromError(error) {
    if (!(error instanceof ApiError)) {
      return "api_error";
    }
    if (error.errorCode === 2) {
      return "not_downloadable";
    }
    if (error.status === 401 || error.status === 403) {
      return "access_denied";
    }
    if (error.status === 404) {
      return "not_found";
    }
    if (error.status === 429) {
      return "rate_limited";
    }
    if (error.errorType === "invalid_response") {
      return "invalid_response";
    }
    return "api_error";
  }

  function createClient({
    authProvider,
    core,
    fetchImpl = globalThis.fetch,
    sleep = defaultSleep,
    maxRetries = 4
  }) {
    if (
      !authProvider ||
      typeof authProvider.getAccessToken !== "function" ||
      !core ||
      typeof fetchImpl !== "function"
    ) {
      throw new Error("Invalid DeviantArt API client dependencies.");
    }

    async function request(path, query = {}) {
      const url = new URL(`${API_BASE}${path}`);
      for (const [name, value] of Object.entries(query)) {
        if (value !== null && value !== undefined) {
          url.searchParams.set(name, String(value));
        }
      }

      let didRefresh = false;
      let forceRefresh = false;
      for (let attempt = 0; ; attempt += 1) {
        const accessToken = await authProvider.getAccessToken(forceRefresh);
        forceRefresh = false;
        const response = await fetchImpl(url.href, {
          method: "GET",
          credentials: "omit",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
            "dA-minor-version": core.API_MINOR_VERSION
          }
        });

        if (response.status === 401 && !didRefresh) {
          didRefresh = true;
          forceRefresh = true;
          continue;
        }

        const retryable = response.status === 429 || response.status >= 500;
        if (retryable && attempt < maxRetries) {
          await sleep(retryDelay(response, attempt));
          continue;
        }

        const body = await responseBody(response);
        if (!response.ok) {
          throw new ApiError(
            body && body.error_description
              ? body.error_description
              : `DeviantArt API request failed with HTTP ${response.status}.`,
            {
              status: response.status,
              errorType: body && body.error,
              errorCode: body && body.error_code
            }
          );
        }
        if (!body || typeof body !== "object") {
          throw new ApiError("DeviantArt returned invalid JSON.", {
            status: response.status,
            errorType: "invalid_response"
          });
        }
        return body;
      }
    }

    async function listGalleryPage(target, offset) {
      if (
        !target ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > core.MAX_API_OFFSET
      ) {
        throw new ApiError("Invalid gallery request.", {
          errorType: "invalid_response"
        });
      }

      const path = target.folderId
        ? `/gallery/${encodeURIComponent(target.folderId)}`
        : "/gallery/all";
      const body = await request(path, {
        username: target.username,
        offset,
        limit: core.PAGE_LIMIT,
        with_session: true
      });

      if (
        !Array.isArray(body.results) ||
        typeof body.has_more !== "boolean" ||
        !(
          body.next_offset === null ||
          Number.isInteger(body.next_offset)
        )
      ) {
        throw new ApiError("DeviantArt returned an invalid gallery page.", {
          errorType: "invalid_response"
        });
      }

      return {
        results: body.results,
        hasMore: body.has_more,
        nextOffset: body.next_offset
      };
    }

    async function getOriginal(deviationId) {
      if (!core.safeDeviationId(deviationId)) {
        throw new ApiError("Invalid deviation identifier.", {
          errorType: "invalid_response"
        });
      }
      const body = await request(
        `/deviation/download/${encodeURIComponent(deviationId)}`
      );
      const src = core.normalizeHttpsUrl(body.src);
      if (
        !src ||
        typeof body.filename !== "string" ||
        !body.filename.trim() ||
        !Number.isInteger(body.filesize) ||
        body.filesize < 0
      ) {
        throw new ApiError("DeviantArt returned invalid original-file data.", {
          errorType: "invalid_response"
        });
      }

      return {
        src,
        filename: body.filename,
        filesize: body.filesize,
        width: Number.isInteger(body.width) ? body.width : null,
        height: Number.isInteger(body.height) ? body.height : null
      };
    }

    return Object.freeze({
      getOriginal,
      listGalleryPage,
      request
    });
  }

  return Object.freeze({
    API_BASE,
    ApiError,
    createClient,
    reasonFromError,
    retryDelay
  });
});

# DeviantArt Gallery Downloader

DeviantArt Gallery Downloader is a Firefox desktop extension that downloads the
account-accessible original file for every work in the currently opened
DeviantArt gallery or gallery folder. It uses DeviantArt's official OAuth and
gallery APIs and creates HTML and CSV reports after every run.

The extension never substitutes previews, thumbnails, embedded carousel media,
or converted streams for an unavailable original. The original-download
response is format-agnostic, so images, videos, documents, archives, and future
file types are saved without an extension allowlist.

## One-time DeviantArt setup

1. Build or temporarily load the extension.
2. Open its **Setup** page and copy the displayed redirect URL.
3. Register a **Public** application at
   <https://www.deviantart.com/developers/apps>.
4. Add the redirect URL to that application's exact redirect whitelist.
5. Enter the numeric public client ID in the extension. Never enter or embed a
   client secret.
6. Select **Connect to DeviantArt**. Firefox opens DeviantArt's OAuth consent
   flow and normally reuses the account already logged in on the website.

The extension requests only the `browse` scope. Access tokens and refresh tokens
stay in local extension storage and can be revoked with **Log out**.

## Use

Open one of these canonical pages:

- `https://www.deviantart.com/USERNAME/gallery`
- `https://www.deviantart.com/USERNAME/gallery/FOLDER_ID/FOLDER_NAME`

Select the toolbar icon, open the download page, connect the account if needed,
then start the job. The dedicated page may remain open to show progress. Jobs
can be paused, cancelled with a partial report, and explicitly resumed.

Originals are stored under:

```text
Downloads/DeviantArt/USERNAME/all-or-folder/
```

Every run writes `download-report_TIMESTAMP.html` and
`download-report_TIMESTAMP.csv` to the same directory. The reports summarize
completed, unavailable, interrupted, and failed works. They never contain OAuth
tokens.

## Limits and behavior

- The API page size is 24 and the documented maximum offset is 50,000. A gallery
  exceeding that boundary is stopped and reported as incomplete.
- API requests are serialized. At most two file downloads run concurrently.
- HTTP 429 and transient server responses use exponential backoff.
- An interrupted file is retried once after requesting a fresh original URL.
- DeviantArt account, entitlement, download, and rate limits are respected and
  are not bypassed.
- One official original file per deviation is supported. Embedded parts of
  multi-image posts are outside this extension's scope.

## Development

Requirements:

- Node.js 22 or newer
- Firefox 142 or newer

Install dependencies and run the complete verification:

```sh
npm ci
npm run check
```

`npm run check` runs the Node test suite, Mozilla `web-ext lint`, creates the
unsigned ZIP and XPI extension archives, and creates a deterministic source ZIP
in `dist/`.

For a temporary development session:

```sh
npx web-ext run --source-dir extension --firefox "C:\Program Files\Mozilla Firefox\firefox.exe"
```

## Manual Firefox smoke test

Use a dedicated test account and a public gallery containing at least one
downloadable image, one non-image original, and one unavailable work:

1. Verify the setup page's redirect URL and PKCE login.
2. Run an all-gallery download and a folder-only download.
3. Pause during enumeration, resume, then cancel during a file download.
4. Resume the cancelled job and confirm no completed item is downloaded again.
5. Verify arbitrary original formats retain DeviantArt's filename.
6. Confirm HTML and CSV counts agree with the final progress page.
7. Confirm unavailable works have no downloaded preview.

Do not commit a client ID tied to a private deployment, OAuth tokens, test
account credentials, or downloaded media.

## Private signing

The ZIP and `-unsigned.xpi` archives from `npm run build:addon` contain identical
validated extension bytes and are ready for Firefox submission. For persistent
personal installation, submit the ZIP as an unlisted add-on through Mozilla
Add-ons, or use `web-ext sign --channel=unlisted` with your own AMO API
credentials. Mozilla produces the final signed XPI.

## License

Mozilla Public License 2.0. See [LICENSE](LICENSE).

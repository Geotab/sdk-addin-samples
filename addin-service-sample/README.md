# addin-service-sample

A minimal, zero-dependency MyGeotab Service Add-In sample that runs in a WebWorker background environment without a user interface.

## What It Demonstrates

- Implementing `geotab.addin.service = (service, meta) => { ... }` and handling `meta.solutionId` when present.
- Calling `service.api.getSession()` and Promise-based `service.api.call(...)` to query recent `FaultData`.
- Providing visible first-run feedback: shows a `warning` notification when recent faults are found, or a one-time `info` notification when the first successful query finds no faults in the last 24 hours (while keeping failed queries silent and logged to `console.error` so errors are never mistaken for "no faults").
- Deduplicating user notifications across checks and `activeChange` events with `service.localStorage.get` / `service.localStorage.set`, with an in-memory fallback when storage is unavailable (later faults still trigger a new warning notification).
- Checking page permissions with `service.page.hasAccessToPage`, navigating with `service.page.go`, and subscribing to `service.page.attach("activeChange", ...)` to handle background tab throttling.
- Displaying notifications via `service.notifications.show` with `duration` in milliseconds (`10000`) and at most 2 action buttons.

## Installation

### Option 1: Packaged (Same-Origin `"files"` Hosting — Default)

`config.json` defaults to a relative `"serviceSrc": "serviceAddin.js"` so the worker script can be packaged directly with the Add-In (for example, embedded in the Add-In manifest `"files"` map or uploaded as a packaged Add-In archive) and served from the same origin as MyGeotab.

1. Package `serviceAddin.js` alongside `config.json` (or embed its contents under `"files": { "serviceAddin.js": "..." }` in the Add-In configuration).
2. In MyGeotab, open **System Settings > Add-Ins > New Add-In**, upload the packaged Add-In or paste the configuration with `"files"`, and save.

Default `config.json` (relative `serviceSrc`):

```json
{
    "name": "Service Add-In Sample",
    "supportEmail": "yourSupportEmail@company.com",
    "version": "1.0.0",
    "items": [
        {
            "serviceName": "Service Add-In Sample",
            "serviceSrc": "serviceAddin.js"
        }
    ]
}
```

### Option 2: External HTTPS Hosting

Alternatively, you can host `serviceAddin.js` on an external HTTPS server and set `serviceSrc` to its full `https://` URL:

```json
{
    "name": "Service Add-In Sample",
    "supportEmail": "yourSupportEmail@company.com",
    "version": "1.0.0",
    "items": [
        {
            "serviceName": "Service Add-In Sample",
            "serviceSrc": "https://yourdomain.com/serviceAddin.js"
        }
    ]
}
```

**External hosting requirements and limitations:**
- The `serviceSrc` URL must use `https:` (`http:` URLs are rejected).
- The server must return a valid JavaScript MIME type (such as `application/javascript` or `text/javascript`).
- Externally hosted scripts are subject to browser Content Security Policy (CSP) and cross-origin WebWorker restrictions; depending on the environment, cross-origin `serviceSrc` workers may fail to start. Packaging the script with a relative `serviceSrc` avoids cross-origin worker loading issues.

## Runtime Constraints

- **Browser session lifetime:** Service Add-Ins run only while MyGeotab is open in the browser. All background work stops when the user closes MyGeotab or signs out.
- **Background tab throttling:** Browsers may throttle timers and background execution when the MyGeotab tab is hidden or inactive. Subscribe to the `page` service `activeChange` event to re-run checks when the tab becomes active again.
- **Hosting & HTTPS:** External `serviceSrc` URLs must use `https:` (`http:` URLs are rejected), serve a valid JavaScript MIME type, and may be affected by CSP or cross-origin WebWorker restrictions.
- **MyGeotab web only:** Service Add-Ins are not supported in Geotab Drive.
- **Concurrency limit:** Up to 10 Service Add-Ins can run concurrently per MyGeotab session; additional Service Add-Ins beyond this limit are not started.
- **Notification limits:** Up to 2 buttons per notification, up to 2 visible notifications per add-in at a time, and up to 6 notification calls per minute per add-in.

## Running Unit Tests

Requires Node.js (uses the built-in `node:test` runner with zero external dependencies):

```bash
npm test
```

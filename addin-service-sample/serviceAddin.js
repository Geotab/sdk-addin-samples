"use strict";

const NOTIFICATION_DURATION_MS = 10000;
const TARGET_PAGE = "engineFaults";
const LOOKBACK_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_RESULTS = 5;
const STORAGE_PREFIX = "service-addin-sample";
const NO_FAULTS_FINGERPRINT = "no-faults";

function normalizeSolutionId(meta) {
    if (meta && typeof meta.solutionId === "string" && meta.solutionId.trim()) {
        return meta.solutionId.trim();
    }
    return null;
}

function buildStorageKey(session, solutionId) {
    const database = (session && session.database) || "unknown-db";
    const userName = (session && session.userName) || "unknown-user";
    const scope = solutionId ? `${STORAGE_PREFIX}:${solutionId}` : STORAGE_PREFIX;
    return `${scope}:${database}:${userName}:lastFaultNotice`;
}

function buildNoticeFingerprint(faults) {
    return faults
        .map((fault) => (fault && fault.id ? String(fault.id) : ""))
        .filter(Boolean)
        .sort()
        .join(",");
}

function serviceAddin(service, meta) {
    if (!service || !service.api || !service.page || !service.localStorage || !service.notifications) {
        return {
            ready: Promise.resolve(false),
            runCheck: () => Promise.resolve(false),
            dispose: () => {}
        };
    }

    const solutionId = normalizeSolutionId(meta);
    let inFlight = false;
    let disposed = false;
    // Prevents repeats while the worker is running, even if localStorage is unavailable.
    let lastShownFingerprint;

    async function runCheck() {
        if (inFlight || disposed) {
            return false;
        }
        inFlight = true;

        try {
            const session = await service.api.getSession();
            if (disposed) {
                return false;
            }
            const fromDate = new Date(Date.now() - LOOKBACK_WINDOW_MS).toISOString();
            const faults = await service.api.call("Get", {
                typeName: "FaultData",
                search: {
                    fromDate
                },
                resultsLimit: MAX_RESULTS
            });

            if (disposed || !Array.isArray(faults)) {
                return false;
            }

            const hasFaults = faults.length > 0;
            const fingerprint = hasFaults
                ? buildNoticeFingerprint(faults) || `count:${faults.length}`
                : NO_FAULTS_FINGERPRINT;
            const storageKey = buildStorageKey(session, solutionId);

            // Always read storage: another tab may already have shown this notice.
            let storedFingerprint;
            try {
                storedFingerprint = await service.localStorage.get(storageKey);
            } catch (storageReadErr) {
                console.error("[ServiceAddInSample] Failed to read localStorage:", storageReadErr);
            }

            const alreadyShown = [storedFingerprint, lastShownFingerprint].filter(Boolean);
            // "No faults" is first-run feedback only, so it never replaces an earlier notice.
            if (disposed || alreadyShown.includes(fingerprint) || (!hasFaults && alreadyShown.length > 0)) {
                return false;
            }

            const dbLabel = session && session.database ? ` on ${session.database}` : "";

            if (!hasFaults) {
                service.notifications.show({
                    type: "info",
                    title: "Vehicle Fault Summary",
                    text: `No faults found${dbLabel} in the last 24 hours.`,
                    duration: NOTIFICATION_DURATION_MS,
                    buttons: [
                        {
                            title: "Dismiss",
                            hideOnClick: true,
                            click: () => {}
                        }
                    ]
                });
            } else {
                let canOpenTargetPage = false;
                try {
                    canOpenTargetPage = Boolean(await service.page.hasAccessToPage(TARGET_PAGE));
                } catch (accessErr) {
                    console.error("[ServiceAddInSample] Failed to check page access:", accessErr);
                }

                if (disposed) {
                    return false;
                }

                const buttons = [];
                if (canOpenTargetPage) {
                    buttons.push({
                        title: "View Faults",
                        hideOnClick: true,
                        click: () => {
                            try {
                                Promise.resolve(service.page.go(TARGET_PAGE)).catch((navErr) => {
                                    console.error("[ServiceAddInSample] Failed to navigate:", navErr);
                                });
                            } catch (navErr) {
                                console.error("[ServiceAddInSample] Failed to navigate:", navErr);
                            }
                        }
                    });
                }
                buttons.push({
                    title: "Dismiss",
                    hideOnClick: true,
                    click: () => {}
                });

                const countLabel = faults.length === 1 ? "1 recent fault" : `${faults.length} recent faults`;

                service.notifications.show({
                    type: "warning",
                    title: "Vehicle Fault Summary",
                    text: `Found ${countLabel}${dbLabel} in the last 24 hours.`,
                    duration: NOTIFICATION_DURATION_MS,
                    buttons
                });
            }

            lastShownFingerprint = fingerprint;

            try {
                await service.localStorage.set(storageKey, fingerprint);
            } catch (storageWriteErr) {
                console.error("[ServiceAddInSample] Failed to update localStorage:", storageWriteErr);
            }

            return true;
        } catch (err) {
            console.error("[ServiceAddInSample] Check failed:", err);
            return false;
        } finally {
            inFlight = false;
        }
    }

    function onActiveChange(event) {
        if (event && event.active) {
            void runCheck();
        }
    }

    try {
        service.page.attach("activeChange", onActiveChange);
    } catch (attachErr) {
        console.error("[ServiceAddInSample] Failed to attach activeChange listener:", attachErr);
    }

    const ready = runCheck();

    function dispose() {
        disposed = true;
        if (typeof service.page.detach === "function") {
            try {
                service.page.detach("activeChange", onActiveChange);
            } catch (detachErr) {
                console.error("[ServiceAddInSample] Failed to detach activeChange listener:", detachErr);
            }
        }
    }

    return {
        ready,
        runCheck,
        dispose
    };
}

if (typeof geotab !== "undefined" && geotab && geotab.addin) {
    geotab.addin.service = serviceAddin;
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = {
        serviceAddin,
        NOTIFICATION_DURATION_MS,
        TARGET_PAGE,
        buildStorageKey,
        buildNoticeFingerprint
    };
}

"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const {
    serviceAddin,
    NOTIFICATION_DURATION_MS,
    TARGET_PAGE,
    buildStorageKey
} = require("../serviceAddin");

function createMockService(overrides = {}) {
    const storage = new Map();
    const listeners = new Map();
    const notifications = [];
    const pageNavigations = [];
    const apiCalls = [];

    const service = {
        api: {
            getSession: async () => ({
                database: "demo_db",
                userName: "driver@example.com",
                sessionId: "sess-123",
                domain: "my.geotab.com"
            }),
            call: async (method, params) => {
                apiCalls.push({ method, params });
                return [{ id: "fault-1" }, { id: "fault-2" }];
            }
        },
        page: {
            hasAccessToPage: async () => true,
            go: async (pageName, state) => {
                pageNavigations.push({ pageName, state });
                return true;
            },
            attach: (eventName, handler) => {
                if (!listeners.has(eventName)) {
                    listeners.set(eventName, new Set());
                }
                listeners.get(eventName).add(handler);
            },
            detach: (eventName, handler) => {
                if (!listeners.has(eventName)) {
                    return;
                }
                if (handler) {
                    listeners.get(eventName).delete(handler);
                } else {
                    listeners.get(eventName).clear();
                }
            }
        },
        localStorage: {
            get: async (key) => (storage.has(key) ? storage.get(key) : undefined),
            set: async (key, value) => {
                storage.set(key, String(value));
                return true;
            },
            remove: async (key) => storage.delete(key)
        },
        notifications: {
            show: (options) => {
                notifications.push(options);
                return { hide: () => {} };
            }
        }
    };

    if (overrides.api) {
        Object.assign(service.api, overrides.api);
    }
    if (overrides.page) {
        Object.assign(service.page, overrides.page);
    }
    if (overrides.localStorage) {
        Object.assign(service.localStorage, overrides.localStorage);
    }
    if (overrides.notifications) {
        Object.assign(service.notifications, overrides.notifications);
    }

    return {
        service,
        storage,
        listeners,
        notifications,
        pageNavigations,
        apiCalls,
        emit(eventName, payload) {
            const set = listeners.get(eventName);
            if (!set) {
                return;
            }
            for (const fn of set) {
                fn(payload);
            }
        }
    };
}

describe("config.json manifest", () => {
    it("is valid JSON with required Service Add-In fields and packaged relative serviceSrc", () => {
        const configPath = path.join(__dirname, "..", "config.json");
        const raw = fs.readFileSync(configPath, "utf8");
        const manifest = JSON.parse(raw);

        assert.equal(typeof manifest.name, "string");
        assert.ok(manifest.name.length > 0);
        assert.equal(typeof manifest.supportEmail, "string");
        assert.ok(manifest.supportEmail.includes("@"));
        assert.equal(typeof manifest.version, "string");
        assert.ok(manifest.version.length > 0);
        assert.ok(Array.isArray(manifest.items));
        assert.ok(manifest.items.length >= 1);

        const item = manifest.items[0];
        assert.equal(typeof item.serviceName, "string");
        assert.ok(item.serviceName.length > 0);
        assert.equal(item.serviceSrc, "serviceAddin.js");
        assert.ok(!item.serviceSrc.trim().toLowerCase().startsWith("http:"));
        assert.ok(fs.existsSync(path.join(__dirname, "..", item.serviceSrc)));
    });
});

describe("WebWorker global registration", () => {
    it("registers geotab.addin.service against a frozen geotab Proxy global", () => {
        const source = fs.readFileSync(path.join(__dirname, "..", "serviceAddin.js"), "utf8");
        const capturedConstructors = [];
        const sandbox = {
            geotab: Object.freeze({
                addin: new Proxy(
                    {},
                    {
                        set: (target, key, value) => {
                            target[key] = value;
                            capturedConstructors.push({ key, value });
                            return true;
                        }
                    }
                )
            }),
            console
        };
        vm.runInNewContext(source, sandbox);
        assert.equal(typeof sandbox.geotab.addin.service, "function");
        assert.equal(capturedConstructors.length, 1);
        assert.equal(capturedConstructors[0].key, "service");
        assert.equal(capturedConstructors[0].value, sandbox.geotab.addin.service);
    });
});

describe("serviceAddin", () => {
    it("runs startup check, queries FaultData, and shows notification with ms duration and <=2 buttons", async () => {
        const mock = createMockService();
        const handle = serviceAddin(mock.service);

        const notified = await handle.ready;
        assert.equal(notified, true);
        assert.equal(mock.apiCalls.length, 1);
        assert.equal(mock.apiCalls[0].method, "Get");
        assert.equal(mock.apiCalls[0].params.typeName, "FaultData");

        assert.equal(mock.notifications.length, 1);
        const notice = mock.notifications[0];
        assert.equal(notice.type, "warning");
        assert.equal(typeof notice.title, "string");
        assert.equal(typeof notice.text, "string");
        assert.equal(notice.duration, 10000);
        assert.equal(notice.duration, NOTIFICATION_DURATION_MS);
        assert.ok(Array.isArray(notice.buttons));
        assert.ok(notice.buttons.length <= 2);
        assert.equal(notice.buttons.length, 2);

        // Primary button navigates to target page
        assert.equal(notice.buttons[0].title, "View Faults");
        assert.equal(notice.buttons[0].hideOnClick, true);
        notice.buttons[0].click();
        await Promise.resolve();
        assert.deepEqual(mock.pageNavigations, [{ pageName: TARGET_PAGE, state: undefined }]);

        // Secondary button is Dismiss
        assert.equal(notice.buttons[1].title, "Dismiss");
        assert.equal(notice.buttons[1].hideOnClick, true);
        assert.doesNotThrow(() => notice.buttons[1].click());

        handle.dispose();
    });

    it("omits navigation button when user lacks access to target page", async () => {
        const mock = createMockService({
            page: {
                hasAccessToPage: async () => false
            }
        });

        const handle = serviceAddin(mock.service);
        await handle.ready;

        assert.equal(mock.notifications.length, 1);
        const notice = mock.notifications[0];
        assert.equal(notice.buttons.length, 1);
        assert.equal(notice.buttons[0].title, "Dismiss");

        handle.dispose();
    });

    it("deduplicates notices via localStorage across repeated checks", async () => {
        const mock = createMockService();
        const handle = serviceAddin(mock.service);

        assert.equal(await handle.ready, true);
        assert.equal(mock.notifications.length, 1);

        // Second check with identical faults should not notify again
        assert.equal(await handle.runCheck(), false);
        assert.equal(mock.notifications.length, 1);

        handle.dispose();
    });

    it("re-checks when activeChange fires with active: true and notifies on new faults", async () => {
        let faultSet = [{ id: "fault-1" }];
        const mock = createMockService({
            api: {
                call: async () => faultSet
            }
        });

        const handle = serviceAddin(mock.service);
        await handle.ready;
        assert.equal(mock.notifications.length, 1);

        // Tab hidden should not trigger a check
        faultSet = [{ id: "fault-2" }];
        mock.emit("activeChange", { active: false });
        await new Promise((r) => setImmediate(r));
        assert.equal(mock.notifications.length, 1);

        // Tab becomes active again -> re-checks and notifies for new fault
        mock.emit("activeChange", { active: true });
        await new Promise((r) => setImmediate(r));
        assert.equal(mock.notifications.length, 2);

        handle.dispose();
        assert.equal(mock.listeners.get("activeChange").size, 0);
    });

    it("namespaces localStorage keys with meta.solutionId when present", async () => {
        const mock = createMockService();
        const handle = serviceAddin(mock.service, { solutionId: "sol-abc-123" });
        await handle.ready;

        const expectedKey = buildStorageKey(
            { database: "demo_db", userName: "driver@example.com" },
            "sol-abc-123"
        );
        assert.ok(expectedKey.includes("sol-abc-123"));
        assert.equal(mock.storage.get(expectedKey), "fault-1,fault-2");

        handle.dispose();
    });

    it("handles missing or empty meta gracefully", async () => {
        const mock = createMockService();
        const handle = serviceAddin(mock.service, {});
        await handle.ready;

        const expectedKey = buildStorageKey(
            { database: "demo_db", userName: "driver@example.com" },
            null
        );
        assert.equal(mock.storage.get(expectedKey), "fault-1,fault-2");

        handle.dispose();
    });

    it("shows one info notification when no faults are found and does not repeat on activeChange", async () => {
        const mock = createMockService({
            api: {
                call: async () => []
            }
        });
        const handle = serviceAddin(mock.service);
        assert.equal(await handle.ready, true);
        assert.equal(mock.notifications.length, 1);

        const notice = mock.notifications[0];
        assert.equal(notice.type, "info");
        assert.equal(notice.title, "Vehicle Fault Summary");
        assert.match(notice.text, /No faults found on demo_db in the last 24 hours\./);
        assert.equal(notice.duration, 10000);
        assert.equal(notice.buttons.length, 1);
        assert.equal(notice.buttons[0].title, "Dismiss");

        const expectedKey = buildStorageKey(
            { database: "demo_db", userName: "driver@example.com" },
            null
        );
        assert.equal(mock.storage.get(expectedKey), "no-faults");

        // Subsequent activeChange or manual check with 0 faults should not repeat
        mock.emit("activeChange", { active: true });
        await new Promise((r) => setImmediate(r));
        assert.equal(await handle.runCheck(), false);
        assert.equal(mock.notifications.length, 1);

        handle.dispose();
    });

    it("still notifies with a warning when faults appear after an earlier no-faults notice", async () => {
        let faultSet = [];
        const mock = createMockService({
            api: {
                call: async () => faultSet
            }
        });

        const handle = serviceAddin(mock.service);
        assert.equal(await handle.ready, true);
        assert.equal(mock.notifications.length, 1);
        assert.equal(mock.notifications[0].type, "info");

        // Later check returns a fault -> should notify with a warning
        faultSet = [{ id: "fault-99" }];
        mock.emit("activeChange", { active: true });
        await new Promise((r) => setImmediate(r));

        assert.equal(mock.notifications.length, 2);
        assert.equal(mock.notifications[1].type, "warning");
        assert.match(mock.notifications[1].text, /Found 1 recent fault on demo_db/);

        handle.dispose();
    });

    it("does not repeat a warning when the same faults return after an empty result", async () => {
        let faultSet = [{ id: "fault-1" }];
        const mock = createMockService({ api: { call: async () => faultSet } });

        const handle = serviceAddin(mock.service);
        assert.equal(await handle.ready, true);

        faultSet = [];
        assert.equal(await handle.runCheck(), false);
        faultSet = [{ id: "fault-1" }];
        assert.equal(await handle.runCheck(), false);
        assert.deepEqual(mock.notifications.map((n) => n.type), ["warning"]);

        faultSet = [{ id: "fault-2" }];
        assert.equal(await handle.runCheck(), true);
        assert.equal(mock.notifications.length, 2);

        handle.dispose();
    });

    it("does not repeat a notice that another tab already showed", async () => {
        let faultSet = [];
        const shared = new Map();
        const overrides = {
            api: { call: async () => faultSet },
            localStorage: {
                get: async (key) => shared.get(key),
                set: async (key, value) => Boolean(shared.set(key, value))
            }
        };
        const tabA = createMockService(overrides);
        const tabB = createMockService(overrides);
        const handleA = serviceAddin(tabA.service);
        assert.equal(await handleA.ready, true);
        const handleB = serviceAddin(tabB.service);
        assert.equal(await handleB.ready, false);

        faultSet = [{ id: "fault-2" }];
        assert.equal(await handleB.runCheck(), true);
        assert.equal(await handleA.runCheck(), false);
        assert.equal(tabA.notifications.length, 1);

        handleA.dispose();
        handleB.dispose();
    });

    it("does not repeat notices when localStorage is unavailable", async () => {
        const originalError = console.error;
        console.error = () => {};
        const fail = async () => {
            throw new Error("Storage unavailable");
        };

        try {
            for (const localStorage of [{ get: fail }, { set: fail }, { set: async () => false }]) {
                for (const faults of [[], [{ id: "fault-1" }]]) {
                    const mock = createMockService({ localStorage, api: { call: async () => faults } });
                    const handle = serviceAddin(mock.service);
                    assert.equal(await handle.ready, true);
                    assert.equal(await handle.runCheck(), false);
                    assert.equal(await handle.runCheck(), false);
                    assert.equal(mock.notifications.length, 1);
                    handle.dispose();
                }
            }
        } finally {
            console.error = originalError;
        }
    });

    it("does not notify when dispose() is called during a query that finds no faults", async () => {
        let resolveQuery;
        const mock = createMockService({
            api: { call: () => new Promise((resolve) => { resolveQuery = resolve; }) }
        });

        const handle = serviceAddin(mock.service);
        await new Promise((r) => setImmediate(r));
        handle.dispose();
        resolveQuery([]);

        assert.equal(await handle.ready, false);
        assert.equal(mock.notifications.length, 0);
        assert.equal(mock.storage.size, 0);
    });

    it("does not claim no faults or write localStorage when the FaultData query fails", async () => {
        const originalError = console.error;
        const errors = [];
        console.error = (...args) => errors.push(args);

        try {
            const mock = createMockService({
                api: {
                    call: async () => {
                        throw new Error("FaultData query failed");
                    }
                }
            });

            const handle = serviceAddin(mock.service);
            assert.equal(await handle.ready, false);
            assert.equal(mock.notifications.length, 0);
            assert.equal(mock.storage.size, 0);
            assert.ok(errors.length >= 1);

            handle.dispose();
        } finally {
            console.error = originalError;
        }
    });

    it("handles API, localStorage, and navigation errors without throwing unhandled rejections", async () => {
        const originalError = console.error;
        const errors = [];
        console.error = (...args) => errors.push(args);

        try {
            // API failure
            const apiFailMock = createMockService({
                api: {
                    call: async () => {
                        throw new Error("Network timeout");
                    }
                }
            });
            const h1 = serviceAddin(apiFailMock.service);
            assert.equal(await h1.ready, false);
            assert.equal(apiFailMock.notifications.length, 0);
            h1.dispose();

            // localStorage + page.go failure still shows notification safely
            const storageFailMock = createMockService({
                localStorage: {
                    get: async () => {
                        throw new Error("Quota read error");
                    },
                    set: async () => {
                        throw new Error("Quota write error");
                    }
                },
                page: {
                    go: async () => {
                        throw new Error("Navigation blocked");
                    }
                }
            });
            const h2 = serviceAddin(storageFailMock.service);
            assert.equal(await h2.ready, true);
            assert.equal(storageFailMock.notifications.length, 1);
            storageFailMock.notifications[0].buttons[0].click();
            await new Promise((r) => setImmediate(r));
            h2.dispose();

            assert.ok(errors.length >= 3);
        } finally {
            console.error = originalError;
        }
    });

    it("does not notify or write localStorage when dispose() is called while runCheck() is in flight", async () => {
        let resolveAccessCheck;
        let storageSetCalls = 0;
        const mock = createMockService({
            page: {
                hasAccessToPage: () =>
                    new Promise((resolve) => {
                        resolveAccessCheck = resolve;
                    })
            },
            localStorage: {
                set: async () => {
                    storageSetCalls += 1;
                    return true;
                }
            }
        });

        const handle = serviceAddin(mock.service);
        await new Promise((r) => setImmediate(r));
        assert.equal(typeof resolveAccessCheck, "function");

        handle.dispose();
        resolveAccessCheck(true);

        const result = await handle.ready;
        assert.equal(result, false);
        assert.equal(mock.notifications.length, 0);
        assert.equal(storageSetCalls, 0);
        assert.equal(mock.storage.size, 0);
    });

    it("catches rejected page.go() inside the notification button click handler without unhandledRejection", async () => {
        const originalError = console.error;
        const errors = [];
        const unhandled = [];
        const onUnhandled = (reason) => unhandled.push(reason);
        console.error = (...args) => errors.push(args);
        process.on("unhandledRejection", onUnhandled);

        try {
            const mock = createMockService({
                page: {
                    go: () => Promise.reject(new Error("Navigation rejected"))
                }
            });

            const handle = serviceAddin(mock.service);
            assert.equal(await handle.ready, true);
            assert.equal(mock.notifications.length, 1);

            mock.notifications[0].buttons[0].click();
            await new Promise((r) => setImmediate(r));

            assert.equal(unhandled.length, 0);
            assert.ok(
                errors.some((args) =>
                    args.some((arg) => arg instanceof Error && arg.message === "Navigation rejected")
                )
            );

            handle.dispose();
        } finally {
            process.removeListener("unhandledRejection", onUnhandled);
            console.error = originalError;
        }
    });
});

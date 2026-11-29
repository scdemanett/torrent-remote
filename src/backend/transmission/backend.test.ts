import { describe, expect, it } from "vitest";
import { TransmissionBackend } from "./backend";
import { fakeServer } from "test/fakeserver";
import type { FakeResponse } from "test/fakeserver";
import { detailsTorrent, listTorrent, session, trackerStat } from "test/fixtures/transmission";

const connection = { url: "http://nas.example:9091/transmission/rpc", username: "user", password: "pass" };

interface Call {
    method: string,
    arguments?: Record<string, unknown>,
}

/** A daemon that answers each RPC method with the given arguments */
function daemon(
    answers: Record<string, (args: Record<string, unknown>) => unknown>, sessionOverrides = {}, now?: () => number,
) {
    const calls: Call[] = [];
    const server = fakeServer((request): FakeResponse => {
        const call = JSON.parse(request.body as string) as Call;
        calls.push(call);
        if (call.method === "session-get") {
            return { body: { result: "success", arguments: session(sessionOverrides) } };
        }
        const answer = answers[call.method];
        if (answer === undefined) return { body: { result: "success", arguments: {} } };
        return { body: { result: "success", arguments: answer(call.arguments ?? {}) } };
    });
    const backend = new TransmissionBackend(connection, server.send, now);
    return { backend, calls, requests: server.requests };
}

function last(calls: Call[]) {
    return calls[calls.length - 1];
}

describe("TransmissionBackend", () => {
    it("sends credentials and retries with the session id it is given", async () => {
        let attempts = 0;
        const server = fakeServer(() => {
            attempts++;
            if (attempts === 1) return { status: 409, headers: { "X-Transmission-Session-Id": "abc" } };
            return { body: { result: "success", arguments: session() } };
        });
        const backend = new TransmissionBackend(connection, server.send);

        await backend.getSession();

        expect(server.requests).toHaveLength(2);
        expect(server.requests[0].url).toBe(connection.url);
        expect(server.requests[0].headers.Authorization).toBe("Basic dXNlcjpwYXNz");
        expect(server.requests[1].headers["X-Transmission-Session-Id"]).toBe("abc");
    });

    it("talks to the daemon that serves the web build when no url is set", async () => {
        const server = fakeServer(() => ({ body: { result: "success", arguments: session() } }));
        const backend = new TransmissionBackend({ url: "", username: "", password: "" }, server.send);
        await backend.getSession();
        expect(server.requests[0].url).toBe("../rpc");
        expect(server.requests[0].headers.Authorization).toBeUndefined();
    });

    it("reports server and http errors", async () => {
        const failing = fakeServer(() => ({ body: { result: "no such method" } }));
        await expect(new TransmissionBackend(connection, failing.send).getSession())
            .rejects.toThrow("no such method");

        const unauthorized = fakeServer(() => ({ status: 401 }));
        await expect(new TransmissionBackend(connection, unauthorized.send).getSession())
            .rejects.toThrow("Server returned error: 401");
    });

    it("learns what the server supports from the first session", async () => {
        const { backend, calls } = daemon({});
        expect(backend.capabilities.labels).toBe(false);

        const state = await backend.getSession();
        expect(state.version).toBe("4.0.6 (38c164933e)");
        expect(backend.capabilities.labels).toBe(true);
        const fullRequest = (calls[0].arguments?.fields as string[]).length;

        // later polls only ask for what changes
        const capabilities = backend.capabilities;
        await backend.getSession();
        expect((calls[1].arguments?.fields as string[]).length).toBeLessThan(fullRequest);
        expect(backend.capabilities).toBe(capabilities);
    });

    it("lists torrents with only the fields that are needed", async () => {
        const { backend, calls } = daemon({ "torrent-get": () => ({ torrents: [listTorrent()] }) });

        const torrents = await backend.getTorrents(["name", "priority"]);

        expect(torrents).toHaveLength(1);
        expect(torrents[0]).toMatchObject({ id: listTorrent().hashString, status: "downloading" });
        const fields = last(calls).arguments?.fields as string[];
        expect(fields).toContain("bandwidthPriority");
        expect(fields).not.toContain("files");
    });

    describe("the torrent list", () => {
        /** A daemon with two torrents and a clock that only moves when told to */
        function listing() {
            const clock = { now: 1_000_000 };
            const torrents = [
                listTorrent({ id: 1, hashString: "aa", name: "one", status: 4 }),
                listTorrent({ id: 2, hashString: "bb", name: "two", status: 6 }),
            ];
            const state = { recent: [] as Array<Record<string, unknown>>, removed: [] as number[] };
            const result = daemon({
                "torrent-get": (args) => args.ids === "recently-active"
                    ? { torrents: state.recent, removed: state.removed }
                    : { torrents },
            }, {}, () => clock.now);
            const gets = () => result.calls.filter((c) => c.method === "torrent-get").map((c) => c.arguments?.ids);
            return { ...result, clock, torrents, state, gets };
        }

        it("is fetched completely once, then only what changed lately", async () => {
            const { backend, clock, state, gets } = listing();
            expect((await backend.getTorrents(["name"])).map((t) => t.id)).toEqual(["aa", "bb"]);

            clock.now += 5000;
            state.recent = [listTorrent({ id: 1, hashString: "aa", name: "one", status: 6 })];
            const after = await backend.getTorrents(["name"]);

            expect(after.map((t) => [t.id, t.status])).toEqual([["aa", "seeding"], ["bb", "seeding"]]);
            expect(gets()).toEqual([undefined, "recently-active"]);
        });

        it("keeps the same object for a torrent that did not change", async () => {
            const { backend, clock, state } = listing();
            const before = await backend.getTorrents(["name"]);
            clock.now += 5000;
            state.recent = [listTorrent({ id: 1, hashString: "aa", name: "renamed" })];
            const after = await backend.getTorrents(["name"]);
            expect(after[1]).toBe(before[1]);
            expect(after[0].name).toBe("renamed");
        });

        it("adds new torrents and drops removed ones", async () => {
            const { backend, clock, state } = listing();
            await backend.getTorrents(["name"]);
            clock.now += 5000;
            state.recent = [listTorrent({ id: 3, hashString: "cc", name: "three" })];
            state.removed = [1];
            expect((await backend.getTorrents(["name"])).map((t) => t.id)).toEqual(["bb", "cc"]);
        });

        it("is fetched completely again when the last update is too old to build on", async () => {
            const { backend, clock, gets } = listing();
            await backend.getTorrents(["name"]);
            // e.g. the window was minimized and updates slowed down
            clock.now += 45_000;
            await backend.getTorrents(["name"]);
            expect(gets()).toEqual([undefined, undefined]);
        });

        it("is fetched completely once a minute whatever happens", async () => {
            const { backend, clock, gets } = listing();
            await backend.getTorrents(["name"]);
            for (let i = 0; i < 12; i++) {
                clock.now += 5000;
                await backend.getTorrents(["name"]);
            }
            const calls = gets();
            expect(calls.slice(0, 12)).toEqual([undefined, ...Array(11).fill("recently-active")]);
            expect(calls[12]).toBeUndefined();
        });

        it("is fetched completely when other columns are needed", async () => {
            const { backend, clock, gets } = listing();
            await backend.getTorrents(["name"]);
            clock.now += 5000;
            await backend.getTorrents(["name", "priority"]);
            expect(gets()).toEqual([undefined, undefined]);
        });

        it("is fetched completely after the daemon restarted and numbered its torrents anew", async () => {
            const clock = { now: 1_000_000 };
            let sessionId = "first";
            const ids: unknown[] = [];
            const server = fakeServer((request): FakeResponse => {
                if (request.headers["X-Transmission-Session-Id"] !== sessionId) {
                    return { status: 409, headers: { "X-Transmission-Session-Id": sessionId } };
                }
                const call = JSON.parse(request.body as string) as Call;
                ids.push(call.arguments?.ids);
                const restarted = sessionId === "second";
                return {
                    body: {
                        result: "success",
                        arguments: {
                            torrents: [
                                listTorrent({ id: restarted ? 1 : 2, hashString: "bb", name: "two" }),
                                ...(call.arguments?.ids === undefined
                                    ? [listTorrent({ id: restarted ? 2 : 1, hashString: "aa", name: "one" })]
                                    : []),
                            ],
                        },
                    },
                };
            });
            const backend = new TransmissionBackend(connection, server.send, () => clock.now);

            await backend.getTorrents(["name"]);
            clock.now += 5000;
            sessionId = "second";
            const torrents = await backend.getTorrents(["name"]);

            // the recent ones came back under other numbers, they are not added to the old list
            expect(torrents.map((t) => t.id).sort()).toEqual(["aa", "bb"]);
            expect(ids).toEqual([undefined, "recently-active", undefined]);
        });

        it("is fetched completely after anything was changed", async () => {
            const { backend, clock, gets } = listing();
            await backend.getTorrents(["name"]);
            clock.now += 1000;
            await backend.torrentAction("stop", ["aa"]);
            await backend.getTorrents(["name"]);
            clock.now += 1000;
            await backend.setSession({ altSpeedEnabled: true });
            await backend.getTorrents(["name"]);
            // reading the session or a torrent's details changes nothing
            clock.now += 1000;
            await backend.getSession();
            await backend.getTorrents(["name"]);
            expect(gets()).toEqual([undefined, undefined, undefined, "recently-active"]);
        });

        it("asks again when something was changed while it waited for the recent ones", async () => {
            const { backend, clock, gets } = listing();
            await backend.getTorrents(["name"]);
            clock.now += 5000;
            // the change goes out first and is under way when the list is asked for
            const [, torrents] = await Promise.all([
                backend.torrentAction("stop", ["aa"]),
                backend.getTorrents(["name"]),
            ]);
            expect(torrents).toHaveLength(2);
            expect(gets()[gets().length - 1]).toBeUndefined();
        });
    });

    it("fetches details by hash", async () => {
        const { backend, calls } = daemon({ "torrent-get": () => ({ torrents: [detailsTorrent()] }) });

        const details = await backend.getTorrentDetails("aa");

        expect(details.files).toHaveLength(4);
        expect(last(calls).arguments?.ids).toEqual(["aa"]);
    });

    it("fails for a torrent the daemon does not have", async () => {
        const { backend } = daemon({ "torrent-get": () => ({ torrents: [] }) });
        await expect(backend.getTorrentDetails("aa")).rejects.toThrow("was not found");
    });

    it("changes, starts, removes and moves torrents", async () => {
        const { backend, calls } = daemon({});

        await backend.setTorrents(["aa", "bb"], { labels: ["x"], priority: 1 });
        expect(last(calls)).toEqual({
            method: "torrent-set", arguments: { labels: ["x"], bandwidthPriority: 1, ids: ["aa", "bb"] },
        });

        await backend.torrentAction("startNow", ["aa"]);
        expect(last(calls)).toEqual({ method: "torrent-start-now", arguments: { ids: ["aa"] } });

        await backend.torrentAction("queueBottom", ["aa"]);
        expect(last(calls).method).toBe("queue-move-bottom");

        await backend.removeTorrents(["aa"], true);
        expect(last(calls)).toEqual({
            method: "torrent-remove", arguments: { ids: ["aa"], "delete-local-data": true },
        });

        await backend.moveTorrents(["aa"], "/new", false);
        expect(last(calls)).toEqual({
            method: "torrent-set-location", arguments: { ids: ["aa"], location: "/new", move: false },
        });

        await backend.renamePath("aa", "album/cd1", "disc1");
        expect(last(calls)).toEqual({
            method: "torrent-rename-path", arguments: { ids: ["aa"], path: "album/cd1", name: "disc1" },
        });
    });

    it("adds a torrent and tells added from duplicate", async () => {
        const added = daemon({
            "torrent-add": () => ({ "torrent-added": { id: 7, hashString: "cc", name: "new" } }),
        });
        const result = await added.backend.addTorrent({
            url: "magnet:?xt=urn:btih:cc",
            downloadDir: "",
            labels: ["a"],
            paused: true,
            sequential: false,
            priority: -1,
            unwanted: [2],
        });
        expect(result).toEqual({ outcome: "added", id: "cc", name: "new" });
        expect(last(added.calls).arguments).toEqual({
            filename: "magnet:?xt=urn:btih:cc",
            labels: ["a"],
            paused: true,
            sequential_download: false,
            bandwidthPriority: -1,
            "files-unwanted": [2],
        });

        const duplicate = daemon({
            "torrent-add": () => ({ "torrent-duplicate": { id: 7, hashString: "cc", name: "old" } }),
        });
        expect(await duplicate.backend.addTorrent({
            metainfo: "AAAA", downloadDir: "/d", labels: [], paused: false, sequential: false, priority: 0,
        })).toEqual({ outcome: "duplicate", id: "cc", name: "old" });
        expect(last(duplicate.calls).arguments).toMatchObject({ metainfo: "AAAA", "download-dir": "/d" });
    });

    it("merges new trackers into the existing tiers", async () => {
        const { backend, calls } = daemon({ "torrent-get": () => ({ torrents: [{ trackerList: "a\nb\n\nc" }] }) });
        await backend.getSession();

        await backend.addTrackers("aa", [["b", "d"]]);

        expect(last(calls)).toEqual({
            method: "torrent-set", arguments: { ids: ["aa"], trackerList: "a\nb\nd\n\nc" },
        });
    });

    it("replaces the tracker list in one call on current daemons", async () => {
        const { backend, calls } = daemon({});
        await backend.getSession();

        await backend.setTrackers(["aa", "bb"], [["a"], ["b", "c"]]);

        expect(last(calls)).toEqual({
            method: "torrent-set", arguments: { ids: ["aa", "bb"], trackerList: "a\n\nb\nc" },
        });
    });

    it("adds and removes trackers one by one on daemons before 4.0", async () => {
        const { backend, calls } = daemon({
            "torrent-get": () => ({
                torrents: [{
                    trackerStats: [
                        trackerStat({ id: 0, announce: "keep" }),
                        trackerStat({ id: 1, announce: "drop" }),
                    ],
                }],
            }),
        }, { "rpc-version": 16 });
        await backend.getSession();

        await backend.setTrackers(["aa"], [["keep", "new"]]);
        expect(last(calls)).toEqual({
            method: "torrent-set", arguments: { ids: ["aa"], trackerAdd: ["new"], trackerRemove: [1] },
        });

        await backend.addTrackers("aa", [["x"], ["y"]]);
        expect(last(calls)).toEqual({ method: "torrent-set", arguments: { ids: ["aa"], trackerAdd: ["x", "y"] } });
    });

    it("saves settings under the daemon's own names", async () => {
        const { backend, calls } = daemon({});
        await backend.setSession({ altSpeedEnabled: true, downloadDir: "/x" });
        expect(last(calls)).toEqual({
            method: "session-set", arguments: { "alt-speed-enabled": true, "download-dir": "/x" },
        });
    });

    it("tests the port, updates the blocklist and reads bandwidth groups", async () => {
        const { backend, calls } = daemon({
            "port-test": () => ({ "port-is-open": true }),
            "blocklist-update": () => ({ "blocklist-size": 42 }),
            "group-get": () => ({
                group: [{
                    name: "slow",
                    honorsSessionLimits: true,
                    "speed-limit-down-enabled": true,
                    "speed-limit-down": 100,
                    "speed-limit-up-enabled": false,
                    "speed-limit-up": 0,
                }],
            }),
        });

        expect(await backend.testPort()).toBe(true);
        expect(await backend.updateBlocklist()).toBe(42);
        const groups = await backend.getBandwidthGroups();
        expect(groups).toEqual([{
            name: "slow",
            honorsSessionLimits: true,
            speedLimitDownEnabled: true,
            speedLimitDown: 100,
            speedLimitUpEnabled: false,
            speedLimitUp: 0,
        }]);

        await backend.setBandwidthGroup(groups[0]);
        expect(last(calls).arguments).toMatchObject({ name: "slow", "speed-limit-down": 100 });
    });
});

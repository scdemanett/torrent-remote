import { describe, expect, it, vi } from "vitest";
import { QBittorrentBackend } from "./backend";
import type { HttpRequest } from "backend/http";
import { fakeServer } from "test/fakeserver";
import type { FakeResponse } from "test/fakeserver";
import {
    files, infoTorrent, peers, preferences, properties, serverState, trackers,
} from "test/fixtures/qbittorrent";

const connection = { type: "qbittorrent" as const, url: "http://pc.example:9090/", username: "admin", password: "secret" };
const HASH = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

interface Call {
    method: string,
    path: string,
    query: Record<string, string>,
    form: Record<string, unknown>,
}

function parse(request: HttpRequest): Call {
    const url = new URL(request.url);
    let form: Record<string, unknown> = {};
    if (request.body instanceof URLSearchParams) form = Object.fromEntries(request.body.entries());
    else if (request.body instanceof FormData) form = Object.fromEntries(request.body.entries());
    return {
        method: request.method,
        path: url.pathname.replace("/api/v2/", ""),
        query: Object.fromEntries(url.searchParams.entries()),
        form,
    };
}

/** The full list as sync/maindata sends it: keyed by hash, the hash not repeated inside */
function maindata(torrents: Array<Record<string, unknown>>, rid = 7) {
    return {
        rid,
        full_update: true,
        server_state: serverState(),
        torrents: Object.fromEntries(torrents.map(({ hash, ...rest }) => [hash, rest])),
    };
}

interface ServerOptions {
    apiVersion?: string,
    torrents?: Array<Record<string, unknown>>,
    files?: Array<Record<string, unknown>>,
    preferences?: Record<string, unknown>,
    answers?: Record<string, (call: Call) => FakeResponse>,
}

/** A qBittorrent that is already logged in to */
function qbittorrent(options: ServerOptions = {}) {
    const calls: Call[] = [];
    const torrents = options.torrents ?? [infoTorrent()];
    const server = fakeServer((request): FakeResponse => {
        const call = parse(request);
        // every connection starts with it, see the test of that
        if (call.path === "auth/logout") return { body: "" };
        calls.push(call);
        const answer = options.answers?.[call.path];
        if (answer !== undefined) return answer(call);
        switch (call.path) {
            case "app/version": return { body: "v5.0.2" };
            case "app/webapiVersion": return { body: options.apiVersion ?? "2.11.2" };
            case "app/preferences": return { body: options.preferences ?? preferences() };
            case "sync/maindata": return { body: maindata(torrents) };
            case "torrents/info": return { body: torrents };
            case "torrents/properties": return { body: properties() };
            case "torrents/trackers": return { body: trackers() };
            case "torrents/files": return { body: options.files ?? files() };
            case "torrents/pieceStates": return { body: [2, 0] };
            case "sync/torrentPeers": return { body: { rid: 1, peers: peers() } };
            case "transfer/speedLimitsMode": return { body: "0" };
            case "torrents/categories": return {
                body: { Music: { name: "Music", savePath: "" }, "Linux ISOs": { name: "Linux ISOs", savePath: "" } },
            };
            default: return { body: "" };
        }
    });
    const backend = new QBittorrentBackend(connection, server.send);
    const posts = () => calls.filter((c) => c.method === "POST");
    return { backend, calls, posts, requests: server.requests };
}

describe("QBittorrentBackend", () => {
    it("calls the api under the web interface's address, as coming from it", async () => {
        const { backend, requests } = qbittorrent();
        await backend.getTorrents();
        expect(requests[1].url).toBe("http://pc.example:9090/api/v2/sync/maindata?rid=0");
        expect(requests[1].headers).toEqual({
            Origin: "http://pc.example:9090",
            Referer: "http://pc.example:9090/",
        });
    });

    it("logs in when the server asks for it, then repeats the request", async () => {
        let loggedIn = false;
        const server = fakeServer((request): FakeResponse => {
            const call = parse(request);
            if (call.path === "auth/login") {
                loggedIn = call.form.username === "admin" && call.form.password === "secret";
                return { body: "Ok." };
            }
            return loggedIn ? { body: maindata([infoTorrent()]) } : { status: 403, body: "Forbidden" };
        });
        const backend = new QBittorrentBackend(connection, server.send);

        const torrents = await backend.getTorrents();

        expect(torrents).toHaveLength(1);
        expect(server.requests.map((r) => parse(r).path))
            .toEqual(["auth/logout", "sync/maindata", "auth/login", "sync/maindata"]);
    });

    it("ends the session an earlier connection left open, so the password is asked for", async () => {
        // the http client still has the cookie of a session, the password was changed since
        let session = true;
        const server = fakeServer((request): FakeResponse => {
            const call = parse(request);
            if (call.path === "auth/logout") {
                session = false;
                return { body: "" };
            }
            if (call.path === "auth/login") return { status: 401 };
            return session ? { body: maindata([infoTorrent()]) } : { status: 403 };
        });
        const backend = new QBittorrentBackend(connection, server.send);

        await expect(backend.getTorrents()).rejects.toThrow("wrong user name or password");
        await expect(backend.getSessionStats()).rejects.toThrow("wrong user name or password");

        expect(server.requests.filter((r) => parse(r).path === "auth/logout")).toHaveLength(1);
    });

    it("explains a refused login", async () => {
        const wrongPassword = (response: FakeResponse) => fakeServer((request) =>
            parse(request).path === "auth/login" ? response : { status: 403 });

        // API 2.14.0 and later
        await expect(new QBittorrentBackend(connection, wrongPassword({ status: 401 }).send).getTorrents())
            .rejects.toThrow("wrong user name or password");
        // before that
        await expect(new QBittorrentBackend(connection, wrongPassword({ body: "Fails." }).send).getTorrents())
            .rejects.toThrow("wrong user name or password");
        await expect(new QBittorrentBackend(connection, wrongPassword({ status: 403 }).send).getTorrents())
            .rejects.toThrow("banned");
    });

    it("does not try a user name and password again that the server turned down", async () => {
        const server = fakeServer((request) =>
            parse(request).path === "auth/login" ? { status: 401 } : { status: 403 });
        const backend = new QBittorrentBackend(connection, server.send);

        // every update would otherwise log in again, and a few failures get the address banned
        await expect(backend.getTorrents()).rejects.toThrow("wrong user name or password");
        await expect(backend.getTorrents()).rejects.toThrow("wrong user name or password");
        await expect(backend.getSessionStats()).rejects.toThrow("wrong user name or password");

        expect(server.requests.filter((r) => parse(r).path === "auth/login")).toHaveLength(1);
    });

    it("keeps trying while the address is banned, that passes", async () => {
        const server = fakeServer(() => ({ status: 403 }));
        const backend = new QBittorrentBackend(connection, server.send);

        await expect(backend.getTorrents()).rejects.toThrow("banned");
        await expect(backend.getTorrents()).rejects.toThrow("banned");

        expect(server.requests.filter((r) => parse(r).path === "auth/login")).toHaveLength(2);
    });

    it("reads the session once and then only what changed", async () => {
        const { backend, calls } = qbittorrent();

        const state = await backend.getSession();
        expect(state).toMatchObject({ version: "qBittorrent v5.0.2", freeSpace: 123456789, speedLimitUp: 1000 });
        expect(backend.capabilities.labels).toBe(true);

        const before = calls.length;
        await backend.getSession();
        const later = calls.slice(before);
        expect(later.map((c) => c.path)).toEqual(["sync/maindata"]);
        expect(later[0].query.rid).toBe("7");
    });

    describe("the torrent list", () => {
        /** A server that answers each sync call with the next of the given responses */
        function syncing(...responses: Array<Record<string, unknown>>) {
            let round = 0;
            return qbittorrent({
                answers: { "sync/maindata": () => ({ body: responses[Math.min(round++, responses.length - 1)] }) },
            });
        }

        const first = maindata([
            infoTorrent({ hash: "aa", name: "one", state: "downloading", progress: 0.5 }),
            infoTorrent({ hash: "bb", name: "two", state: "stalledUP", progress: 1 }),
        ], 1);

        it("is fetched in full once, then kept up to date from the changes", async () => {
            const { backend, calls } = syncing(first, {
                rid: 2,
                torrents: { aa: { state: "stalledUP", progress: 1, dlspeed: 0 } },
            });

            const before = await backend.getTorrents();
            expect(before.map((t) => [t.id, t.status])).toEqual([["aa", "downloading"], ["bb", "seeding"]]);

            const after = await backend.getTorrents();
            expect(after.map((t) => [t.id, t.name, t.status, t.percentDone]))
                .toEqual([["aa", "one", "seeding", 1], ["bb", "two", "seeding", 1]]);

            expect(calls.map((c) => [c.path, c.query.rid])).toEqual([["sync/maindata", "0"], ["sync/maindata", "1"]]);
        });

        it("keeps the same object for a torrent that did not change", async () => {
            const { backend } = syncing(first, { rid: 2, torrents: { aa: { upspeed: 5 } } });
            const before = await backend.getTorrents();
            const after = await backend.getTorrents();
            expect(after[1]).toBe(before[1]);
            expect(after[0]).not.toBe(before[0]);
            expect(after[0].rateUpload).toBe(5);
        });

        it("adds new torrents and drops removed ones", async () => {
            const { backend } = syncing(first, {
                rid: 2,
                torrents: { cc: { ...infoTorrent({ name: "three" }), hash: undefined } },
                torrents_removed: ["aa"],
            });
            await backend.getTorrents();
            expect((await backend.getTorrents()).map((t) => [t.id, t.name])).toEqual([["bb", "two"], ["cc", "three"]]);
        });

        it("starts over when the server sends everything again", async () => {
            const { backend } = syncing(first, maindata([infoTorrent({ hash: "dd", name: "four" })], 9));
            await backend.getTorrents();
            expect((await backend.getTorrents()).map((t) => t.id)).toEqual(["dd"]);
        });

        it("shares one sequence of changes with the session", async () => {
            const { backend, calls } = syncing(
                first,
                { rid: 2, torrents: { aa: { state: "stoppedDL" } }, server_state: { use_alt_speed_limits: true } },
                { rid: 3 },
            );
            await backend.getTorrents();
            // the session poll receives the torrent change, the list must not lose it
            const state = await backend.getSession();
            expect(state.altSpeedEnabled).toBe(true);
            expect((await backend.getTorrents())[0].status).toBe("stopped");
            expect(calls.filter((c) => c.path === "sync/maindata").map((c) => c.query.rid)).toEqual(["0", "1", "2"]);
        });

        it("is fetched in full once for everyone who asks while it loads", async () => {
            const { backend, calls } = syncing(first, { rid: 2 });
            const [torrents, , stats] = await Promise.all([
                backend.getTorrents(), backend.getTorrents(), backend.getSessionStats(),
            ]);
            expect(torrents).toHaveLength(2);
            expect(stats).toBeDefined();
            expect(calls.map((c) => c.query.rid)).toEqual(["0"]);
        });

        it("is not fetched in full again for the session that loads at the same time", async () => {
            const { backend, calls } = syncing(first, { rid: 2 });
            const [torrents, session] = await Promise.all([backend.getTorrents(), backend.getSession()]);
            expect(torrents).toHaveLength(2);
            expect(session.version).not.toBe("");
            // the session either shares the first call or, if that is done already, asks for the changes
            const rids = calls.filter((c) => c.path === "sync/maindata").map((c) => c.query.rid);
            expect(rids.filter((rid) => rid === "0")).toHaveLength(1);
            expect(rids.length).toBeLessThanOrEqual(2);
        });

        it("asks again after a change that was made while it was fetched in full", async () => {
            const { backend, calls } = syncing(first, { rid: 2, torrents: { aa: { state: "stoppedDL" } } });
            // the full list is under way when something is changed, so it may not show that
            const loading = backend.getTorrents();
            await backend.removeTorrents(["bb"], false);
            const torrents = await backend.getTorrents();
            await loading;

            expect(torrents[0].status).toBe("stopped");
            expect(calls.filter((c) => c.path === "sync/maindata").map((c) => c.query.rid)).toEqual(["0", "1"]);
        });

        it("asks once more for everyone who asks while an update is under way", async () => {
            const { backend, calls } = syncing(first, { rid: 2 }, { rid: 3 }, { rid: 4 });
            await backend.getTorrents();
            // the update under way may predate what the others did, so they
            // get one that starts after it, but one between them
            await Promise.all([
                backend.getTorrents(), backend.getTorrents(), backend.getSessionStats(), backend.getTorrents(),
            ]);
            expect(calls.map((c) => c.query.rid)).toEqual(["0", "1", "2"]);
        });

        it("asks again from where it was after a failed update", async () => {
            let fail = false;
            const { backend, calls } = qbittorrent({
                answers: {
                    "sync/maindata": () => fail ? { status: 500 } : { body: first },
                },
            });
            await backend.getTorrents();
            fail = true;
            await expect(backend.getTorrents()).rejects.toThrow("Server returned error: 500");
            fail = false;
            expect(await backend.getTorrents()).toHaveLength(2);
            expect(calls.map((c) => c.query.rid)).toEqual(["0", "1", "1"]);
        });
    });

    it("merges partial server state into what it knows", async () => {
        let round = 0;
        const { backend } = qbittorrent({
            answers: {
                "sync/maindata": () => {
                    round++;
                    return round === 1
                        ? { body: { rid: 1, full_update: true, server_state: serverState() } }
                        : { body: { rid: 2, server_state: { use_alt_speed_limits: true } } };
                },
            },
        });
        await backend.getSession();
        const state = await backend.getSession();
        expect(state).toMatchObject({ altSpeedEnabled: true, freeSpace: 123456789 });
    });

    it("collects a torrent's details from several endpoints", async () => {
        const { backend, calls } = qbittorrent();

        const details = await backend.getTorrentDetails(HASH);

        expect(details).toMatchObject({ id: HASH, comment: "a comment", pieceCount: 12 });
        expect(details.files).toHaveLength(4);
        expect(details.trackers).toHaveLength(2);
        expect(details.peers).toHaveLength(2);
        expect(calls.find((c) => c.path === "torrents/info")?.query.hashes).toBe(HASH);
        expect(calls.find((c) => c.path === "torrents/files")?.query.hash).toBe(HASH);
    });

    it("fails for a torrent the server does not have", async () => {
        const { backend } = qbittorrent({ torrents: [] });
        await expect(backend.getTorrentDetails(HASH)).rejects.toThrow("was not found");
    });

    it("uses the action names of the server's version", async () => {
        const current = qbittorrent();
        await current.backend.getSession();
        await current.backend.torrentAction("stop", ["aa", "bb"]);
        await current.backend.torrentAction("start", ["aa"]);
        expect(current.posts().map((c) => [c.path, c.form])).toEqual([
            ["torrents/stop", { hashes: "aa|bb" }],
            ["torrents/setForceStart", { hashes: "aa", value: "false" }],
            ["torrents/start", { hashes: "aa" }],
        ]);

        const old = qbittorrent({ apiVersion: "2.9.3" });
        await old.backend.getSession();
        await old.backend.torrentAction("stop", ["aa"]);
        await old.backend.torrentAction("start", ["aa"]);
        expect(old.posts().map((c) => c.path)).toEqual(["torrents/pause", "torrents/setForceStart", "torrents/resume"]);
    });

    it("finds out the server's version before picking an action name", async () => {
        // a connection that has not fetched a session yet, as after the settings were saved
        const { backend, calls, posts } = qbittorrent();
        await backend.torrentAction("stop", ["aa"]);
        expect(calls.some((c) => c.path === "app/webapiVersion")).toBe(true);
        expect(posts().map((c) => c.path)).toEqual(["torrents/stop"]);
    });

    it("maps the other actions", async () => {
        const { backend, posts } = qbittorrent();
        await backend.torrentAction("startNow", ["aa"]);
        await backend.torrentAction("verify", ["aa"]);
        await backend.torrentAction("reannounce", ["aa"]);
        await backend.torrentAction("queueTop", ["aa"]);
        await backend.torrentAction("queueBottom", ["aa"]);
        await backend.torrentAction("queueUp", ["aa"]);
        await backend.torrentAction("queueDown", ["aa"]);
        expect(posts().map((c) => c.path)).toEqual([
            "torrents/setForceStart", "torrents/recheck", "torrents/reannounce",
            "torrents/topPrio", "torrents/bottomPrio", "torrents/increasePrio", "torrents/decreasePrio",
        ]);
        expect(posts()[0].form).toEqual({ hashes: "aa", value: "true" });
    });

    it("passes the server's own message on when it refuses", async () => {
        const { backend } = qbittorrent({
            answers: { "torrents/topPrio": () => ({ status: 409, body: "Torrent queueing must be enabled" }) },
        });
        await expect(backend.torrentAction("queueTop", ["aa"])).rejects.toThrow("Torrent queueing must be enabled");
    });

    it("removes and moves torrents", async () => {
        const { backend, posts } = qbittorrent();
        await backend.removeTorrents(["aa", "bb"], true);
        await backend.moveTorrents(["aa"], "/new");
        expect(posts().map((c) => [c.path, c.form])).toEqual([
            ["torrents/delete", { hashes: "aa|bb", deleteFiles: "true" }],
            ["torrents/setLocation", { hashes: "aa", location: "/new" }],
        ]);
    });

    it("replaces labels by removing all tags and adding the new ones", async () => {
        const { backend, posts } = qbittorrent();
        await backend.setTorrents(["aa", "bb"], { labels: ["x", "y"] });
        await backend.setTorrents(["aa"], { labels: [] });
        expect(posts().map((c) => [c.path, c.form])).toEqual([
            ["torrents/removeTags", { hashes: "aa|bb", tags: "" }],
            ["torrents/addTags", { hashes: "aa|bb", tags: "x,y" }],
            ["torrents/removeTags", { hashes: "aa", tags: "" }],
        ]);
    });

    it("lists the server's categories", async () => {
        const { backend } = qbittorrent();
        expect(await backend.getCategories()).toEqual(["Linux ISOs", "Music"]);
    });

    it("sets a category, creating it when it is new, and clears it", async () => {
        const { backend, posts } = qbittorrent();
        await backend.setTorrents(["aa", "bb"], { category: "Music" });
        await backend.setTorrents(["aa"], { category: "Films" });
        await backend.setTorrents(["aa"], { category: "" });
        expect(posts().map((c) => [c.path, c.form])).toEqual([
            ["torrents/setCategory", { hashes: "aa|bb", category: "Music" }],
            ["torrents/createCategory", { category: "Films", savePath: "" }],
            ["torrents/setCategory", { hashes: "aa", category: "Films" }],
            ["torrents/setCategory", { hashes: "aa", category: "" }],
        ]);
    });

    it("explains a torrent a newer server did not accept", async () => {
        const { backend } = qbittorrent({
            answers: {
                "torrents/add": () => ({
                    status: 409,
                    body: JSON.stringify({ success_count: 0, pending_count: 0, failure_count: 1, added_torrent_ids: [] }),
                }),
            },
        });
        await expect(backend.addTorrent({
            url: "magnet:?x", downloadDir: "", labels: [], paused: false, sequential: false, priority: 0,
        })).rejects.toThrow("may be invalid or already added");
    });

    it("goes by the id the server gives an added torrent", async () => {
        const serverId = "c".repeat(40);
        const { backend, calls, posts } = qbittorrent({
            torrents: [infoTorrent({ hash: serverId, name: "second version" })],
            answers: {
                "torrents/add": () => ({
                    body: JSON.stringify({ success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: [serverId] }),
                }),
            },
        });
        const result = await backend.addTorrent({
            metainfo: "ZDFlZQ==", hash: "d".repeat(40), downloadDir: "", labels: [], paused: false, sequential: false,
            priority: 0, unwanted: [1],
        });
        expect(result).toEqual({ outcome: "added", id: serverId, name: "second version" });
        expect(calls.find((c) => c.path === "torrents/info")?.query.hashes).toBe(serverId);
        expect(posts().slice(1).map((c) => c.path)).toEqual(["torrents/filePrio", "torrents/setForceStart", "torrents/start"]);
    });

    it("says so when a torrent added stopped to deselect files never shows up", async () => {
        vi.useFakeTimers();
        try {
            const { backend, posts } = qbittorrent({ torrents: [] });
            const adding = backend.addTorrent({
                metainfo: "ZDFlZQ==", hash: "d".repeat(40), downloadDir: "", labels: [], paused: false,
                sequential: false, priority: 0, unwanted: [1],
            });
            const failed = expect(adding).rejects.toThrow("did not show up");
            await vi.runAllTimersAsync();
            await failed;
            // it is started all the same, in case it is there after all
            expect(posts().map((c) => c.path)).toContain("torrents/start");
            expect(posts().map((c) => c.path)).not.toContain("torrents/filePrio");
        } finally {
            vi.useRealTimers();
        }
    });

    it("adds a torrent to a category", async () => {
        const { backend, posts } = qbittorrent();
        await backend.addTorrent({
            url: "magnet:?x", downloadDir: "", labels: [], category: "Music", paused: false, sequential: false, priority: 0,
        });
        expect(posts()[0]).toMatchObject({ path: "torrents/add", form: { category: "Music" } });
    });

    it("sets speed limits in bytes, 0 for none", async () => {
        const { backend, posts } = qbittorrent();
        await backend.setTorrents([HASH], {
            downloadLimited: true, downloadLimit: 100, uploadLimited: false, uploadLimit: 500,
        });
        expect(posts().map((c) => [c.path, c.form])).toEqual([
            ["torrents/setDownloadLimit", { hashes: HASH, limit: "102400" }],
            ["torrents/setUploadLimit", { hashes: HASH, limit: "0" }],
        ]);
    });

    it("refuses to turn a torrent's speed limit on without a limit", async () => {
        const { backend, posts } = qbittorrent();
        await expect(backend.setTorrents([HASH], { downloadLimited: true, downloadLimit: 0 }))
            .rejects.toThrow("above 0");
        expect(posts()).toHaveLength(0);
    });

    it("looks torrents up in its own list, not by hashes in an address", async () => {
        const many = Array.from({ length: 300 }, (_, i) => infoTorrent({ hash: i.toString(16).padStart(40, "0") }));
        const { backend, calls, posts } = qbittorrent({ torrents: many });
        await backend.setTorrents(many.map((t) => t.hash as string), { sequential: true });
        expect(calls.some((c) => c.path === "torrents/info")).toBe(false);
        expect(posts().map((c) => c.path)).toEqual(["torrents/toggleSequentialDownload"]);
    });

    it("toggles sequential download only where it differs", async () => {
        const { backend, posts } = qbittorrent({
            torrents: [infoTorrent({ hash: "aa", seq_dl: true }), infoTorrent({ hash: "bb", seq_dl: false })],
        });
        await backend.setTorrents(["aa", "bb"], { sequential: true });
        expect(posts().map((c) => [c.path, c.form])).toEqual([
            ["torrents/toggleSequentialDownload", { hashes: "bb" }],
        ]);
    });

    it("sends all share limits together, keeping the ones that do not change", async () => {
        const { backend, posts } = qbittorrent({
            torrents: [infoTorrent({ seeding_time_limit: 600, share_limit_action: "Remove" })],
        });
        await backend.setTorrents([HASH], { seedRatioMode: "custom", seedRatioLimit: 1.5 });
        expect(posts()[0]).toMatchObject({
            path: "torrents/setShareLimits",
            form: {
                hashes: infoTorrent().hash,
                ratioLimit: "1.5",
                seedingTimeLimit: "600",
                inactiveSeedingTimeLimit: "-2",
                shareLimitAction: "Remove",
                shareLimitsMode: "Default",
            },
        });
    });

    it("changes file selection without touching priorities it should keep", async () => {
        const { backend, posts } = qbittorrent();
        // 0 is wanted already, 2 is skipped
        await backend.setTorrents([HASH], { filesWanted: [0, 2] });
        await backend.setTorrents([HASH], { filesUnwanted: [0, 1] });
        // a skipped file has no priority to set
        await backend.setTorrents([HASH], { filePriority: { indexes: [0, 2], priority: 1 } });
        expect(posts().map((c) => c.form)).toEqual([
            { hash: HASH, id: "2", priority: "1" },
            { hash: HASH, id: "0|1", priority: "0" },
            { hash: HASH, id: "0", priority: "6" },
        ]);
    });

    it("leaves the torrent's name alone when one of several top level files is renamed", async () => {
        // added without its folder
        const { backend, posts } = qbittorrent({ files: [{ name: "01.flac" }, { name: "02.flac" }, { name: "art/cover.jpg" }] });
        await backend.renamePath(HASH, "01.flac", "intro.flac");
        await backend.renamePath(HASH, "art", "scans");
        // the name of the torrent itself is none of them
        await backend.renamePath(HASH, "Album", "Record");
        expect(posts().map((c) => [c.path, c.form])).toEqual([
            ["torrents/renameFile", { hash: HASH, oldPath: "01.flac", newPath: "intro.flac" }],
            ["torrents/renameFolder", { hash: HASH, oldPath: "art", newPath: "scans" }],
            ["torrents/rename", { hash: HASH, name: "Record" }],
        ]);
    });

    it("renames the torrent, a folder or a file", async () => {
        const { backend, posts } = qbittorrent();
        await backend.renamePath(HASH, "album", "record");
        await backend.renamePath(HASH, "album/cd1", "disc1");
        await backend.renamePath(HASH, "album/cd1/01.flac", "intro.flac");
        expect(posts().map((c) => [c.path, c.form])).toEqual([
            ["torrents/rename", { hash: HASH, name: "record" }],
            ["torrents/renameFolder", { hash: HASH, oldPath: "album", newPath: "record" }],
            ["torrents/renameFolder", { hash: HASH, oldPath: "album/cd1", newPath: "album/disc1" }],
            ["torrents/renameFile", { hash: HASH, oldPath: "album/cd1/01.flac", newPath: "album/cd1/intro.flac" }],
        ]);
        await expect(backend.renamePath(HASH, "album/missing", "x")).rejects.toThrow("not part of the torrent");
    });

    it("adds a magnet link", async () => {
        const { backend, posts } = qbittorrent();
        const result = await backend.addTorrent({
            url: "magnet:?xt=urn:btih:" + HASH,
            hash: HASH,
            downloadDir: "/data",
            labels: ["a", "b"],
            paused: false,
            sequential: true,
            priority: 0,
        });
        expect(result).toEqual({ outcome: "added", id: HASH, name: infoTorrent().name });
        expect(posts()[0]).toMatchObject({
            path: "torrents/add",
            form: {
                urls: "magnet:?xt=urn:btih:" + HASH,
                savepath: "/data",
                autoTMM: "false",
                tags: "a,b",
                stopped: "false",
                paused: "false",
                sequentialDownload: "true",
            },
        });
    });

    it("adds a torrent file stopped, deselects files, then starts it", async () => {
        const { backend, posts } = qbittorrent();
        await backend.getSession();
        await backend.addTorrent({
            metainfo: "ZDg6YW5ub3VuY2U=",
            hash: HASH,
            downloadDir: "",
            labels: [],
            paused: false,
            sequential: false,
            priority: 0,
            unwanted: [1, 3],
        });
        const [add, prio, force, start] = posts();
        expect(add.path).toBe("torrents/add");
        expect(add.form.torrents).toBeInstanceOf(Blob);
        expect(add.form).toMatchObject({ stopped: "true", paused: "true" });
        expect(add.form).not.toHaveProperty("savepath");
        expect(prio).toMatchObject({ path: "torrents/filePrio", form: { hash: HASH, id: "1|3", priority: "0" } });
        expect([force.path, start.path]).toEqual(["torrents/setForceStart", "torrents/start"]);
    });

    it("reports a torrent the server would not take", async () => {
        const { backend } = qbittorrent({ answers: { "torrents/add": () => ({ body: "Fails." }) } });
        await expect(backend.addTorrent({
            url: "magnet:?x", downloadDir: "", labels: [], paused: false, sequential: false, priority: 0,
        })).rejects.toThrow("did not accept the torrent");
    });

    it("adds trackers and replaces the list by adding and removing", async () => {
        const { backend, posts } = qbittorrent();
        await backend.addTrackers(HASH, [["http://a/announce"], ["http://b/announce"]]);
        await backend.setTrackers([HASH], [["https://tracker.example.org:443/announce", "http://new/announce"]]);
        expect(posts().map((c) => [c.path, c.form])).toEqual([
            ["torrents/addTrackers", { hash: HASH, urls: "http://a/announce\nhttp://b/announce" }],
            ["torrents/removeTrackers", { hash: HASH, urls: "udp://backup.example.net:6969/announce" }],
            ["torrents/addTrackers", { hash: HASH, urls: "http://new/announce" }],
        ]);
    });

    it("saves preferences as json and toggles alternative speeds only when needed", async () => {
        const { backend, posts } = qbittorrent();
        await backend.setSession({ downloadDir: "/x", altSpeedEnabled: true });
        const [set, toggle] = posts();
        expect(set.path).toBe("app/setPreferences");
        expect(JSON.parse(set.form.json as string)).toEqual({ save_path: "/x" });
        expect(toggle.path).toBe("transfer/toggleSpeedLimitsMode");

        const before = posts().length;
        await backend.setSession({ altSpeedEnabled: false });
        expect(posts()).toHaveLength(before);
    });

    it("reports what it has no counterpart for", async () => {
        const { backend } = qbittorrent();
        await expect(backend.testPort()).rejects.toThrow("not supported");
        await expect(backend.updateBlocklist()).rejects.toThrow("not supported");
        expect(await backend.getBandwidthGroups()).toEqual([]);
    });
});

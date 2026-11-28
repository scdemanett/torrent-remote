import { describe, expect, it } from "vitest";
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
        calls.push(call);
        const answer = options.answers?.[call.path];
        if (answer !== undefined) return answer(call);
        switch (call.path) {
            case "app/version": return { body: "v5.0.2" };
            case "app/webapiVersion": return { body: options.apiVersion ?? "2.11.2" };
            case "app/preferences": return { body: options.preferences ?? preferences() };
            case "sync/maindata": return { body: { rid: 7, full_update: true, server_state: serverState() } };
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
        expect(requests[0].url).toBe("http://pc.example:9090/api/v2/torrents/info");
        expect(requests[0].headers).toEqual({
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
            return loggedIn ? { body: [infoTorrent()] } : { status: 403, body: "Forbidden" };
        });
        const backend = new QBittorrentBackend(connection, server.send);

        const torrents = await backend.getTorrents();

        expect(torrents).toHaveLength(1);
        expect(server.requests.map((r) => parse(r).path)).toEqual(["torrents/info", "auth/login", "torrents/info"]);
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

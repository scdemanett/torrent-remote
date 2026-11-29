/**
 * Torrent Remote - remote GUI for torrent daemons
 * Copyright (C) 2026  Steven Demanett
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { Buffer } from "buffer";
import type { ServerConnection } from "config";
import type { Backend } from "../backend";
import { ApiError, NoCapabilities, UnsupportedError } from "../backend";
import type { HttpSend } from "../http";
import { connectionHostname, httpError, httpSender } from "../http";
import type {
    AddTorrentParams, AddTorrentResult, BandwidthGroup, Capabilities, SessionChanges, SessionSettings,
    SessionState, SessionStatistics, Torrent, TorrentAction, TorrentChanges, TorrentDetails, TorrentId,
} from "../types";
import type { Raw } from "./mapping";
import {
    capabilitiesFromRaw, detailsFromRaw, FilePriority, filePriorityToRaw, limitToRaw, sessionChangesToRaw,
    sessionStateFromRaw, settingsFromRaw, statsFromRaw, torrentFromRaw, trackersByTorrent, versionAtLeast,
} from "./mapping";

type Params = Record<string, string | number | boolean>;

const KB = 1024;

function hashes(ids: TorrentId[]): string {
    return ids.join("|");
}

/** The id in the answer to torrents/add, which older versions answer with "Ok." */
function addedTorrentId(answer: string): TorrentId | undefined {
    if (!answer.startsWith("{")) return undefined;
    try {
        const ids = (JSON.parse(answer) as Raw).added_torrent_ids as unknown;
        return Array.isArray(ids) && typeof ids[0] === "string" ? ids[0].toLowerCase() : undefined;
    } catch {
        return undefined;
    }
}

function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Talks to qBittorrent's WebUI API (v2). The server's address is the one the
 * web interface is opened at, e.g. http://host:8080.
 */
export class QBittorrentBackend implements Backend {
    readonly kind = "qbittorrent";
    readonly hostname: string;
    capabilities: Capabilities = NoCapabilities;

    private readonly base: string;
    private readonly origin: string;
    private readonly username: string;
    private readonly password: string;
    private readonly send: HttpSend;

    private version = "";
    private apiVersion = "";
    private preferences: Raw = {};
    /** server_state of sync/maindata, merged over time */
    private serverState: Raw = {};
    /** response id of the last sync/maindata call, the next one only returns changes */
    private syncId = 0;
    /** every torrent as the server last described it, by hash, kept up to date by sync() */
    private readonly rawTorrents = new Map<string, Raw>();
    /** torrents translated already; an entry is dropped when its torrent changes */
    private readonly torrents = new Map<string, Torrent>();
    /**
     * Every tracker and the hashes of the torrents that have it, as sync()
     * reports them. A torrent itself only names a tracker that works right now.
     */
    private readonly trackers = new Map<string, string[]>();
    /** the same by torrent, made when it is needed and dropped when `trackers` changes */
    private torrentTrackers?: Map<string, string[]>;
    /** the sync call in flight: there is one at a time, so no change is applied twice or out of order */
    private syncing?: Promise<void>;
    /** the sync call that starts when the one in flight is done, shared by everyone who asked meanwhile */
    private nextSync?: Promise<void>;
    /** whether a sync call has succeeded yet */
    private synced = false;
    /** the login in flight, so that requests refused at the same time log in once */
    private loggingIn?: Promise<void>;
    /**
     * Set once the server turned the user name and password down. They are
     * not tried again: every update would, and a few failed attempts get the
     * address banned. Corrected settings make a new backend.
     */
    private loginRejected?: ApiError;
    /** whether the session an earlier connection left behind has been ended */
    private sessionEnded = false;
    /** the request in flight that ends it */
    private endingSession?: Promise<void>;
    /** counts the requests that changed something on the server */
    private changes = 0;
    /** what `changes` was when the sync call in flight started */
    private syncStartedAt = 0;

    constructor(connection: ServerConnection, send?: HttpSend) {
        this.base = connection.url.replace(/\/+$/, "").replace(/\/api\/v2$/, "");
        this.username = connection.username;
        this.password = connection.password;
        this.hostname = connectionHostname(connection);
        this.send = send ?? httpSender(connection);
        try {
            this.origin = new URL(this.base).origin;
        } catch {
            this.origin = this.base;
        }
    }

    private async request(method: "GET" | "POST", path: string, body?: URLSearchParams | FormData): Promise<Response> {
        return await this.send({
            url: `${this.base}/api/v2/${path}`,
            method,
            // The server refuses requests whose origin is not its own address
            // (its CSRF protection), a web view's origin never is.
            headers: { Origin: this.origin, Referer: `${this.base}/` },
            body,
        });
    }

    private async login() {
        const response = await this.request("POST", "auth/login", new URLSearchParams({
            username: this.username,
            password: this.password,
        }));
        const text = response.ok ? await response.text() : "";
        // a wrong password is answered with 401 since API 2.14.0, with "Fails." before
        if (response.status === 401 || text.trim() === "Fails.") {
            this.loginRejected = new ApiError("Login failed: wrong user name or password");
            throw this.loginRejected;
        }
        if (response.status === 403) {
            throw new ApiError("Login refused: too many failed attempts, this address is banned for now");
        }
        if (!response.ok) throw httpError(response);
        // the session cookie is kept by the http client
    }

    /** Logs in, together with whoever else is doing so right now */
    private async loginOnce() {
        if (this.loginRejected !== undefined) throw this.loginRejected;
        this.loggingIn ??= this.login().finally(() => {
            this.loggingIn = undefined;
        });
        await this.loggingIn;
    }

    /**
     * Ends the session that is still open from an earlier connection. The http
     * client keeps the session cookie, on disk too, and the server asks no one
     * with a session for the password: without this a wrong or changed
     * password went unnoticed until the session ran out, which it does not
     * while it is in use.
     */
    private async endOldSession() {
        if (this.sessionEnded) return;
        this.endingSession ??= this.request("POST", "auth/logout")
            // refused when there was no session, which is as good
            .then(() => { this.sessionEnded = true; })
            .finally(() => { this.endingSession = undefined; });
        await this.endingSession;
    }

    /** Sends a request, logging in first if the server asks for it */
    private async call(method: "GET" | "POST", path: string, params?: Params | FormData): Promise<Response> {
        const build = (): [string, URLSearchParams | FormData | undefined] => {
            if (params instanceof FormData) return [path, params];
            const search = new URLSearchParams();
            for (const [key, value] of Object.entries(params ?? {})) search.set(key, String(value));
            if (method === "GET") {
                const query = search.toString();
                return [query === "" ? path : `${path}?${query}`, undefined];
            }
            return [path, search];
        };

        await this.endOldSession();
        let response = await this.request(method, ...build());
        if (response.status === 403) {
            // not logged in, or the session expired
            await this.loginOnce();
            response = await this.request(method, ...build());
        }
        // whether it worked or not, what was fetched before this may be out of date now
        if (method === "POST") this.changes++;
        if (!response.ok) {
            const message = (await response.text().catch(() => "")).trim();
            if (response.status === 409 || response.status === 400 || response.status === 404) {
                throw new ApiError(message !== "" ? message : `Request failed (${response.status})`);
            }
            console.log(response);
            throw httpError(response);
        }
        return response;
    }

    private async getJson<T = Raw>(path: string, params?: Params): Promise<T> {
        const response = await this.call("GET", path, params);
        return await response.json() as T;
    }

    private async getText(path: string): Promise<string> {
        return (await (await this.call("GET", path)).text()).trim();
    }

    private async post(path: string, params?: Params | FormData) {
        await this.call("POST", path, params);
    }

    private apiAtLeast(version: string) {
        return versionAtLeast(this.apiVersion, version);
    }

    /**
     * Fetches what changed on the server since the last call and applies it
     * to the copies kept here: the server's state and the list of torrents.
     * With thousands of torrents that is a small fraction of the full list.
     *
     * Resolves once the copies are at least as recent as the moment of the
     * call. Callers do not get a request each: the session, the statistics
     * and the list are asked for at the same time, and all of them are
     * served by one.
     */
    private async sync() {
        if (this.syncing === undefined) {
            await this.startSync();
            return;
        }

        // The first call returns everything, megabytes with thousands of
        // torrents. There is nothing here yet for it to be older than, so
        // nobody waits to ask again after it, unless something was changed
        // on the server since it started.
        if (!this.synced && this.syncStartedAt === this.changes) {
            await this.syncing;
            return;
        }

        // The call in flight may predate what the caller did, e.g. stopping a
        // torrent, so it takes one that starts after it.
        this.nextSync ??= this.syncing.catch(() => { }).then(async () => {
            this.nextSync = undefined;
            await this.startSync();
        });
        await this.nextSync;
    }

    private async startSync() {
        this.syncStartedAt = this.changes;
        this.syncing = this.runSync().finally(() => {
            this.syncing = undefined;
        });
        await this.syncing;
    }

    private async runSync() {
        {
            const data = await this.getJson("sync/maindata", { rid: this.syncId });
            if (typeof data.rid === "number") this.syncId = data.rid;

            if (data.full_update === true) {
                // the first call, or the server lost track of what we have
                this.serverState = {};
                this.rawTorrents.clear();
                this.torrents.clear();
                this.trackers.clear();
                this.torrentTrackers = undefined;
            }
            this.serverState = { ...this.serverState, ...data.server_state };

            // only the fields that changed are sent, and the hash is the key
            // (kept by the lower case hash that is the torrent's id here)
            for (const [hash, changes] of Object.entries((data.torrents ?? {}) as Record<string, Raw>)) {
                const id = hash.toLowerCase();
                this.rawTorrents.set(id, { ...this.rawTorrents.get(id), ...changes, hash });
                this.torrents.delete(id);
            }
            for (const hash of (data.torrents_removed ?? []) as string[]) {
                this.rawTorrents.delete(hash.toLowerCase());
                this.torrents.delete(hash.toLowerCase());
            }

            // a tracker comes with the complete list of its torrents
            const trackerChanges = Object.entries((data.trackers ?? {}) as Record<string, string[]>);
            const trackersRemoved = (data.trackers_removed ?? []) as string[];
            for (const [url, hashes] of trackerChanges) {
                const ids = hashes.map((hash) => hash.toLowerCase());
                this.forgetTranslated(this.trackers.get(url));
                this.forgetTranslated(ids);
                this.trackers.set(url, ids);
            }
            for (const url of trackersRemoved) {
                this.forgetTranslated(this.trackers.get(url));
                this.trackers.delete(url);
            }
            if (trackerChanges.length > 0 || trackersRemoved.length > 0) this.torrentTrackers = undefined;

            this.synced = true;
        }
    }

    /** Their trackers changed, which shows in how they are translated */
    private forgetTranslated(hashes: string[] | undefined) {
        for (const hash of hashes ?? []) this.torrents.delete(hash);
    }

    private async fetchPreferences() {
        this.preferences = await this.getJson("app/preferences");
    }

    async getSession(): Promise<SessionState> {
        if (this.apiVersion === "") {
            // on its own first, this is the request that logs in
            const version = await this.getText("app/version");
            const [apiVersion] = await Promise.all([
                this.getText("app/webapiVersion"), this.fetchPreferences(), this.sync(),
            ]);
            this.version = version;
            this.capabilities = capabilitiesFromRaw(apiVersion);
            this.apiVersion = apiVersion;
        } else {
            await this.sync();
        }
        return sessionStateFromRaw(this.version, this.apiVersion, this.preferences, this.serverState);
    }

    async getSettings(): Promise<SessionSettings> {
        if (this.apiVersion === "") await this.getSession();
        await Promise.all([this.fetchPreferences(), this.sync()]);
        return settingsFromRaw(this.version, this.apiVersion, this.preferences, this.serverState);
    }

    async setSession(changes: SessionChanges) {
        if (this.apiVersion === "") await this.getSession();

        const preferences = sessionChangesToRaw(changes, this.preferences);
        if (Object.keys(preferences).length > 0) {
            await this.post("app/setPreferences", { json: JSON.stringify(preferences) });
            await this.fetchPreferences();
        }

        if (changes.altSpeedEnabled !== undefined) {
            // there is only a toggle, so look at what the mode is right now
            const mode = await this.getText("transfer/speedLimitsMode");
            if ((mode === "1") !== changes.altSpeedEnabled) {
                await this.post("transfer/toggleSpeedLimitsMode");
            }
            this.serverState = { ...this.serverState, use_alt_speed_limits: changes.altSpeedEnabled };
        }
    }

    async getSessionStats(): Promise<SessionStatistics> {
        await this.sync();
        return statsFromRaw(this.serverState);
    }

    async getTorrents(): Promise<Torrent[]> {
        await this.sync();
        // torrents that did not change keep the object they had
        return Array.from(this.rawTorrents, ([hash, raw]) => {
            let torrent = this.torrents.get(hash);
            if (torrent === undefined) {
                this.torrentTrackers ??= trackersByTorrent(this.trackers);
                torrent = torrentFromRaw(raw, this.torrentTrackers.get(hash));
                this.torrents.set(hash, torrent);
            }
            return torrent;
        });
    }

    private async getRawTorrents(ids: TorrentId[]): Promise<Raw[]> {
        return await this.getJson<Raw[]>("torrents/info", { hashes: hashes(ids) });
    }

    /**
     * The given torrents as the server describes them now, from the copies
     * kept here. Asking the server for them by hash puts every hash in the
     * address of the request, which is too long for a few hundred torrents.
     */
    private async currentRawTorrents(ids: TorrentId[]): Promise<Raw[]> {
        await this.sync();
        const torrents: Raw[] = [];
        for (const id of ids) {
            const raw = this.rawTorrents.get(id.toLowerCase());
            if (raw !== undefined) torrents.push(raw);
        }
        return torrents;
    }

    async getTorrentDetails(id: TorrentId): Promise<TorrentDetails> {
        const [infos, properties, trackers, files, pieceStates, peers] = await Promise.all([
            this.getRawTorrents([id]),
            this.getJson("torrents/properties", { hash: id }),
            this.getJson<Raw[]>("torrents/trackers", { hash: id }),
            this.getJson<Raw[]>("torrents/files", { hash: id }),
            this.getJson<number[]>("torrents/pieceStates", { hash: id }),
            this.getJson("sync/torrentPeers", { hash: id, rid: 0 }),
        ]);
        if (infos.length < 1) {
            throw new ApiError(`Torrent ${id} was not found`);
        }
        return detailsFromRaw({
            info: infos[0],
            properties,
            trackers,
            files,
            pieceStates,
            peers: (peers.peers ?? {}) as Record<string, Raw>,
        });
    }

    async setTorrents(ids: TorrentId[], changes: TorrentChanges) {
        if (ids.length === 0) return;
        const all = hashes(ids);

        if (changes.labels !== undefined) {
            // labels are tags here; an empty list of tags to remove means all of them
            await this.post("torrents/removeTags", { hashes: all, tags: "" });
            if (changes.labels.length > 0) {
                await this.post("torrents/addTags", { hashes: all, tags: changes.labels.join(",") });
            }
        }

        if (changes.category !== undefined) {
            await this.ensureCategory(changes.category);
            await this.post("torrents/setCategory", { hashes: all, category: changes.category });
        }

        if (changes.downloadLimited !== undefined || changes.downloadLimit !== undefined) {
            await this.setSpeedLimit("setDownloadLimit", "dl_limit", ids, changes.downloadLimited, changes.downloadLimit);
        }
        if (changes.uploadLimited !== undefined || changes.uploadLimit !== undefined) {
            await this.setSpeedLimit("setUploadLimit", "up_limit", ids, changes.uploadLimited, changes.uploadLimit);
        }

        const shareLimits = changes.seedRatioMode !== undefined || changes.seedRatioLimit !== undefined
            || changes.seedIdleMode !== undefined || changes.seedIdleLimit !== undefined;
        if (changes.sequential !== undefined || shareLimits) {
            const current = await this.currentRawTorrents(ids);
            if (changes.sequential !== undefined) {
                // there is only a toggle
                const toToggle = current.filter((t) => (t.seq_dl === true) !== changes.sequential).map((t) => t.hash as string);
                if (toToggle.length > 0) {
                    await this.post("torrents/toggleSequentialDownload", { hashes: hashes(toToggle) });
                }
            }
            if (shareLimits) {
                for (const torrent of current) await this.setShareLimits(torrent, changes);
            }
        }

        const files = changes.filesWanted !== undefined || changes.filesUnwanted !== undefined
            || changes.filePriority !== undefined;
        if (files) await this.setFiles(ids[0], changes);
    }

    async getCategories(): Promise<string[]> {
        const categories = await this.getJson("torrents/categories");
        return Object.keys(categories).sort((a, b) => a.localeCompare(b));
    }

    /** A torrent can only be put in a category the server knows */
    private async ensureCategory(category: string) {
        if (category === "" || (await this.getCategories()).includes(category)) return;
        await this.post("torrents/createCategory", { category, savePath: "" });
    }

    private async setSpeedLimit(
        endpoint: string, field: string, ids: TorrentId[], limited: boolean | undefined, limit: number | undefined,
    ) {
        if (limited === false) {
            await this.post(`torrents/${endpoint}`, { hashes: hashes(ids), limit: 0 });
        } else if (limit !== undefined) {
            // 0 is how the server spells "no limit", it would be turned off again without a word
            if (limited === true && !(limit > 0)) {
                throw new ApiError("A speed limit above 0 is needed to turn limiting on");
            }
            await this.post(`torrents/${endpoint}`, { hashes: hashes(ids), limit: limit * KB });
        } else {
            // turned on without a value: nothing to do for torrents that have one
            const unlimited = (await this.currentRawTorrents(ids)).filter((t) => !(t[field] > 0));
            if (unlimited.length > 0) throw new ApiError("A speed limit is needed to turn limiting on");
        }
    }

    /** All limits have to be sent together, so the ones that do not change are taken from the torrent */
    private async setShareLimits(torrent: Raw, changes: TorrentChanges) {
        const current = torrentFromRaw(torrent);
        const params: Params = {
            hashes: torrent.hash as string,
            ratioLimit: limitToRaw(
                changes.seedRatioMode ?? current.seedRatioMode,
                changes.seedRatioLimit ?? current.seedRatioLimit),
            seedingTimeLimit: torrent.seeding_time_limit ?? -2,
            inactiveSeedingTimeLimit: limitToRaw(
                changes.seedIdleMode ?? current.seedIdleMode,
                changes.seedIdleLimit ?? current.seedIdleLimit),
        };
        // required since API 2.12.0 and 2.15.3, ignored before
        params.shareLimitAction = torrent.share_limit_action ?? "Default";
        params.shareLimitsMode = torrent.share_limits_mode ?? "Default";
        await this.post("torrents/setShareLimits", params);
    }

    private async setFiles(id: TorrentId, changes: TorrentChanges) {
        const files = await this.getJson<Raw[]>("torrents/files", { hash: id });
        const priorityOf = (index: number) => files[index]?.priority as number | undefined;
        const setPriority = async (indexes: number[], priority: number) => {
            if (indexes.length === 0) return;
            await this.post("torrents/filePrio", { hash: id, id: indexes.join("|"), priority });
        };

        if (changes.filesUnwanted !== undefined) {
            await setPriority(changes.filesUnwanted, FilePriority.skip);
        }
        if (changes.filesWanted !== undefined) {
            // files that are wanted already keep their priority
            await setPriority(
                changes.filesWanted.filter((i) => priorityOf(i) === FilePriority.skip), FilePriority.normal);
        }
        if (changes.filePriority !== undefined) {
            // a priority can not be remembered for a file that is not downloaded
            await setPriority(
                changes.filePriority.indexes.filter((i) => priorityOf(i) !== FilePriority.skip),
                filePriorityToRaw(changes.filePriority.priority));
        }
    }

    async torrentAction(action: TorrentAction, ids: TorrentId[]) {
        const all = { hashes: hashes(ids) };
        // "resume" and "pause" were renamed in qBittorrent 5.0, which only
        // knows the new names: find out the version before picking one
        if (this.apiVersion === "" && (action === "start" || action === "stop")) await this.getSession();
        const renamed = this.apiAtLeast("2.11.0");
        switch (action) {
            case "start":
                await this.post("torrents/setForceStart", { ...all, value: false });
                await this.post(renamed ? "torrents/start" : "torrents/resume", all);
                break;
            case "startNow":
                await this.post("torrents/setForceStart", { ...all, value: true });
                break;
            case "stop":
                await this.post(renamed ? "torrents/stop" : "torrents/pause", all);
                break;
            case "verify":
                await this.post("torrents/recheck", all);
                break;
            case "reannounce":
                await this.post("torrents/reannounce", all);
                break;
            case "queueTop":
                await this.post("torrents/topPrio", all);
                break;
            case "queueBottom":
                await this.post("torrents/bottomPrio", all);
                break;
            case "queueUp":
                await this.post("torrents/increasePrio", all);
                break;
            case "queueDown":
                await this.post("torrents/decreasePrio", all);
                break;
        }
    }

    async removeTorrents(ids: TorrentId[], deleteData: boolean) {
        await this.post("torrents/delete", { hashes: hashes(ids), deleteFiles: deleteData });
    }

    async moveTorrents(ids: TorrentId[], location: string) {
        // the data is always moved along
        await this.post("torrents/setLocation", { hashes: hashes(ids), location });
    }

    async renamePath(id: TorrentId, path: string, name: string) {
        const files = await this.getJson<Raw[]>("torrents/files", { hash: id });
        const names = files.map((f) => (f.name as string).replace(/\\/g, "/"));
        const parent = path.includes("/") ? path.substring(0, path.lastIndexOf("/") + 1) : "";
        const newPath = parent + name;

        // The top level entry is how the torrent is called, unless there are
        // several: a torrent added without its folder has its files there.
        const topLevel = new Set(names.map((n) => n.split("/")[0]));
        const oneOfSeveral = topLevel.size > 1 && topLevel.has(path);
        if (parent === "" && !oneOfSeveral) {
            await this.post("torrents/rename", { hash: id, name });
        }
        if (names.includes(path)) {
            await this.post("torrents/renameFile", { hash: id, oldPath: path, newPath });
        } else if (names.some((n) => n.startsWith(path + "/"))) {
            await this.post("torrents/renameFolder", { hash: id, oldPath: path, newPath });
        } else if (parent !== "") {
            throw new ApiError(`${path} is not part of the torrent`);
        }
    }

    private async waitForTorrent(id: TorrentId): Promise<Raw | undefined> {
        // a torrent that was just added takes a moment to show up
        for (let attempt = 0; attempt < 10; attempt++) {
            const [torrent] = await this.getRawTorrents([id]);
            if (torrent !== undefined) return torrent;
            await sleep(300);
        }
        return undefined;
    }

    async addTorrent(params: AddTorrentParams): Promise<AddTorrentResult> {
        const expectedId = params.hash !== undefined && params.hash !== "" ? params.hash.toLowerCase() : undefined;
        const unwanted = params.unwanted ?? [];
        // files can only be deselected once the torrent is there, so it must not start before that
        const startLater = unwanted.length > 0 && expectedId !== undefined && !params.paused;
        const stopped = String(params.paused || startLater);

        const form = new FormData();
        if (params.metainfo !== undefined) {
            const bytes = new Uint8Array(Buffer.from(params.metainfo, "base64"));
            form.append("torrents", new Blob([bytes], { type: "application/x-bittorrent" }), "torrent.torrent");
        } else {
            form.append("urls", params.url ?? "");
        }
        if (params.downloadDir !== "") {
            form.append("savepath", params.downloadDir);
            // otherwise automatic torrent management puts it in the category's folder
            form.append("autoTMM", "false");
        }
        if (params.labels.length > 0) form.append("tags", params.labels.join(","));
        if (params.category !== undefined && params.category !== "") {
            await this.ensureCategory(params.category);
            form.append("category", params.category);
        }
        // "paused" was renamed to "stopped" in qBittorrent 5.0
        form.append("stopped", stopped);
        form.append("paused", stopped);
        form.append("sequentialDownload", String(params.sequential));

        const notAccepted = "The server did not accept the torrent, it may be invalid or already added";
        let text: string;
        try {
            text = (await (await this.call("POST", "torrents/add", form)).text()).trim();
        } catch (e) {
            // since API 2.14.0 a refusal is a 409 with counts in JSON, not a message
            if (e instanceof ApiError && e.message.startsWith("{")) throw new ApiError(notAccepted, { cause: e });
            throw e;
        }
        if (text === "Fails.") throw new ApiError(notAccepted);

        // The server's own id for it where it says (API 2.14.0), which is not
        // the hash worked out here for a torrent of the second version only
        const id = addedTorrentId(text) ?? expectedId;

        const added = id !== undefined ? await this.waitForTorrent(id) : undefined;
        if (added !== undefined && unwanted.length > 0) {
            await this.post("torrents/filePrio", { hash: id as string, id: unwanted.join("|"), priority: FilePriority.skip });
            if (startLater) await this.torrentAction("start", [id as string]);
        } else if (startLater) {
            // It was added stopped to deselect files first and then never
            // showed up. Start it if it is there after all, and say so.
            await this.torrentAction("start", [id as string]).catch(() => { });
            throw new ApiError(
                "The torrent was added, but it did not show up on the server in time: "
                + "all of its files are selected and it may be stopped");
        }

        return { outcome: "added", id, name: (added?.name ?? "") as string };
    }

    async addTrackers(id: TorrentId, tiers: string[][]) {
        const urls = tiers.flat();
        if (urls.length === 0) return;
        // trackers the torrent has already are skipped by the server
        await this.post("torrents/addTrackers", { hash: id, urls: urls.join("\n") });
    }

    async setTrackers(ids: TorrentId[], tiers: string[][]) {
        const wanted = tiers.flat();
        for (const id of ids) {
            const trackers = await this.getJson<Raw[]>("torrents/trackers", { hash: id });
            const current = trackers
                .map((t) => t.url as string)
                .filter((url) => !url.startsWith("** ["));
            const toRemove = current.filter((url) => !wanted.includes(url));
            const toAdd = wanted.filter((url) => !current.includes(url));
            if (toRemove.length > 0) {
                await this.post("torrents/removeTrackers", { hash: id, urls: toRemove.join("|") });
            }
            if (toAdd.length > 0) {
                await this.post("torrents/addTrackers", { hash: id, urls: toAdd.join("\n") });
            }
        }
    }

    async testPort(): Promise<boolean> {
        return await Promise.reject(new UnsupportedError("Testing the port"));
    }

    async updateBlocklist(): Promise<number> {
        return await Promise.reject(new UnsupportedError("A blocklist"));
    }

    async getBandwidthGroups(): Promise<BandwidthGroup[]> {
        return await Promise.resolve([]);
    }

    async setBandwidthGroup(): Promise<void> {
        await Promise.reject(new UnsupportedError("Bandwidth groups"));
    }
}

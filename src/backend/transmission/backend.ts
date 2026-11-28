/**
 * Torrent Remote - remote GUI for torrent daemons
 * Copyright (C) 2023  qu1ck (mail at qu1ck.org)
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
import { mergeTrackerLists } from "trutil";
import type { Backend } from "../backend";
import { ApiError, NoCapabilities } from "../backend";
import type { HttpSend } from "../http";
import { connectionHostname, httpError, httpSender } from "../http";
import type {
    AddTorrentParams, AddTorrentResult, BandwidthGroup, Capabilities, SessionChanges, SessionSettings,
    SessionState, SessionStatistics, Torrent, TorrentAction, TorrentChanges, TorrentDetails,
    TorrentField, TorrentId,
} from "../types";
import { SessionAllFields, SessionFields, TorrentAllFields } from "./fields";
import type { Raw } from "./mapping";
import {
    actionMethods, bandwidthGroupFromRaw, bandwidthGroupToRaw, capabilitiesFromRaw, changesToRaw,
    detailsFromRaw, rawFieldsFor, sessionChangesToRaw, sessionStateFromRaw, settingsFromRaw,
    statsFromRaw, tiersToTrackerList, torrentFromRaw, trackerListToTiers,
} from "./mapping";

const SESSION_HEADER = "X-Transmission-Session-Id";

export class TransmissionBackend implements Backend {
    readonly kind = "transmission";
    readonly hostname: string;
    capabilities: Capabilities = NoCapabilities;

    private readonly url: string;
    private readonly headers: Record<string, string>;
    private readonly send: HttpSend;
    /** session-get results merged over time, in Transmission's own names */
    private session: Raw = {};

    constructor(connection: ServerConnection, send?: HttpSend) {
        // The web build is served by the daemon, next to its rpc endpoint
        this.url = connection.url === "" ? "../rpc" : connection.url;
        this.headers = {
            "Content-Type": "application/json",
        };
        if (connection.username !== "" || connection.password !== "") {
            const auth = "Basic " + Buffer.from(connection.username + ":" + connection.password, "utf-8").toString("base64");
            this.headers.Authorization = auth;
        }
        this.hostname = connectionHostname(connection);
        this.send = send ?? httpSender(connection);
    }

    private async post(body: string): Promise<Response> {
        return await this.send({ url: this.url, method: "POST", headers: this.headers, body });
    }

    private async rpc(method: string, args?: Raw): Promise<Raw> {
        const body = JSON.stringify({ method, arguments: args });
        let response = await this.post(body);

        if (response.status === 409) {
            const sid = response.headers.get(SESSION_HEADER);
            if (sid == null) {
                throw new ApiError("Got 409 response without session id header");
            }
            this.headers[SESSION_HEADER] = sid;

            response = await this.post(body);
        }

        if (!response.ok) {
            console.log(response);
            throw httpError(response);
        }

        const responseJson = await response.json() as Raw;

        if (responseJson.result !== "success") {
            console.log("Full response with error:", responseJson);
            throw new ApiError(responseJson.result as string);
        }

        return (responseJson.arguments ?? {}) as Raw;
    }

    private get rpcVersion(): number {
        return (this.session["rpc-version"] ?? 0) as number;
    }

    private async fetchSession(fields: readonly string[]) {
        const session = await this.rpc("session-get", { fields });
        const knownVersion = this.session["rpc-version"] as number | undefined;
        this.session = fields === SessionAllFields ? session : { ...this.session, ...session };
        // keep the object stable between polls, the UI re-renders when it changes
        if (this.session["rpc-version"] !== knownVersion || this.capabilities === NoCapabilities) {
            this.capabilities = capabilitiesFromRaw(this.session);
        }
    }

    async getSession(): Promise<SessionState> {
        // everything on the first call, to learn the server's version
        await this.fetchSession(this.session["rpc-version"] === undefined ? SessionAllFields : SessionFields);
        return sessionStateFromRaw(this.session);
    }

    async getSettings(): Promise<SessionSettings> {
        await this.fetchSession(SessionAllFields);
        return settingsFromRaw(this.session);
    }

    async setSession(changes: SessionChanges) {
        await this.rpc("session-set", sessionChangesToRaw(changes));
    }

    async getSessionStats(): Promise<SessionStatistics> {
        return statsFromRaw(await this.rpc("session-stats"));
    }

    async getTorrents(fields: readonly TorrentField[]): Promise<Torrent[]> {
        const response = await this.rpc("torrent-get", { fields: rawFieldsFor(fields) });
        if (!Array.isArray(response.torrents)) {
            throw new ApiError("torrent-get response is not torrents");
        }
        return (response.torrents as Raw[]).map(torrentFromRaw);
    }

    private async getRawTorrent(id: TorrentId, fields: readonly string[]): Promise<Raw> {
        const response = await this.rpc("torrent-get", { fields, ids: [id] });
        const torrents = response.torrents as Raw[] | undefined;
        if (!Array.isArray(torrents) || torrents.length < 1) {
            throw new ApiError(`Torrent ${id} was not found`);
        }
        return torrents[0];
    }

    async getTorrentDetails(id: TorrentId): Promise<TorrentDetails> {
        return detailsFromRaw(await this.getRawTorrent(id, TorrentAllFields));
    }

    async setTorrents(ids: TorrentId[], changes: TorrentChanges) {
        await this.rpc("torrent-set", { ...changesToRaw(changes), ids });
    }

    async torrentAction(action: TorrentAction, ids: TorrentId[]) {
        await this.rpc(actionMethods[action], { ids });
    }

    async removeTorrents(ids: TorrentId[], deleteData: boolean) {
        await this.rpc("torrent-remove", { ids, "delete-local-data": deleteData });
    }

    async moveTorrents(ids: TorrentId[], location: string, move: boolean) {
        await this.rpc("torrent-set-location", { ids, location, move });
    }

    async renamePath(id: TorrentId, path: string, name: string) {
        await this.rpc("torrent-rename-path", { ids: [id], path, name });
    }

    async addTorrent(params: AddTorrentParams): Promise<AddTorrentResult> {
        const response = await this.rpc("torrent-add", {
            filename: params.url,
            metainfo: params.metainfo,
            "download-dir": params.downloadDir !== "" ? params.downloadDir : undefined,
            labels: params.labels,
            paused: params.paused,
            sequential_download: params.sequential,
            bandwidthPriority: params.priority,
            "files-unwanted": params.unwanted,
        });

        const duplicate = response["torrent-duplicate"] as Raw | undefined;
        const torrent = duplicate ?? response["torrent-added"] as Raw | undefined;
        if (torrent === undefined) {
            throw new ApiError("torrent-add response has no torrent");
        }
        return {
            outcome: duplicate !== undefined ? "duplicate" : "added",
            id: torrent.hashString,
            name: torrent.name,
        };
    }

    async addTrackers(id: TorrentId, tiers: string[][]) {
        if (this.rpcVersion < 17) {
            // no tiers to speak of before trackerList, the daemon skips duplicates
            await this.rpc("torrent-set", { ids: [id], trackerAdd: tiers.flat() });
            return;
        }
        const torrent = await this.getRawTorrent(id, ["trackerList"]);
        const merged = mergeTrackerLists(trackerListToTiers(torrent.trackerList as string), tiers);
        await this.rpc("torrent-set", { ids: [id], trackerList: tiersToTrackerList(merged) });
    }

    async setTrackers(ids: TorrentId[], tiers: string[][]) {
        if (this.rpcVersion >= 17) {
            await this.rpc("torrent-set", { ids, trackerList: tiersToTrackerList(tiers) });
            return;
        }
        // Older daemons only take additions and removals, by tracker id
        const wanted = tiers.flat();
        for (const id of ids) {
            const torrent = await this.getRawTorrent(id, ["trackerStats"]);
            const current = torrent.trackerStats as Raw[];
            const toAdd = wanted.filter((url) => !current.some((s) => s.announce === url));
            const toRemove = current.filter((s) => !wanted.includes(s.announce as string)).map((s) => s.id as number);
            await this.rpc("torrent-set", {
                ids: [id],
                trackerAdd: toAdd.length > 0 ? toAdd : undefined,
                trackerRemove: toRemove.length > 0 ? toRemove : undefined,
            });
        }
    }

    async testPort(): Promise<boolean> {
        const response = await this.rpc("port-test");
        return response["port-is-open"] === true;
    }

    async updateBlocklist(): Promise<number> {
        const response = await this.rpc("blocklist-update");
        return response["blocklist-size"] as number;
    }

    async getBandwidthGroups(): Promise<BandwidthGroup[]> {
        const response = await this.rpc("group-get");
        return ((response.group ?? []) as Raw[]).map(bandwidthGroupFromRaw);
    }

    async setBandwidthGroup(group: BandwidthGroup) {
        await this.rpc("group-set", bandwidthGroupToRaw(group));
    }

    async getCategories(): Promise<string[]> {
        return await Promise.resolve([]);
    }
}

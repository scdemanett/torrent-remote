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

import type {
    AddTorrentParams, AddTorrentResult, BackendKind, BandwidthGroup, Capabilities, SessionChanges,
    SessionSettings, SessionState, SessionStatistics, Torrent, TorrentAction, TorrentChanges,
    TorrentDetails, TorrentField, TorrentId,
} from "./types";

/**
 * A connection to one torrent daemon. Everything the UI does with a server
 * goes through this interface; to support another daemon, implement it and
 * register the class in ./index.ts.
 */
export interface Backend {
    readonly kind: BackendKind,
    /** Host the server is reached at, for display */
    readonly hostname: string,
    /**
     * What the server supports. Conservative defaults until the first
     * getSession() call has returned.
     */
    readonly capabilities: Capabilities,

    /** Polled regularly. The first call also finds out what the server supports. */
    getSession: () => Promise<SessionState>,
    getSettings: () => Promise<SessionSettings>,
    setSession: (changes: SessionChanges) => Promise<void>,
    getSessionStats: () => Promise<SessionStatistics>,

    /**
     * All torrents. Only the requested fields have to be filled in, the rest
     * may hold defaults; a backend is free to return more than was asked for.
     */
    getTorrents: (fields: readonly TorrentField[]) => Promise<Torrent[]>,
    getTorrentDetails: (id: TorrentId) => Promise<TorrentDetails>,

    setTorrents: (ids: TorrentId[], changes: TorrentChanges) => Promise<void>,
    torrentAction: (action: TorrentAction, ids: TorrentId[]) => Promise<void>,
    removeTorrents: (ids: TorrentId[], deleteData: boolean) => Promise<void>,
    /** @param move move the data too, otherwise only look for it in the new place */
    moveTorrents: (ids: TorrentId[], location: string, move: boolean) => Promise<void>,
    /** Renames the file or folder at `path` (relative to the torrent) to `name` */
    renamePath: (id: TorrentId, path: string, name: string) => Promise<void>,
    addTorrent: (params: AddTorrentParams) => Promise<AddTorrentResult>,

    /** Adds trackers the torrent does not have yet, tier by tier */
    addTrackers: (id: TorrentId, tiers: string[][]) => Promise<void>,
    /** Replaces the tracker list of the given torrents */
    setTrackers: (ids: TorrentId[], tiers: string[][]) => Promise<void>,

    /** Whether the peer port is reachable from outside */
    testPort: () => Promise<boolean>,
    /** Returns the new number of blocklist entries */
    updateBlocklist: () => Promise<number>,
    getBandwidthGroups: () => Promise<BandwidthGroup[]>,
    /** Names of the categories defined on the server, used or not */
    getCategories: () => Promise<string[]>,
    setBandwidthGroup: (group: BandwidthGroup) => Promise<void>,
}

/** Thrown for anything a backend's server does not support */
export class UnsupportedError extends Error {
    constructor(what: string) {
        super(`${what} is not supported by this server`);
    }
}

/** An error the server answered with, as opposed to a network failure */
export class ApiError extends Error { }

export const NoCapabilities: Capabilities = {
    renamePaths: false,
    labels: false,
    categories: false,
    labelsOnAdd: false,
    sequentialDownload: false,
    sequentialOnAdd: false,
    sequentialDefault: false,
    torrentPriority: false,
    bandwidthGroups: false,
    trackerTiers: false,
    multiTorrentTrackerEdit: false,
    peerLimitPerTorrent: false,
    honorsSessionLimits: false,
    seedIdleLimit: false,
    encryptionModes: [],
    sharedQueueSwitch: false,
    moveWithoutData: false,
    portTest: false,
    blocklist: false,
    sessionStatistics: false,
    settings: new Set(),
};

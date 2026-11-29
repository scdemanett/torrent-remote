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

/**
 * Translation between qBittorrent's WebUI API (v2) payloads and the app's own
 * model. Pure functions only, so they can be tested against recorded payloads.
 *
 * API reference: https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-(qBittorrent-5.0)
 * and WebAPI_Changelog.md in the qBittorrent repository.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { ApiError } from "../backend";
import type {
    Capabilities, Encryption, LimitMode, Peer, Priority, SessionChanges, SessionSettings, SessionState,
    SessionStatistics, Torrent, TorrentDetails, TorrentFile, TorrentStatus, Tracker,
} from "../types";

export type Raw = Record<string, any>;

/** [major, minor, patch] of a version like "2.11.4" or "v5.0.2" */
export function parseVersion(version: string): [number, number, number] {
    const parts = version.trim().replace(/^v/i, "").split(".").map((p) => parseInt(p, 10));
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

export function versionAtLeast(version: string, minimum: string): boolean {
    const a = parseVersion(version);
    const b = parseVersion(minimum);
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
}

/** The oldest WebUI API this backend works with, the one of qBittorrent 4.4 */
export const MinimumApiVersion = "2.8.3";

// "paused" was renamed to "stopped" in qBittorrent 5.0
const statuses: Record<string, TorrentStatus> = {
    error: "stopped",
    missingFiles: "stopped",
    pausedDL: "stopped",
    pausedUP: "stopped",
    stoppedDL: "stopped",
    stoppedUP: "stopped",
    queuedDL: "queuedToDownload",
    queuedUP: "queuedToSeed",
    checkingDL: "verifying",
    checkingUP: "verifying",
    checkingResumeData: "verifying",
    downloading: "downloading",
    stalledDL: "downloading",
    forcedDL: "downloading",
    metaDL: "downloading",
    forcedMetaDL: "downloading",
    allocating: "downloading",
    uploading: "seeding",
    stalledUP: "seeding",
    forcedUP: "seeding",
};

function statusFromRaw(t: Raw): TorrentStatus {
    const state = t.state as string;
    if (state === "moving") return t.progress >= 1 ? "seeding" : "downloading";
    return statuses[state] ?? "stopped";
}

function errorFromRaw(t: Raw): string {
    if (t.state === "missingFiles") return "Files are missing";
    // the reason is reported since API 2.17.0
    if (t.state === "error") return t.error !== undefined && t.error !== "" ? t.error : "Error";
    return "";
}

/** A value of 100 days stands for "unknown" */
const InfiniteEta = 8640000;

function etaFromRaw(t: Raw, status: TorrentStatus): number {
    const eta = (t.eta ?? InfiniteEta) as number;
    if (eta >= 0 && eta < InfiniteEta) return eta;
    return status === "downloading" ? -2 : -1;
}

function trackerHost(url: unknown): string {
    if (typeof url !== "string" || url === "") return "";
    try {
        return new URL(url).hostname;
    } catch {
        return "";
    }
}

/** Limits are -2 for the server's own, -1 for none, or the limit itself */
function limitMode(limit: unknown): LimitMode {
    if (limit === undefined || limit === -2) return "global";
    return (limit as number) < 0 ? "unlimited" : "custom";
}

function timestamp(value: unknown): number {
    return typeof value === "number" && value > 0 ? value : 0;
}

const KB = 1024;

function tagsFromRaw(tags: unknown): string[] {
    if (typeof tags !== "string") return [];
    return tags.split(",").map((t) => t.trim()).filter((t) => t !== "");
}

/**
 * The trackers of each torrent, by its hash, from the list sync/maindata
 * keeps the other way around: the torrents of each tracker.
 */
export function trackersByTorrent(trackers: ReadonlyMap<string, readonly string[]>): Map<string, string[]> {
    const result = new Map<string, string[]>();
    for (const [url, hashes] of trackers) {
        for (const hash of hashes) {
            const urls = result.get(hash);
            if (urls === undefined) result.set(hash, [url]);
            else urls.push(url);
        }
    }
    return result;
}

/**
 * The host shown as the torrent's tracker. The torrent names the first
 * tracker that works right now and none when no announce has succeeded, as
 * for a stopped torrent after a restart; then it is the first of the
 * trackers it has, in alphabetical order so that it stays the same one.
 */
function mainTrackerHost(tracker: unknown, trackers: readonly string[] | undefined): string {
    const working = trackerHost(tracker);
    if (working !== "" || trackers === undefined) return working;
    return trackers.map(trackerHost).filter((host) => host !== "").sort()[0] ?? "";
}

/**
 * One entry of torrents/info
 *
 * @param trackers the urls of all its trackers, when they are known
 */
export function torrentFromRaw(t: Raw, trackers?: readonly string[]): Torrent {
    const status = statusFromRaw(t);
    const errorText = errorFromRaw(t);
    // reported directly by qBittorrent 5, told from the state before that
    const hasMetadata = typeof t.has_metadata === "boolean"
        ? t.has_metadata
        : t.state !== "metaDL" && t.state !== "forcedMetaDL";
    const ratioLimit = (t.ratio_limit ?? -2) as number;
    const idleLimit = (t.inactive_seeding_time_limit ?? -2) as number;

    return {
        id: (t.hash as string).toLowerCase(),
        numericId: -1,
        name: t.name ?? "",
        status,
        hasMetadata,
        sequential: t.seq_dl === true,
        hasError: errorText !== "" || t.has_tracker_error === true,
        errorText,
        downloadDir: ((t.save_path ?? "") as string).replaceAll("\\", "/"),
        // the content may have been renamed or added without its top folder
        contentPath: ((t.content_path ?? "") as string).replaceAll("\\", "/"),
        labels: tagsFromRaw(t.tags),
        category: t.category ?? "",
        magnetLink: t.magnet_uri ?? "",
        isPrivate: (t.private ?? t.isPrivate) === true,

        totalSize: Math.max(t.total_size ?? 0, 0),
        sizeWhenDone: Math.max(t.size ?? 0, 0),
        leftUntilDone: t.amount_left ?? 0,
        haveValid: t.completed ?? 0,
        downloadedEver: t.downloaded ?? 0,
        uploadedEver: t.uploaded ?? 0,
        corruptEver: t.total_wasted ?? 0,
        percentDone: t.progress ?? 0,
        recheckProgress: status === "verifying" ? t.progress ?? 0 : 0,
        metadataPercentComplete: hasMetadata ? 1 : 0,
        uploadRatio: t.ratio ?? 0,

        rateDownload: t.dlspeed ?? 0,
        rateUpload: t.upspeed ?? 0,
        eta: etaFromRaw(t, status),

        addedDate: timestamp(t.added_on),
        doneDate: timestamp(t.completion_on),
        activityDate: timestamp(t.last_activity),
        dateCreated: timestamp(t.creation_date),
        secondsDownloading: Math.max((t.time_active ?? 0) - (t.seeding_time ?? 0), 0),
        secondsSeeding: t.seeding_time ?? 0,

        peersSendingToUs: t.num_seeds ?? 0,
        peersGettingFromUs: t.num_leechs ?? 0,
        seedsTotal: t.num_complete ?? -1,
        peersTotal: t.num_incomplete ?? -1,

        mainTracker: mainTrackerHost(t.tracker, trackers),
        trackerStatus: "",
        trackerDownloads: -1,

        // 0 or less when queueing is off or the torrent is not queued
        queuePosition: t.priority > 0 ? t.priority : -1,
        priority: 0,
        bandwidthGroup: "",
        fileCount: -1,
        // pieces are part of the list since qBittorrent 5, of the details before that
        pieceCount: t.pieces_num ?? -1,
        pieceSize: t.piece_size ?? 0,

        downloadLimited: t.dl_limit > 0,
        downloadLimit: t.dl_limit > 0 ? Math.round(t.dl_limit / KB) : 0,
        uploadLimited: t.up_limit > 0,
        uploadLimit: t.up_limit > 0 ? Math.round(t.up_limit / KB) : 0,
        peerLimit: t.connections_limit ?? -1,
        honorsSessionLimits: true,
        seedRatioMode: limitMode(ratioLimit),
        seedRatioLimit: ratioLimit >= 0 ? ratioLimit : Math.max(t.max_ratio ?? 0, 0),
        seedIdleMode: limitMode(idleLimit),
        seedIdleLimit: idleLimit >= 0 ? idleLimit : Math.max(t.max_inactive_seeding_time ?? 0, 0),
    };
}

// torrents/trackers status values
const TrackerDisabled = 0;
const TrackerNotContacted = 1;
const TrackerWorking = 2;
const TrackerUpdating = 3;

function trackerStatus(tracker: Raw): string {
    switch (tracker.status) {
        case TrackerDisabled: return "Disabled";
        case TrackerNotContacted: return "";
        case TrackerWorking: return "Working";
        case TrackerUpdating: return "Updating";
        // not working, tracker error, unreachable
        default: return tracker.msg !== undefined && tracker.msg !== "" ? tracker.msg : "Not working";
    }
}

/** DHT, PeX and LSD are listed among the trackers as "** [DHT] **" and so on */
function isRealTracker(tracker: Raw): boolean {
    return typeof tracker.url === "string" && !tracker.url.startsWith("** [");
}

export function trackersFromRaw(trackers: Raw[]): Tracker[] {
    return trackers.filter(isRealTracker).map((tracker) => ({
        id: tracker.url,
        announce: tracker.url,
        tier: typeof tracker.tier === "number" && tracker.tier >= 0 ? tracker.tier : 0,
        status: trackerStatus(tracker),
        nextAnnounceTime: tracker.status === TrackerWorking ? timestamp(tracker.next_announce) : 0,
        seeders: tracker.num_seeds ?? -1,
        leechers: tracker.num_leeches ?? -1,
        downloads: tracker.num_downloaded ?? -1,
    }));
}

/** File priorities: 0 do not download, 1 normal, 6 high, 7 maximal */
export const FilePriority = {
    skip: 0,
    normal: 1,
    high: 6,
} as const;

export function filePriorityToRaw(priority: Priority): number {
    // there is nothing below normal
    return priority > 0 ? FilePriority.high : FilePriority.normal;
}

export function filesFromRaw(files: Raw[]): TorrentFile[] {
    return files.map((file) => ({
        name: (file.name as string).replace(/\\/g, "/"),
        length: file.size,
        bytesCompleted: Math.round((file.size as number) * ((file.progress ?? 0) as number)),
        wanted: file.priority !== FilePriority.skip,
        priority: file.priority >= FilePriority.high ? 1 : 0,
    }));
}

/** torrents/pieceStates gives 0 (missing), 1 (downloading) or 2 (have) per piece */
export function piecesFromRaw(states: number[]): Uint8Array {
    const pieces = new Uint8Array(Math.ceil(states.length / 8));
    states.forEach((state, index) => {
        if (state === 2) pieces[index >> 3] |= 0b10000000 >> (index % 8);
    });
    return pieces;
}

// Flag meanings are the ones of libtorrent / uTorrent, see the peer list tooltip in qBittorrent
const statusFlagStrings: Record<string, string> = {
    D: "downloading",
    d: "can download from",
    U: "uploading",
    u: "can upload to",
    O: "optimistic",
    S: "snubbed",
    K: "not interested",
    "?": "peer not interested",
};

function peerSource(flags: string): string {
    if (flags.includes("X")) return "PEX";
    if (flags.includes("H")) return "DHT";
    if (flags.includes("L")) return "LSD";
    return "Tracker";
}

/** The "peers" object of sync/torrentPeers, keyed by "ip:port" */
export function peersFromRaw(peers: Record<string, Raw>): Peer[] {
    return Object.entries(peers).map(([key, peer]) => {
        const flags = (peer.flags ?? "") as string;
        const status = [...flags.matchAll(/[DdUuOSK?]/g)].map((s) => statusFlagStrings[s[0]]);
        const countryCode = peer.country_code as string | undefined;
        return {
            id: key,
            address: peer.ip ?? "",
            port: peer.port ?? 0,
            client: peer.client ?? "",
            flags,
            progress: peer.progress ?? 0,
            rateToClient: peer.dl_speed ?? 0,
            rateToPeer: peer.up_speed ?? 0,
            encrypted: flags.includes("E"),
            source: peerSource(flags),
            incoming: flags.includes("I"),
            protocol: peer.connection === "BT" ? "TCP" : (peer.connection ?? ""),
            status: status.join(", "),
            // only filled in when the server resolves peer countries
            countryIso: countryCode !== undefined && countryCode !== "" ? countryCode.toUpperCase() : undefined,
            countryName: peer.country !== undefined && peer.country !== "" ? peer.country : undefined,
        };
    });
}

export interface RawDetails {
    info: Raw,
    properties: Raw,
    trackers: Raw[],
    files: Raw[],
    pieceStates: number[],
    peers: Record<string, Raw>,
}

export function detailsFromRaw(raw: RawDetails): TorrentDetails {
    const trackers = trackersFromRaw(raw.trackers);
    const torrent = torrentFromRaw(raw.info, trackers.map((t) => t.announce));
    const stopped = torrent.status === "stopped";
    const downloads = trackers.map((t) => t.downloads).filter((d) => d >= 0);
    const { properties } = raw;

    return {
        ...torrent,
        dateCreated: timestamp(properties.creation_date) || torrent.dateCreated,
        corruptEver: properties.total_wasted ?? torrent.corruptEver,
        // -1 stands for what is not known, as for a torrent without its metadata
        pieceCount: Math.max(properties.pieces_num ?? torrent.pieceCount, 0),
        pieceSize: Math.max(properties.piece_size ?? torrent.pieceSize, 0),
        fileCount: raw.files.length,
        peerLimit: properties.nb_connections_limit ?? torrent.peerLimit,
        trackerStatus: stopped || trackers.length === 0 ? "" : trackers[0].status,
        trackerDownloads: stopped || downloads.length === 0 ? -1 : downloads.reduce((a, b) => a + b, 0),
        comment: properties.comment ?? "",
        creator: properties.created_by ?? "",
        files: filesFromRaw(raw.files),
        trackers,
        peers: peersFromRaw(raw.peers),
        pieces: piecesFromRaw(raw.pieceStates),
    };
}

/** The limit a per torrent setting is sent as: -2 the server's own, -1 none */
export function limitToRaw(mode: LimitMode, limit: number): number {
    if (mode === "global") return -2;
    if (mode === "unlimited") return -1;
    return limit;
}

// app/preferences "encryption": 0 prefer, 1 force on, 2 force off
const encryptions: readonly Encryption[] = ["preferred", "required", "disabled"];

function speedLimit(bytesPerSecond: unknown): number {
    return typeof bytesPerSecond === "number" && bytesPerSecond > 0 ? Math.round(bytesPerSecond / KB) : 0;
}

/**
 * @param preferences app/preferences
 * @param serverState the server_state of sync/maindata
 */
export function sessionStateFromRaw(version: string, apiVersion: string, preferences: Raw, serverState: Raw): SessionState {
    return {
        version: `qBittorrent ${version}`,
        unsupported: versionAtLeast(apiVersion, MinimumApiVersion)
            ? undefined
            : "qBittorrent version 4.4 or higher is required.",
        altSpeedEnabled: serverState.use_alt_speed_limits === true,
        altSpeedDown: speedLimit(preferences.alt_dl_limit),
        altSpeedUp: speedLimit(preferences.alt_up_limit),
        speedLimitDownEnabled: preferences.dl_limit > 0,
        speedLimitDown: speedLimit(preferences.dl_limit),
        speedLimitUpEnabled: preferences.up_limit > 0,
        speedLimitUp: speedLimit(preferences.up_limit),
        freeSpace: serverState.free_space_on_disk ?? 0,
        seedRatioLimit: preferences.max_ratio_enabled === true ? preferences.max_ratio ?? 0 : 0,
        // the server state follows changes made elsewhere, the preferences are only read now and then
        queueing: (serverState.queueing ?? preferences.queueing_enabled) === true,
    };
}

/** Settings this backend reads and writes; the settings dialog hides the others */
const supportedSettings: ReadonlyArray<keyof SessionSettings> = [
    "altSpeedEnabled", "altSpeedDown", "altSpeedUp",
    "speedLimitDownEnabled", "speedLimitDown", "speedLimitUpEnabled", "speedLimitUp",
    "downloadDir", "startAddedTorrents", "renamePartialFiles", "incompleteDirEnabled", "incompleteDir",
    "seedRatioLimited", "seedRatioLimit", "idleSeedingLimitEnabled", "idleSeedingLimit",
    "peerPort", "peerPortRandomOnStart", "portForwardingEnabled", "encryption",
    "peerLimitGlobal", "peerLimitPerTorrent", "pexEnabled", "dhtEnabled", "lpdEnabled",
    "downloadQueueEnabled", "downloadQueueSize", "seedQueueEnabled", "seedQueueSize", "queueStalledEnabled",
];

export function settingsFromRaw(version: string, apiVersion: string, preferences: Raw, serverState: Raw): SessionSettings {
    const p = preferences;
    // "start_paused_enabled" was renamed in qBittorrent 5.0
    const addStopped = (p.add_stopped_enabled ?? p.start_paused_enabled) === true;

    return {
        ...sessionStateFromRaw(version, apiVersion, preferences, serverState),

        downloadDir: ((p.save_path ?? "") as string).replaceAll("\\", "/"),
        startAddedTorrents: !addStopped,
        sequentialDownload: false,
        renamePartialFiles: p.incomplete_files_ext === true,
        incompleteDirEnabled: p.temp_path_enabled === true,
        incompleteDir: ((p.temp_path ?? "") as string).replaceAll("\\", "/"),
        seedRatioLimited: p.max_ratio_enabled === true,
        idleSeedingLimitEnabled: p.max_inactive_seeding_time_enabled === true,
        idleSeedingLimit: Math.max(p.max_inactive_seeding_time ?? 0, 0),
        cacheSizeMb: 0,

        peerPort: p.listen_port ?? 0,
        peerPortRandomOnStart: p.random_port === true,
        portForwardingEnabled: p.upnp === true,
        encryption: encryptions[p.encryption as number] ?? "preferred",
        peerLimitGlobal: p.max_connec ?? 0,
        peerLimitPerTorrent: p.max_connec_per_torrent ?? 0,
        pexEnabled: p.pex === true,
        dhtEnabled: p.dht === true,
        lpdEnabled: p.lsd === true,
        utpEnabled: false,
        blocklistEnabled: false,
        blocklistUrl: "",
        blocklistSize: 0,

        altSpeedTimeEnabled: false,
        altSpeedTimeBegin: 0,
        altSpeedTimeEnd: 0,
        altSpeedTimeDay: 0,

        // one switch turns queueing on for downloads and uploads alike
        downloadQueueEnabled: p.queueing_enabled === true,
        downloadQueueSize: p.max_active_downloads ?? 0,
        seedQueueEnabled: p.queueing_enabled === true,
        seedQueueSize: p.max_active_uploads ?? 0,
        queueStalledEnabled: p.dont_count_slow_torrents === true,
        queueStalledMinutes: 0,
    };
}

/**
 * The app/setPreferences payload for the given changes. Alternative speed
 * mode is not a preference, see altSpeedEnabled in the backend.
 *
 * @param preferences the current app/preferences, to tell which names this version uses
 */
export function sessionChangesToRaw(changes: SessionChanges, preferences: Raw): Raw {
    const raw: Raw = {};
    const set = <K extends keyof SessionChanges>(key: K, name: string, convert?: (value: NonNullable<SessionChanges[K]>) => unknown) => {
        const value = changes[key];
        if (value !== undefined) raw[name] = convert !== undefined ? convert(value as NonNullable<SessionChanges[K]>) : value;
    };
    const limit = (enabled: boolean | undefined, value: number | undefined, current: unknown) => {
        if (enabled === false) return 0;
        // turned on without a new value: keep what is there
        const bytes = value !== undefined ? value * KB : current;
        // 0 is how the server spells "no limit", it would be turned off again without a word
        if (enabled === true && !((bytes as number) > 0)) {
            throw new ApiError("A speed limit above 0 is needed to turn limiting on");
        }
        return bytes;
    };

    if (changes.speedLimitDownEnabled !== undefined || changes.speedLimitDown !== undefined) {
        const enabled = changes.speedLimitDownEnabled ?? preferences.dl_limit > 0;
        raw.dl_limit = limit(enabled, changes.speedLimitDown, preferences.dl_limit);
    }
    if (changes.speedLimitUpEnabled !== undefined || changes.speedLimitUp !== undefined) {
        const enabled = changes.speedLimitUpEnabled ?? preferences.up_limit > 0;
        raw.up_limit = limit(enabled, changes.speedLimitUp, preferences.up_limit);
    }
    set("altSpeedDown", "alt_dl_limit", (v) => v * KB);
    set("altSpeedUp", "alt_up_limit", (v) => v * KB);

    set("downloadDir", "save_path");
    set("startAddedTorrents",
        "add_stopped_enabled" in preferences ? "add_stopped_enabled" : "start_paused_enabled",
        (v) => !v);
    set("renamePartialFiles", "incomplete_files_ext");
    set("incompleteDirEnabled", "temp_path_enabled");
    set("incompleteDir", "temp_path");

    // Older versions only look at the value when the switch is sent along,
    // newer ones take the value on its own; sending both suits either.
    if (changes.seedRatioLimited === false) {
        raw.max_ratio_enabled = false;
    } else if (changes.seedRatioLimited === true || changes.seedRatioLimit !== undefined) {
        raw.max_ratio_enabled = true;
        raw.max_ratio = changes.seedRatioLimit ?? Math.max(preferences.max_ratio ?? 0, 0);
    }
    if (changes.idleSeedingLimitEnabled === false) {
        raw.max_inactive_seeding_time_enabled = false;
    } else if (changes.idleSeedingLimitEnabled === true || changes.idleSeedingLimit !== undefined) {
        raw.max_inactive_seeding_time_enabled = true;
        raw.max_inactive_seeding_time = changes.idleSeedingLimit ?? Math.max(preferences.max_inactive_seeding_time ?? 0, 0);
    }

    set("peerPort", "listen_port");
    set("peerPortRandomOnStart", "random_port");
    set("portForwardingEnabled", "upnp");
    set("encryption", "encryption", (v) => encryptions.indexOf(v));
    set("peerLimitGlobal", "max_connec");
    set("peerLimitPerTorrent", "max_connec_per_torrent");
    set("pexEnabled", "pex");
    set("dhtEnabled", "dht");
    set("lpdEnabled", "lsd");

    if (changes.downloadQueueEnabled !== undefined || changes.seedQueueEnabled !== undefined) {
        // One switch for both: the settings dialog sends the two together,
        // so follow the one that differs from what the server has now.
        const current = preferences.queueing_enabled === true;
        const wanted = [changes.downloadQueueEnabled, changes.seedQueueEnabled].filter((v) => v !== undefined);
        raw.queueing_enabled = wanted.find((v) => v !== current) ?? current;
    }
    set("downloadQueueSize", "max_active_downloads");
    set("seedQueueSize", "max_active_uploads");
    set("queueStalledEnabled", "dont_count_slow_torrents");

    return raw;
}

export function capabilitiesFromRaw(apiVersion: string): Capabilities {
    return {
        renamePaths: true,
        // labels are qBittorrent's tags
        labels: true,
        categories: true,
        labelsOnAdd: true,
        sequentialDownload: true,
        sequentialOnAdd: true,
        sequentialDefault: false,
        torrentPriority: false,
        bandwidthGroups: false,
        trackerTiers: false,
        multiTorrentTrackerEdit: true,
        peerLimitPerTorrent: false,
        honorsSessionLimits: false,
        // the inactive seeding time limit came with qBittorrent 4.6
        seedIdleLimit: versionAtLeast(apiVersion, "2.9.2"),
        // named and ordered as in the server's own options
        encryptionModes: [
            { value: "preferred", label: "Allow encryption" },
            { value: "required", label: "Require encryption" },
            { value: "disabled", label: "Disable encryption" },
        ],
        sharedQueueSwitch: true,
        moveWithoutData: false,
        portTest: false,
        blocklist: false,
        sessionStatistics: true,
        settings: new Set(supportedSettings),
    };
}

/** @param serverState the server_state of sync/maindata */
export function statsFromRaw(serverState: Raw): SessionStatistics {
    return {
        current: {
            downloadedBytes: serverState.dl_info_data ?? 0,
            uploadedBytes: serverState.up_info_data ?? 0,
            filesAdded: -1,
            sessionCount: 1,
            secondsActive: 0,
        },
        cumulative: {
            downloadedBytes: serverState.alltime_dl ?? 0,
            uploadedBytes: serverState.alltime_ul ?? 0,
            filesAdded: -1,
            sessionCount: 1,
            secondsActive: 0,
        },
    };
}

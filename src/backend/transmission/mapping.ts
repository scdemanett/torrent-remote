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

/**
 * Translation between Transmission's RPC payloads and the app's own model.
 * Pure functions only, so they can be tested against recorded payloads.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { Buffer } from "buffer";
import type {
    BandwidthGroup, Capabilities, Encryption, LimitMode, Peer, Priority, SessionChanges, SessionSettings,
    SessionState, SessionStatEntry, SessionStatistics, Torrent, TorrentAction, TorrentChanges,
    TorrentDetails, TorrentField, TorrentFile, TorrentStatus, Tracker,
} from "../types";
import { LimitModes } from "../types";
import type { TorrentFieldsType } from "./fields";
import { TorrentMinimumFields, TrStatus } from "./fields";

export type Raw = Record<string, any>;

const statuses: readonly TorrentStatus[] = [
    "stopped",
    "queuedToVerify",
    "verifying",
    "queuedToDownload",
    "downloading",
    "queuedToSeed",
    "seeding",
];

/** Which Transmission fields each field of the model is made from */
const fieldSources: Record<TorrentField, readonly TorrentFieldsType[]> = {
    id: ["hashString"],
    numericId: ["id"],
    name: ["name"],
    status: ["status"],
    hasMetadata: ["pieceCount"],
    sequential: ["sequential_download"],
    hasError: ["error", "errorString", "trackerStats", "status"],
    errorText: ["error", "errorString", "trackerStats", "status"],
    downloadDir: ["downloadDir"],
    contentPath: [],
    labels: ["labels"],
    category: [],
    magnetLink: ["magnetLink"],
    isPrivate: ["isPrivate"],
    totalSize: ["totalSize"],
    sizeWhenDone: ["sizeWhenDone"],
    leftUntilDone: ["leftUntilDone"],
    haveValid: ["haveValid"],
    downloadedEver: ["downloadedEver"],
    uploadedEver: ["uploadedEver"],
    corruptEver: ["corruptEver"],
    percentDone: ["percentDone"],
    recheckProgress: ["recheckProgress"],
    metadataPercentComplete: ["metadataPercentComplete"],
    uploadRatio: ["uploadRatio"],
    rateDownload: ["rateDownload"],
    rateUpload: ["rateUpload"],
    eta: ["eta"],
    addedDate: ["addedDate"],
    doneDate: ["doneDate"],
    activityDate: ["activityDate"],
    dateCreated: ["dateCreated"],
    secondsDownloading: ["secondsDownloading"],
    secondsSeeding: ["secondsSeeding"],
    peersSendingToUs: ["peersSendingToUs"],
    peersGettingFromUs: ["peersGettingFromUs"],
    seedsTotal: ["trackerStats"],
    peersTotal: ["trackerStats"],
    mainTracker: ["trackerStats"],
    trackerStatus: ["trackerStats", "status"],
    trackerDownloads: ["trackerStats", "status"],
    queuePosition: ["queuePosition"],
    priority: ["bandwidthPriority"],
    bandwidthGroup: ["group"],
    fileCount: ["file-count"],
    pieceCount: ["pieceCount"],
    pieceSize: ["pieceSize"],
    downloadLimited: ["downloadLimited"],
    downloadLimit: ["downloadLimit"],
    uploadLimited: ["uploadLimited"],
    uploadLimit: ["uploadLimit"],
    peerLimit: ["peer-limit"],
    honorsSessionLimits: ["honorsSessionLimits"],
    seedRatioMode: ["seedRatioMode"],
    seedRatioLimit: ["seedRatioLimit"],
    seedIdleMode: ["seedIdleMode"],
    seedIdleLimit: ["seedIdleLimit"],
};

/** The Transmission fields to request for the given fields of the model */
export function rawFieldsFor(fields: readonly TorrentField[]): TorrentFieldsType[] {
    const set = new Set<TorrentFieldsType>(TorrentMinimumFields);
    for (const field of fields) {
        fieldSources[field].forEach((f) => set.add(f));
    }
    return Array.from(set).sort();
}

function getTorrentError(t: Raw): string {
    let torrentError: string = t.errorString ?? "";
    let trackerError = "";
    let noTrackerError = false;

    for (const trackerStat of (t.trackerStats ?? [])) {
        if (trackerStat.isBackup as boolean) {
            continue;
        }
        let err = "";
        if (trackerStat.hasAnnounced as boolean && !(trackerStat.lastAnnounceSucceeded as boolean)) {
            err = trackerStat.lastAnnounceResult as string;
        }
        if (err === "" || err === "Success") {
            noTrackerError = true;
        } else if (trackerError === "") {
            // If the torrent error string is equal to some tracker error string,
            // then igonore the global error string
            if (err === torrentError) torrentError = "";
            trackerError = `Tracker: ${err}`;
        }
    }

    if (noTrackerError || t.status === TrStatus.stopped) {
        return torrentError;
    } else {
        return trackerError;
    }
}

function trackerAnnounceState(tracker: Raw): string {
    if (tracker.announceState === 3) return "Updating";
    if (tracker.hasAnnounced as boolean) {
        if (tracker.lastAnnounceSucceeded as boolean) return "Working";
        if (tracker.lastAnnounceResult === "Success") return "Working";
        return tracker.lastAnnounceResult;
    }
    return "";
}

const portRe = /:\d+$/;
const httpRe = /^https?:\/\//;

/** Transmission 4 reports "host:port", older versions "http://host:port" */
function mainTrackerHost(trackers: Raw[]): string {
    if (trackers.length === 0) return "";
    return (trackers[0].host as string).replace(portRe, "").replace(httpRe, "");
}

function trackerDownloads(trackers: Raw[], stopped: boolean): number {
    if (stopped || trackers.length === 0) return -1;
    const counts = trackers.map((t) => t.downloadCount as number);
    if (counts.reduce((a, b) => Math.max(a, b), -1) === -1) return -1;
    return counts.reduce((total, current) => total + Math.max(current, 0), 0);
}

function maxOver(trackers: Raw[], field: string): number {
    let result = trackers.length > 0 ? 0 : -1;
    for (const tracker of trackers) {
        result = Math.max(result, tracker[field] as number);
    }
    return result;
}

function limitMode(mode: unknown): LimitMode {
    return LimitModes[mode as number] ?? "global";
}

export function torrentFromRaw(t: Raw): Torrent {
    const trackers: Raw[] = t.trackerStats ?? [];
    const stopped = t.status === TrStatus.stopped;
    const errorText = getTorrentError(t);

    return {
        id: t.hashString ?? "",
        numericId: t.id ?? -1,
        name: t.name ?? "",
        status: statuses[t.status as number] ?? "stopped",
        hasMetadata: t.pieceCount !== 0,
        sequential: t.sequential_download === true,
        hasError: (t.error !== undefined && t.error > 0) || errorText !== "",
        errorText,
        downloadDir: ((t.downloadDir ?? "") as string).replaceAll("\\", "/"),
        contentPath: "",
        labels: t.labels ?? [],
        category: "",
        magnetLink: t.magnetLink ?? "",
        isPrivate: t.isPrivate === true,

        totalSize: t.totalSize ?? 0,
        sizeWhenDone: t.sizeWhenDone ?? 0,
        leftUntilDone: t.leftUntilDone ?? 0,
        haveValid: t.haveValid ?? 0,
        downloadedEver: t.downloadedEver ?? 0,
        uploadedEver: t.uploadedEver ?? 0,
        corruptEver: t.corruptEver ?? 0,
        percentDone: t.percentDone ?? 0,
        recheckProgress: t.recheckProgress ?? 0,
        metadataPercentComplete: t.metadataPercentComplete ?? 0,
        uploadRatio: t.uploadRatio ?? 0,

        rateDownload: t.rateDownload ?? 0,
        rateUpload: t.rateUpload ?? 0,
        eta: t.eta ?? -1,

        addedDate: t.addedDate ?? 0,
        doneDate: t.doneDate ?? 0,
        activityDate: t.activityDate ?? 0,
        dateCreated: t.dateCreated ?? 0,
        secondsDownloading: t.secondsDownloading ?? 0,
        secondsSeeding: t.secondsSeeding ?? 0,

        peersSendingToUs: t.peersSendingToUs ?? 0,
        peersGettingFromUs: t.peersGettingFromUs ?? 0,
        seedsTotal: maxOver(trackers, "seederCount"),
        peersTotal: maxOver(trackers, "leecherCount"),

        mainTracker: mainTrackerHost(trackers),
        trackerStatus: (stopped || trackers.length === 0) ? "" : trackerAnnounceState(trackers[0]),
        trackerDownloads: trackerDownloads(trackers, stopped),

        queuePosition: t.queuePosition ?? -1,
        priority: (t.bandwidthPriority ?? 0) as Priority,
        bandwidthGroup: t.group ?? "",
        fileCount: t["file-count"] ?? -1,
        pieceCount: t.pieceCount ?? 0,
        pieceSize: t.pieceSize ?? 0,

        downloadLimited: t.downloadLimited === true,
        downloadLimit: t.downloadLimit ?? 0,
        uploadLimited: t.uploadLimited === true,
        uploadLimit: t.uploadLimit ?? 0,
        peerLimit: t["peer-limit"] ?? t.maxConnectedPeers ?? -1,
        honorsSessionLimits: t.honorsSessionLimits === true,
        seedRatioMode: limitMode(t.seedRatioMode),
        seedRatioLimit: t.seedRatioLimit ?? 0,
        seedIdleMode: limitMode(t.seedIdleMode),
        seedIdleLimit: t.seedIdleLimit ?? 0,
    };
}

function trackerFromRaw(tracker: Raw): Tracker {
    return {
        id: String(tracker.id),
        announce: tracker.announce,
        tier: tracker.tier ?? 0,
        status: trackerAnnounceState(tracker),
        // 1 is "waiting for the next announce", the only state with a meaningful time
        nextAnnounceTime: tracker.announceState === 1 ? tracker.nextAnnounceTime : 0,
        seeders: tracker.seederCount ?? -1,
        leechers: tracker.leecherCount ?? -1,
        downloads: tracker.downloadCount ?? -1,
    };
}

// Flag meanings: https://github.com/transmission/transmission/blob/main/docs/Peer-Status-Text.md

const statusFlagStrings = {
    O: "optimistic",
    D: "downloading",
    d: "can download from",
    U: "uploading",
    u: "can upload to",
    K: "not interested",
    "?": "peer not interested",
} as const;

function peerFromRaw(peer: Raw): Peer {
    const flags = (peer.flagStr ?? "") as string;

    const status = [...flags.matchAll(/[ODdUuK?]/g)].map(
        (s) => statusFlagStrings[s[0] as keyof (typeof statusFlagStrings)]);

    return {
        // peer_id is available since Transmission 4.1.0
        id: peer.peer_id ?? `${peer.address as string}:${peer.port as number}`,
        address: peer.address,
        port: peer.port,
        client: peer.clientName ?? "",
        flags,
        progress: peer.progress ?? 0,
        rateToClient: peer.rateToClient ?? 0,
        rateToPeer: peer.rateToPeer ?? 0,
        encrypted: flags.includes("E"),
        source: flags.includes("X")
            ? "PEX"
            : flags.includes("H")
                ? "DHT"
                : "Tracker",
        incoming: flags.includes("I"),
        protocol: flags.includes("T") ? "µTP" : "TCP",
        status: status.join(", "),
    };
}

function filesFromRaw(t: Raw): TorrentFile[] {
    const stats: Raw[] = t.fileStats ?? [];
    return ((t.files ?? []) as Raw[]).map((file, index) => ({
        name: (file.name as string).replace(/\\/g, "/"),
        length: file.length,
        bytesCompleted: stats[index]?.bytesCompleted ?? file.bytesCompleted ?? 0,
        wanted: stats[index]?.wanted !== false,
        priority: (stats[index]?.priority ?? 0) as Priority,
    }));
}

export function detailsFromRaw(t: Raw): TorrentDetails {
    return {
        ...torrentFromRaw(t),
        comment: t.comment ?? "",
        creator: t.creator ?? "",
        files: filesFromRaw(t),
        trackers: ((t.trackerStats ?? []) as Raw[]).map(trackerFromRaw),
        peers: ((t.peers ?? []) as Raw[]).map(peerFromRaw),
        pieces: new Uint8Array(Buffer.from((t.pieces ?? "") as string, "base64")),
    };
}

const priorityFields = new Map<Priority, string>([
    [-1, "priority-low"],
    [0, "priority-normal"],
    [1, "priority-high"],
]);

/** Arguments of a torrent-set call */
export function changesToRaw(changes: TorrentChanges): Raw {
    const raw: Raw = {
        bandwidthPriority: changes.priority,
        labels: changes.labels,
        sequential_download: changes.sequential,
        group: changes.bandwidthGroup,
        downloadLimited: changes.downloadLimited,
        downloadLimit: changes.downloadLimit,
        uploadLimited: changes.uploadLimited,
        uploadLimit: changes.uploadLimit,
        "peer-limit": changes.peerLimit,
        honorsSessionLimits: changes.honorsSessionLimits,
        seedRatioMode: changes.seedRatioMode === undefined ? undefined : LimitModes.indexOf(changes.seedRatioMode),
        seedRatioLimit: changes.seedRatioLimit,
        seedIdleMode: changes.seedIdleMode === undefined ? undefined : LimitModes.indexOf(changes.seedIdleMode),
        seedIdleLimit: changes.seedIdleLimit,
        "files-wanted": changes.filesWanted,
        "files-unwanted": changes.filesUnwanted,
    };
    if (changes.filePriority !== undefined) {
        raw[priorityFields.get(changes.filePriority.priority) as string] = changes.filePriority.indexes;
    }
    for (const key of Object.keys(raw)) {
        if (raw[key] === undefined) delete raw[key];
    }
    return raw;
}

export const actionMethods: Record<TorrentAction, string> = {
    start: "torrent-start",
    startNow: "torrent-start-now",
    stop: "torrent-stop",
    verify: "torrent-verify",
    reannounce: "torrent-reannounce",
    queueTop: "queue-move-top",
    queueBottom: "queue-move-bottom",
    queueUp: "queue-move-up",
    queueDown: "queue-move-down",
};

type SettingKey = Exclude<keyof SessionSettings, "version" | "unsupported" | "freeSpace" | "queueing">;

const settingNames: Record<SettingKey, string> = {
    altSpeedEnabled: "alt-speed-enabled",
    altSpeedDown: "alt-speed-down",
    altSpeedUp: "alt-speed-up",
    speedLimitDownEnabled: "speed-limit-down-enabled",
    speedLimitDown: "speed-limit-down",
    speedLimitUpEnabled: "speed-limit-up-enabled",
    speedLimitUp: "speed-limit-up",
    seedRatioLimit: "seedRatioLimit",

    downloadDir: "download-dir",
    startAddedTorrents: "start-added-torrents",
    sequentialDownload: "sequential_download",
    renamePartialFiles: "rename-partial-files",
    incompleteDirEnabled: "incomplete-dir-enabled",
    incompleteDir: "incomplete-dir",
    seedRatioLimited: "seedRatioLimited",
    idleSeedingLimitEnabled: "idle-seeding-limit-enabled",
    idleSeedingLimit: "idle-seeding-limit",
    cacheSizeMb: "cache-size-mb",

    peerPort: "peer-port",
    peerPortRandomOnStart: "peer-port-random-on-start",
    portForwardingEnabled: "port-forwarding-enabled",
    encryption: "encryption",
    peerLimitGlobal: "peer-limit-global",
    peerLimitPerTorrent: "peer-limit-per-torrent",
    pexEnabled: "pex-enabled",
    dhtEnabled: "dht-enabled",
    lpdEnabled: "lpd-enabled",
    utpEnabled: "utp-enabled",
    blocklistEnabled: "blocklist-enabled",
    blocklistUrl: "blocklist-url",
    blocklistSize: "blocklist-size",

    altSpeedTimeEnabled: "alt-speed-time-enabled",
    altSpeedTimeBegin: "alt-speed-time-begin",
    altSpeedTimeEnd: "alt-speed-time-end",
    altSpeedTimeDay: "alt-speed-time-day",

    downloadQueueEnabled: "download-queue-enabled",
    downloadQueueSize: "download-queue-size",
    seedQueueEnabled: "seed-queue-enabled",
    seedQueueSize: "seed-queue-size",
    queueStalledEnabled: "queue-stalled-enabled",
    queueStalledMinutes: "queue-stalled-minutes",
};

/** What is shown instead of the UI for servers that can not be worked with */
function unsupportedReason(session: Raw): string | undefined {
    const rpcVersion = session["rpc-version"] as number | undefined;
    if (rpcVersion === undefined) return "Server does not appear to be transmission daemon";
    if (rpcVersion < 14) return "Transmission version 2.40 or higher is required.";
    return undefined;
}

export function sessionStateFromRaw(session: Raw): SessionState {
    return {
        version: session.version ?? "",
        unsupported: unsupportedReason(session),
        altSpeedEnabled: session["alt-speed-enabled"] === true,
        altSpeedDown: session["alt-speed-down"] ?? 0,
        altSpeedUp: session["alt-speed-up"] ?? 0,
        speedLimitDownEnabled: session["speed-limit-down-enabled"] === true,
        speedLimitDown: session["speed-limit-down"] ?? 0,
        speedLimitUpEnabled: session["speed-limit-up-enabled"] === true,
        speedLimitUp: session["speed-limit-up"] ?? 0,
        freeSpace: session["download-dir-free-space"] ?? 0,
        seedRatioLimit: session.seedRatioLimit ?? 0,
        // every torrent has a queue position, whether the queues are limited or not
        queueing: true,
    };
}

export function settingsFromRaw(session: Raw): SessionSettings {
    const bool = (key: SettingKey) => session[settingNames[key]] === true;
    const num = (key: SettingKey) => (session[settingNames[key]] ?? 0) as number;
    const str = (key: SettingKey) => (session[settingNames[key]] ?? "") as string;

    return {
        ...sessionStateFromRaw(session),

        downloadDir: str("downloadDir"),
        startAddedTorrents: bool("startAddedTorrents"),
        sequentialDownload: bool("sequentialDownload"),
        renamePartialFiles: bool("renamePartialFiles"),
        incompleteDirEnabled: bool("incompleteDirEnabled"),
        incompleteDir: str("incompleteDir"),
        seedRatioLimited: bool("seedRatioLimited"),
        idleSeedingLimitEnabled: bool("idleSeedingLimitEnabled"),
        idleSeedingLimit: num("idleSeedingLimit"),
        cacheSizeMb: num("cacheSizeMb"),

        peerPort: num("peerPort"),
        peerPortRandomOnStart: bool("peerPortRandomOnStart"),
        portForwardingEnabled: bool("portForwardingEnabled"),
        encryption: (session.encryption ?? "preferred") as Encryption,
        peerLimitGlobal: num("peerLimitGlobal"),
        peerLimitPerTorrent: num("peerLimitPerTorrent"),
        pexEnabled: bool("pexEnabled"),
        dhtEnabled: bool("dhtEnabled"),
        lpdEnabled: bool("lpdEnabled"),
        utpEnabled: bool("utpEnabled"),
        blocklistEnabled: bool("blocklistEnabled"),
        blocklistUrl: str("blocklistUrl"),
        blocklistSize: num("blocklistSize"),

        altSpeedTimeEnabled: bool("altSpeedTimeEnabled"),
        altSpeedTimeBegin: num("altSpeedTimeBegin"),
        altSpeedTimeEnd: num("altSpeedTimeEnd"),
        altSpeedTimeDay: num("altSpeedTimeDay"),

        downloadQueueEnabled: bool("downloadQueueEnabled"),
        downloadQueueSize: num("downloadQueueSize"),
        seedQueueEnabled: bool("seedQueueEnabled"),
        seedQueueSize: num("seedQueueSize"),
        queueStalledEnabled: bool("queueStalledEnabled"),
        queueStalledMinutes: num("queueStalledMinutes"),
    };
}

/** Arguments of a session-set call */
export function sessionChangesToRaw(changes: SessionChanges): Raw {
    const raw: Raw = {};
    for (const [key, value] of Object.entries(changes)) {
        const name = settingNames[key as SettingKey] as string | undefined;
        if (name !== undefined && name !== "blocklist-size" && value !== undefined) raw[name] = value;
    }
    return raw;
}

export function capabilitiesFromRaw(session: Raw): Capabilities {
    const rpc = (session["rpc-version"] ?? 0) as number;
    const settings = new Set<keyof SessionSettings>(Object.keys(settingNames) as SettingKey[]);
    if (rpc < 18) settings.delete("sequentialDownload");

    return {
        renamePaths: rpc >= 15,
        labels: rpc >= 16,
        categories: false,
        labelsOnAdd: rpc >= 17,
        sequentialDownload: rpc >= 18,
        sequentialOnAdd: rpc >= 18,
        sequentialDefault: rpc >= 18,
        torrentPriority: true,
        bandwidthGroups: rpc >= 17,
        trackerTiers: rpc >= 17,
        multiTorrentTrackerEdit: rpc >= 17,
        peerLimitPerTorrent: true,
        honorsSessionLimits: true,
        seedIdleLimit: true,
        encryptionModes: [
            { value: "tolerated", label: "tolerated" },
            { value: "preferred", label: "preferred" },
            { value: "required", label: "required" },
        ],
        sharedQueueSwitch: false,
        moveWithoutData: true,
        portTest: true,
        blocklist: true,
        sessionStatistics: true,
        settings,
    };
}

function statEntryFromRaw(entry: Raw): SessionStatEntry {
    return {
        uploadedBytes: entry.uploadedBytes ?? 0,
        downloadedBytes: entry.downloadedBytes ?? 0,
        filesAdded: entry.filesAdded ?? -1,
        sessionCount: entry.sessionCount ?? 1,
        secondsActive: entry.secondsActive ?? 0,
    };
}

export function statsFromRaw(stats: Raw): SessionStatistics {
    return {
        current: statEntryFromRaw(stats["current-stats"] ?? {}),
        cumulative: statEntryFromRaw(stats["cumulative-stats"] ?? {}),
    };
}

export function bandwidthGroupFromRaw(group: Raw): BandwidthGroup {
    return {
        name: group.name,
        honorsSessionLimits: group.honorsSessionLimits === true,
        speedLimitDownEnabled: group["speed-limit-down-enabled"] === true,
        speedLimitDown: group["speed-limit-down"] ?? 0,
        speedLimitUpEnabled: group["speed-limit-up-enabled"] === true,
        speedLimitUp: group["speed-limit-up"] ?? 0,
    };
}

export function bandwidthGroupToRaw(group: BandwidthGroup): Raw {
    return {
        name: group.name,
        honorsSessionLimits: group.honorsSessionLimits,
        "speed-limit-down-enabled": group.speedLimitDownEnabled,
        "speed-limit-down": group.speedLimitDown,
        "speed-limit-up-enabled": group.speedLimitUpEnabled,
        "speed-limit-up": group.speedLimitUp,
    };
}

/** Transmission's text form of a tracker list: one URL per line, a blank line between tiers */
export function tiersToTrackerList(tiers: string[][]): string {
    return tiers.map((tier) => tier.join("\n")).join("\n\n");
}

export function trackerListToTiers(list: string): string[][] {
    return list.split("\n\n").map((tier) => tier.split("\n").filter((s) => s !== ""));
}

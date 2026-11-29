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
 * The data model the UI works with. It belongs to no particular torrent
 * daemon: each backend (see ./backend.ts) translates its own API to and from
 * these types.
 *
 * Conventions:
 *  - sizes are bytes, transfer rates are bytes per second
 *  - speed limits are kB/s, the unit they are entered in
 *  - timestamps are unix seconds, 0 when there is none
 *  - durations are seconds unless the name says otherwise
 *  - counts that the server does not know are -1
 */

import type { PaletteColorRef } from "palette";

export type BackendKind = "transmission" | "qbittorrent";

export const BackendNames: Record<BackendKind, string> = {
    transmission: "Transmission",
    qbittorrent: "qBittorrent",
};

/** What each daemon calls the free form labels of a torrent, the UI uses the same word */
export const LabelNames: Record<BackendKind, { one: string, many: string }> = {
    transmission: { one: "label", many: "labels" },
    qbittorrent: { one: "tag", many: "tags" },
};

/** The torrent's info hash, lower case hex. Stable across daemon restarts. */
export type TorrentId = string;

export type TorrentStatus =
    | "stopped"
    | "queuedToVerify"
    | "verifying"
    | "queuedToDownload"
    | "downloading"
    | "queuedToSeed"
    | "seeding";

export const StatusStrings: Record<TorrentStatus, string> = {
    stopped: "Stopped",
    queuedToVerify: "Waiting",
    verifying: "Verifying",
    queuedToDownload: "Waiting",
    downloading: "Downloading",
    queuedToSeed: "Waiting",
    seeding: "Seeding",
};

/** Priority of a torrent or of a file inside it */
export type Priority = -1 | 0 | 1;

export const Priorities = {
    low: -1,
    normal: 0,
    high: 1,
} as const;

export const PriorityStrings = new Map<Priority, string>([
    [-1, "Low"],
    [0, "Normal"],
    [1, "High"],
]);

export const PriorityColors = new Map<Priority, PaletteColorRef>([
    [-1, "yellow.6"],
    [0, "teal"],
    [1, "orange.7"],
]);

/** Whether a per torrent seeding limit follows the server's, its own, or none */
export type LimitMode = "global" | "custom" | "unlimited";

export const LimitModes: readonly LimitMode[] = ["global", "custom", "unlimited"];

export interface Torrent {
    id: TorrentId,
    /** The server's own number for the torrent, -1 if it has none */
    numericId: number,
    name: string,
    status: TorrentStatus,
    /** false while a magnet link is still fetching its metadata */
    hasMetadata: boolean,
    sequential: boolean,
    hasError: boolean,
    /** Error to show for the torrent, "" if there is none worth showing */
    errorText: string,
    /** Always with forward slashes */
    downloadDir: string,
    /**
     * Where the torrent's content is on the server: the folder of a multi file
     * torrent, the file itself otherwise. "" when the server does not say,
     * the content is then in downloadDir under the torrent's name.
     */
    contentPath: string,
    labels: string[],
    /** The one category the torrent is in, "" if none or the server has no categories */
    category: string,
    magnetLink: string,
    isPrivate: boolean,

    totalSize: number,
    sizeWhenDone: number,
    leftUntilDone: number,
    haveValid: number,
    downloadedEver: number,
    uploadedEver: number,
    corruptEver: number,
    /** 0..1 */
    percentDone: number,
    /** 0..1 */
    recheckProgress: number,
    /** 0..1 */
    metadataPercentComplete: number,
    uploadRatio: number,

    rateDownload: number,
    rateUpload: number,
    /** seconds, -1 when not applicable, any other negative value when unknown */
    eta: number,

    addedDate: number,
    doneDate: number,
    activityDate: number,
    dateCreated: number,
    secondsDownloading: number,
    secondsSeeding: number,

    peersSendingToUs: number,
    peersGettingFromUs: number,
    seedsTotal: number,
    peersTotal: number,

    /**
     * Host of the torrent's first tracker, "" if there are none. The query
     * layer turns this into the name shown to the user.
     */
    mainTracker: string,
    trackerStatus: string,
    trackerDownloads: number,

    queuePosition: number,
    priority: Priority,
    bandwidthGroup: string,
    fileCount: number,
    pieceCount: number,
    pieceSize: number,

    downloadLimited: boolean,
    downloadLimit: number,
    uploadLimited: boolean,
    uploadLimit: number,
    /** Maximum number of connected peers, -1 if the server has no such limit */
    peerLimit: number,
    honorsSessionLimits: boolean,
    seedRatioMode: LimitMode,
    seedRatioLimit: number,
    seedIdleMode: LimitMode,
    /** minutes */
    seedIdleLimit: number,
}

export type TorrentField = keyof Torrent;

export interface TorrentFile {
    /** Path inside the torrent, with forward slashes */
    name: string,
    length: number,
    bytesCompleted: number,
    wanted: boolean,
    priority: Priority,
}

export interface Tracker {
    id: string,
    announce: string,
    tier: number,
    /** "Working", "Updating", an error message, or "" before the first announce */
    status: string,
    /** 0 when no announce is scheduled */
    nextAnnounceTime: number,
    seeders: number,
    leechers: number,
    downloads: number,
}

export interface Peer {
    id: string,
    address: string,
    port: number,
    client: string,
    /** The server's own flag letters, shown as is */
    flags: string,
    /** 0..1 */
    progress: number,
    rateToClient: number,
    rateToPeer: number,
    encrypted: boolean,
    /** How the peer was found: "Tracker", "DHT", "PEX"... */
    source: string,
    incoming: boolean,
    /** "TCP", "µTP"... */
    protocol: string,
    status: string,
    countryIso?: string,
    countryName?: string,
}

export interface TorrentDetails extends Torrent {
    comment: string,
    creator: string,
    files: TorrentFile[],
    trackers: Tracker[],
    peers: Peer[],
    /** One bit per piece, most significant bit first */
    pieces: Uint8Array,
}

/** Changes that can be applied to one or more torrents */
export interface TorrentChanges {
    priority?: Priority,
    labels?: string[],
    /** "" takes the torrent out of its category */
    category?: string,
    sequential?: boolean,
    bandwidthGroup?: string,
    downloadLimited?: boolean,
    downloadLimit?: number,
    uploadLimited?: boolean,
    uploadLimit?: number,
    peerLimit?: number,
    honorsSessionLimits?: boolean,
    seedRatioMode?: LimitMode,
    seedRatioLimit?: number,
    seedIdleMode?: LimitMode,
    seedIdleLimit?: number,
    /** Indexes of files to download */
    filesWanted?: number[],
    /** Indexes of files to skip */
    filesUnwanted?: number[],
    filePriority?: { indexes: number[], priority: Priority },
}

export type TorrentAction =
    | "start"
    | "startNow"
    | "stop"
    | "verify"
    | "reannounce"
    | "queueTop"
    | "queueBottom"
    | "queueUp"
    | "queueDown";

export interface AddTorrentParams {
    /** Magnet link or URL of a .torrent file */
    url?: string,
    /** Contents of a .torrent file, base64 encoded */
    metainfo?: string,
    /** The torrent's info hash when it is known, some servers do not report it back */
    hash?: string,
    /** "" for the server's default */
    downloadDir: string,
    labels: string[],
    category?: string,
    paused: boolean,
    sequential: boolean,
    priority: Priority,
    /** Indexes of files to skip */
    unwanted?: number[],
}

export interface AddTorrentResult {
    outcome: "added" | "duplicate",
    /** Undefined when the server does not report which torrent it was */
    id?: TorrentId,
    name: string,
}

/**
 * "tolerated" still takes encrypted connections when the peer insists,
 * "disabled" takes none. A server has one or the other, see `encryptionModes`.
 */
export type Encryption = "required" | "preferred" | "tolerated" | "disabled";

/** A choice for encryption under the name the server's own interface gives it */
export interface EncryptionMode {
    value: Encryption,
    label: string,
}

/** The part of the server's state that is polled along with the torrent list */
export interface SessionState {
    /** Shown in the status bar, e.g. "4.0.6 (38c164933e)" */
    version: string,
    /** Set when the server is too old to work with; shown instead of the UI */
    unsupported?: string,
    altSpeedEnabled: boolean,
    altSpeedDown: number,
    altSpeedUp: number,
    speedLimitDownEnabled: boolean,
    speedLimitDown: number,
    speedLimitUpEnabled: boolean,
    speedLimitUp: number,
    /** Free space in the default download directory, bytes */
    freeSpace: number,
    /** Default seed ratio limit, used to scale ratio progress bars */
    seedRatioLimit: number,
    /** false when the server does not queue torrents, so there are no positions to show or change */
    queueing: boolean,
}

/** Server settings. Which of them a backend supports is in its capabilities. */
export interface SessionSettings extends SessionState {
    downloadDir: string,
    startAddedTorrents: boolean,
    sequentialDownload: boolean,
    renamePartialFiles: boolean,
    incompleteDirEnabled: boolean,
    incompleteDir: string,
    seedRatioLimited: boolean,
    idleSeedingLimitEnabled: boolean,
    /** minutes */
    idleSeedingLimit: number,
    cacheSizeMb: number,

    peerPort: number,
    peerPortRandomOnStart: boolean,
    portForwardingEnabled: boolean,
    encryption: Encryption,
    peerLimitGlobal: number,
    peerLimitPerTorrent: number,
    pexEnabled: boolean,
    dhtEnabled: boolean,
    lpdEnabled: boolean,
    utpEnabled: boolean,
    blocklistEnabled: boolean,
    blocklistUrl: string,
    blocklistSize: number,

    altSpeedTimeEnabled: boolean,
    /** minutes after midnight */
    altSpeedTimeBegin: number,
    /** minutes after midnight */
    altSpeedTimeEnd: number,
    /** Bit mask of week days, bit 0 is Sunday */
    altSpeedTimeDay: number,

    downloadQueueEnabled: boolean,
    downloadQueueSize: number,
    seedQueueEnabled: boolean,
    seedQueueSize: number,
    queueStalledEnabled: boolean,
    queueStalledMinutes: number,
}

export type SessionChanges =
    Partial<Omit<SessionSettings, "version" | "unsupported" | "freeSpace" | "blocklistSize" | "queueing">>;

export interface SessionStatEntry {
    uploadedBytes: number,
    downloadedBytes: number,
    /** -1 if the server does not count them */
    filesAdded: number,
    sessionCount: number,
    secondsActive: number,
}

export interface SessionStatistics {
    current: SessionStatEntry,
    cumulative: SessionStatEntry,
}

export interface BandwidthGroup {
    name: string,
    honorsSessionLimits: boolean,
    speedLimitDownEnabled: boolean,
    speedLimitDown: number,
    speedLimitUpEnabled: boolean,
    speedLimitUp: number,
}

/**
 * What a server can do. Known once the session has been fetched, the UI
 * hides or disables whatever is not supported.
 */
export interface Capabilities {
    /** Rename the torrent and the files and folders inside it */
    renamePaths: boolean,
    labels: boolean,
    /** Torrents can be put in a category, one each, besides their labels */
    categories: boolean,
    /** Labels can be given when a torrent is added */
    labelsOnAdd: boolean,
    sequentialDownload: boolean,
    /** Sequential download can be chosen when a torrent is added */
    sequentialOnAdd: boolean,
    /** Sequential download has a server wide default */
    sequentialDefault: boolean,
    torrentPriority: boolean,
    bandwidthGroups: boolean,
    /** Trackers are arranged in tiers and can be edited as such */
    trackerTiers: boolean,
    /** The tracker list of several torrents can be replaced at once */
    multiTorrentTrackerEdit: boolean,
    peerLimitPerTorrent: boolean,
    honorsSessionLimits: boolean,
    seedIdleLimit: boolean,
    /** The choices the server has for encrypting peer connections, in the order they are offered */
    encryptionModes: readonly EncryptionMode[],
    /** One switch turns the queue on for downloading and seeding alike, each still has its own size */
    sharedQueueSwitch: boolean,
    /** "Move" can also just point the torrent at data that is already there */
    moveWithoutData: boolean,
    portTest: boolean,
    blocklist: boolean,
    sessionStatistics: boolean,
    /** Settings the server has, by name. Others are hidden in the settings dialog. */
    settings: ReadonlySet<keyof SessionSettings>,
}

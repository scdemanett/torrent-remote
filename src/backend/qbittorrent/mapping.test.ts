import { describe, expect, it } from "vitest";
import {
    capabilitiesFromRaw, detailsFromRaw, filePriorityToRaw, limitToRaw, piecesFromRaw, sessionChangesToRaw,
    sessionStateFromRaw, settingsFromRaw, statsFromRaw, torrentFromRaw, trackersByTorrent, trackersFromRaw,
    versionAtLeast,
} from "./mapping";
import {
    files, infoTorrent, peers, preferences, properties, seedingTorrent, serverState, trackers,
} from "test/fixtures/qbittorrent";

function torrent(overrides: Record<string, unknown> = {}) {
    return torrentFromRaw(infoTorrent(overrides));
}

describe("versions", () => {
    it("compares versions numerically", () => {
        expect(versionAtLeast("2.11.2", "2.9.2")).toBe(true);
        expect(versionAtLeast("2.9.2", "2.9.2")).toBe(true);
        expect(versionAtLeast("2.8.19", "2.9.2")).toBe(false);
        expect(versionAtLeast("v5.0.2", "4.6")).toBe(true);
    });
});

describe("torrentFromRaw", () => {
    it("identifies torrents by lower case hash", () => {
        expect(torrent().id).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        expect(torrent().numericId).toBe(-1);
    });

    it("maps states of qBittorrent 4 and 5 alike", () => {
        const status = (state: string, progress = 0.5) => torrent({ state, progress }).status;
        expect(["pausedDL", "pausedUP", "stoppedDL", "stoppedUP", "error", "missingFiles", "unknown"].map((s) => status(s)))
            .toEqual(Array(7).fill("stopped"));
        expect(["downloading", "stalledDL", "forcedDL", "metaDL", "forcedMetaDL", "allocating"].map((s) => status(s)))
            .toEqual(Array(6).fill("downloading"));
        expect(["uploading", "stalledUP", "forcedUP"].map((s) => status(s))).toEqual(Array(3).fill("seeding"));
        expect(["checkingDL", "checkingUP", "checkingResumeData"].map((s) => status(s)))
            .toEqual(Array(3).fill("verifying"));
        expect(status("queuedDL")).toBe("queuedToDownload");
        expect(status("queuedUP")).toBe("queuedToSeed");
        expect(status("moving", 0.5)).toBe("downloading");
        expect(status("moving", 1)).toBe("seeding");
    });

    it("knows a magnet link that is still fetching metadata", () => {
        expect(torrent().hasMetadata).toBe(true);
        expect(torrent({ state: "metaDL" })).toMatchObject({ hasMetadata: false, metadataPercentComplete: 0 });
    });

    it("reports errors", () => {
        expect(torrent()).toMatchObject({ hasError: false, errorText: "" });
        expect(torrent({ state: "missingFiles" })).toMatchObject({ hasError: true, errorText: "Files are missing" });
        expect(torrent({ state: "error" }).errorText).toBe("Error");
        expect(torrent({ state: "error", error: "Disk full" }).errorText).toBe("Disk full");
        expect(torrent({ has_tracker_error: true })).toMatchObject({ hasError: true, errorText: "" });
    });

    it("keeps the category apart from the tags", () => {
        expect(torrent().category).toBe("Linux ISOs");
        expect(torrent({ category: "" }).category).toBe("");
        expect(capabilitiesFromRaw("2.11.2").categories).toBe(true);
    });

    it("turns tags into labels and normalizes the path", () => {
        expect(torrent().labels).toEqual(["linux", "iso"]);
        expect(torrent({ tags: "" }).labels).toEqual([]);
        expect(torrent().downloadDir).toBe("D:/Downloads/linux");
    });

    it("maps sizes, speeds and peers", () => {
        expect(torrent()).toMatchObject({
            totalSize: 4194304000,
            sizeWhenDone: 4194304000,
            leftUntilDone: 2097152000,
            haveValid: 2097152000,
            percentDone: 0.5,
            rateDownload: 1048576,
            rateUpload: 2048,
            peersSendingToUs: 4,
            peersGettingFromUs: 1,
            seedsTotal: 40,
            peersTotal: 3,
            mainTracker: "tracker.example.org",
            secondsDownloading: 600,
            queuePosition: 2,
        });
    });

    it("treats the 100 day eta as unknown", () => {
        expect(torrent().eta).toBe(2000);
        expect(torrent({ eta: 8640000 }).eta).toBe(-2);
        expect(torrent({ eta: 8640000, state: "stalledUP" }).eta).toBe(-1);
    });

    it("has no dates or queue position where the server reports none", () => {
        expect(torrent()).toMatchObject({ doneDate: 0, addedDate: 1700000000 });
        expect(torrent({ priority: 0 }).queuePosition).toBe(-1);
        expect(torrent({ tracker: "" }).mainTracker).toBe("");
    });

    it("converts speed limits from bytes and reads the seeding limits", () => {
        expect(torrent()).toMatchObject({
            downloadLimited: false,
            downloadLimit: 0,
            uploadLimited: true,
            uploadLimit: 500,
            seedRatioMode: "global",
            seedRatioLimit: 2,
            seedIdleMode: "global",
            seedIdleLimit: 30,
        });
        expect(torrent({ ratio_limit: 1.5, inactive_seeding_time_limit: -1 })).toMatchObject({
            seedRatioMode: "custom", seedRatioLimit: 1.5, seedIdleMode: "unlimited",
        });
    });
});

describe("a torrent as a live qBittorrent 5 lists it", () => {
    const t = torrentFromRaw(seedingTorrent());

    it("is a seeding torrent in its category, without tags", () => {
        expect(t).toMatchObject({
            id: "8f70ffcf37b80e26076fe50843672ec0a3e45345",
            status: "seeding",
            hasMetadata: true,
            hasError: false,
            category: "Uploads",
            labels: [],
            isPrivate: true,
            downloadDir: "D:/Torrent Uploads",
            contentPath: "D:/Torrent Uploads/Some Artist - Some Album (2016) [FLAC]",
            mainTracker: "tracker.example.org",
            percentDone: 1,
            leftUntilDone: 0,
        });
    });

    it("has no eta, queue position or limits where the server has none", () => {
        expect(t).toMatchObject({
            eta: -1,
            queuePosition: -1,
            downloadLimited: false,
            uploadLimited: false,
            seedRatioMode: "global",
            seedRatioLimit: 0,
            seedIdleMode: "global",
            seedIdleLimit: 0,
        });
    });

    it("takes pieces, creation date and peer limit from the list", () => {
        expect(t).toMatchObject({
            pieceCount: 691,
            pieceSize: 262144,
            dateCreated: 1480902838,
            corruptEver: 0,
            peerLimit: 206,
            seedsTotal: 4,
            peersTotal: 0,
        });
    });

    it("copes with the odd values", () => {
        // seeding time can exceed the time the torrent was active
        expect(t.secondsDownloading).toBe(0);
        expect(t.secondsSeeding).toBe(154814301);
        // dates that are not known come as -1 or another negative number
        expect(torrentFromRaw(seedingTorrent({ creation_date: -1, last_activity: -8, completion_on: -1 })))
            .toMatchObject({ dateCreated: 0, activityDate: 0, doneDate: 0 });
    });

    it("trusts has_metadata over the state", () => {
        expect(torrentFromRaw(seedingTorrent({ has_metadata: false })).hasMetadata).toBe(false);
        expect(torrentFromRaw(seedingTorrent({ state: "stoppedUP" })).status).toBe("stopped");
    });
});

describe("the tracker a torrent is listed under", () => {
    const urls = ["https://tracker.example.org/announce", "udp://open.example.net:1337/announce", "not a url"];

    it("is the one that works right now", () => {
        expect(torrentFromRaw(infoTorrent({ tracker: "udp://open.example.net:1337/announce" }), urls).mainTracker)
            .toBe("open.example.net");
    });

    it("is one of those it has when none works, always the same one", () => {
        // a stopped torrent after a restart names no tracker
        expect(torrentFromRaw(infoTorrent({ tracker: "" }), urls).mainTracker).toBe("open.example.net");
        expect(torrentFromRaw(infoTorrent({ tracker: "" }), [...urls].reverse()).mainTracker).toBe("open.example.net");
    });

    it("is none for a torrent without trackers", () => {
        expect(torrentFromRaw(infoTorrent({ tracker: "" }), []).mainTracker).toBe("");
        expect(torrentFromRaw(infoTorrent({ tracker: "" })).mainTracker).toBe("");
    });

    it("turns the server's list of torrents by tracker around", () => {
        const byTorrent = trackersByTorrent(new Map([["http://a/announce", ["11", "22"]], ["http://b/announce", ["22"]]]));
        expect(byTorrent.get("11")).toEqual(["http://a/announce"]);
        expect(byTorrent.get("22")).toEqual(["http://a/announce", "http://b/announce"]);
        expect(byTorrent.get("33")).toBeUndefined();
    });
});

describe("details of a torrent without its metadata", () => {
    it("have no pieces rather than a negative number of them", () => {
        const details = detailsFromRaw({
            info: infoTorrent({ state: "metaDL", tracker: "" }),
            properties: { pieces_num: -1, piece_size: -1 },
            trackers: [{ url: "** [DHT] **", status: 2 }, { url: "https://tracker.example.org/announce", status: 1 }],
            files: [],
            pieceStates: [],
            peers: {},
        });
        expect(details.pieceCount).toBe(0);
        expect(details.pieceSize).toBe(0);
        expect(details.mainTracker).toBe("tracker.example.org");
    });
});

describe("details", () => {
    const details = detailsFromRaw({
        info: infoTorrent(),
        properties: properties(),
        trackers: trackers(),
        files: files(),
        pieceStates: [2, 2, 1, 0, 0, 0, 0, 0, 2, 0, 0, 0],
        peers: peers(),
    });

    it("adds what only the properties know", () => {
        expect(details).toMatchObject({
            comment: "a comment",
            creator: "mktorrent",
            dateCreated: 1690000000,
            pieceCount: 12,
            pieceSize: 4194304,
            corruptEver: 4096,
            fileCount: 4,
            peerLimit: 100,
        });
    });

    it("leaves DHT, PeX and LSD out of the trackers", () => {
        expect(details.trackers.map((t) => t.announce)).toEqual([
            "https://tracker.example.org:443/announce",
            "udp://backup.example.net:6969/announce",
        ]);
        expect(details.trackers[0]).toMatchObject({
            status: "Working", tier: 0, seeders: 40, leechers: 3, downloads: 12, nextAnnounceTime: 1700001800,
        });
        expect(details.trackers[1]).toMatchObject({ status: "Connection timed out", tier: 1, nextAnnounceTime: 0 });
        expect(details.trackerStatus).toBe("Working");
        expect(details.trackerDownloads).toBe(12);
    });

    it("names the other tracker states", () => {
        const statuses = trackersFromRaw([0, 1, 3, 5].map((status) => ({ url: `http://t${status}`, status, msg: "" })))
            .map((t) => t.status);
        expect(statuses).toEqual(["Disabled", "", "Updating", "Not working"]);
    });

    it("maps files with priorities", () => {
        expect(details.files).toEqual([
            { name: "album/cd1/01.flac", length: 100, bytesCompleted: 100, wanted: true, priority: 0 },
            { name: "album/cd1/02.flac", length: 200, bytesCompleted: 50, wanted: true, priority: 1 },
            { name: "album/cd2/01.flac", length: 300, bytesCompleted: 0, wanted: false, priority: 0 },
            { name: "album/cover.jpg", length: 400, bytesCompleted: 400, wanted: true, priority: 1 },
        ]);
        expect(filePriorityToRaw(1)).toBe(6);
        expect(filePriorityToRaw(0)).toBe(1);
        expect(filePriorityToRaw(-1)).toBe(1);
    });

    it("packs piece states into a bitfield of the pieces we have", () => {
        expect(Array.from(details.pieces)).toEqual([0b11000000, 0b10000000]);
        expect(piecesFromRaw([])).toHaveLength(0);
    });

    it("decodes peers", () => {
        expect(details.peers[0]).toMatchObject({
            id: "203.0.113.7:51413",
            address: "203.0.113.7",
            client: "qBittorrent/5.0.0",
            encrypted: true,
            incoming: true,
            source: "Tracker",
            protocol: "μTP",
            status: "downloading",
            countryIso: "NL",
            countryName: "Netherlands",
        });
        expect(details.peers[1]).toMatchObject({
            encrypted: false,
            incoming: false,
            source: "PEX",
            protocol: "TCP",
            status: "uploading, peer not interested",
            countryIso: undefined,
        });
    });
});

describe("session", () => {
    it("maps the polled state, limits in kB/s", () => {
        expect(sessionStateFromRaw("v5.0.2", "2.11.2", preferences(), serverState())).toEqual({
            version: "qBittorrent v5.0.2",
            unsupported: undefined,
            altSpeedEnabled: false,
            altSpeedDown: 50,
            altSpeedUp: 10,
            speedLimitDownEnabled: false,
            speedLimitDown: 0,
            speedLimitUpEnabled: true,
            speedLimitUp: 1000,
            freeSpace: 123456789,
            seedRatioLimit: 2,
            queueing: true,
        });
    });

    it("follows the server state for whether torrents are queued", () => {
        const state = (p: Record<string, unknown>, s: Record<string, unknown>) =>
            sessionStateFromRaw("v5.0.2", "2.11.2", preferences(p), serverState(s)).queueing;
        expect(state({ queueing_enabled: false }, {})).toBe(false);
        expect(state({ queueing_enabled: false }, { queueing: true })).toBe(true);
        expect(state({ queueing_enabled: true }, { queueing: false })).toBe(false);
    });

    it("refuses servers that are too old", () => {
        expect(sessionStateFromRaw("v4.3.0", "2.6.1", preferences(), serverState()).unsupported)
            .toMatch(/4\.4 or higher/);
    });

    it("reads settings under either name for adding stopped", () => {
        const settings = settingsFromRaw("v5.0.2", "2.11.2", preferences(), serverState());
        expect(settings).toMatchObject({
            downloadDir: "D:/Downloads",
            startAddedTorrents: true,
            renamePartialFiles: true,
            seedRatioLimited: true,
            peerPort: 43379,
            encryption: "preferred",
            downloadQueueEnabled: true,
            downloadQueueSize: 3,
            seedQueueSize: 5,
        });
        const old = preferences({ start_paused_enabled: true });
        delete old.add_stopped_enabled;
        expect(settingsFromRaw("v4.6.7", "2.9.3", old, serverState()).startAddedTorrents).toBe(false);
    });

    it("writes settings back in the server's units and names", () => {
        expect(sessionChangesToRaw({
            speedLimitDownEnabled: true,
            speedLimitDown: 2000,
            speedLimitUpEnabled: false,
            speedLimitUp: 1000,
            altSpeedDown: 100,
            downloadDir: "/data",
            startAddedTorrents: false,
            encryption: "required",
            seedRatioLimited: true,
            seedRatioLimit: 1.5,
            idleSeedingLimitEnabled: false,
            idleSeedingLimit: 30,
            downloadQueueEnabled: false,
            seedQueueEnabled: true,
        }, preferences())).toEqual({
            dl_limit: 2048000,
            up_limit: 0,
            alt_dl_limit: 102400,
            save_path: "/data",
            add_stopped_enabled: true,
            encryption: 1,
            max_ratio_enabled: true,
            max_ratio: 1.5,
            max_inactive_seeding_time_enabled: false,
            // the switch that was turned, queueing is on in these preferences
            queueing_enabled: false,
        });
    });

    it("follows the queue switch that was changed, the server has one for both", () => {
        const on = preferences({ queueing_enabled: true });
        const off = preferences({ queueing_enabled: false });
        // the settings dialog sends both, only one of them was touched
        expect(sessionChangesToRaw({ downloadQueueEnabled: false, seedQueueEnabled: true }, on))
            .toEqual({ queueing_enabled: false });
        expect(sessionChangesToRaw({ downloadQueueEnabled: true, seedQueueEnabled: false }, on))
            .toEqual({ queueing_enabled: false });
        expect(sessionChangesToRaw({ downloadQueueEnabled: false, seedQueueEnabled: true }, off))
            .toEqual({ queueing_enabled: true });
        expect(sessionChangesToRaw({ downloadQueueEnabled: true, seedQueueEnabled: true }, on))
            .toEqual({ queueing_enabled: true });
        expect(sessionChangesToRaw({ seedQueueEnabled: false }, on)).toEqual({ queueing_enabled: false });
    });

    it("refuses to turn a speed limit on without a limit", () => {
        const unlimited = preferences({ dl_limit: 0, up_limit: 0 });
        expect(() => sessionChangesToRaw({ speedLimitDownEnabled: true, speedLimitDown: 0 }, unlimited))
            .toThrow("above 0");
        expect(() => sessionChangesToRaw({ speedLimitUpEnabled: true }, unlimited)).toThrow("above 0");
        // turned off, or on with a value the server has already, is fine
        expect(sessionChangesToRaw({ speedLimitDownEnabled: false, speedLimitDown: 0 }, unlimited))
            .toEqual({ dl_limit: 0 });
        expect(sessionChangesToRaw({ speedLimitUpEnabled: true }, preferences({ up_limit: 2048 })))
            .toEqual({ up_limit: 2048 });
    });

    it("has no encryption for what other servers only prefer not to use", () => {
        const { encryptionModes } = capabilitiesFromRaw("2.11.2");
        expect(encryptionModes).toEqual([
            { value: "preferred", label: "Allow encryption" },
            { value: "required", label: "Require encryption" },
            { value: "disabled", label: "Disable encryption" },
        ]);
        expect(capabilitiesFromRaw("2.11.2").sharedQueueSwitch).toBe(true);
        expect(settingsFromRaw("v5.0.2", "2.11.2", preferences({ encryption: 2 }), {}).encryption).toBe("disabled");
        expect(sessionChangesToRaw({ encryption: "disabled" }, preferences())).toEqual({ encryption: 2 });
        expect(sessionChangesToRaw({ encryption: "preferred" }, preferences())).toEqual({ encryption: 0 });
    });

    it("uses the old name for adding stopped on qBittorrent 4", () => {
        const old = preferences({ start_paused_enabled: false });
        delete old.add_stopped_enabled;
        expect(sessionChangesToRaw({ startAddedTorrents: false }, old)).toEqual({ start_paused_enabled: true });
    });

    it("leaves out settings the server does not have", () => {
        expect(sessionChangesToRaw({ blocklistEnabled: true, utpEnabled: true, altSpeedEnabled: true }, preferences()))
            .toEqual({});
    });

    it("says what the server supports", () => {
        const capabilities = capabilitiesFromRaw("2.11.2");
        expect(capabilities).toMatchObject({
            labels: true, torrentPriority: false, bandwidthGroups: false, moveWithoutData: false,
            portTest: false, seedIdleLimit: true, trackerTiers: false,
        });
        expect(capabilities.settings.has("downloadDir")).toBe(true);
        expect(capabilities.settings.has("blocklistEnabled")).toBe(false);
        expect(capabilitiesFromRaw("2.8.3").seedIdleLimit).toBe(false);
    });

    it("maps statistics", () => {
        const stats = statsFromRaw(serverState());
        expect(stats.current).toMatchObject({ downloadedBytes: 1000, uploadedBytes: 2000, filesAdded: -1 });
        expect(stats.cumulative).toMatchObject({ downloadedBytes: 100000, uploadedBytes: 200000 });
    });

    it("encodes per torrent limits", () => {
        expect(limitToRaw("global", 5)).toBe(-2);
        expect(limitToRaw("unlimited", 5)).toBe(-1);
        expect(limitToRaw("custom", 5)).toBe(5);
    });
});

import { describe, expect, it } from "vitest";
import {
    capabilitiesFromRaw, changesToRaw, detailsFromRaw, rawFieldsFor, sessionChangesToRaw,
    sessionStateFromRaw, settingsFromRaw, statsFromRaw, tiersToTrackerList, torrentFromRaw,
    trackerListToTiers,
} from "./mapping";
import { detailsTorrent, listTorrent, session, trackerStat } from "test/fixtures/transmission";

function torrent(overrides: Record<string, unknown> = {}) {
    return torrentFromRaw(listTorrent(overrides));
}

describe("torrentFromRaw", () => {
    it("identifies torrents by hash and keeps the daemon's own id", () => {
        const t = torrent();
        expect(t.id).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        expect(t.numericId).toBe(1);
    });

    it("maps every status", () => {
        expect([0, 1, 2, 3, 4, 5, 6].map((status) => torrent({ status }).status)).toEqual([
            "stopped", "queuedToVerify", "verifying", "queuedToDownload", "downloading", "queuedToSeed", "seeding",
        ]);
    });

    it("knows a magnet link that is still fetching metadata", () => {
        expect(torrent().hasMetadata).toBe(true);
        expect(torrent({ pieceCount: 0 }).hasMetadata).toBe(false);
    });

    it("normalizes the download directory to forward slashes", () => {
        expect(torrent().downloadDir).toBe("D:/Downloads/linux");
        // there is no such field, the content is under the torrent's name
        expect(torrent().contentPath).toBe("");
    });

    it("reports the first tracker's host without port or scheme", () => {
        expect(torrent().mainTracker).toBe("tracker.example.org");
        // Transmission before 4.0 reports "http://host:port"
        expect(torrent({
            trackerStats: [trackerStat({ host: "http://tracker.example.org:80" })],
        }).mainTracker).toBe("tracker.example.org");
        expect(torrent({
            trackerStats: [trackerStat({ host: "udp://files.example.com:1337" })],
        }).mainTracker).toBe("udp://files.example.com");
        expect(torrent({ trackerStats: [] }).mainTracker).toBe("");
    });

    it("takes seed and peer totals as the maximum over trackers", () => {
        const t = torrent({
            trackerStats: [
                trackerStat({ seederCount: 40, leecherCount: 3 }),
                trackerStat({ id: 1, seederCount: 7, leecherCount: 9 }),
            ],
        });
        expect(t.seedsTotal).toBe(40);
        expect(t.peersTotal).toBe(9);
    });

    it("reports unknown totals without trackers", () => {
        const t = torrent({ trackerStats: [] });
        expect(t.seedsTotal).toBe(-1);
        expect(t.peersTotal).toBe(-1);
        expect(t.trackerDownloads).toBe(-1);
        expect(t.trackerStatus).toBe("");
    });

    it("sums tracker download counts, ignoring unknown ones", () => {
        expect(torrent({
            trackerStats: [
                trackerStat({ downloadCount: 12 }),
                trackerStat({ id: 1, downloadCount: -1 }),
                trackerStat({ id: 2, downloadCount: 5 }),
            ],
        }).trackerDownloads).toBe(17);
        expect(torrent({
            trackerStats: [trackerStat({ downloadCount: -1 })],
        }).trackerDownloads).toBe(-1);
        expect(torrent({ status: 0 }).trackerDownloads).toBe(-1);
    });

    it("shows the first tracker's announce state, blank when stopped", () => {
        expect(torrent().trackerStatus).toBe("Working");
        expect(torrent({ status: 0 }).trackerStatus).toBe("");
        expect(torrent({
            trackerStats: [trackerStat({ announceState: 3 })],
        }).trackerStatus).toBe("Updating");
        expect(torrent({
            trackerStats: [trackerStat({ lastAnnounceSucceeded: false, lastAnnounceResult: "Connection failed" })],
        }).trackerStatus).toBe("Connection failed");
        expect(torrent({
            trackerStats: [trackerStat({ hasAnnounced: false })],
        }).trackerStatus).toBe("");
        // a Success result counts even without the succeeded flag
        expect(torrent({
            trackerStats: [trackerStat({ lastAnnounceSucceeded: false })],
        }).trackerStatus).toBe("Working");
    });

    describe("error text", () => {
        const failing = { lastAnnounceSucceeded: false, lastAnnounceResult: "unregistered torrent" };

        it("is empty for a healthy torrent", () => {
            expect(torrent()).toMatchObject({ errorText: "", hasError: false });
        });

        it("is the tracker error when every tracker fails", () => {
            expect(torrent({
                trackerStats: [trackerStat(failing)],
            })).toMatchObject({ errorText: "Tracker: unregistered torrent", hasError: true });
        });

        it("is the torrent error when at least one tracker works", () => {
            expect(torrent({
                errorString: "No data found",
                trackerStats: [trackerStat(failing), trackerStat({ id: 1 })],
            }).errorText).toBe("No data found");
        });

        it("skips backup trackers", () => {
            expect(torrent({
                trackerStats: [trackerStat({ ...failing, isBackup: true }), trackerStat({ id: 1 })],
            }).errorText).toBe("");
        });

        it("is the torrent error when stopped, unless it repeats the tracker error", () => {
            expect(torrent({
                status: 0,
                errorString: "disk full",
                trackerStats: [trackerStat(failing)],
            }).errorText).toBe("disk full");
            expect(torrent({
                status: 0,
                errorString: "unregistered torrent",
                trackerStats: [trackerStat(failing)],
            }).errorText).toBe("");
        });

        it("still flags a torrent whose error has no text to show", () => {
            expect(torrent({
                status: 0,
                error: 2,
                errorString: "unregistered torrent",
                trackerStats: [trackerStat(failing)],
            })).toMatchObject({ errorText: "", hasError: true });
        });

        it("is empty with no trackers and no torrent error while running", () => {
            expect(torrent({ trackerStats: [] }).errorText).toBe("");
        });
    });

    it("maps limits and seeding modes", () => {
        expect(torrent({
            "peer-limit": 50,
            seedRatioMode: 1,
            seedRatioLimit: 2.5,
            seedIdleMode: 2,
            bandwidthPriority: -1,
            group: "slow",
            "file-count": 3,
            sequential_download: true,
        })).toMatchObject({
            peerLimit: 50,
            seedRatioMode: "custom",
            seedRatioLimit: 2.5,
            seedIdleMode: "unlimited",
            priority: -1,
            bandwidthGroup: "slow",
            fileCount: 3,
            sequential: true,
        });
        expect(torrent()).toMatchObject({ seedRatioMode: "global", peerLimit: -1, fileCount: -1 });
    });

    it("has no categories", () => {
        expect(torrent().category).toBe("");
        expect(capabilitiesFromRaw(session()).categories).toBe(false);
    });

    it("fills in defaults for fields that were not requested", () => {
        const t = torrentFromRaw({ id: 2, hashString: "bb", name: "x", status: 6, trackerStats: [] });
        expect(t).toMatchObject({ labels: [], totalSize: 0, eta: -1, magnetLink: "", downloadDir: "" });
    });
});

describe("detailsFromRaw", () => {
    const details = detailsFromRaw(detailsTorrent());

    it("merges files with their stats", () => {
        expect(details.files[1]).toEqual({
            name: "album/cd1/02.flac", length: 200, bytesCompleted: 50, wanted: true, priority: 1,
        });
        expect(details.files[2].wanted).toBe(false);
    });

    it("decodes peer flags", () => {
        expect(details.peers[0]).toMatchObject({
            id: "203.0.113.7:51413",
            client: "qBittorrent 5.0.0",
            encrypted: true,
            source: "Tracker",
            incoming: true,
            protocol: "µTP",
            status: "downloading",
        });
        expect(details.peers[1]).toMatchObject({
            encrypted: false,
            source: "PEX",
            incoming: false,
            protocol: "TCP",
            status: "uploading, peer not interested",
        });
    });

    it("maps trackers, with a next announce time only while waiting for one", () => {
        expect(details.trackers[0]).toEqual({
            id: "0",
            announce: "https://tracker.example.org:443/announce",
            tier: 0,
            status: "Working",
            nextAnnounceTime: 1700001800,
            seeders: 40,
            leechers: 3,
            downloads: 12,
        });
        const active = detailsFromRaw(detailsTorrent({ trackerStats: [trackerStat({ announceState: 3 })] }));
        expect(active.trackers[0].nextAnnounceTime).toBe(0);
    });

    it("decodes the piece bitfield", () => {
        expect(Array.from(details.pieces)).toEqual([0xff, 0xff]);
    });
});

describe("requests", () => {
    it("asks for the fields a column needs plus the minimum", () => {
        const fields = rawFieldsFor(["priority", "seedsTotal"]);
        expect(fields).toContain("bandwidthPriority");
        expect(fields).toContain("trackerStats");
        expect(fields).toContain("hashString");
        expect(fields).not.toContain("uploadedEver");
    });

    it("translates torrent changes", () => {
        expect(changesToRaw({
            priority: 1,
            sequential: true,
            peerLimit: 10,
            seedRatioMode: "unlimited",
            seedIdleMode: "global",
            filesUnwanted: [1, 2],
            filePriority: { indexes: [0], priority: -1 },
        })).toEqual({
            bandwidthPriority: 1,
            sequential_download: true,
            "peer-limit": 10,
            seedRatioMode: 2,
            seedIdleMode: 0,
            "files-unwanted": [1, 2],
            "priority-low": [0],
        });
        expect(changesToRaw({ labels: [] })).toEqual({ labels: [] });
    });

    it("converts tracker tiers to Transmission's list and back", () => {
        const tiers = [["a", "b"], ["c"]];
        expect(tiersToTrackerList(tiers)).toBe("a\nb\n\nc");
        expect(trackerListToTiers("a\nb\n\nc")).toEqual(tiers);
    });
});

describe("session", () => {
    it("maps the polled state", () => {
        expect(sessionStateFromRaw(session())).toEqual({
            version: "4.0.6 (38c164933e)",
            unsupported: undefined,
            altSpeedEnabled: false,
            altSpeedDown: 50,
            altSpeedUp: 10,
            speedLimitDownEnabled: true,
            speedLimitDown: 1000,
            speedLimitUpEnabled: false,
            speedLimitUp: 100,
            freeSpace: 123456789,
            seedRatioLimit: 2,
            queueing: true,
        });
    });

    it("explains why a server can not be used", () => {
        expect(sessionStateFromRaw({}).unsupported).toMatch(/does not appear to be transmission/);
        expect(sessionStateFromRaw(session({ "rpc-version": 13 })).unsupported).toMatch(/2\.40 or higher/);
    });

    it("round-trips settings", () => {
        const settings = settingsFromRaw(session());
        expect(settings).toMatchObject({
            downloadDir: "/data/torrents",
            encryption: "preferred",
            peerPort: 51413,
            dhtEnabled: true,
            altSpeedTimeDay: 127,
            downloadQueueSize: 5,
        });
        const raw = sessionChangesToRaw(settings);
        expect(raw).toMatchObject({
            "download-dir": "/data/torrents",
            "peer-port": 51413,
            "alt-speed-time-day": 127,
            seedRatioLimit: 2,
        });
        // read-only values are not sent back
        expect(raw).not.toHaveProperty("version");
        expect(raw).not.toHaveProperty("blocklist-size");
        expect(raw).not.toHaveProperty("download-dir-free-space");
    });

    it("derives what the server supports from its rpc version", () => {
        expect(capabilitiesFromRaw(session({ "rpc-version": 14 }))).toMatchObject({
            renamePaths: false, labels: false, trackerTiers: false, sequentialDownload: false,
        });
        expect(capabilitiesFromRaw(session({ "rpc-version": 16 }))).toMatchObject({
            renamePaths: true, labels: true, labelsOnAdd: false, multiTorrentTrackerEdit: false,
        });
        const current = capabilitiesFromRaw(session());
        expect(current).toMatchObject({
            labelsOnAdd: true, bandwidthGroups: true, sequentialOnAdd: true, moveWithoutData: true,
        });
        expect(current.settings.has("sequentialDownload")).toBe(true);
        expect(capabilitiesFromRaw(session({ "rpc-version": 17 })).settings.has("sequentialDownload")).toBe(false);
    });

    it("maps statistics", () => {
        expect(statsFromRaw({
            "current-stats": { uploadedBytes: 1, downloadedBytes: 2, filesAdded: 3, sessionCount: 1, secondsActive: 4 },
            "cumulative-stats": { uploadedBytes: 10, downloadedBytes: 20, filesAdded: 30, sessionCount: 5, secondsActive: 40 },
        })).toEqual({
            current: { uploadedBytes: 1, downloadedBytes: 2, filesAdded: 3, sessionCount: 1, secondsActive: 4 },
            cumulative: { uploadedBytes: 10, downloadedBytes: 20, filesAdded: 30, sessionCount: 5, secondsActive: 40 },
        });
    });
});

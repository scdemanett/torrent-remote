/**
 * Hand-written Transmission RPC payloads (rpc-version 18 shapes) used as test
 * fixtures. Hosts and names are made up.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export function trackerStat(overrides: Record<string, any> = {}): Record<string, any> {
    return {
        id: 0,
        announce: "https://tracker.example.org:443/announce",
        scrape: "https://tracker.example.org:443/scrape",
        host: "tracker.example.org:443",
        sitename: "example",
        announceState: 1,
        downloadCount: 12,
        hasAnnounced: true,
        hasScraped: true,
        isBackup: false,
        lastAnnouncePeerCount: 5,
        lastAnnounceResult: "Success",
        lastAnnounceStartTime: 1700000000,
        lastAnnounceSucceeded: true,
        lastAnnounceTime: 1700000001,
        lastAnnounceTimedOut: false,
        lastScrapeResult: "",
        lastScrapeStartTime: 1700000000,
        lastScrapeSucceeded: true,
        lastScrapeTime: 1700000001,
        lastScrapeTimedOut: false,
        leecherCount: 3,
        nextAnnounceTime: 1700001800,
        nextScrapeTime: 1700001800,
        scrapeState: 1,
        seederCount: 40,
        tier: 0,
        ...overrides,
    };
}

export function listTorrent(overrides: Record<string, any> = {}): Record<string, any> {
    return {
        id: 1,
        name: "ubuntu-24.04-desktop-amd64.iso",
        hashString: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        status: 4,
        pieceCount: 1000,
        pieceSize: 4194304,
        downloadDir: "D:\\Downloads\\linux",
        labels: ["linux", "iso"],
        error: 0,
        errorString: "",
        trackerStats: [trackerStat()],
        magnetLink: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&dn=ubuntu",
        rateDownload: 1048576,
        rateUpload: 2048,
        sizeWhenDone: 4194304000,
        totalSize: 4194304000,
        haveValid: 2097152000,
        haveUnchecked: 0,
        leftUntilDone: 2097152000,
        percentDone: 0.5,
        addedDate: 1700000000,
        doneDate: 0,
        activityDate: 1700000500,
        eta: 2000,
        uploadedEver: 1024,
        downloadedEver: 2097152000,
        uploadRatio: 0.0001,
        queuePosition: 0,
        bandwidthPriority: 0,
        peersSendingToUs: 4,
        peersGettingFromUs: 1,
        isPrivate: false,
        ...overrides,
    };
}

export function session(overrides: Record<string, any> = {}): Record<string, any> {
    return {
        "rpc-version": 18,
        version: "4.0.6 (38c164933e)",
        "alt-speed-enabled": false,
        "alt-speed-down": 50,
        "alt-speed-up": 10,
        "speed-limit-down-enabled": true,
        "speed-limit-down": 1000,
        "speed-limit-up-enabled": false,
        "speed-limit-up": 100,
        "download-dir-free-space": 123456789,
        "download-dir": "/data/torrents",
        "start-added-torrents": true,
        "incomplete-dir-enabled": false,
        "incomplete-dir": "/data/incomplete",
        seedRatioLimit: 2,
        seedRatioLimited: false,
        encryption: "preferred",
        "peer-port": 51413,
        "dht-enabled": true,
        "blocklist-size": 1000,
        "alt-speed-time-day": 127,
        "download-queue-enabled": true,
        "download-queue-size": 5,
        ...overrides,
    };
}

export function detailsTorrent(overrides: Record<string, any> = {}): Record<string, any> {
    return listTorrent({
        name: "album",
        comment: "a comment",
        creator: "mktorrent",
        files: [
            { name: "album/cd1/01.flac", length: 100, bytesCompleted: 100 },
            { name: "album/cd1/02.flac", length: 200, bytesCompleted: 50 },
            { name: "album/cd2/01.flac", length: 300, bytesCompleted: 0 },
            { name: "album/cover.jpg", length: 400, bytesCompleted: 400 },
        ],
        fileStats: [
            { bytesCompleted: 100, wanted: true, priority: 0 },
            { bytesCompleted: 50, wanted: true, priority: 1 },
            { bytesCompleted: 0, wanted: false, priority: 0 },
            { bytesCompleted: 400, wanted: true, priority: 0 },
        ],
        peers: [
            {
                address: "203.0.113.7",
                port: 51413,
                clientName: "qBittorrent 5.0.0",
                flagStr: "TDEI",
                progress: 1,
                rateToClient: 1000,
                rateToPeer: 0,
            },
            {
                address: "198.51.100.9",
                port: 6881,
                clientName: "Transmission 4.0.6",
                flagStr: "UXH?",
                progress: 0.25,
                rateToClient: 0,
                rateToPeer: 500,
            },
        ],
        pieces: "//8=",
        trackerList: "https://tracker.example.org:443/announce",
        ...overrides,
    });
}

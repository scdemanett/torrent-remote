import { describe, expect, it } from "vitest";
import type { ServerConfig } from "config";
import {
    byteRateToHumanReadableStr, bytesToHumanReadableStr, decodeMagnetLink, ensurePathDelimiter,
    fileSystemSafeName, mergeTrackerLists, pathMapFromServer, pathMapToServer, secondsToHumanReadableStr,
    retriesRequest, torrentContentPath,
} from "trutil";

describe("formatting", () => {
    it("formats byte sizes", () => {
        expect(bytesToHumanReadableStr(0)).toBe("0 B");
        expect(bytesToHumanReadableStr(1023)).toBe("1023 B");
        expect(bytesToHumanReadableStr(1536)).toBe("1.50 KB");
        expect(bytesToHumanReadableStr(150 * 1024 * 1024)).toBe("150.0 MB");
        expect(byteRateToHumanReadableStr(-1)).toBe("∞");
        expect(byteRateToHumanReadableStr(2048)).toBe("2.00 KB/s");
    });

    it("formats durations coarsely", () => {
        expect(secondsToHumanReadableStr(59)).toBe("59s");
        expect(secondsToHumanReadableStr(3661)).toBe("1hr 1min");
        expect(secondsToHumanReadableStr(90061)).toBe("1d 1hr");
        expect(secondsToHumanReadableStr(10 * 86400 + 3600)).toBe("10d");
    });
});

describe("requests", () => {
    it("tries a failed request again a few times while the window has the focus", () => {
        expect(retriesRequest(0, true)).toBe(true);
        expect(retriesRequest(2, true)).toBe(true);
        expect(retriesRequest(3, true)).toBe(false);
    });

    it("does not try again out of focus, where the retry would wait for the window", () => {
        expect(retriesRequest(0, false)).toBe(false);
    });
});

describe("paths", () => {
    const config = {
        pathMappings: [{ from: "/data/torrents", to: "Z:\\torrents" }],
    } as unknown as ServerConfig;

    it("maps server paths to local ones and back", () => {
        expect(pathMapFromServer("/data/torrents/linux", config)).toBe("Z:\\torrents/linux");
        expect(pathMapToServer("z:\\TORRENTS\\linux", config)).toBe("/data/torrents\\linux");
        expect(pathMapFromServer("/other", config)).toBe("/other");
    });

    it("appends the delimiter the path already uses", () => {
        expect(ensurePathDelimiter("/a/b")).toBe("/a/b/");
        expect(ensurePathDelimiter("C:\\a")).toBe("C:\\a\\");
        expect(ensurePathDelimiter("/a/")).toBe("/a/");
        expect(ensurePathDelimiter("")).toBe("");
    });

    it("finds a torrent's content where the server says it is", () => {
        expect(torrentContentPath({
            contentPath: "D:/Downloads/Renamed Album", downloadDir: "D:/Downloads", name: "Album",
        })).toBe("D:/Downloads/Renamed Album");
    });

    it("falls back to the torrent's name in its download folder", () => {
        expect(torrentContentPath({ contentPath: "", downloadDir: "/data", name: "a:b" })).toBe("/data/a_b");
        expect(torrentContentPath({ contentPath: "", downloadDir: "", name: "x" })).toBe("");
    });

    it("replaces characters that are unsafe in file names", () => {
        expect(fileSystemSafeName("a:b/c?")).toBe("a_b_c_");
        expect(fileSystemSafeName("")).toBe("_");
    });
});

describe("magnets and trackers", () => {
    it("decodes hash and trackers from a magnet link", () => {
        expect(decodeMagnetLink(
            "magnet:?xt=urn:btih:ABCDEF&dn=x&tr=http%3A%2F%2Ft.example.org%2Fannounce&tr=")).toEqual({
            hash: "abcdef",
            trackers: ["http://t.example.org/announce"],
        });
        expect(decodeMagnetLink("magnet:?xt=urn:sha1:abc").hash).toBe("");
    });

    it("merges tracker tiers without duplicates", () => {
        expect(mergeTrackerLists([["a", "b"], ["c"]], [["b", "d"], ["a"], ["e", "c"]])).toEqual([
            ["a", "b", "d"], ["c"], ["e"],
        ]);
    });
});

import { describe, expect, it } from "vitest";
import {
    formatTrackerTiers, ignoredTrackerPrefixesRe, NoTrackers, parseTrackerTiers, trackerDisplayName,
} from "./trackers";

describe("tracker names", () => {
    const re = ignoredTrackerPrefixesRe(["t", "tr", "tk", "tracker", "bt", "open", "opentracker"]);

    it("drops an ignored prefix, with or without a number", () => {
        expect(trackerDisplayName("tracker.example.org", re)).toBe("example.org");
        expect(trackerDisplayName("bt2.example.net", re)).toBe("example.net");
        expect(trackerDisplayName("TRACKER.example.org", re)).toBe("example.org");
    });

    it("leaves other hosts alone", () => {
        expect(trackerDisplayName("files.example.com", re)).toBe("files.example.com");
        // a prefix is only dropped from a three part name
        expect(trackerDisplayName("tracker.eu.example.org", re)).toBe("tracker.eu.example.org");
        expect(trackerDisplayName("tracker.org", re)).toBe("tracker.org");
    });

    it("names torrents without trackers", () => {
        expect(trackerDisplayName("", re)).toBe(NoTrackers);
    });
});

describe("tracker tiers", () => {
    it("parses one tracker per line with blank lines between tiers", () => {
        expect(parseTrackerTiers("a\nb\n\nc\n")).toEqual([["a", "b"], ["c"]]);
    });

    it("ignores duplicates, extra blank lines and whitespace", () => {
        expect(parseTrackerTiers("\n\na\n a \n\n\n\nb\na\n\n")).toEqual([["a"], ["b"]]);
        expect(parseTrackerTiers("")).toEqual([]);
    });

    it("formats tiers back to text", () => {
        expect(formatTrackerTiers([["a", "b"], ["c"]])).toBe("a\nb\n\nc");
    });
});

import { describe, expect, it } from "vitest";
import { completeSections } from "config";

describe("completeSections", () => {
    const all = ["Status", "Labels", "Categories"] as const;

    it("adds sections that are newer than the saved settings, keeping the saved order", () => {
        expect(completeSections([
            { section: "Labels", visible: false },
            { section: "Status", visible: true },
        ], all)).toEqual([
            { section: "Labels", visible: false },
            { section: "Status", visible: true },
            { section: "Categories", visible: true },
        ]);
    });

    it("drops duplicates and sections that no longer exist", () => {
        expect(completeSections([
            { section: "Status", visible: true },
            { section: "Status", visible: false },
            { section: "Gone" as "Status", visible: true },
            { section: "Categories", visible: false },
            { section: "Labels", visible: true },
        ], all)).toEqual([
            { section: "Status", visible: true },
            { section: "Categories", visible: false },
            { section: "Labels", visible: true },
        ]);
    });
});

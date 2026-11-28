import { describe, expect, it } from "vitest";
import type { FilterSectionName } from "config";
import type { FilterSections } from "./filtersections";
import {
    applyFilterAction, applyServerFilterAction, moveShownSection, pinFirst, sameVisibility,
} from "./filtersections";

function sections(...names: Array<FilterSectionName | `-${FilterSectionName}`>): FilterSections {
    return names.map((name) => name.startsWith("-")
        ? { section: name.slice(1) as FilterSectionName, visible: false }
        : { section: name as FilterSectionName, visible: true });
}

function names(list: FilterSections) {
    return list.map((s) => (s.visible ? "" : "-") + s.section);
}

describe("pinFirst", () => {
    it("moves Status to the top and keeps the rest in order", () => {
        expect(names(pinFirst(sections("Trackers", "Labels", "Status", "Directories"))))
            .toEqual(["Status", "Trackers", "Labels", "Directories"]);
    });

    it("leaves a list alone that has it there already", () => {
        const list = sections("Status", "Labels");
        expect(pinFirst(list)).toBe(list);
    });

    it("keeps a hidden Status first too", () => {
        expect(names(pinFirst(sections("Labels", "-Status")))).toEqual(["-Status", "Labels"]);
    });
});

describe("moveShownSection", () => {
    const all = sections("Status", "Directories", "Labels", "Trackers", "Categories");

    it("moves a section down", () => {
        const shown: FilterSectionName[] = ["Directories", "Labels", "Trackers", "Categories"];
        expect(names(moveShownSection(all, shown, 0, 2)))
            .toEqual(["Status", "Labels", "Trackers", "Directories", "Categories"]);
    });

    it("moves a section up", () => {
        const shown: FilterSectionName[] = ["Directories", "Labels", "Trackers", "Categories"];
        expect(names(moveShownSection(all, shown, 3, 0)))
            .toEqual(["Status", "Categories", "Directories", "Labels", "Trackers"]);
    });

    it("leaves hidden sections where they are", () => {
        const list = sections("Status", "Directories", "-Labels", "Trackers", "Categories");
        const shown: FilterSectionName[] = ["Directories", "Trackers", "Categories"];
        expect(names(moveShownSection(list, shown, 2, 0)))
            .toEqual(["Status", "Categories", "-Labels", "Directories", "Trackers"]);
    });

    it("leaves sections alone that are not shown for this server", () => {
        // Categories is visible but the server has none, so it is not on screen
        const shown: FilterSectionName[] = ["Directories", "Labels", "Trackers"];
        expect(names(moveShownSection(all, shown, 0, 2)))
            .toEqual(["Status", "Labels", "Trackers", "Directories", "Categories"]);
    });

    it("ignores a drop in the same place or out of range", () => {
        const shown: FilterSectionName[] = ["Directories", "Labels"];
        expect(moveShownSection(all, shown, 1, 1)).toBe(all);
        expect(moveShownSection(all, shown, 0, 5)).toBe(all);
    });
});

describe("sameVisibility", () => {
    it("ignores order", () => {
        expect(sameVisibility(sections("Status", "-Labels"), sections("-Labels", "Status"))).toBe(true);
    });

    it("notices a section being shown or hidden", () => {
        expect(sameVisibility(sections("Status", "-Labels"), sections("Status", "Labels"))).toBe(false);
    });
});

describe("choosing filters", () => {
    const all = { id: "" };
    const seeding = { id: "status-Seeding" };
    const movies = { id: "dir-/movies/" };
    const initial = [all];

    it("replaces the filters in effect, or adds to and takes from them", () => {
        expect(applyFilterAction([all], { verb: "set", filter: seeding })).toEqual([seeding]);
        expect(applyFilterAction([seeding], { verb: "toggle", filter: movies })).toEqual([seeding, movies]);
        expect(applyFilterAction([seeding, movies], { verb: "toggle", filter: seeding })).toEqual([movies]);
    });

    it("keeps them apart for each server", () => {
        let filters = applyServerFilterAction({}, { server: "home", initial, verb: "set", filter: movies });
        filters = applyServerFilterAction(filters, { server: "seedbox", initial, verb: "set", filter: seeding });
        expect(filters).toEqual({ home: [movies], seedbox: [seeding] });
        // a server nothing was chosen on is simply not there
        expect(filters.other).toBeUndefined();
    });

    it("starts a server from the initial filters", () => {
        const filters = applyServerFilterAction({}, { server: "home", initial, verb: "toggle", filter: movies });
        expect(filters.home).toEqual([all, movies]);
    });

    it("can put every other server back to the initial filters", () => {
        const before = { home: [movies], seedbox: [seeding] };
        const after = applyServerFilterAction(
            before, { server: "home", initial, verb: "set", filter: all, everywhere: true });
        expect(after).toEqual({ home: [all] });
    });
});

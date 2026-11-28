import { describe, expect, it } from "vitest";
import { CachedFileTree, isDirEntry } from "cachedfiletree";
import type { DirEntry } from "cachedfiletree";
import { detailsFromRaw } from "backend/transmission/mapping";
import { detailsTorrent } from "test/fixtures/transmission";

function tree(overrides: Record<string, unknown> = {}, fromFile = false) {
    const t = detailsFromRaw(detailsTorrent(overrides));
    const result = new CachedFileTree(t.id, t.id);
    result.parse(t, fromFile);
    return result;
}

describe("CachedFileTree", () => {
    it("builds directories under the torrent's root folder", () => {
        const t = tree();
        expect(t.initialized).toBe(true);
        expect(t.tree.fullpath).toBe("album");
        expect([...t.tree.subdirs.keys()]).toEqual(["cd1", "cd2"]);
        expect([...t.tree.files.keys()]).toEqual(["cover.jpg"]);
        const cd1 = t.findEntry("album/cd1") as DirEntry;
        expect(isDirEntry(cd1)).toBe(true);
        expect(cd1.level).toBe(0);
        expect(cd1.files.get("02.flac")?.level).toBe(1);
    });

    it("aggregates size, progress, wanted and priority per directory", () => {
        const t = tree();
        const cd1 = t.findEntry("album/cd1") as DirEntry;
        expect(cd1.size).toBe(300);
        expect(cd1.done).toBe(150);
        expect(cd1.percent).toBe(50);
        expect(cd1.want).toBe(true);
        expect(cd1.priority).toBeUndefined(); // mixed
        expect(t.tree.size).toBe(1000);
        expect(t.tree.want).toBeUndefined(); // mixed
        expect((t.findEntry("album/cd2") as DirEntry).want).toBe(false);
    });

    it("lists unwanted files and the wanted size", () => {
        const t = tree();
        expect(t.getUnwanted()).toEqual([2]);
        expect(t.getWantedSize()).toBe(700);
    });

    it("marks everything wanted when parsed from a .torrent file", () => {
        const t = tree({}, true);
        expect(t.getUnwanted()).toEqual([]);
        expect(t.tree.done).toBe(0);
        expect(t.tree.priority).toBe(0);
    });

    it("sets wanted state recursively", () => {
        const t = tree();
        t.setWanted("album/cd1", false, true);
        expect(t.getUnwanted().sort()).toEqual([0, 1, 2]);
        expect((t.findEntry("album/cd1/01.flac"))?.wantedUpdating).toBe(true);
        expect(t.getChildFilesIndexes("album/cd1").sort()).toEqual([0, 1]);
        expect(t.getChildFilesIndexes("album/cover.jpg")).toEqual([3]);
    });

    it("refreshes progress on update and clears pending flags", () => {
        const t = tree();
        t.setWanted("album/cd2", true, true);
        const next = detailsTorrent();
        next.fileStats[2] = { bytesCompleted: 300, wanted: true, priority: -1 };
        t.update(detailsFromRaw(next));
        const file = t.findEntry("album/cd2/01.flac");
        expect(file).toMatchObject({ done: 300, percent: 100, want: true, priority: -1, wantedUpdating: false });
        expect(t.tree.done).toBe(850);
    });

    it("rebuilds when file paths changed on the server", () => {
        const t = tree();
        const next = detailsTorrent();
        next.files[3] = { ...next.files[3], name: "album/front.jpg" };
        t.update(detailsFromRaw(next));
        expect(t.findEntry("album/front.jpg")).toBeDefined();
        expect(t.findEntry("album/cover.jpg")).toBeUndefined();
    });

    it("keeps a single file torrent flat", () => {
        const t = tree({
            name: "file.iso",
            files: [{ name: "file.iso", length: 10, bytesCompleted: 10 }],
            fileStats: [{ bytesCompleted: 10, wanted: true, priority: 0 }],
        });
        expect(t.tree.fullpath).toBe("");
        expect(t.getView(false).map((e) => e.fullpath)).toEqual(["file.iso"]);
    });

    it("selects directories with their content and tracks ancestors", () => {
        const t = tree();
        t.selectAction({ verb: "set", ids: ["album/cd1/01.flac"] });
        expect(t.getSelected()).toEqual(["album/cd1/01.flac"]);
        t.selectAction({ verb: "add", ids: ["album/cd1/02.flac"] });
        expect(t.getSelected()).toEqual(["album/cd1", "album/cd1/01.flac", "album/cd1/02.flac"]);
        t.selectAction({ verb: "toggle", ids: ["album/cd1/02.flac"] });
        expect(t.getSelected()).toEqual(["album/cd1/01.flac"]);
    });

    it("produces nested and flat views", () => {
        const t = tree();
        const nested = t.getView(false);
        expect(nested.map((e) => e.name)).toEqual(["cd1", "cd2", "cover.jpg"]);
        expect(nested[0].subrows.map((e) => e.name)).toEqual(["01.flac", "02.flac"]);
        const flat = t.getView(true);
        expect(flat.map((e) => e.name)).toEqual(["cd1/01.flac", "cd1/02.flac", "cd2/01.flac", "cover.jpg"]);
        expect(flat.every((e) => e.level === 0)).toBe(true);
    });
});

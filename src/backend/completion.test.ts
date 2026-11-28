import { describe, expect, it } from "vitest";
import { completionUpdate, isEmptyUpdate } from "./completion";
import type { TorrentStatus } from "./types";

function torrent(id: string, status: TorrentStatus, name = `torrent ${id}`) {
    return { id, name, status };
}

describe("completionUpdate", () => {
    const first = completionUpdate(undefined, [
        torrent("a", "downloading"),
        torrent("b", "seeding"),
        torrent("c", "stopped"),
    ]);

    it("starts with the complete list", () => {
        expect(first.update).toEqual({
            full: true,
            changes: [
                { id: "a", name: "torrent a", state: "downloading" },
                { id: "b", name: "torrent b", state: "done" },
                { id: "c", name: "torrent c", state: "other" },
            ],
            removed: [],
        });
    });

    it("sends nothing when nothing that matters changed", () => {
        const { update } = completionUpdate(first.sent, [
            torrent("a", "downloading"),
            // queued to seed counts as done just like seeding
            torrent("b", "queuedToSeed"),
            // and verifying is as uninteresting as stopped
            torrent("c", "verifying"),
        ]);
        expect(isEmptyUpdate(update)).toBe(true);
    });

    it("sends only what changed about a torrent", () => {
        const { update } = completionUpdate(first.sent, [
            torrent("a", "seeding"),
            torrent("b", "seeding", "renamed"),
            torrent("c", "stopped"),
        ]);
        expect(update).toEqual({
            full: false,
            changes: [
                { id: "a", name: undefined, state: "done" },
                { id: "b", name: "renamed", state: undefined },
            ],
            removed: [],
        });
        expect(isEmptyUpdate(update)).toBe(false);
    });

    it("describes new torrents fully and lists removed ones", () => {
        const { update, sent } = completionUpdate(first.sent, [
            torrent("a", "downloading"),
            torrent("d", "downloading"),
        ]);
        expect(update).toEqual({
            full: false,
            changes: [{ id: "d", name: "torrent d", state: "downloading" }],
            removed: ["b", "c"],
        });
        expect([...sent.keys()]).toEqual(["a", "d"]);
    });

    it("keeps what a torrent was while its data is checked", () => {
        // a server set to check completed downloads: downloading, checking, seeding
        const checking = completionUpdate(first.sent, [
            torrent("a", "verifying"), torrent("b", "queuedToVerify"), torrent("c", "stopped"),
        ]);
        expect(isEmptyUpdate(checking.update)).toBe(true);
        expect(checking.sent.get("a")?.state).toBe("downloading");

        const checked = completionUpdate(checking.sent, [
            torrent("a", "seeding"), torrent("b", "seeding"), torrent("c", "stopped"),
        ]);
        // which is how the other side sees the download finish
        expect(checked.update.changes).toEqual([{ id: "a", name: undefined, state: "done" }]);
    });

    it("compares against the previous call, not the first", () => {
        const second = completionUpdate(first.sent, [torrent("a", "seeding")]);
        const third = completionUpdate(second.sent, [torrent("a", "seeding")]);
        expect(isEmptyUpdate(third.update)).toBe(true);
    });

    it("counts an empty first list as an update", () => {
        expect(isEmptyUpdate(completionUpdate(undefined, []).update)).toBe(false);
    });
});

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
 * What the Rust side needs to notice finished downloads, see torrentcache.rs
 * for the other end. After a first complete list only changes are sent, so a
 * server with thousands of torrents is not described again on every update.
 */

import type { Torrent, TorrentId } from "./types";

type CompletionState = "downloading" | "done" | "other";

interface Sent {
    name: string,
    state: CompletionState,
}

/** What was last sent about each torrent of a server */
export type SentTorrents = Map<TorrentId, Sent>;

export interface CompletionUpdate {
    /** `changes` is the complete list */
    full: boolean,
    changes: Array<{ id: TorrentId, name?: string, state?: CompletionState }>,
    removed: TorrentId[],
}

/**
 * @param before what the torrent was last. It stays that while its data is
 * checked: a server set to check downloads when they complete goes from
 * downloading to checking to seeding, and calling the check anything else
 * would hide that the download just finished.
 */
function completionState(torrent: Pick<Torrent, "status">, before: CompletionState | undefined): CompletionState {
    if (torrent.status === "downloading") return "downloading";
    if (torrent.status === "seeding" || torrent.status === "queuedToSeed") return "done";
    if (torrent.status === "verifying" || torrent.status === "queuedToVerify") return before ?? "other";
    return "other";
}

/**
 * The update to send for the current list of torrents, and the record to keep
 * for the next call.
 *
 * @param sent what the previous call returned, undefined to start with a complete list
 */
export function completionUpdate(
    sent: SentTorrents | undefined, torrents: ReadonlyArray<Pick<Torrent, "id" | "name" | "status">>,
): { update: CompletionUpdate, sent: SentTorrents } {
    const next: SentTorrents = new Map();
    const update: CompletionUpdate = { full: sent === undefined, changes: [], removed: [] };

    for (const torrent of torrents) {
        const before = sent?.get(torrent.id);
        const state = completionState(torrent, before?.state);
        next.set(torrent.id, { name: torrent.name, state });

        if (before === undefined) {
            update.changes.push({ id: torrent.id, name: torrent.name, state });
        } else if (before.name !== torrent.name || before.state !== state) {
            update.changes.push({
                id: torrent.id,
                name: before.name !== torrent.name ? torrent.name : undefined,
                state: before.state !== state ? state : undefined,
            });
        }
    }

    if (sent !== undefined) {
        for (const id of sent.keys()) {
            if (!next.has(id)) update.removed.push(id);
        }
    }

    return { update, sent: next };
}

export function isEmptyUpdate(update: CompletionUpdate): boolean {
    return !update.full && update.changes.length === 0 && update.removed.length === 0;
}

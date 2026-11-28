/**
 * Torrent Remote - remote GUI for torrent daemons
 * Copyright (C) 2023  qu1ck (mail at qu1ck.org)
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

import React, { useContext, useMemo } from "react";
import type { Backend } from "./backend";
import { NoCapabilities } from "./backend";
import type { Capabilities, Torrent, TorrentId } from "./types";
import { LabelNames } from "./types";

/** The server the surrounding UI talks to */
export const BackendContext = React.createContext<Backend | undefined>(undefined);

export function useBackend(): Backend {
    const backend = useContext(BackendContext);
    if (backend === undefined) throw new Error("No server connection in this part of the UI");
    return backend;
}

function capitalize(word: string) {
    return word.charAt(0).toUpperCase() + word.slice(1);
}

/** The word the current server uses for a torrent's labels: "labels", "tags"... */
export function useLabelNames() {
    const kind = useContext(BackendContext)?.kind ?? "transmission";
    return useMemo(() => {
        const { one, many } = LabelNames[kind];
        return { one, many, One: capitalize(one), Many: capitalize(many) };
    }, [kind]);
}

export interface ServerTorrentData {
    torrents: Torrent[],
    current: TorrentId | undefined,
}

export const ServerTorrentDataContext = React.createContext<ServerTorrentData>({
    torrents: [],
    current: undefined,
});

export function useServerTorrentData() {
    return useContext(ServerTorrentDataContext);
}

export const ServerCapabilitiesContext = React.createContext<Capabilities>(NoCapabilities);

/** What the current server supports, nothing until its session is known */
export function useCapabilities() {
    return useContext(ServerCapabilitiesContext);
}

export const ServerSelectedTorrentsContext = React.createContext<Set<TorrentId>>(new Set());

export function useServerSelectedTorrents() {
    return useContext(ServerSelectedTorrentsContext);
}

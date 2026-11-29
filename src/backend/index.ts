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

import type { ServerConnection } from "config";
import type { Backend } from "./backend";
import { QBittorrentBackend } from "./qbittorrent/backend";
import { TransmissionBackend } from "./transmission/backend";
import type { BackendKind } from "./types";

/** Servers saved before other daemons were supported have no type */
export function backendKind(connection: ServerConnection): BackendKind {
    return connection.type ?? "transmission";
}

export function createBackend(connection: ServerConnection): Backend {
    switch (backendKind(connection)) {
        case "transmission":
            return new TransmissionBackend(connection);
        case "qbittorrent":
            return new QBittorrentBackend(connection);
    }
}

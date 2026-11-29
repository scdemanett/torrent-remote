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

import { create, keyResolver } from "@yornaath/batshit";
import type { Peer } from "./types";

const { TAURI, invoke } = await import(/* webpackChunkName: "taurishim" */"taurishim");

export interface IpLookupResult {
    ip: string,
    isoCode?: string,
    name?: string,
}

/** Country lookups in the desktop app's bundled database, batched into one call */
export const ipsBatcher = create<IpLookupResult[], string, IpLookupResult>({
    fetcher: async (ips: string[]) => {
        if (!TAURI) throw new Error("IP lookup is only available in the desktop app");
        return await invoke<IpLookupResult[]>("lookup_ips", { ips });
    },
    resolver: keyResolver("ip"),
});

/** Fills in the country of peers whose server did not report one */
export async function withCountries(peers: Peer[]): Promise<Peer[]> {
    return await Promise.all(peers.map(async (peer) => {
        if (peer.countryIso !== undefined || peer.address === "") return peer;
        const country = await ipsBatcher.fetch(peer.address);
        return { ...peer, countryIso: country?.isoCode, countryName: country?.name };
    }));
}

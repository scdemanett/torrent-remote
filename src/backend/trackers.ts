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

/** Shown for torrents that have no tracker at all */
export const NoTrackers = "<No trackers>";

/**
 * Matches tracker hosts of the form prefix.domain.tld where the prefix is one
 * the user chose to ignore ("tracker", "bt2"...), optionally followed by digits.
 */
export function ignoredTrackerPrefixesRe(prefixes: string[]) {
    return new RegExp(`^(?<prefix>(${prefixes.join("|")})\\d*)\\.[^.]+\\.[^.]+$`, "i");
}

/** The name a tracker host is shown and grouped under */
export function trackerDisplayName(host: string, ignoredPrefixesRe: RegExp): string {
    if (host === "") return NoTrackers;
    const prefixMatch = ignoredPrefixesRe.exec(host);
    if (prefixMatch?.groups !== undefined) return host.substring(prefixMatch.groups.prefix.length + 1);
    return host;
}

/** Splits text with one tracker per line and blank lines between tiers */
export function parseTrackerTiers(text: string): string[][] {
    const tiers: string[][] = [];
    let tier: string[] = [];
    const seen = new Set<string>();
    for (const line of text.split("\n")) {
        const url = line.trim();
        if (url === "") {
            if (tier.length > 0) tiers.push(tier);
            tier = [];
        } else if (!seen.has(url)) {
            seen.add(url);
            tier.push(url);
        }
    }
    if (tier.length > 0) tiers.push(tier);
    return tiers;
}

/** The reverse of parseTrackerTiers */
export function formatTrackerTiers(tiers: string[][]): string {
    return tiers.map((tier) => tier.join("\n")).join("\n\n");
}

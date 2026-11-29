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

import type { FilterSectionName, SectionsVisibility } from "config";

export type FilterSections = SectionsVisibility<FilterSectionName>;

/** Choosing a filter: alone, or added to and taken from the ones in effect */
export interface FilterAction<F> {
    verb: "set" | "toggle",
    filter: F,
    /** for every server tab, when what was chosen in the others may have lost its meaning */
    everywhere?: boolean,
}

/** The filters in effect after one was chosen */
export function applyFilterAction<F extends { id: string }>(filters: F[], action: FilterAction<F>): F[] {
    if (action.verb === "set") return [action.filter];
    const others = filters.filter((filter) => filter.id !== action.filter.id);
    if (others.length === filters.length) others.push(action.filter);
    return others;
}

/** The filters in effect on each server, by its name. A server that is not there has the initial ones. */
export type ServerFilters<F> = Readonly<Record<string, F[]>>;

/**
 * Applies a choice to one server's filters and leaves the others alone:
 * the directories, trackers and so on of one server mean nothing on another.
 */
export function applyServerFilterAction<F extends { id: string }>(
    all: ServerFilters<F>, action: FilterAction<F> & { server: string, initial: F[] },
): ServerFilters<F> {
    const filters = applyFilterAction(all[action.server] ?? action.initial, action);
    // the others go back to the initial filters
    if (action.everywhere === true) return { [action.server]: filters };
    return { ...all, [action.server]: filters };
}

/** The section that always stays at the top of the filter panel */
export const PinnedSection: FilterSectionName = "Status";

/** The same sections with the pinned one first */
export function pinFirst(sections: FilterSections): FilterSections {
    if (sections.length === 0 || sections[0].section === PinnedSection) return sections;
    return [
        ...sections.filter((s) => s.section === PinnedSection),
        ...sections.filter((s) => s.section !== PinnedSection),
    ];
}

/** Whether the two lists show and hide the same sections, whatever their order */
export function sameVisibility(a: FilterSections, b: FilterSections): boolean {
    return a.length === b.length
        && a.every((s) => b.find((other) => other.section === s.section)?.visible === s.visible);
}

/**
 * Moves a section the user dragged. `shown` are the sections that can be
 * dragged, in the order they are on screen; hidden sections and the pinned
 * one are not among them and keep their place in the list.
 */
export function moveShownSection(
    sections: FilterSections, shown: FilterSectionName[], from: number, to: number,
): FilterSections {
    if (from === to || from < 0 || to < 0 || from >= shown.length || to >= shown.length) return sections;

    const order = [...shown];
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved);

    // hand the places the shown sections had to them again, in their new order
    const byName = new Map(sections.map((s) => [s.section, s]));
    let next = 0;
    return sections.map((s) => shown.includes(s.section) ? byName.get(order[next++]) ?? s : s);
}

/**
 * Torrent Remote - remote GUI for transmission torrent daemon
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

import type { CellContext, ColumnDef } from "@tanstack/react-table";
import React, { useCallback } from "react";
import type { TorrentDetails, Tracker } from "backend/types";
import { secondsToHumanReadableStr } from "trutil";
import type { TrguiTableFeatures } from "./common";
import { TrguiTable, useStandardSelect } from "./common";
import type { ModalCallbacks } from "components/modals/servermodals";
import { ContextMenu, MenuItem, useContextMenu } from "components/contextmenu";
import * as Icon from "react-bootstrap-icons";

interface TableFieldProps {
    entry: Tracker,
    fieldName: keyof Tracker,
}

interface TableField {
    /** Identifies the column in saved layouts, kept from when the table showed Transmission's own fields */
    columnId: string,
    name: keyof Tracker,
    label: string,
    component?: React.FunctionComponent<TableFieldProps>,
}

const AllFields: readonly TableField[] = [
    { columnId: "announce", name: "announce", label: "Announce URL" },
    { columnId: "status", name: "status", label: "Status" },
    { columnId: "nextAnnounceTime", name: "nextAnnounceTime", label: "Next update", component: NextUpdateField },
    { columnId: "seederCount", name: "seeders", label: "Seeds", component: NumberField },
    { columnId: "leecherCount", name: "leechers", label: "Peers", component: NumberField },
    { columnId: "downloadCount", name: "downloads", label: "Downloads", component: NumberField },
];

const Columns = AllFields.map((field): ColumnDef<TrguiTableFeatures, Tracker> => {
    const cell = (props: CellContext<TrguiTableFeatures, Tracker, unknown>) => {
        if (field.component !== undefined) {
            return <field.component entry={props.row.original} fieldName={field.name} />;
        } else {
            return <div>{props.getValue() as string}</div>;
        }
    };
    return {
        header: field.label,
        id: field.columnId,
        accessorFn: (tracker) => tracker[field.name],
        cell,
    };
});

function NextUpdateField(props: TableFieldProps) {
    // 0 when no announce is scheduled
    const seconds = props.entry.nextAnnounceTime - Math.floor(Date.now() / 1000);
    if (seconds > 0) return <div>{secondsToHumanReadableStr(seconds)}</div>;
    return <div>-</div>;
}

function NumberField(props: TableFieldProps) {
    const count = props.entry[props.fieldName] as number;

    return <div style={{ width: "100%", textAlign: "right" }}>{count >= 0 ? count : ""}</div>;
}

export function TrackersTable(props: {
    torrent: TorrentDetails,
    modals: React.RefObject<ModalCallbacks | null>,
}) {
    const getRowId = useCallback((t: Tracker) => t.id, []);

    const [selected, selectedReducer] = useStandardSelect();

    const [info, setInfo, handler] = useContextMenu();

    const { modals } = props;
    const torrentId = props.torrent.id;
    const editTrackers = useCallback(() => {
        modals.current?.editTrackers(torrentId);
    }, [modals, torrentId]);

    return (
        <div className="h-full w-full" onContextMenu={handler}>
            <ContextMenu contextMenuInfo={info} setContextMenuInfo={setInfo}>
                <MenuItem
                    onClick={editTrackers}
                    leftSection={<Icon.Wifi size="1.1rem" />}
                >
                    Edit trackers...
                </MenuItem>
            </ContextMenu>
            <TrguiTable<Tracker> {...{
                tablename: "trackers",
                columns: Columns,
                data: props.torrent.trackers,
                selected,
                getRowId,
                selectedReducer,
                onRowDoubleClick: editTrackers,
            }}
            />
        </div>
    );
}

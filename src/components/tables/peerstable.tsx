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

import type { AccessorFn, CellContext, ColumnDef } from "@tanstack/react-table";
import React, { useMemo, useContext } from "react";
import type { Peer, TorrentDetails } from "backend/types";
import { bytesToHumanReadableStr } from "trutil";
import type { TrguiTableFeatures } from "./common";
import { TrguiTable, useStandardSelect } from "./common";
import { ProgressBar } from "components/progressbar";
import { ConfigContext } from "config";
const { TAURI } = await import(/* webpackChunkName: "taurishim" */"taurishim");
if (TAURI) await import(/* webpackChunkName: "flag-icons" */"flagsshim");

interface TableFieldProps {
    entry: Peer,
    fieldName: keyof Peer,
}

interface TableField {
    /** Identifies the column in saved layouts, kept from when the table showed Transmission's own fields */
    columnId: string,
    name: keyof Peer,
    label: string,
    accessorFn?: AccessorFn<Peer>,
    component?: React.FunctionComponent<TableFieldProps>,
}

const AllFields: TableField[] = [
    { columnId: "address", name: "address", label: "Address" },
    { columnId: "port", name: "port", label: "Port" },
    { columnId: "clientName", name: "client", label: "Client" },
    { columnId: "flagStr", name: "flags", label: "Flags" },
    { columnId: "progress", name: "progress", label: "Have", component: PercentField },
    { columnId: "rateToPeer", name: "rateToPeer", label: "Up speed", component: ByteRateField },
    { columnId: "rateToClient", name: "rateToClient", label: "Down speed", component: ByteRateField },
    { columnId: "cachedEncrypted", name: "encrypted", label: "Encrypted", accessorFn: (p) => p.encrypted ? "yes" : "no" },
    { columnId: "cachedFrom", name: "source", label: "From" },
    { columnId: "cachedConnection", name: "incoming", label: "Connection", accessorFn: (p) => p.incoming ? "incoming" : "outgoing" },
    { columnId: "cachedProtocol", name: "protocol", label: "Protocol" },
    { columnId: "cachedStatus", name: "status", label: "Status" },
];

// Countries come from the database bundled with the desktop app
if (TAURI) AllFields.splice(1, 0, { columnId: "country", name: "countryName", label: "Country", component: CountryField });

function CountryField(props: TableFieldProps) {
    const iso = props.entry.countryIso;
    return <div className="flex w-full gap-1.5">
        {iso !== undefined && <span className={`fi fi-${iso.toLowerCase()}`} style={{ flexShrink: 0 }} />}
        <span>{props.entry.countryName}</span>
    </div>;
}

function ByteRateField(props: TableFieldProps) {
    const field = props.entry[props.fieldName] as number;
    const stringValue = useMemo(() => {
        return field > 0 ? `${bytesToHumanReadableStr(field)}/s` : "";
    }, [field]);

    return <div style={{ width: "100%", textAlign: "right" }}>{stringValue}</div>;
}

function PercentField(props: TableFieldProps) {
    const config = useContext(ConfigContext);
    const now = props.entry.progress * 100;
    const active = props.entry.rateToClient > 0 || props.entry.rateToPeer > 0;

    return <ProgressBar
        now={now}
        className="white-outline"
        animate={config.values.interface.animatedProgressbars && active}
        variant={config.values.interface.colorfulProgressbars && now === 100 ? "green" : "default"}
    />;
}

const Columns = AllFields.map((field): ColumnDef<TrguiTableFeatures, Peer> => {
    const cell = (props: CellContext<TrguiTableFeatures, Peer, unknown>) => {
        if (field.component !== undefined) {
            return <field.component entry={props.row.original} fieldName={field.name} />;
        } else {
            return <div>{props.getValue() as string}</div>;
        }
    };
    const column: ColumnDef<TrguiTableFeatures, Peer> = {
        header: field.label,
        id: field.columnId,
        accessorFn: field.accessorFn ?? ((peer) => peer[field.name]),
        cell,
    };
    return column;
});

function getRowId(peer: Peer) {
    return peer.id;
}

export function PeersTable(props: { torrent: TorrentDetails }) {
    const [selected, selectedReducer] = useStandardSelect();

    return <TrguiTable<Peer> {...{
        tablename: "peers",
        columns: Columns,
        data: props.torrent.peers,
        selected,
        getRowId,
        selectedReducer,
    }}
    />;
}

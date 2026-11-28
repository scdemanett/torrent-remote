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

import "css/torrenttable.css";
import React, { memo, useCallback, useContext, useEffect, useMemo } from "react";
import type { Priority, Torrent, TorrentAction, TorrentField, TorrentId, TorrentStatus } from "backend/types";
import { PriorityColors, PriorityStrings, StatusStrings } from "backend/types";
import { useCapabilities, useLabelNames, useServerTorrentData, useServerSelectedTorrents } from "backend/context";
import type { ColumnDef, ColumnVisibilityState } from "@tanstack/react-table";
import { bytesToHumanReadableStr, fileSystemSafeName, modKeyString, pathMapFromServer, secondsToHumanReadableStr, timestampToDateString, torrentContentPath, torrentProgressbarStyle } from "trutil";
import { ProgressBar } from "../progressbar";
import type { AccessorFn, CellContext } from "@tanstack/table-core";
import type { TableSelectReducer, TrguiTableFeatures } from "./common";
import { EditableNameField, TrguiTable } from "./common";
import { ConfigContext, ServerConfigContext } from "config";
import type { TablePosition } from "config";
import { StatusIconMap, Error as StatusIconError, Magnetizing, CompletedStopped } from "components/statusicons";
import { useMutateTorrentPath, useSession, useTorrentAction } from "queries";
import { notifications } from "notifications";
import type { ContextMenuInfo } from "components/contextmenu";
import { ContextMenu, MenuDivider, MenuItem, MenuSub, MenuSubContent, MenuSubTrigger, useContextMenu } from "components/contextmenu";
import { Badge } from "components/ui/badge";
import { Kbd } from "components/ui/kbd";
import { Palette, paletteColor } from "palette";
import type { ModalCallbacks } from "components/modals/servermodals";
import * as Icon from "react-bootstrap-icons";
import { useHotkeysContext } from "hotkeys";
const { TAURI, invoke, copyToClipboard } = await import(/* webpackChunkName: "taurishim" */"taurishim");

interface TableFieldProps {
    torrent: Torrent,
    fieldName: TorrentField,
}

interface TableField {
    /**
     * Identifies the column in saved layouts and sort orders. These are the
     * ids the columns had before the data model was made independent of
     * Transmission, do not change them.
     */
    columnId: string,
    name: TorrentField,
    label: string,
    component: React.FunctionComponent<TableFieldProps> | React.NamedExoticComponent<TableFieldProps>,
    /** Fields the cell needs, the one in `name` when not given */
    requiredFields?: TorrentField[],
    /** Value to sort by, the field in `name` when not given */
    accessorFn?: AccessorFn<Torrent>,
}

function numberField(props: TableFieldProps) {
    return props.torrent[props.fieldName] as number;
}

// the order statuses sort in
const statusOrder: readonly TorrentStatus[] = [
    "stopped", "queuedToVerify", "verifying", "queuedToDownload", "downloading", "queuedToSeed", "seeding",
];

const TimeField = memo(function TimeField(props: TableFieldProps) {
    return <div>{secondsToHumanReadableStr(numberField(props))}</div>;
}, (prev, next) => {
    const previousValue = numberField(prev);
    const nextValue = numberField(next);
    return Math.abs((previousValue - nextValue) / nextValue) < 1 / 60 / 60;
});

const AllFields: readonly TableField[] = [
    {
        columnId: "name",
        name: "name",
        label: "Name",
        component: NameField,
        requiredFields: ["name", "status", "hasMetadata", "hasError", "sizeWhenDone", "leftUntilDone"],
    },
    { columnId: "totalSize", name: "totalSize", label: "Size", component: ByteSizeField },
    { columnId: "sizeWhenDone", name: "sizeWhenDone", label: "Size to download", component: ByteSizeField },
    { columnId: "leftUntilDone", name: "leftUntilDone", label: "Size left", component: ByteSizeField },
    { columnId: "haveValid", name: "haveValid", label: "Have", component: ByteSizeField },
    { columnId: "downloadedEver", name: "downloadedEver", label: "Downloaded", component: ByteSizeField },
    { columnId: "uploadedEver", name: "uploadedEver", label: "Uploaded", component: ByteSizeField },
    {
        columnId: "simpleRatio",
        name: "uploadedEver",
        label: "U/D",
        component: UploadRatioField,
        accessorFn: (t) => t.uploadedEver === 0 ? 0 : t.uploadedEver / t.downloadedEver,
        requiredFields: ["uploadedEver", "downloadedEver"],
    },
    {
        columnId: "percentDone",
        name: "percentDone",
        label: "Done",
        component: PercentBarField,
        requiredFields: ["percentDone", "rateDownload", "rateUpload", "status", "hasError", "sizeWhenDone", "leftUntilDone"],
    },
    { columnId: "rateDownload", name: "rateDownload", label: "Down speed", component: ByteRateField },
    { columnId: "rateUpload", name: "rateUpload", label: "Up speed", component: ByteRateField },
    {
        columnId: "status",
        name: "status",
        label: "Status",
        component: StatusField,
        accessorFn: (t) => statusOrder.indexOf(t.status),
        requiredFields: ["status", "hasMetadata", "sequential"],
    },
    { columnId: "addedDate", name: "addedDate", label: "Added on", component: DateField },
    {
        columnId: "peersSendingToUs",
        name: "peersSendingToUs",
        label: "Seeds",
        component: SeedsField,
        accessorFn: (t) => t.peersSendingToUs * 1e+6 + t.seedsTotal,
        requiredFields: ["peersSendingToUs", "seedsTotal"],
    },
    {
        columnId: "peersGettingFromUs",
        name: "peersGettingFromUs",
        label: "Peers",
        component: PeersField,
        accessorFn: (t) => t.peersGettingFromUs * 1e+6 + t.peersTotal,
        requiredFields: ["peersGettingFromUs", "peersTotal"],
    },
    { columnId: "eta", name: "eta", label: "ETA", component: EtaField },
    { columnId: "uploadRatio", name: "uploadRatio", label: "Ratio", component: FixedDecimalField },
    { columnId: "uploadRatioProgress", name: "uploadRatio", label: "Ratio progress", component: RatioProgressField },
    { columnId: "tracker", name: "mainTracker", label: "Tracker", component: StringField },
    { columnId: "trackerStatus", name: "trackerStatus", label: "Tracker status", component: StringField },
    { columnId: "trackerDownloads", name: "trackerDownloads", label: "Tracker downloads", component: PositiveNumberField },
    { columnId: "error", name: "errorText", label: "Error", component: StringField },
    { columnId: "doneDate", name: "doneDate", label: "Completed on", component: DateField },
    { columnId: "activityDate", name: "activityDate", label: "Last active", component: DateDiffField },
    { columnId: "downloadDir", name: "downloadDir", label: "Path", component: StringField },
    { columnId: "bandwidthPriority", name: "priority", label: "Priority", component: PriorityField },
    { columnId: "id", name: "numericId", label: "ID", component: PositiveNumberField },
    { columnId: "queuePosition", name: "queuePosition", label: "Queue position", component: PositiveNumberField },
    { columnId: "secondsSeeding", name: "secondsSeeding", label: "Seeding time", component: TimeField },
    { columnId: "isPrivate", name: "isPrivate", label: "Private", component: BoolField },
    { columnId: "labels", name: "labels", label: "Labels", component: LabelsField },
    { columnId: "category", name: "category", label: "Category", component: StringField },
    { columnId: "group", name: "bandwidthGroup", label: "Bandwidth group", component: StringField },
    { columnId: "file-count", name: "fileCount", label: "File count", component: PositiveNumberField },
    { columnId: "pieceCount", name: "pieceCount", label: "Piece count", component: PositiveNumberField },
    {
        columnId: "metadataPercentComplete",
        name: "metadataPercentComplete",
        label: "Metadata",
        component: PercentBarField,
        requiredFields: ["metadataPercentComplete", "rateDownload", "rateUpload", "status", "hasError", "sizeWhenDone", "leftUntilDone"],
    },
];

function NameField(props: TableFieldProps) {
    let StatusIcon = StatusIconMap[props.torrent.status];
    if (props.torrent.status === "downloading" && !props.torrent.hasMetadata) {
        StatusIcon = Magnetizing;
    }
    if (props.torrent.status === "stopped"
        && props.torrent.sizeWhenDone > 0
        && props.torrent.leftUntilDone === 0) {
        StatusIcon = CompletedStopped;
    }

    if (props.torrent.hasError) {
        StatusIcon = StatusIconError;
    }

    const currentName = props.torrent.name;

    const mutation = useMutateTorrentPath();

    const updateTorrentName = useCallback((name: string, onStart: () => void, onEnd: () => void) => {
        onStart();
        const path = fileSystemSafeName(props.torrent.name);
        name = fileSystemSafeName(name);
        if (name === path) {
            onEnd();
        } else {
            mutation.mutate(
                { torrentId: props.torrent.id, path, name },
                {
                    onSettled: onEnd,
                    onError: () => { notifications.show({ color: "red", message: "Failed to rename torrent" }); },
                });
        }
    }, [mutation, props.torrent.id, props.torrent.name]);

    const { renamePaths } = useCapabilities();

    return (
        <EditableNameField currentName={currentName} onUpdate={renamePaths ? updateTorrentName : undefined}>
            <div className="icon-container pb-1">
                <StatusIcon />
            </div>
        </EditableNameField>
    );
}

function BoolField(props: TableFieldProps) {
    return (
        <div>
            {props.torrent[props.fieldName] ? "Yes" : "No"}
        </div>
    );
}

function StringField(props: TableFieldProps) {
    return (
        <div>
            {props.torrent[props.fieldName] as string}
        </div>
    );
}

function PositiveNumberField(props: TableFieldProps) {
    const num = numberField(props);
    return (
        <div style={{ width: "100%", textAlign: "right" }}>
            {num < 0 ? "" : num}
        </div>
    );
}

function FixedDecimalField(props: TableFieldProps) {
    const num = numberField(props);
    return (
        <div style={{ width: "100%", textAlign: "right" }}>
            {num < 0 ? "" : Number(num).toFixed(2)}
        </div>
    );
}

function RatioProgressField(props: TableFieldProps) {
    const { data: session } = useSession(false);
    const ratio = numberField(props);
    const label = ratio < 0 ? "" : Number(ratio).toFixed(2);
    let lim = session?.seedRatioLimit ?? 2;
    if (lim <= 0) lim = 2;
    const now = Math.max(0, Math.min(1, ratio / lim)) * 100;
    return <ProgressBar
        now={now}
        className="white-outline"
        label={label}
        variant={ratio >= lim ? "green" : "default"}
    />;
}

function UploadRatioField(props: TableFieldProps) {
    return (
        <div style={{ width: "100%", textAlign: "right" }}>
            {props.torrent.uploadedEver === 0
                ? "-"
                : props.torrent.downloadedEver === 0
                    ? "∞"
                    : (props.torrent.uploadedEver / props.torrent.downloadedEver).toFixed(2)}
        </div>
    );
}

function SeedsField(props: TableFieldProps) {
    const sending = props.torrent.peersSendingToUs;
    const totalSeeds = props.torrent.seedsTotal;
    return (
        <div style={{ width: "100%", textAlign: "right" }}>
            {totalSeeds < 0 ? `${sending}` : `${sending} / ${totalSeeds}`}
        </div>
    );
}

function PeersField(props: TableFieldProps) {
    const getting = props.torrent.peersGettingFromUs;
    const totalPeers = props.torrent.peersTotal;
    return (
        <div style={{ width: "100%", textAlign: "right" }}>
            {totalPeers < 0 ? `${getting}` : `${getting} / ${totalPeers}`}
        </div>
    );
}

export function EtaField(props: TableFieldProps) {
    const seconds = numberField(props);
    if (seconds >= 0) return <TimeField {...props} />;
    else if (seconds === -1) return <></>;
    else return <div>∞</div>;
}

function PriorityField(props: TableFieldProps) {
    const priority = props.torrent[props.fieldName] as Priority;
    const color = PriorityColors.get(priority);
    return <Badge style={{ backgroundColor: color === undefined ? undefined : paletteColor(color) }}>{PriorityStrings.get(priority)}</Badge>;
}

export function LabelsField(props: TableFieldProps) {
    return <>
        {props.torrent.labels.map((label) => <Badge
            key={label}
            className="torrent-label white-outline"
        >
            {label}
        </Badge>)}
    </>;
}

export function StatusField(props: TableFieldProps) {
    let status: string = StatusStrings[props.torrent.status];
    if (props.torrent.status === "downloading" && !props.torrent.hasMetadata) status = "Magnetizing";

    const sequential = (props.torrent.status === "downloading" && props.torrent.sequential) ? " sequentially" : "";
    return <div>{status + sequential}</div>;
}

export function DateField(props: TableFieldProps) {
    const config = useContext(ConfigContext);
    const timestamp = numberField(props);
    const date = timestamp > 0
        ? timestampToDateString(timestamp, config)
        : "";
    return <div>{date}</div>;
}

export function DateDiffField(props: TableFieldProps) {
    const config = useContext(ConfigContext);
    const timestamp = numberField(props);
    const date = timestamp > 0
        ? timestampToDateString(timestamp, config)
        : "";
    const seconds = Math.floor(Date.now() / 1000) - timestamp;
    return <div title={date} style={{ width: "100%", textAlign: "right" }}>
        {seconds < 30
            ? "now"
            : date === "" ? "" : `${secondsToHumanReadableStr(seconds)} ago`}
    </div>;
}

function ByteSizeField(props: TableFieldProps) {
    const field = numberField(props);
    const stringValue = useMemo(() => {
        return bytesToHumanReadableStr(field);
    }, [field]);

    return <div style={{ width: "100%", textAlign: "right" }}>{stringValue}</div>;
}

function ByteRateField(props: TableFieldProps) {
    const field = numberField(props);
    const stringValue = useMemo(() => {
        return field > 0 ? `${bytesToHumanReadableStr(field)}/s` : "";
    }, [field]);

    return <div style={{ width: "100%", textAlign: "right" }}>{stringValue}</div>;
}

function PercentBarField(props: TableFieldProps) {
    const config = useContext(ConfigContext);
    const now = numberField(props) * 100;
    const progressbarStyle = torrentProgressbarStyle(props.torrent, config);

    return <ProgressBar
        now={now}
        className="white-outline"
        {...progressbarStyle}
    />;
}

const Columns = AllFields.map((f): ColumnDef<TrguiTableFeatures, Torrent> => {
    const cell = (props: CellContext<TrguiTableFeatures, Torrent, unknown>) => {
        return <f.component fieldName={f.name} torrent={props.row.original} />;
    };
    return {
        header: f.label,
        accessorFn: f.accessorFn ?? ((t) => t[f.name]),
        id: f.columnId,
        cell,
    };
});

const MinimumFields: readonly TorrentField[] = [
    "id", "name", "status", "hasMetadata", "downloadDir", "contentPath", "labels", "hasError", "errorText",
    "mainTracker", "magnetLink", "rateDownload", "rateUpload", "sizeWhenDone", "haveValid",
];

const ColumnRequiredFields = AllFields.map(
    (f) => ({
        id: f.columnId,
        requires: f.requiredFields ?? [f.name],
    }),
);

function getRequiredFields(visibilityState: ColumnVisibilityState): TorrentField[] {
    const set = ColumnRequiredFields.reduce(
        (set: Set<TorrentField>, f) => {
            if (!(f.id in visibilityState) || visibilityState[f.id]) {
                f.requires.forEach((r) => set.add(r));
            }
            return set;
        },
        new Set<TorrentField>());

    // needed whatever the columns: by filters, the status bar and menus
    MinimumFields.forEach((f) => set.add(f));

    return Array.from(set).sort();
}

export function useInitialTorrentRequiredFields() {
    const config = useContext(ConfigContext);

    return useMemo(
        () => getRequiredFields(config.getTableColumnVisibility("torrents")),
        [config]);
}

export function TorrentTable(props: {
    modals: React.RefObject<ModalCallbacks | null>,
    torrents: Torrent[],
    setCurrentTorrent: (id: string) => void,
    selectedTorrents: Set<TorrentId>,
    selectedReducer: TableSelectReducer,
    onColumnVisibilityChange: React.Dispatch<TorrentField[]>,
    scrollToRow?: { id: string },
}) {
    const serverConfig = useContext(ServerConfigContext);

    const getRowId = useCallback((t: Torrent) => t.id, []);

    // columns follow what the server has and what it calls things
    const { categories } = useCapabilities();
    const labelNames = useLabelNames();
    const queueing = useSession(false).data?.queueing ?? true;
    const columns = useMemo(() => Columns
        .filter((c) => categories || c.id !== "category")
        .filter((c) => queueing || c.id !== "queuePosition")
        .map((c) => c.id === "labels" ? { ...c, header: labelNames.Many } : c),
    [categories, queueing, labelNames]);

    const { onColumnVisibilityChange } = props;
    const onVisibilityChange = useCallback(
        (visibility: ColumnVisibilityState) => { onColumnVisibilityChange(getRequiredFields(visibility)); },
        [onColumnVisibilityChange],
    );

    const onRowDoubleClick = useCallback((torrent: Torrent, reveal: boolean = false) => {
        if (TAURI) {
            const serverPath = torrentContentPath(torrent);
            if (serverPath === "") return;
            const path = pathMapFromServer(serverPath, serverConfig);
            invoke("shell_open", { path, reveal }).catch(() => {
                notifications.show({
                    title: "Error opening path",
                    message: path,
                    color: "red",
                });
            });
        } else {
            props.modals.current?.editTorrent();
        }
    }, [props.modals, serverConfig]);

    const serverSelected = useServerSelectedTorrents();
    const selected = useMemo(() => Array.from(serverSelected), [serverSelected]);

    const [info, setInfo, handler] = useContextMenu();

    const config = useContext(ConfigContext);
    const position = useMemo(() => ({
        initial: config.getTorrentListPosition(serverConfig.name),
        onChange: (p: TablePosition) => {
            config.setTorrentListPosition(serverConfig.name, p);
        },
    }), [config, serverConfig.name]);

    return (
        <div className="h-full w-full" onContextMenu={handler}>
            <MemoizedTorrentContextMenu
                contextMenuInfo={info}
                setContextMenuInfo={setInfo}
                modals={props.modals}
                onRowDoubleClick={onRowDoubleClick}
            />
            <TrguiTable<Torrent> {...{
                tablename: "torrents",
                columns,
                data: props.torrents,
                getRowId,
                selected,
                selectedReducer: props.selectedReducer,
                setCurrent: props.setCurrentTorrent,
                onVisibilityChange,
                onRowDoubleClick,
                scrollToRow: props.scrollToRow,
                position,
            }}
            />
        </div>
    );
}

function TorrentContextMenu(props: {
    contextMenuInfo: ContextMenuInfo,
    setContextMenuInfo: (i: ContextMenuInfo) => void,
    modals: React.RefObject<ModalCallbacks | null>,
    onRowDoubleClick: (t: Torrent, reveal: boolean) => void,
}) {
    const serverData = useServerTorrentData();
    const serverSelected = useServerSelectedTorrents();
    const capabilities = useCapabilities();
    const labelNames = useLabelNames();
    const queueing = useSession(false).data?.queueing ?? true;

    const { onRowDoubleClick } = props;
    const onOpen = useCallback((reveal: boolean) => {
        const torrent = serverData.torrents.find((t) => t.id === serverData.current);
        if (torrent === undefined) return;
        onRowDoubleClick(torrent, reveal);
    }, [onRowDoubleClick, serverData]);

    const mutate = useTorrentAction();

    const torrentAction = useCallback((action: TorrentAction, successMessage: string) => {
        mutate(
            {
                action,
                torrentIds: Array.from(serverSelected),
            },
            {
                onSuccess: () => {
                    notifications.show({
                        message: successMessage,
                        color: "green",
                    });
                },
            },
        );
    }, [mutate, serverSelected]);

    const copyMagnetLinks = useCallback(() => {
        if (serverSelected.size === 0) return;

        const links = serverData.torrents
            .filter((t) => serverSelected.has(t.id))
            .map((t) => t.magnetLink);

        copyToClipboard(links.join("\n"));

        notifications.show({
            message: `Magnet ${serverSelected.size > 1 ? "links" : "link"} copied to clipboard`,
            color: "green",
        });
    }, [serverData.torrents, serverSelected]);

    const hk = useHotkeysContext();

    useEffect(() => {
        hk.handlers.copyToClipboard = copyMagnetLinks;
        return () => {
            hk.handlers.copyToClipboard = () => { };
        };
    }, [copyMagnetLinks, hk]);

    return (
        <ContextMenu
            contextMenuInfo={props.contextMenuInfo}
            setContextMenuInfo={props.setContextMenuInfo}
            className="min-w-[14rem]"
        >
            <div>
                {TAURI && <>
                    <MenuItem
                        onClick={() => { onOpen(false); }}
                        leftSection={<Icon.BoxArrowUpRight size="1.1rem" />}
                        disabled={serverData.current === undefined}
                    >
                        <span className="font-bold">Open</span>
                    </MenuItem>
                    <MenuItem
                        onClick={() => { onOpen(true); }}
                        leftSection={<Icon.Folder2Open size="1.1rem" />}
                        disabled={serverData.current === undefined}
                    >
                        Open folder
                    </MenuItem>
                    <MenuDivider />
                </>}
                <MenuItem
                    onClick={() => { torrentAction("startNow", "Torrents started"); }}
                    leftSection={<Icon.LightningFill size="1.1rem" />}
                    disabled={serverSelected.size === 0}
                >
                    Force start
                </MenuItem>
                <MenuItem
                    onClick={() => { torrentAction("start", "Torrents started"); }}
                    leftSection={<Icon.PlayCircleFill size="1.1rem" />}
                    rightSection={<Kbd>F3</Kbd>}
                    disabled={serverSelected.size === 0}
                >
                    Start
                </MenuItem>
                <MenuItem
                    onClick={() => { torrentAction("stop", "Torrents stopped"); }}
                    leftSection={<Icon.PauseCircleFill size="1.1rem" />}
                    rightSection={<Kbd>F4</Kbd>}
                    disabled={serverSelected.size === 0}
                >
                    Pause
                </MenuItem>
                <MenuItem
                    onClick={() => { torrentAction("verify", "Torrents verification started"); }}
                    leftSection={<Icon.CheckAll size="1.1rem" />}
                    disabled={serverSelected.size === 0}
                >
                    Verify
                </MenuItem>
                <MenuItem
                    onClick={() => { torrentAction("reannounce", "Torrents are reannounced"); }}
                    leftSection={<Icon.Wifi size="1.1rem" />}
                    disabled={serverSelected.size === 0}
                >
                    Reannounce
                </MenuItem>
                <MenuItem
                    onClick={copyMagnetLinks}
                    leftSection={<Icon.MagnetFill size="1.1rem" />}
                    disabled={serverSelected.size === 0}
                    rightSection={<Kbd>{`${modKeyString()} C`}</Kbd>}
                >
                    Copy magnet
                    {" "}
                    {serverSelected.size > 1 ? "links" : "link"}
                </MenuItem>
                {queueing && <MenuSub>
                    <MenuSubTrigger
                        leftSection={<Icon.ThreeDots size="1.1rem" />}
                        disabled={serverSelected.size === 0}
                    >
                        Queue
                    </MenuSubTrigger>

                    <MenuSubContent>
                        <MenuItem
                            onClick={() => { torrentAction("queueTop", "Torrents queue updated"); }}
                            leftSection={<Icon.ChevronDoubleUp size="1.1rem" />}
                        >
                            Move to top
                        </MenuItem>
                        <MenuItem
                            onClick={() => { torrentAction("queueUp", "Torrents queue updated"); }}
                            leftSection={<Icon.ChevronUp size="1.1rem" />}
                        >
                            Move up
                        </MenuItem>
                        <MenuItem
                            onClick={() => { torrentAction("queueDown", "Torrents queue updated"); }}
                            leftSection={<Icon.ChevronDown size="1.1rem" />}
                        >
                            Move down
                        </MenuItem>
                        <MenuItem
                            onClick={() => { torrentAction("queueBottom", "Torrents queue updated"); }}
                            leftSection={<Icon.ChevronDoubleDown size="1.1rem" />}
                        >
                            Move to bottom
                        </MenuItem>
                    </MenuSubContent>
                </MenuSub>}

                <MenuItem
                    onClick={() => props.modals.current?.move()}
                    leftSection={<Icon.FolderFill size="1.1rem" />}
                    disabled={serverSelected.size === 0}
                    rightSection={<Kbd>F6</Kbd>}
                >
                    Move...
                </MenuItem>
                <MenuItem
                    onClick={() => props.modals.current?.setLabels()}
                    leftSection={<Icon.TagsFill size="1.1rem" />}
                    disabled={serverSelected.size === 0}
                    rightSection={<Kbd>F7</Kbd>}
                >
                    {`Set ${labelNames.many}...`}
                </MenuItem>
                {capabilities.categories
                    && <MenuItem
                        onClick={() => props.modals.current?.setCategory()}
                        leftSection={<Icon.BookmarkFill size="1.1rem" />}
                        disabled={serverSelected.size === 0}
                    >
                        Set category...
                    </MenuItem>}
                <MenuItem
                    onClick={() => props.modals.current?.remove()}
                    leftSection={<Icon.XCircleFill size="1.1rem" color={Palette.red[6]} />}
                    disabled={serverSelected.size === 0}
                    rightSection={<Kbd>del</Kbd>}
                >
                    Remove...
                </MenuItem>
                <MenuDivider />
                <MenuItem
                    onClick={() => props.modals.current?.editTrackers()}
                    leftSection={<Icon.Wifi size="1.1rem" />}
                    disabled={serverSelected.size === 0 || (serverSelected.size > 1 && !capabilities.multiTorrentTrackerEdit)}
                >
                    Trackers...
                </MenuItem>
                <MenuItem
                    onClick={() => props.modals.current?.editTorrent()}
                    leftSection={<Icon.GearFill size="1.1rem" />}
                    disabled={serverSelected.size === 0}
                >
                    Properties...
                </MenuItem>
            </div>
        </ContextMenu>
    );
}

const MemoizedTorrentContextMenu = memo(TorrentContextMenu);

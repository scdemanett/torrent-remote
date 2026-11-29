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

import React, { useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Row, ColumnDef, CellContext } from "@tanstack/react-table";
import type { CachedFileTree, FileDirEntryView } from "../../cachedfiletree";
import { isDirEntry } from "../../cachedfiletree";
import { ConfigContext, ServerConfigContext } from "../../config";
import type { Priority } from "backend/types";
import { Priorities, PriorityColors, PriorityStrings } from "backend/types";
import { bytesToHumanReadableStr, fileSystemSafeName, pathMapFromServer } from "../../trutil";
import type { ProgressBarVariant } from "../progressbar";
import { ProgressBar } from "../progressbar";
import * as Icon from "react-bootstrap-icons";
import type { TrguiTableFeatures, TrguiTableRef } from "./common";
import { EditableNameField, TrguiTable } from "./common";
import { refreshFileTree, useMutateTorrent, useMutateTorrentPath } from "queries";
import { notifications } from "notifications";
import { useComputedColorScheme } from "components/theme";
import { Badge } from "components/ui/badge";
import { Button } from "components/ui/button";
import { Checkbox } from "components/ui/checkbox";
import { Loader } from "components/ui/loader";
import { TextInput } from "components/ui/fields";
import { Palette, paletteColor } from "palette";
import type { ContextMenuInfo } from "components/contextmenu";
import { ContextMenu, MenuDivider, MenuItem, useContextMenu } from "components/contextmenu";
import { useHotkeysContext } from "hotkeys";
import debounce from "lodash-es/debounce";
import { useCapabilities } from "backend/context";
import { FileIcon } from "components/fileicon";
import classes from "./filetreetable.module.css";
const { TAURI, invoke } = await import(/* webpackChunkName: "taurishim" */"taurishim");

type FileDirEntryKey = keyof FileDirEntryView;
type EntryWantedChangeHandler = (entryPath: string, state: boolean) => void;

interface TableFieldProps {
    fileTree: CachedFileTree,
    entry: FileDirEntryView,
    row: Row<TrguiTableFeatures, FileDirEntryView>,
    fieldName: FileDirEntryKey,
    treeName: string,
    onCheckboxChange: EntryWantedChangeHandler,
}

interface TableField {
    name: FileDirEntryKey,
    label: string,
    component: React.FunctionComponent<TableFieldProps>,
    briefField?: boolean,
}

const AllFields: readonly TableField[] = [
    { name: "name", label: "Name", component: NameField, briefField: true },
    { name: "size", label: "Size", component: ByteSizeField, briefField: true },
    { name: "done", label: "Done", component: ByteSizeField },
    { name: "percent", label: "Percent", component: PercentBarField },
    { name: "priority", label: "Priority", component: PriorityField },
] as const;

/** How the menu of the files asks the name field of a row to start renaming */
const renameRequests = new EventTarget();

function NameField(props: TableFieldProps) {
    const { entry, fileTree } = props;

    const [renameRequest, setRenameRequest] = useState(0);
    useEffect(() => {
        if (props.treeName !== "filetree") return;
        const listener = (e: Event) => {
            if ((e as CustomEvent<string>).detail === props.entry.fullpath) setRenameRequest((n) => n + 1);
        };
        renameRequests.addEventListener("rename", listener);
        return () => {
            renameRequests.removeEventListener("rename", listener);
        };
    }, [props.treeName, props.entry.fullpath]);
    const isDir = entry.subrows.length > 0;

    const onToggleExpand = useCallback((e: React.MouseEvent) => {
        e.stopPropagation();
        props.row.toggleExpanded();
    }, [props]);

    const colorScheme = useComputedColorScheme();

    const mutation = useMutateTorrentPath();

    const updatePath = useCallback((name: string, onStart: () => void, onEnd: () => void) => {
        onStart();
        name = fileSystemSafeName(name);

        mutation.mutate(
            { torrentId: fileTree.torrentId, path: props.entry.fullpath, name },
            {
                onSettled: onEnd,
                onError: () => { notifications.show({ color: "red", message: "Failed to update file path" }); },
                onSuccess: () => {
                    fileTree.updatePath(props.entry.fullpath, name);
                    refreshFileTree(props.treeName);
                },
            });
    }, [mutation, fileTree, props.entry.fullpath, props.treeName]);

    const { renamePaths } = useCapabilities();

    const onArrowLeftRight = useCallback((key: string) => {
        if (props.row.subRows.length === 0) return;
        if (key === "ArrowLeft" && props.row.getIsExpanded()) props.row.toggleExpanded();
        if (key === "ArrowRight" && !props.row.getIsExpanded()) props.row.toggleExpanded();
    }, [props.row]);

    let extensionLength = 0;
    if (props.entry.subrows.length == 0 && props.entry.name.includes(".")) {
        extensionLength = 1 + (props.entry.name.split(".").pop()?.length ?? 0);
    }

    return (
        <EditableNameField
            currentName={props.entry.name}
            onArrowLeftRight={onArrowLeftRight}
            extensionLength={extensionLength}
            onUpdate={(props.treeName === "filetree" && renamePaths) ? updatePath : undefined}
            renameRequest={renameRequest}
        >
            <div style={{ width: `${props.entry.level * 1.6}rem`, flexShrink: 0 }} />
            <div className="mx-auto flex w-[1.4rem] shrink-0 items-center justify-center">
                {props.entry.wantedUpdating
                    ? <Loader size="1.2rem" color={colorScheme === "dark" ? Palette.cyan[4] : Palette.cyan[9]} />
                    : <Checkbox
                        checked={props.entry.want === true || props.entry.want === undefined}
                        indeterminate={props.entry.want === undefined}
                        onCheckedChange={(checked) => {
                            props.onCheckboxChange(props.entry.fullpath, checked === true);
                            refreshFileTree(props.treeName);
                        }}
                        onClick={(e) => { e.stopPropagation(); }}
                        onDoubleClick={(e) => { e.stopPropagation(); }}
                    />}
            </div>
            <div className="icon-container ml-1">
                {isDir
                    ? props.row.getIsExpanded()
                        ? <Icon.DashSquare size="1.1rem" onClick={onToggleExpand} style={{ cursor: "pointer" }} />
                        : <Icon.PlusSquare size="1.1rem" onClick={onToggleExpand} style={{ cursor: "pointer" }} />
                    : <FileIcon name={props.entry.name} />}
            </div>
        </EditableNameField>
    );
}

function ByteSizeField(props: TableFieldProps) {
    const stringValue = useMemo(() => {
        return bytesToHumanReadableStr(props.entry[props.fieldName] as number);
    }, [props]);

    return <div>{stringValue}</div>;
}

function PercentBarField(props: TableFieldProps) {
    const config = useContext(ConfigContext);
    const now = props.entry.percent ?? 0;
    let variant: ProgressBarVariant = "default";
    if (config.values.interface.colorfulProgressbars) {
        if (props.entry.want === false) variant = "grey";
        else if (now === 100) variant = "green";
    }

    return <ProgressBar now={now} className="white-outline" variant={variant} />;
}

function PriorityField(props: TableFieldProps) {
    const priority = props.entry.priority;
    const color = priority === undefined ? undefined : PriorityColors.get(priority);
    return <Badge
        style={{ backgroundColor: color === undefined ? Palette.gray[6] : paletteColor(color) }}
    >
        {priority === undefined ? "mixed" : PriorityStrings.get(priority)}
    </Badge>;
}

interface FileTreeTableProps {
    fileTree: CachedFileTree,
    data: FileDirEntryView[],
    onCheckboxChange: EntryWantedChangeHandler,
    downloadDir?: string,
    brief?: boolean,
}

function entryMatchesSearchTerms(entry: FileDirEntryView, searchTerms: string[]) {
    const path = entry.fullpath.toLowerCase().substring(entry.fullpath.indexOf("/") + 1);
    return searchTerms.every((term) => path.includes(term));
}

export function useUnwantedFiles(ft: CachedFileTree, setUpdating: boolean): EntryWantedChangeHandler {
    const changeHandler = useCallback((entryPath: string, state: boolean) => {
        ft.setWanted(entryPath, state, setUpdating);
    }, [ft, setUpdating]);

    return changeHandler;
}

function useSelected(data: FileDirEntryView[], fileTree: CachedFileTree, searchTerms: string[]) {
    const [selected, setSelected] = useReducer((prev: string[], next: string[]) => {
        if (prev.length === next.length) {
            for (let i = 0; i < prev.length; i++) {
                if (prev[i] !== next[i]) return next;
            }
            return prev;
        }
        return next;
    }, []);

    const deriveNewSelection = useRef<(s: boolean) => string[]>(() => []);
    deriveNewSelection.current = useCallback((selectAll: boolean) => {
        const result: string[] = [];
        const recurse = (entry: FileDirEntryView) => {
            if (
                (selectAll || fileTree.findEntry(entry.fullpath)?.isSelected === true)
                && (entry.subrows.length === 0 || entryMatchesSearchTerms(entry, searchTerms))
            ) {
                result.push(entry.fullpath);
                return;
            }
            entry.subrows.forEach(recurse);
        };
        data.forEach(recurse);
        return result;
    }, [data, fileTree, searchTerms]);

    useEffect(() => {
        if (searchTerms.length === 0) return;

        fileTree.selectAction({ verb: "set", ids: deriveNewSelection.current(false) });
        setSelected(fileTree.getSelected());
    }, [fileTree, searchTerms]);

    const selectAll = useRef(() => { });
    const hk = useHotkeysContext();

    selectAll.current = useCallback(() => {
        fileTree.selectAction({ verb: "set", ids: deriveNewSelection.current(true) });
        setSelected(fileTree.getSelected());
    }, [fileTree]);

    useEffect(() => {
        return () => {
            hk.handlers.selectAll = () => { };
        };
    }, [hk]);

    const selectedReducer = useCallback((action: { verb: "add" | "set" | "toggle", ids: string[], isReset?: boolean }) => {
        fileTree.selectAction(action);
        setSelected(fileTree.getSelected());
        if (action.isReset !== true) {
            hk.handlers.selectAll = () => {
                selectAll.current?.();
            };
        }
    }, [fileTree, hk]);

    return { selected, selectedReducer };
}

function SearchBox({ setSearchTerms }: {
    setSearchTerms: (terms: string[]) => void,
}) {
    const debouncedSetSearchTerms = useMemo(
        () => debounce(setSearchTerms, 500, { trailing: true, leading: false }),
        [setSearchTerms]);

    const searchRef = useRef<HTMLInputElement>(null);

    const onSearchClear = useCallback(() => {
        if (searchRef.current != null) searchRef.current.value = "";
        setSearchTerms([]);
    }, [setSearchTerms]);

    const onSearchInput = useCallback((e: React.FormEvent<HTMLInputElement>) => {
        debouncedSetSearchTerms(
            e.currentTarget.value
                .split(" ")
                .map((s) => s.trim().toLowerCase())
                .filter((s) => s !== ""));
    }, [debouncedSetSearchTerms]);

    return (
        <div>
            <TextInput
                ref={searchRef}
                leftSection={<Icon.Search size="1rem" />}
                rightSection={<Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={onSearchClear}
                    title="Clear"
                >
                    <Icon.XLg size="1rem" color={Palette.red[6]} />
                </Button>}
                placeholder="search files"
                onInput={onSearchInput}
                inputClassName={classes.searchInput}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck="false"
            />
        </div>
    );
}

export function FileTreeTable(props: FileTreeTableProps) {
    const config = useContext(ConfigContext);
    const serverConfig = useContext(ServerConfigContext);
    const onCheckboxChange = props.onCheckboxChange;

    const nameSortFunc = useCallback(
        (rowa: Row<TrguiTableFeatures, FileDirEntryView>, rowb: Row<TrguiTableFeatures, FileDirEntryView>) => {
            const [a, b] = [rowa.original, rowb.original];
            return a.fullpath < b.fullpath ? -1 : 1;
        }, []);

    const columns = useMemo(() => AllFields
        .filter((field) => field.briefField === true || props.brief !== true)
        .map((field): ColumnDef<TrguiTableFeatures, FileDirEntryView> => {
            const cell = (cellProps: CellContext<TrguiTableFeatures, FileDirEntryView, unknown>) => {
                return <field.component
                    fileTree={props.fileTree}
                    fieldName={field.name}
                    entry={cellProps.row.original}
                    row={cellProps.row}
                    treeName={props.brief === true ? "filetreebrief" : "filetree"}
                    onCheckboxChange={onCheckboxChange}
                />;
            };
            const column: ColumnDef<TrguiTableFeatures, FileDirEntryView> = {
                header: field.label,
                accessorKey: field.name,
                cell,
            };
            if (field.name === "name") column.sortFn = nameSortFunc;
            return column;
        }), [props.brief, props.fileTree, nameSortFunc, onCheckboxChange]);

    const getRowId = useCallback((row: FileDirEntryView) => row.fullpath, []);
    const getSubRows = useCallback((row: FileDirEntryView) => row.subrows, []);

    const onEntryOpen = useCallback((rowPath: string, reveal: boolean = false) => {
        if (TAURI) {
            if (props.downloadDir === undefined || props.downloadDir === "") return;
            let path = props.downloadDir;
            if (!path.endsWith("/") && !path.endsWith("\\")) {
                path = path + "/";
            }
            path = path + rowPath;
            path = pathMapFromServer(path, serverConfig);
            invoke("shell_open", { path, reveal }).catch(() => {
                notifications.show({
                    title: "Error opening path",
                    message: path,
                    color: "red",
                });
            });
        }
    }, [props.downloadDir, serverConfig]);

    const onRowDoubleClick = useCallback((row: FileDirEntryView) => {
        const rowPath = row.fullpath + (row.subrows.length > 0 ? "/" : "");
        onEntryOpen(rowPath);
    }, [onEntryOpen]);

    const [info, setInfo, handler] = useContextMenu();

    const tableRef = useRef<TrguiTableRef | undefined>(undefined);

    const [searchTerms, setSearchTerms] = useState<string[]>([]);

    const data = useMemo(() => {
        if (searchTerms.length === 0) return props.data;

        const filter = (entries: FileDirEntryView[]) => {
            const result: FileDirEntryView[] = [];
            entries.forEach((entry) => {
                if (entry.subrows.length > 0) {
                    const copy = { ...entry };
                    copy.subrows = filter(copy.subrows);
                    if (copy.subrows.length > 0 || entryMatchesSearchTerms(copy, searchTerms)) {
                        result.push(copy);
                    }
                } else if (entryMatchesSearchTerms(entry, searchTerms)) {
                    result.push(entry);
                }
            });
            return result;
        };

        return filter(props.data);
    }, [searchTerms, props.data]);

    useEffect(() => {
        if (searchTerms.length > 0) tableRef.current?.setExpanded(true);
        else tableRef.current?.setExpanded(false);
    }, [searchTerms]);

    const [current, setCurrent] = useState("");
    const { selected, selectedReducer } = useSelected(data, props.fileTree, searchTerms);

    useEffect(() => {
        selectedReducer({ verb: "set", ids: [], isReset: true });
        setCurrent("");
    }, [props.fileTree.torrenthash, selectedReducer]);

    const [showFileSearchBox, toggleFileSearchBox] = useReducer((shown: boolean) => {
        const show = !shown;
        if (!show) setSearchTerms([]);
        config.values.interface.showFilesSearchBox = show;
        return show;
    }, config.values.interface.showFilesSearchBox);

    return (
        <div
            className="flex h-full w-full flex-col"
            onContextMenu={handler}
        >
            {props.brief === true
                ? <></>
                : <FiletreeContextMenu
                    contextMenuInfo={info}
                    setContextMenuInfo={setInfo}
                    fileTree={props.fileTree}
                    selected={selected}
                    currentRow={current}
                    onEntryOpen={onEntryOpen}
                    setExpanded={tableRef.current?.setExpanded}
                    toggleFileSearchBox={toggleFileSearchBox}
                />}
            {showFileSearchBox && <SearchBox setSearchTerms={setSearchTerms} />}
            <div style={{ flexGrow: 1 }}>
                <TrguiTable<FileDirEntryView> {...{
                    tablename: props.brief === true ? "filetreebrief" : "filetree",
                    tableRef,
                    columns,
                    data,
                    selected,
                    getRowId,
                    getSubRows,
                    selectedReducer,
                    setCurrent,
                    onRowDoubleClick,
                }}
                />
            </div>
        </div>
    );
}

function FiletreeContextMenu(props: {
    contextMenuInfo: ContextMenuInfo,
    setContextMenuInfo: (i: ContextMenuInfo) => void,
    fileTree: CachedFileTree,
    selected: string[],
    currentRow: string,
    onEntryOpen: (rowPath: string, reveal: boolean) => void,
    setExpanded?: (state: boolean) => void,
    toggleFileSearchBox: () => void,
}) {
    const config = useContext(ConfigContext);

    const { onEntryOpen } = props;
    const onOpen = useCallback((reveal: boolean) => {
        const entry = props.fileTree.findEntry(props.currentRow);
        if (entry === undefined) return;
        const rowPath = entry.fullpath + (isDirEntry(entry) ? "/" : "");
        onEntryOpen(rowPath, reveal);
    }, [onEntryOpen, props.fileTree, props.currentRow]);

    const { renamePaths } = useCapabilities();
    const onRename = useCallback(() => {
        const path = props.currentRow;
        // once the menu is gone, it would take the focus from the name being typed
        setTimeout(() => {
            renameRequests.dispatchEvent(new CustomEvent("rename", { detail: path }));
        }, 0);
    }, [props.currentRow]);

    const { mutate } = useMutateTorrent();

    const setPriority = useCallback((priority: Priority) => {
        const fileIds = Array.from(props.selected
            .map((path) => props.fileTree.getChildFilesIndexes(path))
            .reduce((set, curIds) => {
                curIds.forEach((id) => set.add(id));
                return set;
            }, new Set<number>()));

        mutate(
            {
                torrentIds: [props.fileTree.torrentId],
                changes: {
                    filePriority: { indexes: fileIds, priority },
                },
            },
            {
                onSuccess: () => {
                    notifications.show({
                        message: "Priority updated",
                        color: "green",
                    });
                },
            },
        );
    }, [mutate, props.fileTree, props.selected]);

    const setWanted = useCallback((wanted: boolean) => {
        const fileIds = Array.from(props.selected
            .map((path) => props.fileTree.getChildFilesIndexes(path))
            .reduce((set, curIds) => {
                curIds.forEach((id) => set.add(id));
                return set;
            }, new Set<number>()));

        mutate(
            {
                torrentIds: [props.fileTree.torrentId],
                changes: {
                    [wanted ? "filesWanted" : "filesUnwanted"]: fileIds,
                },
            },
            {
                onSuccess: () => {
                    notifications.show({
                        message: "Files updated",
                        color: "green",
                    });
                },
            },
        );
    }, [mutate, props.fileTree, props.selected]);

    const [flatFileTree, toggleFlatFileTree] = useReducer((value: boolean) => {
        value = !value;
        config.values.interface.flatFileTree = value;
        refreshFileTree("filetree");
        return value;
    }, config.values.interface.flatFileTree);

    return (
        <ContextMenu contextMenuInfo={props.contextMenuInfo} setContextMenuInfo={props.setContextMenuInfo}>
            {TAURI && <>
                <MenuItem
                    onClick={() => { onOpen(false); }}
                    leftSection={<Icon.BoxArrowUpRight size="1.1rem" />}
                    disabled={props.currentRow === ""}
                >
                    <span className="font-bold">Open</span>
                </MenuItem>
                <MenuItem
                    onClick={() => { onOpen(true); }}
                    leftSection={<Icon.Folder2Open size="1.1rem" />}
                    disabled={props.currentRow === ""}
                >
                    Open folder
                </MenuItem>
                <MenuDivider />
            </>}
            {renamePaths && <>
                <MenuItem
                    onClick={onRename}
                    leftSection={<Icon.InputCursorText size="1.1rem" />}
                    rightSection={<span className="text-muted-foreground">F2</span>}
                    disabled={props.currentRow === ""}
                >
                    Rename
                </MenuItem>
                <MenuDivider />
            </>}
            <MenuItem
                onClick={() => { setPriority(Priorities.high); }}
                leftSection={<Icon.CircleFill color="tomato" size="1.1rem" />}
                disabled={props.selected.length === 0}
            >
                High priority
            </MenuItem>
            <MenuItem
                onClick={() => { setPriority(Priorities.normal); }}
                leftSection={<Icon.CircleFill color="seagreen" size="1.1rem" />}
                disabled={props.selected.length === 0}
            >
                Normal priority
            </MenuItem>
            <MenuItem
                onClick={() => { setPriority(Priorities.low); }}
                leftSection={<Icon.CircleFill color="gold" size="1.1rem" />}
                disabled={props.selected.length === 0}
            >
                Low priority
            </MenuItem>
            <MenuDivider />
            <MenuItem
                onClick={() => { setWanted(true); }}
                leftSection={<Checkbox checked tabIndex={-1} className="pointer-events-none" />}
                disabled={props.selected.length === 0}
            >
                Set wanted
            </MenuItem>
            <MenuItem
                onClick={() => { setWanted(false); }}
                leftSection={<Checkbox checked={false} tabIndex={-1} className="pointer-events-none" />}
                disabled={props.selected.length === 0}
            >
                Set unwanted
            </MenuItem>
            <MenuDivider />
            <MenuItem
                onClick={() => { props.setExpanded?.(true); }}
                leftSection={<Icon.PlusSquare size="1.1rem" />}
            >
                Expand all
            </MenuItem>
            <MenuItem
                onClick={() => { props.setExpanded?.(false); }}
                leftSection={<Icon.DashSquare size="1.1rem" />}
            >
                Collapse all
            </MenuItem>
            <MenuDivider />
            <MenuItem
                onClick={props.toggleFileSearchBox}
                leftSection={<Icon.Search size="1.1rem" />}
            >
                Toggle search
            </MenuItem>
            <MenuItem
                onClick={toggleFlatFileTree}
                leftSection={<Checkbox checked={!flatFileTree} tabIndex={-1} className="pointer-events-none" />}
            >
                Show as tree
            </MenuItem>
        </ContextMenu>
    );
}

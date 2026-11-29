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

import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ModalState, LocationData } from "./common";
import { CategoryInput, HkModal, TorrentLabels, TorrentLocation, useTorrentLocation } from "./common";
import type { AddTorrentResult, Priority, Torrent } from "backend/types";
import { PriorityColors, PriorityStrings } from "backend/types";
import { useBackend, useCapabilities, useLabelNames, useServerTorrentData } from "backend/context";
import { CachedFileTree } from "cachedfiletree";
import { FileTreeTable, useUnwantedFiles } from "components/tables/filetreetable";
import { notifications } from "notifications";
import type { TorrentAddQueryParams } from "queries";
import { useAddTorrent, useFileTree, useMutateTorrentPath, useTorrentAddTrackers } from "queries";
import { AddTorrentPriorityOptions, ConfigContext, ServerConfigContext } from "config";
import type { ServerTabsRef } from "components/servertabs";
import { bytesToHumanReadableStr, decodeMagnetLink, fileSystemSafeName } from "trutil";
import { useToggle } from "hooks";
import * as Icon from "react-bootstrap-icons";
import classes from "./add.module.css";
import { paletteColor } from "palette";
import { cn } from "lib/utils";
import { Button } from "components/ui/button";
import { CheckboxField, TextInput, TextareaField } from "components/ui/fields";
import { SegmentedControl } from "components/ui/segmented-control";
import { Separator } from "components/ui/separator";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "components/ui/dropdown-menu";

const { TAURI, dialogOpen, invoke } = await import(/* webpackChunkName: "taurishim" */"taurishim");

interface AddCommonProps extends React.PropsWithChildren {
    opened: boolean,
    location: LocationData,
    labels: string[],
    setLabels: React.Dispatch<string[]>,
    category: string,
    setCategory: (category: string) => void,
    start: boolean,
    setStart: (b: boolean) => void,
    sequential: boolean,
    setSequential: (b: boolean) => void,
    priority: Priority,
    setPriority: (p: Priority) => void,
    disabled?: boolean,
}

function AddCommon(props: AddCommonProps) {
    const capabilities = useCapabilities();
    const labelNames = useLabelNames();
    const priorityColor = PriorityColors.get(props.priority);

    return <>
        <TorrentLocation
            {...props.location}
            inputLabel="Download directory"
            placeholder="The server's default folder"
            disabled={props.disabled}
        />
        {capabilities.categories
            && <CategoryInput
                category={props.category}
                setCategory={props.setCategory}
                inputLabel="Category"
                disabled={props.disabled}
                enabled={props.opened}
            />}
        {capabilities.labelsOnAdd
            && <TorrentLabels
                labels={props.labels}
                setLabels={props.setLabels}
                inputLabel={labelNames.Many}
                disabled={props.disabled}
            />}
        <div className="flex flex-wrap items-center gap-2">
            <CheckboxField
                label="Start torrent"
                checked={props.start}
                disabled={props.disabled}
                onChange={props.setStart}
                className="my-4"
            />
            {capabilities.sequentialOnAdd
                && <CheckboxField
                    label="Sequential"
                    checked={props.sequential}
                    disabled={props.disabled}
                    onChange={props.setSequential}
                    className="my-4"
                />}
            <div style={{ flexGrow: 1 }} />
            {props.children}
            {capabilities.torrentPriority
                && <SegmentedControl
                    color={priorityColor === undefined ? undefined : paletteColor(priorityColor)}
                    value={String(props.priority)}
                    onChange={(value) => { props.setPriority(+value as Priority); }}
                    disabled={props.disabled}
                    data={Array.from(PriorityStrings.entries()).map(([k, v]) => ({
                        value: String(k),
                        label: v,
                    }))}
                />}
        </div>
    </>;
}

interface AddCommonModalProps extends ModalState {
    serverName: string,
    uri: string | File | undefined,
    tabsRef: React.RefObject<ServerTabsRef | null>,
}

function useCommonProps(opened: boolean) {
    const config = useContext(ConfigContext);
    const location = useTorrentLocation();
    const [labels, setLabels] = useState<string[]>([]);
    const [category, setCategory] = useState("");
    const [start, setStart] = useState<boolean>(true);
    const [sequential, setSequential] = useState<boolean>(false);
    const [priority, setPriority] = useState<Priority>(0);

    useEffect(() => {
        if (opened) {
            if (config.values.interface.addTorrentStart === "remember selection") {
                setStart(config.values.interface.addTorrentStartSelection);
            } else {
                setStart(config.values.interface.addTorrentStart === "default on");
            }
            if (config.values.interface.addTorrentPriority === "remember selection") {
                setPriority(config.values.interface.addTorrentPrioritySelection);
            } else {
                setPriority((AddTorrentPriorityOptions.indexOf(
                    config.values.interface.addTorrentPriority) - 1) as Priority);
            }
            setSequential(config.values.interface.addTorrentSequential);
        }
    }, [config, opened]);

    const props = useMemo<AddCommonProps>(() => ({
        opened,
        location,
        labels,
        setLabels,
        category,
        setCategory,
        start,
        setStart,
        sequential,
        setSequential,
        priority,
        setPriority,
    }), [opened, location, labels, category, start, sequential, priority]);

    return useMemo(() => ({
        props,
        onAdd: () => {
            config.values.interface.addTorrentStartSelection = start;
            config.values.interface.addTorrentPrioritySelection = priority;
            config.values.interface.addTorrentSequential = sequential;
        },
    }), [config, props, start, priority, sequential]);
}

function TabSwitchDropdown({ tabsRef }: { tabsRef: React.RefObject<ServerTabsRef | null> }) {
    const serverConfig = useContext(ServerConfigContext);

    const [value, setValue] = useState(serverConfig.name);

    useEffect(() => {
        setValue(serverConfig.name);
    }, [serverConfig]);

    const onChange = useCallback((value: string) => {
        setValue(value);
        const tabIndex = tabsRef.current?.getOpenTabs().findIndex((v) => v === value);
        if (tabIndex !== undefined) tabsRef.current?.switchTab(tabIndex);
    }, [tabsRef]);

    return (
        tabsRef.current == null
            ? <></>
            : <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" title="Switch server">
                        {value}
                    </Button>
                </DropdownMenuTrigger>

                <DropdownMenuContent align="start" className="w-[200px]">
                    {tabsRef.current.getOpenTabs().map((tab) =>
                        <DropdownMenuItem key={tab} onClick={() => { onChange(tab); }}>{tab}</DropdownMenuItem>)}
                </DropdownMenuContent>
            </DropdownMenu>
    );
}

interface LinkData {
    link: string,
    magnetData: {
        hash: string,
        trackers: string[],
    } | null,
    existingTorrent: Torrent | undefined,
}

export function AddMagnet(props: AddCommonModalProps) {
    const serverData = useServerTorrentData();
    const [magnet, setMagnet] = useState<string>("");

    useEffect(() => {
        if (props.opened) {
            if (typeof props.uri === "string") setMagnet(props.uri);
            else setMagnet("");
        }
    }, [props.uri, props.opened]);

    const [magnetData, setMagnetData] = useState<{ hash: string, trackers: string[] }>();

    useEffect(() => {
        const links = magnet.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
        if (links.length > 1) {
            setMagnetData(undefined);
        } else {
            setMagnetData(decodeMagnetLink(magnet));
        }
    }, [magnet]);

    const [existingTorrent, setExistingTorrent] = useState<Torrent>();

    useEffect(() => {
        if (magnetData !== undefined && magnetData.hash !== "") {
            const torrent = serverData.torrents.find((t) => t.id === magnetData.hash);
            setExistingTorrent(torrent);
        } else {
            setExistingTorrent(undefined);
        }
    }, [serverData, props.serverName, magnetData]);

    const common = useCommonProps(props.opened);
    const { close } = props;
    const addMutation = useAddTorrent(
        useCallback((result: AddTorrentResult) => {
            notifications.show({
                title: result.outcome === "duplicate" ? "Torrent already exists" : "Torrent added",
                message: result.name,
                color: "green",
            });
        }, []),
        useCallback((e) => {
            console.error("Failed to add torrent:", e);
            notifications.show({
                title: "Error adding torrent",
                message: String(e),
                color: "red",
            });
        }, []),
    );
    const mutateAddTrackers = useTorrentAddTrackers();

    // capturing the backend here instead of in the mutation hook to keep it
    // throughout the batch regardless of server switches or closed tabs
    const backend = useBackend();

    const onAdd = useCallback(() => {
        if (magnet === "") return;

        common.onAdd();
        const links = magnet.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
        if (links.length === 0) return;

        const queue: LinkData[] = [];

        // Parse all links and determine if each is new or existing
        for (const link of links) {
            const parsed = decodeMagnetLink(link);
            if (parsed === null) continue;

            let existing: Torrent | undefined = undefined;
            if (parsed.hash !== "") {
                const torrent = serverData.torrents.find((t) => t.id === parsed.hash);
                if (torrent !== undefined) {
                    existing = torrent;
                }
            }

            queue.push({ link, magnetData: parsed, existingTorrent: existing });
        }

        if (queue.length === 0) return;

        let currentIndex = 0;

        const updateNotification = queue.length <= 1
            ? ""
            : notifications.show({
                message: `Processing magnet links (0/${queue.length})`,
                color: "blue",
                autoClose: false,
            });

        const processNextLink = () => {
            if (currentIndex >= queue.length) {
                // All links processed
                setMagnet("");
                if (updateNotification !== "") {
                    notifications.update({
                        id: updateNotification,
                        message: `Processed ${queue.length} magnet links`,
                        color: "blue",
                        autoClose: true,
                    });
                }
                return;
            }

            if (updateNotification !== "") {
                notifications.update({
                    id: updateNotification,
                    message: `Processing magnet links (${currentIndex + 1}/${queue.length})`,
                    color: "blue",
                    autoClose: false,
                });
            }

            const current = queue[currentIndex];
            if (current.existingTorrent === undefined) {
                // New torrent - add
                addMutation.mutate(
                    {
                        backend,
                        torrent: {
                            url: current.link,
                            hash: current.magnetData?.hash,
                            downloadDir: common.props.location.path,
                            labels: common.props.labels,
                            category: common.props.category.trim(),
                            paused: !common.props.start,
                            sequential: common.props.sequential,
                            priority: common.props.priority,
                        },
                        canRename: false,
                    },
                    {
                        onSettled: () => {
                            currentIndex++;
                            processNextLink();
                        },
                    },
                );
            } else {
                // Existing torrent - add trackers
                mutateAddTrackers(
                    { torrentId: current.existingTorrent.id, trackers: current.magnetData?.trackers ?? [] },
                    {
                        onSuccess: () => {
                            notifications.show({
                                message: "Trackers updated",
                                color: "green",
                            });
                            currentIndex++;
                            processNextLink();
                        },
                        onError: (error) => {
                            console.error("Failed to add trackers:", error);
                            notifications.show({
                                title: "Error adding trackers",
                                message: String(error),
                                color: "red",
                            });
                            currentIndex++;
                            processNextLink();
                        },
                    },
                );
            }
        };

        common.props.location.addPath(common.props.location.path);

        close();
        processNextLink();
    }, [backend, serverData, common, addMutation, mutateAddTrackers, close, magnet]);

    const config = useContext(ConfigContext);
    const shouldOpen = !config.values.interface.skipAddDialog || typeof props.uri !== "string";
    useEffect(() => {
        if (props.opened && !shouldOpen) {
            onAdd();
        }
    }, [onAdd, props.opened, shouldOpen]);

    const addDisabled = existingTorrent !== undefined && (magnetData?.trackers.length ?? 0) === 0;

    return <>
        {props.opened && shouldOpen
            && <HkModal
                opened={true}
                onClose={close}
                size="xl"
                title={<div className="flex w-full items-center justify-between">
                    <span>Add torrent by magnet link or URL</span>
                    {TAURI && <TabSwitchDropdown tabsRef={props.tabsRef} />}
                </div>}
            >
                <Separator className="my-1.5" />
                <TextareaField
                    label="Magnet links, one per line"
                    value={magnet}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => { setMagnet(e.currentTarget.value); }}
                    onKeyDown={(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
                        if (e.key === "Enter" && e.ctrlKey && !addDisabled) onAdd();
                    }}
                    error={existingTorrent === undefined
                        ? undefined
                        : "Torrent already exists"}
                    data-autofocus
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck="false"
                    minRows={6}
                    maxRows={25}
                />
                <AddCommon {...common.props} disabled={existingTorrent !== undefined} />
                <Separator className="my-1.5" />
                <div className="flex justify-center gap-2">
                    <Button
                        onClick={onAdd}
                        disabled={addDisabled}
                    >
                        {existingTorrent === undefined ? "Add" : "Add trackers"}
                    </Button>
                    <Button onClick={props.close} variant="light">Cancel</Button>
                </div>
            </HkModal>}
    </>;
}

async function readLocalTorrent(file: File): Promise<string> {
    return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => {
            const b64 = (reader.result as string).match(/data:[^/]*\/[^;]*;base64,(.*)/)?.[1];
            if (b64 === undefined) {
                throw Error("Error reading file");
            }
            resolve(b64);
        };
        reader.readAsDataURL(file);
    });
}

function useTauriReadFile(
    props: AddCommonModalProps,
    torrentData: TorrentFileData[] | undefined,
    setTorrentData: React.Dispatch<React.SetStateAction<TorrentFileData[] | undefined>>,
) {
    useEffect(() => {
        if (TAURI && props.opened && torrentData === undefined) {
            const readFile = async (path: string | string[] | null) => {
                if (path == null) {
                    return undefined;
                }
                if (Array.isArray(path)) {
                    return await Promise.all(path.map(
                        async (p) => await invoke<TorrentFileData>("read_file", { path: p })));
                }
                return [await invoke<TorrentFileData>("read_file", { path })];
            };

            let uri = props.uri;
            if (typeof uri === "string" && uri.startsWith("file://")) {
                uri = decodeURIComponent(uri.substring(7));
            }

            const pathPromise = typeof uri === "string"
                ? Promise.resolve(uri)
                : dialogOpen({
                    title: "Select torrent file",
                    filters: [{
                        name: "Torrent",
                        extensions: ["torrent"],
                    }],
                    multiple: true,
                });

            pathPromise.then(readFile)
                .then((torrentData) => {
                    setTorrentData(torrentData);
                    if (torrentData === undefined) {
                        props.close();
                    }
                }).catch((e) => {
                    notifications.show({
                        title: "Error reading torrent",
                        message: String(e),
                        color: "red",
                    });
                    props.close();
                });
        }
    }, [props, setTorrentData, torrentData]);
}

function useWebappReadFile(
    props: AddCommonModalProps,
    filesInputRef: React.RefObject<HTMLInputElement | null>,
    close: () => void,
    setTorrentData: React.Dispatch<React.SetStateAction<TorrentFileData[] | undefined>>,
) {
    useEffect(() => {
        if (!TAURI && props.opened) {
            if (props.uri === undefined) {
                if (filesInputRef.current != null) {
                    filesInputRef.current.value = "";
                    filesInputRef.current.click();
                }
                close();
            } else {
                const file = props.uri as File;
                readLocalTorrent(file).then((b64) => {
                    setTorrentData([{
                        torrentPath: "",
                        metadata: b64,
                        name: file.name,
                        hash: "",
                        files: null,
                        trackers: [],
                        length: 0,
                    }]);
                }).catch(() => {
                    notifications.show({
                        title: "Error reading file",
                        message: file.name,
                        color: "red",
                    });
                    close();
                });
            }
        }
    }, [props.opened, props.uri, close, filesInputRef, setTorrentData]);
}

function useFilesInput(
    filesInputRef: React.RefObject<HTMLInputElement | null>,
    close: () => void,
    setTorrentData: React.Dispatch<TorrentFileData[] | undefined>,
) {
    useEffect(() => {
        const input = filesInputRef.current;
        const fileInputListener = (e: Event) => {
            const element = e.target as HTMLInputElement;
            if (element.files == null) {
                close();
            } else {
                const files = [...element.files];
                Promise.all(files.map(readLocalTorrent)).then((filesData) => {
                    setTorrentData(filesData.map((b64, i) => ({
                        torrentPath: "",
                        metadata: b64,
                        name: files[i].name,
                        hash: "",
                        files: null,
                        trackers: [],
                        length: 0,
                    })));
                }).catch((e) => {
                    notifications.show({
                        title: "Error reading file",
                        message: e,
                        color: "red",
                    });
                    close();
                });
            }
        };

        if (!TAURI) {
            input?.addEventListener("change", fileInputListener);
        }
        return () => {
            if (!TAURI) input?.removeEventListener("change", fileInputListener);
        };
    }, [close, filesInputRef, setTorrentData]);
}

interface TorrentFileData {
    torrentPath: string,
    metadata: string,
    name: string,
    hash: string,
    files: Array<{
        name: string,
        length: number,
    }> | null,
    trackers: string[],
    length: number,
}

export function AddTorrent(props: AddCommonModalProps) {
    const config = useContext(ConfigContext);
    const serverData = useServerTorrentData();
    const common = useCommonProps(props.opened);
    const [torrentData, setTorrentData] = useState<TorrentFileData[]>();
    const [torrentName, setTorrentName] = useState("");

    const existingTorrent = useMemo(() => {
        if (torrentData !== undefined && torrentData.length === 1) {
            return serverData.torrents.find((t) => t.id === torrentData[0].hash);
        }
        return undefined;
    }, [serverData.torrents, torrentData]);

    const { close } = props;

    const filesInputRef = useRef<HTMLInputElement>(null);

    useFilesInput(filesInputRef, close, setTorrentData);
    useWebappReadFile(props, filesInputRef, close, setTorrentData);
    useTauriReadFile(props, torrentData, setTorrentData);

    const fileTree = useMemo(() => new CachedFileTree(torrentData?.[0]?.hash ?? "", ""), [torrentData]);
    const [wantedSize, setWantedSize] = useState(0);

    const { data, refetch } = useFileTree("filetreebrief", fileTree);
    useEffect(() => {
        if (torrentData === undefined) return;

        if (torrentData.length === 1 && torrentData[0].files != null) {
            const { hash, name, files } = torrentData[0];
            fileTree.parse({ id: hash, name, files }, true);
            setWantedSize(fileTree.getWantedSize());
            void refetch();
        } else {
            const totalSize = torrentData.reduce((total, { length }) => total + length, 0);
            setWantedSize(totalSize);
        }
    }, [torrentData, fileTree, refetch]);

    const unwantedHandler = useUnwantedFiles(fileTree, false);

    const onCheckboxChange = useCallback((entryPath: string, state: boolean) => {
        unwantedHandler(entryPath, state);
        setWantedSize(fileTree.getWantedSize());
    }, [fileTree, unwantedHandler]);

    const setAllWanted = useCallback((wanted: boolean) => {
        onCheckboxChange(fileTree.tree.fullpath, wanted);
        void refetch();
    }, [fileTree, onCheckboxChange, refetch]);

    const pathMutation = useMutateTorrentPath();

    const addMutation = useAddTorrent(
        useCallback((result: AddTorrentResult, vars: TorrentAddQueryParams) => {
            notifications.show({
                title: result.outcome === "duplicate" ? "Torrent already exists" : "Torrent added",
                message: result.name,
                color: "green",
            });
            if (result.outcome === "added") {
                const safeName = fileSystemSafeName(vars.name ?? "_");

                if (TAURI && vars.canRename && result.id !== undefined && result.name != safeName) {
                    pathMutation.mutate(
                        {
                            backend: vars.backend,
                            torrentId: result.id,
                            path: result.name,
                            name: safeName,
                        },
                        {
                            onError: (e) => {
                                notifications.show({
                                    title: "Error renaming torrent",
                                    message: String(e),
                                    color: "red",
                                });
                            },
                        });
                }
            }
            if (TAURI && config.values.app.deleteAdded && vars.filePath !== undefined) {
                void invoke("remove_file", { path: vars.filePath });
            }
        }, [config.values.app.deleteAdded, pathMutation]),
        useCallback((e) => {
            console.error("Failed to add torrent:", e);
            notifications.show({
                title: "Error adding torrent",
                message: String(e),
                color: "red",
            });
        }, []),
    );
    const mutateAddTrackers = useTorrentAddTrackers();

    const backend = useBackend();

    const onAdd = useCallback(() => {
        if (torrentData === undefined) return;

        common.onAdd();

        if (existingTorrent === undefined) {
            void Promise.all(torrentData.map(async (td) => {
                return await addMutation.mutateAsync(
                    {
                        backend,
                        torrent: {
                            metainfo: td.metadata,
                            hash: td.hash,
                            downloadDir: common.props.location.path,
                            labels: common.props.labels,
                            category: common.props.category.trim(),
                            paused: !common.props.start,
                            sequential: common.props.sequential,
                            priority: common.props.priority,
                            unwanted: (td.files == null || torrentData.length > 1) ? undefined : fileTree.getUnwanted(),
                        },
                        canRename: torrentData.length == 1,
                        name: torrentName,
                        filePath: td.torrentPath,
                    },
                );
            }));

            common.props.location.addPath(common.props.location.path);
        } else {
            mutateAddTrackers(
                { torrentId: existingTorrent.id, trackers: torrentData[0].trackers },
                {
                    onSuccess: () => {
                        notifications.show({
                            message: "Trackers updated",
                            color: "green",
                        });
                    },
                    onSettled: () => {
                        if (TAURI && config.values.app.deleteAdded && torrentData[0].torrentPath !== undefined) {
                            void invoke("remove_file", { path: torrentData[0].torrentPath });
                        }
                    },
                },
            );
        }
        setTorrentData(undefined);
        close();
    }, [backend, torrentData, torrentName, existingTorrent, close, common, addMutation, fileTree, mutateAddTrackers, config]);

    const shouldOpen = !config.values.interface.skipAddDialog && torrentData !== undefined;
    useEffect(() => {
        if (torrentData !== undefined && !shouldOpen) {
            onAdd();
        }
    }, [onAdd, torrentData, shouldOpen]);

    const modalClose = useCallback(() => {
        setTorrentData(undefined);
        close();
    }, [close]);

    useEffect(() => {
        if (torrentData === undefined || torrentData.length < 1) setTorrentName("");
        else setTorrentName(fileSystemSafeName(torrentData[0].name.replace(/\.torrent$/i, "")));
    }, [torrentData]);

    const torrentExists = existingTorrent !== undefined;

    const [fullScreen, toggleFullScreen] = useToggle();

    return (<>
        {!TAURI && <input
            ref={filesInputRef}
            type="file"
            accept=".torrent"
            multiple
            style={{ position: "absolute", top: "-20rem", zIndex: -1 }}
        />}
        {shouldOpen
            && <HkModal
                opened={true}
                onClose={modalClose}
                size="xl"
                fullScreen={fullScreen}
                bodyClassName={fullScreen ? "flex-grow" : undefined}
                title={<div className="flex w-full items-center">
                    <span>Add torrent</span>
                    <div className={classes.flexGrow} />
                    {TAURI && <>
                        <TabSwitchDropdown tabsRef={props.tabsRef} />
                        <Button variant="ghost" size="icon-sm" onClick={() => { toggleFullScreen(); }}>
                            {fullScreen ? <Icon.FullscreenExit /> : <Icon.ArrowsFullscreen />}
                        </Button>
                    </>}
                </div>}
            >
                <Separator className="my-1.5" />
                {torrentExists
                    ? <div className="text-lg font-bold text-destructive">Torrent already exists</div>
                    : <TextInput
                        disabled={!TAURI || torrentData.length > 1}
                        value={torrentName}
                        onChange={(e) => setTorrentName(e.target.value)}
                    />}
                <AddCommon {...common.props} disabled={torrentExists}>
                    {(wantedSize > 0 || torrentData[0].files != null)
                        && <span>{bytesToHumanReadableStr(wantedSize)}</span>}
                    {(torrentData.length > 1 || torrentData[0].files == null)
                        ? <></>
                        : <>
                            <Button
                                variant="ghost"
                                disabled={torrentExists}
                                onClick={() => { setAllWanted(true); }}
                                title="Mark all files wanted"
                            >
                                All
                            </Button>
                            <Button
                                variant="ghost"
                                disabled={torrentExists}
                                onClick={() => { setAllWanted(false); }}
                                title="Mark all files unwanted"
                            >
                                None
                            </Button>
                        </>}
                </AddCommon>
                {(torrentData.length > 1 || torrentData[0].files == null)
                    ? <></>
                    : <div className={cn("w-full", fullScreen ? "min-h-[15rem]" : "h-[15rem]", classes.fileTreeContainer)}>
                        <FileTreeTable
                            fileTree={fileTree}
                            data={data}
                            brief
                            onCheckboxChange={onCheckboxChange}
                        />
                    </div>}
                <Separator className="my-1.5" />
                <div className="flex justify-center gap-2">
                    <Button
                        onClick={onAdd}
                        data-autofocus
                        disabled={torrentExists && torrentData[0].trackers.length === 0}
                    >
                        {!torrentExists ? "Add" : "Add trackers"}
                    </Button>
                    <Button onClick={modalClose} variant="light">Cancel</Button>
                </div>
            </HkModal>}
    </>);
}

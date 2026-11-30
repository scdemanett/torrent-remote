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

import classes from "./server.module.css";
import React, { useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { SplitType } from "../config";
import { ConfigContext, ServerConfigContext } from "../config";
import type { ServerTorrentData } from "backend/context";
import type { Capabilities, Torrent, TorrentField, TorrentId } from "backend/types";
import { ServerCapabilitiesContext, ServerSelectedTorrentsContext, ServerTorrentDataContext, useBackend } from "backend/context";
import { NoCapabilities } from "backend/backend";
import { MemoizedDetails } from "./details";
import type { TorrentFilter } from "./filters";
import { DefaultFilter, Filters } from "./filters";
import type { FilterAction } from "./filtersections";
import { applyServerFilterAction } from "./filtersections";
import { Statusbar } from "./statusbar";
import { TorrentTable, useInitialTorrentRequiredFields } from "./tables/torrenttable";
import { MemoizedToolbar } from "./toolbar";
import { useRefreshSession, useSession, useTorrentList } from "queries";
import type { ModalCallbacks } from "./modals/servermodals";
import { MemoizedServerModals } from "./modals/servermodals";
import { useAppHotkeys, useHotkeysContext } from "hotkeys";
import { SplitLayout } from "./splitlayout";
import { useDisclosure, useToggle } from "hooks";
import type { ServerTabsRef } from "./servertabs";
import { Loader, Overlay } from "./ui/loader";

const { TAURI, appWindow, invoke } = await import(/* webpackChunkName: "taurishim" */"taurishim");

/** What a server tab shows until a filter is chosen in it */
const InitialFilters: TorrentFilter[] = [{ id: "", filter: DefaultFilter }];

/**
 * The filters chosen in the filter panel. Each server tab has its own: this
 * component stays mounted when the tab changes, and a directory, tracker or
 * category picked on one server would leave the list of another empty.
 */
function useCurrentFilters(server: string) {
    const [filters, dispatch] = useReducer(applyServerFilterAction<TorrentFilter>, {});
    const currentFilters = filters[server] ?? InitialFilters;
    const setCurrentFilters = useCallback((action: FilterAction<TorrentFilter>) => {
        dispatch({ ...action, server, initial: InitialFilters });
    }, [server]);
    return [currentFilters, setCurrentFilters] as const;
}

/**
 * The search box. Each server tab has its own text, like the filters: this
 * component stays mounted when the tab changes.
 */
function useSearch(server: string) {
    const [texts, setTexts] = useState<Readonly<Record<string, string>>>({});
    const text = texts[server] ?? "";
    // bound to the server it was made for: a text that arrives late, after
    // the tab changed, still goes where it was typed
    const setText = useCallback((text: string) => {
        setTexts((texts) => ({ ...texts, [server]: text }));
    }, [server]);

    const terms = useMemo(
        () => text.split(" ").map((s) => s.trim().toLowerCase()).filter((s) => s !== ""),
        [text]);

    return { terms, text, setText };
}

function useSelected() {
    const hk = useHotkeysContext();
    const selectAll = useRef(() => { });

    const [selectedTorrents, selectedReducer] = useReducer((
        selected: Set<TorrentId>,
        action: { verb: "add" | "set" | "toggle" | "filter", ids: string[] },
    ) => {
        let result = new Set(selected);
        const ids = action.ids;
        if (action.verb === "set") {
            result.clear();
            for (const id of ids) result.add(id);
        } else if (action.verb === "add") {
            for (const id of ids) result.add(id);
        } else if (action.verb === "filter") {
            result = new Set(Array.from(result).filter((t) => ids.includes(t)));
            if (result.size === selected.size) result = selected;
        } else if (action.verb === "toggle") {
            for (const id of ids) {
                if (!result.delete(id)) result.add(id);
            }
        }

        if (action.verb !== "filter") hk.handlers.selectAll = () => {
            selectAll.current?.();
        };

        return result;
    }, new Set<TorrentId>());

    useEffect(() => {
        return () => {
            hk.handlers.selectAll = () => { };
        };
    }, [hk]);

    return { selectedTorrents, selectedReducer, selectAll };
}

interface ServerContextProps extends React.PropsWithChildren {
    data: ServerTorrentData,
    selected: Set<TorrentId>,
    capabilities: Capabilities,
}

function ServerContext(props: ServerContextProps) {
    return <ServerTorrentDataContext.Provider value={props.data}>
        <ServerSelectedTorrentsContext.Provider value={props.selected}>
            <ServerCapabilitiesContext.Provider value={props.capabilities}>
                {props.children}
            </ServerCapabilitiesContext.Provider>
        </ServerSelectedTorrentsContext.Provider>
    </ServerTorrentDataContext.Provider>;
}

interface ServerProps {
    hostname: string,
    tabsRef: React.RefObject<ServerTabsRef | null>,
    toolbarExtra?: React.ReactNode,
    toggleTabStrip: () => void,
}

export function Server({ hostname, tabsRef, toolbarExtra, toggleTabStrip }: ServerProps) {
    useAppHotkeys();

    const config = useContext(ConfigContext);
    const serverConfig = useContext(ServerConfigContext);

    const [currentFilters, setCurrentFilters] = useCurrentFilters(serverConfig.name);

    const search = useSearch(serverConfig.name);
    const searchTerms = search.terms;
    const searchFilter = useCallback((t: Torrent) => {
        const name = t.name.toLowerCase();
        const path = t.downloadDir.toLowerCase();
        const labels = t.labels.map((l) => l.toLowerCase()).join(" ");
        for (const term of searchTerms) {
            if (term.startsWith("path:") || term.startsWith("path=")) {
                if (!path.includes(term.slice(5))) return false;
            } else if (term.startsWith("label:") || term.startsWith("label=")) {
                if (!labels.includes(term.slice(6))) return false;
            } else if (term.startsWith("tag:") || term.startsWith("tag=")) {
                if (!labels.includes(term.slice(4))) return false;
            } else if (term.startsWith("category:") || term.startsWith("category=")) {
                if (!t.category.toLowerCase().includes(term.slice(9))) return false;
            } else if (!name.includes(term)) return false;
        }
        return true;
    }, [searchTerms]);

    const [updates, runUpdates] = useState<boolean>(true);

    const [tableRequiredFields, setTableRequiredFields] =
        useState<TorrentField[]>(useInitialTorrentRequiredFields());

    const {
        data: session,
        isPending: sessionIsLoading,
        isError: sessionIsError,
        error: sessionError,
    } = useSession(updates);
    const { data: torrents, isError: torrentsIsError } = useTorrentList(updates, tableRequiredFields);

    // The session is asked for now and then, the torrents every few seconds.
    // When they start or stop failing the server went away or came back, and
    // asking for the session shows which, instead of a window that goes on
    // waiting for up to a minute.
    const refreshSession = useRefreshSession();
    const torrentsFailed = useRef(torrentsIsError);
    useEffect(() => {
        if (torrentsFailed.current === torrentsIsError) return;
        torrentsFailed.current = torrentsIsError;
        refreshSession();
    }, [torrentsIsError, refreshSession]);

    const [currentTorrent, setCurrentTorrentInt] = useState<TorrentId>();
    const setCurrentTorrent = useCallback(
        (id: string) => { setCurrentTorrentInt(id); },
        [setCurrentTorrentInt]);

    const { selectedTorrents, selectedReducer, selectAll } = useSelected();

    const [filteredTorrents, setFilteredTorrents] = useState<Torrent[]>([]);
    useEffect(() => {
        if ((torrents?.findIndex((t) => t.id === currentTorrent) ?? -1) === -1) setCurrentTorrentInt(undefined);

        const filtered = torrents?.filter((t) => {
            return currentFilters.find((f) => !f.filter(t)) === undefined;
        }).filter(searchFilter) ?? [];

        const ids: string[] = filtered.map((t) => t.id);

        selectedReducer({ verb: "filter", ids });
        setFilteredTorrents(filtered);
    }, [torrents, currentFilters, searchFilter, currentTorrent, selectedReducer]);

    selectAll.current = useCallback(() => {
        const ids = filteredTorrents.map((t) => t.id) ?? [];
        selectedReducer({ verb: "set", ids });
    }, [filteredTorrents, selectedReducer]);

    const [scrollToRow, setScrollToRow] = useState<{ id: string }>();

    useEffect(() => {
        if (currentTorrent !== undefined) setScrollToRow({ id: currentTorrent });
    }, [currentFilters, currentTorrent]);

    const modals = useRef<ModalCallbacks>(null);

    // What the server supports is known once its session has been fetched
    const backend = useBackend();
    const capabilities = session !== undefined ? backend.capabilities : NoCapabilities;

    const overlayVisible = sessionIsError || sessionIsLoading || session?.unsupported !== undefined;

    // Mirror the connection state onto the tray icon (see tray.rs). The effect
    // only fires when the state changes, and again when the window is shown
    // because the background poller may own the tray while it is closed.
    // Nothing is said while a server is still being asked for the first time,
    // as after changing to a tab that was not looked at for a while: the icon
    // keeps what it shows instead of going grey for a moment.
    const trayState = sessionIsError || torrentsIsError || session?.unsupported !== undefined
        ? "disconnected"
        : sessionIsLoading || torrents === undefined
            ? undefined
            : torrents.some((t) => t.status === "downloading" || t.status === "seeding")
                ? "active"
                : "idle";
    useEffect(() => {
        if (!TAURI || trayState === undefined) return;
        void invoke("set_tray_state", { state: trayState });
        const unlisten = appWindow.listen("window-shown", () => {
            void invoke("set_tray_state", { state: trayState });
        });
        return () => {
            unlisten
                .then((unlisten) => { unlisten(); })
                .catch(() => { });
        };
    }, [trayState]);

    const serverData = useMemo(() => ({
        torrents: torrents ?? [],
        current: currentTorrent,
    }), [torrents, currentTorrent]);

    const [showFiltersPanel, { toggle: toggleFiltersPanel }] = useDisclosure(config.values.interface.showFiltersPanel);
    const [showDetailsPanel, { toggle: toggleDetailsPanel }] = useDisclosure(config.values.interface.showDetailsPanel);
    const [mainSplit, toggleMainSplit] = useToggle<SplitType>([
        config.values.interface.mainSplit,
        config.values.interface.mainSplit === "vertical" ? "horizontal" : "vertical"]);

    useEffect(() => {
        config.values.interface.showFiltersPanel = showFiltersPanel;
        config.values.interface.showDetailsPanel = showDetailsPanel;
        config.values.interface.mainSplit = mainSplit;
    }, [config, showFiltersPanel, showDetailsPanel, mainSplit]);

    return <ServerContext data={serverData} selected={selectedTorrents} capabilities={capabilities}>
        <div className={`flex flex-col ${classes.serverContainer}`}>
            <MemoizedServerModals ref={modals} {...{ runUpdates, tabsRef }} serverName={serverConfig.name} />
            {overlayVisible && <Overlay blur={10}>
                <div className="flex h-full flex-col items-center justify-center gap-4 px-4 text-center">
                    {sessionIsLoading
                        ? <Loader size="3.5rem" />
                        : sessionIsError
                            ? <>
                                <h1 className="text-3xl font-bold text-[#fa5252]">Failed to load session</h1>
                                <h3 className="text-xl font-bold text-[#fa5252]">{(sessionError as Error).message}</h3>
                            </>
                            : <h1 className="text-3xl font-bold text-[#fa5252]">{session?.unsupported}</h1>}
                </div>
            </Overlay>}
            <div className={`p-1.5 ${classes.toolbarContainer}`}>
                <MemoizedToolbar
                    searchKey={serverConfig.name}
                    searchText={search.text}
                    setSearchText={search.setText}
                    modals={modals}
                    altSpeedMode={session?.altSpeedEnabled ?? false}
                    extra={toolbarExtra}
                    toggleFiltersPanel={toggleFiltersPanel}
                    toggleDetailsPanel={toggleDetailsPanel}
                    toggleMainSplit={toggleMainSplit}
                    toggleTabStrip={toggleTabStrip}
                />
            </div>
            <SplitLayout
                key={`split-${showFiltersPanel ? "1" : "0"}-${showDetailsPanel ? "1" : "0"}-${mainSplit}`}
                mainSplit={mainSplit}
                left={showFiltersPanel
                    ? <div className="scrollable">
                        <Filters
                            torrents={torrents ?? []}
                            currentFilters={currentFilters}
                            setCurrentFilters={setCurrentFilters}
                        />
                    </div>
                    : undefined}
                right={
                    <TorrentTable
                        modals={modals}
                        torrents={filteredTorrents}
                        setCurrentTorrent={setCurrentTorrent}
                        selectedTorrents={selectedTorrents}
                        selectedReducer={selectedReducer}
                        onColumnVisibilityChange={setTableRequiredFields}
                        scrollToRow={scrollToRow}
                    />
                }
                bottom={showDetailsPanel
                    ? <MemoizedDetails torrentId={currentTorrent} updates={updates} modals={modals} />
                    : undefined}
            />
            <div className={`px-1 ${classes.statusbarContainer}`}>
                <Statusbar {...{
                    session,
                    filteredTorrents,
                    selectedTorrents,
                    hostname,
                    torrents: torrents ?? [],
                    showMisc: Boolean(toolbarExtra),
                }}
                />
            </div>
        </div>
    </ServerContext>;
}

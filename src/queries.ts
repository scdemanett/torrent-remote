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

import { focusManager, onlineManager, QueryClient, useMutation, useQuery } from "@tanstack/react-query";
import { retriesRequest } from "trutil";
import type { CachedFileTree } from "cachedfiletree";
import { ConfigContext, ServerConfigContext } from "config";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Backend } from "backend/backend";
import { useBackend } from "backend/context";
import type { SentTorrents } from "backend/completion";
import { completionUpdate, isEmptyUpdate } from "backend/completion";
import { ipsBatcher, withCountries } from "backend/geoip";
import { ignoredTrackerPrefixesRe, trackerDisplayName } from "backend/trackers";
import type {
    AddTorrentParams, AddTorrentResult, SessionChanges, Torrent, TorrentAction, TorrentChanges,
    TorrentField, TorrentId,
} from "backend/types";
const { TAURI, appWindow, invoke, isMainWindowHidden } = await import(/* webpackChunkName: "taurishim" */"taurishim");

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            // A window in the tray or on the taskbar does not count as focused,
            // and the library holds a retry back until it is: one failed
            // request would leave the torrents as they were, or the connection
            // shown as lost, until the window is opened. Without the retry the
            // request fails right away and the next refresh starts a new one.
            retry: (failureCount) => retriesRequest(failureCount, focusManager.isFocused()),
        },
    },
});

// A retry that was decided on while the window had the focus is still held
// back when the window is closed in the second or two before it starts. Such
// a request is given up, back to how things were before it, so that the next
// refresh is a new request instead of a wait for the same one.
queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "pause") return;
    // one that waits for the network goes on by itself when that is back
    if (focusManager.isFocused() || !onlineManager.isOnline()) return;
    const { query } = event;
    setTimeout(() => {
        if (query.state.fetchStatus === "paused") void query.cancel({ revert: true });
    }, 0);
});

const TorrentKeys = {
    all: (server: string) => [server, "torrent"] as const,
    listAll: (server: string, fields: readonly TorrentField[]) =>
        [...TorrentKeys.all(server), "list", { fields }] as const,
    details: (server: string, torrentId: TorrentId | undefined) =>
        [...TorrentKeys.all(server), { torrentId }] as const,
};

const backendNumbers = new WeakMap<Backend, number>();
let lastBackendNumber = 0;

/** Tells the connections to a server apart: saving the settings makes a new one */
function backendNumber(backend: Backend): number {
    let number = backendNumbers.get(backend);
    if (number === undefined) {
        number = ++lastBackendNumber;
        backendNumbers.set(backend, number);
    }
    return number;
}

const SessionKeys = {
    all: (server: string) => [server, "session"] as const,
    /**
     * The session belongs to the connection it was fetched over. What the
     * server supports is known to a connection once it has fetched one, so a
     * new connection must not be handed the session of the one before it.
     */
    state: (server: string, backend: Backend) =>
        [...SessionKeys.all(server), "state", backendNumber(backend)] as const,
    full: (server: string) => [...SessionKeys.all(server), "full"] as const,
};

const SessionStatsKeys = {
    all: (server: string) => [server, "sessionStats"] as const,
};

const BandwidthGroupKeys = {
    all: (server: string) => [server, "bandwidth-group"] as const,
};

function useIgnoredTrackerPrefixesRe() {
    const config = useContext(ConfigContext);
    return useMemo(() => ignoredTrackerPrefixesRe(config.values.interface.ignoredTrackerPrefixes),
        [config.values.interface.ignoredTrackerPrefixes]);
}

function withTrackerName<T extends Torrent>(torrent: T, ignoredPrefixesRe: RegExp): T {
    return { ...torrent, mainTracker: trackerDisplayName(torrent.mainTracker, ignoredPrefixesRe) };
}

export function useTorrentList(enabled: boolean, fields: readonly TorrentField[]) {
    const config = useContext(ConfigContext);
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    const [minimized, setMinimized] = useState(isMainWindowHidden);

    useEffect(() => {
        if (TAURI) {
            const unlisten1 = appWindow.listen(
                "window-hidden", () => { setMinimized(true); });
            const unlisten2 = appWindow.listen(
                "window-shown", () => { setMinimized(false); });

            return () => {
                unlisten1
                    .then((unlisten) => { unlisten(); })
                    .catch(() => { });
                unlisten2
                    .then((unlisten) => { unlisten(); })
                    .catch(() => { });
            };
        } else {
            const listener = () => {
                setMinimized(document.visibilityState === "hidden");
            };

            document.addEventListener("visibilitychange", listener);

            return () => {
                document.removeEventListener("visibilitychange", listener);
            };
        }
    }, []);

    const refetchInterval = 1000 * (minimized
        ? serverConfig.intervals.torrentsMinimized
        : serverConfig.intervals.torrents);

    const prefixesRe = useIgnoredTrackerPrefixesRe();
    const serverUrl = serverConfig.connection.url;

    // What the Rust side was last told about this server's torrents. Starts
    // over with a complete list whenever this hook begins to feed a server,
    // the background poller may have done so in the meantime.
    const sentTo = useRef<{ server: string, torrents: SentTorrents }>(undefined);

    return useQuery({
        queryKey: TorrentKeys.listAll(serverConfig.name, fields),
        refetchInterval,
        refetchIntervalInBackground: true,
        staleTime: 1000,
        enabled,
        queryFn: useCallback(async () => {
            const torrents = await backend.getTorrents(fields);
            if (TAURI) {
                // finished-download detection lives on the Rust side
                const { update, sent } = completionUpdate(
                    sentTo.current?.server === serverUrl ? sentTo.current.torrents : undefined, torrents);
                sentTo.current = { server: serverUrl, torrents: sent };
                if (!isEmptyUpdate(update)) {
                    invoke("process_torrents", {
                        url: serverUrl,
                        update,
                        toast: config.values.app.toastNotifications,
                        sound: config.values.app.toastNotificationSound,
                    }).catch((e: unknown) => {
                        // it did not arrive, so what follows can not build on it: start over
                        console.error("Sending torrent states failed", e);
                        sentTo.current = undefined;
                    });
                }
            }
            return torrents.map((t) => withTrackerName(t, prefixesRe));
        }, [backend, fields, prefixesRe, serverUrl, config]),
    });
}

export function useTorrentDetails(torrentId: TorrentId | undefined, enabled: boolean, lookupIps: boolean, disableRefetch?: boolean) {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    const prefixesRe = useIgnoredTrackerPrefixesRe();

    return useQuery({
        queryKey: TorrentKeys.details(serverConfig.name, torrentId),
        refetchInterval: disableRefetch === true ? false : 1000 * serverConfig.intervals.details,
        staleTime: 1000 * 5,
        enabled: enabled && torrentId !== undefined,
        queryFn: useCallback(async () => {
            const torrent = withTrackerName(await backend.getTorrentDetails(torrentId as TorrentId), prefixesRe);
            if (TAURI && lookupIps) torrent.peers = await withCountries(torrent.peers);
            return torrent;
        }, [backend, torrentId, lookupIps, prefixesRe]),
    });
}

export interface TorrentMutationVariables {
    torrentIds: TorrentId[],
    changes: TorrentChanges,
}

function updateCachedTorrentFields(
    serverName: string,
    torrentIds: TorrentId[],
    fields: Partial<Torrent>,
) {
    queryClient.setQueriesData(
        {
            predicate: (query) => {
                const key = query.queryKey;
                return key.length === 4
                    && key[0] === serverName
                    && key[1] === "torrent"
                    && key[2] === "list";
            },
        },
        (data: Torrent[] | undefined) => {
            if (data === undefined) return undefined;
            return data.map((t) => {
                if (!torrentIds.includes(t.id)) return t;
                return { ...t, ...fields };
            });
        },
    );
    queryClient.setQueriesData(
        {
            type: "active",
            predicate: (query) => {
                const key = query.queryKey;
                return key.length === 3
                    && key[0] === serverName
                    && key[1] === "torrent"
                    && torrentIds.includes((key[2] as { torrentId: TorrentId }).torrentId);
            },
        },
        (t: Torrent | undefined) => t === undefined ? undefined : { ...t, ...fields },
    );
}

export function useMutateTorrent() {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    return useMutation({
        mutationFn: async ({ torrentIds, changes }: TorrentMutationVariables) => {
            await backend.setTorrents(torrentIds, changes);
        },
        onSuccess: (_, { torrentIds, changes }: TorrentMutationVariables) => {
            // Show the change right away, the refetch confirms it. Which files
            // are wanted is not a property of the torrent, that comes with the refetch.
            const fields: Partial<Torrent> & TorrentChanges = { ...changes };
            delete fields.filesWanted;
            delete fields.filesUnwanted;
            delete fields.filePriority;
            updateCachedTorrentFields(serverConfig.name, torrentIds, fields);
            void queryClient.invalidateQueries({ queryKey: TorrentKeys.all(serverConfig.name) });
            if (changes.category !== undefined) {
                // a new name creates the category
                void queryClient.invalidateQueries({ queryKey: CategoryKeys.all(serverConfig.name) });
            }
        },
    });
}

export interface TorrentPathMutationVariables {
    backend?: Backend,
    torrentId: TorrentId,
    path: string,
    name: string,
}

/**
 * How long a server is given to act on a request before the torrents are
 * fetched once more, ms. A server may answer before it is done: one that was
 * told to stop a torrent can go on reporting it as running for a moment.
 */
const SettleTime = 1500;

export function useMutateTorrentPath() {
    const serverConfig = useContext(ServerConfigContext);
    const currentBackend = useBackend();

    return useMutation({
        mutationFn: async ({ backend, torrentId, path, name }: TorrentPathMutationVariables) => {
            await (backend ?? currentBackend).renamePath(torrentId, path, name);
        },
        onSuccess: (_, { torrentId, path, name }: TorrentPathMutationVariables) => {
            if (path.includes("/")) {
                void queryClient.invalidateQueries({ queryKey: TorrentKeys.details(serverConfig.name, torrentId) });
            } else {
                updateCachedTorrentFields(serverConfig.name, [torrentId], { name });
                void queryClient.invalidateQueries({ queryKey: TorrentKeys.all(serverConfig.name) });
                // A server may rename the files in the background and report the
                // old location until it is done; look again instead of waiting
                // for the next regular update.
                setTimeout(() => {
                    void queryClient.invalidateQueries({ queryKey: TorrentKeys.all(serverConfig.name) });
                }, SettleTime);
            }
        },
    });
}

function useInvalidatingTorrentAction<ActionParams>(mutationFn: (params: ActionParams) => Promise<void>) {
    const serverConfig = useContext(ServerConfigContext);

    return useMutation({
        mutationFn,
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: TorrentKeys.all(serverConfig.name) });
            // and once more for what the server had not got round to yet
            setTimeout(() => {
                void queryClient.invalidateQueries({ queryKey: TorrentKeys.all(serverConfig.name) });
            }, SettleTime);
        },
    }).mutate;
}

export interface TorrentAddQueryParams {
    /** Captured by the caller so a batch keeps going to the same server */
    backend: Backend,
    torrent: AddTorrentParams,
    canRename: boolean,
    name?: string,
    filePath?: string,
}

export function useAddTorrent(onSuccess: (result: AddTorrentResult, vars: TorrentAddQueryParams) => void, onError: (e: Error) => void) {
    const serverConfig = useContext(ServerConfigContext);

    return useMutation({
        mutationFn: async ({ backend, torrent }: TorrentAddQueryParams) => {
            return await backend.addTorrent(torrent);
        },
        onSuccess: (result: AddTorrentResult, vars: TorrentAddQueryParams) => {
            onSuccess(result, vars);
            void queryClient.invalidateQueries({ queryKey: TorrentKeys.all(serverConfig.name) });
        },
        onError,
    });
}

export function useRemoveTorrents() {
    const backend = useBackend();

    return useInvalidatingTorrentAction(
        async ({ torrentIds, deleteData }: { torrentIds: TorrentId[], deleteData: boolean }) => {
            await backend.removeTorrents(torrentIds, deleteData);
        });
}

export function useTorrentAction() {
    const backend = useBackend();

    return useInvalidatingTorrentAction(
        async ({ action, torrentIds }: { action: TorrentAction, torrentIds: TorrentId[] }) => {
            await backend.torrentAction(action, torrentIds);
        });
}

export function useTorrentChangeDirectory() {
    const backend = useBackend();

    return useInvalidatingTorrentAction(
        async ({ torrentIds, location, move }: { torrentIds: TorrentId[], location: string, move: boolean }) => {
            await backend.moveTorrents(torrentIds, location, move);
        });
}

export function useTorrentAddTrackers() {
    const backend = useBackend();

    return useInvalidatingTorrentAction(
        async ({ torrentId, trackers }: { torrentId: TorrentId, trackers: string[] }) => {
            await backend.addTrackers(torrentId, [trackers]);
        });
}

export function useSetTrackers() {
    const backend = useBackend();

    return useInvalidatingTorrentAction(
        async ({ torrentIds, tiers }: { torrentIds: TorrentId[], tiers: string[][] }) => {
            await backend.setTrackers(torrentIds, tiers);
        });
}

export function useSession(enabled: boolean) {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    return useQuery({
        queryKey: SessionKeys.state(serverConfig.name, backend),
        refetchInterval: 1000 * serverConfig.intervals.session,
        // in the tray as well: a session that failed there is otherwise only
        // asked for again when the window is opened, and until then the
        // connection counts as lost
        refetchIntervalInBackground: true,
        staleTime: 1000 * 60,
        enabled,
        queryFn: useCallback(async () => {
            return await backend.getSession();
        }, [backend]),
    });
}

/** Asks for the session again now instead of when its turn comes */
export function useRefreshSession() {
    const serverConfig = useContext(ServerConfigContext);

    return useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: [...SessionKeys.all(serverConfig.name), "state"] });
    }, [serverConfig.name]);
}

export function useSessionFull(enabled: boolean) {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    return useQuery({
        queryKey: SessionKeys.full(serverConfig.name),
        staleTime: 1000 * 60,
        enabled,
        queryFn: useCallback(async () => {
            return await backend.getSettings();
        }, [backend]),
    });
}

export function useMutateSession() {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    return useMutation({
        mutationFn: async (changes: SessionChanges) => {
            await backend.setSession(changes);
        },
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: SessionKeys.all(serverConfig.name) });
        },
    });
}

export function useSessionStats(enabled: boolean) {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    return useQuery({
        queryKey: SessionStatsKeys.all(serverConfig.name),
        refetchInterval: 1000 * serverConfig.intervals.session,
        staleTime: 1000 * 60,
        enabled,
        queryFn: useCallback(async () => {
            return await backend.getSessionStats();
        }, [backend]),
    });
}

const TestPortKey = (server: string) => [server, "test-port"] as const;

export function useRemoveTestPortQuery() {
    const serverConfig = useContext(ServerConfigContext);
    return useCallback(() => {
        queryClient.removeQueries({ queryKey: TestPortKey(serverConfig.name) });
    }, [serverConfig.name]);
}

export function useTestPort(enabled: boolean) {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    return useQuery({
        queryKey: TestPortKey(serverConfig.name),
        staleTime: 1,
        enabled,
        queryFn: useCallback(async () => {
            return await backend.testPort();
        }, [backend]),
    });
}

export function useUpdateBlocklist() {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    return useMutation<number, Error>({
        mutationFn: async () => {
            return await backend.updateBlocklist();
        },
        onSuccess: () => {
            void queryClient.refetchQueries({ queryKey: SessionKeys.full(serverConfig.name) });
        },
    });
}

export function useBandwidthGroups(enabled: boolean) {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    return useQuery({
        queryKey: BandwidthGroupKeys.all(serverConfig.name),
        staleTime: 1000 * 60,
        enabled,
        queryFn: useCallback(async () => {
            return await backend.getBandwidthGroups();
        }, [backend]),
    });
}

const CategoryKeys = {
    all: (server: string) => [server, "categories"] as const,
};

/** The categories defined on the server, whether any torrent is in them or not */
export function useCategories(enabled: boolean) {
    const serverConfig = useContext(ServerConfigContext);
    const backend = useBackend();

    return useQuery({
        queryKey: CategoryKeys.all(serverConfig.name),
        staleTime: 1000 * 30,
        enabled,
        queryFn: useCallback(async () => {
            return await backend.getCategories();
        }, [backend]),
    });
}

export function useFileTree(name: string, fileTree: CachedFileTree) {
    const config = useContext(ConfigContext);

    const initialData = useMemo(
        () => fileTree.getView(config.values.interface.flatFileTree),
        [fileTree, config]);

    return useQuery({
        queryKey: [name],
        initialData,
        staleTime: Infinity,
        refetchOnWindowFocus: false,
        queryFn: () => fileTree.getView(config.values.interface.flatFileTree),
    });
}

export function refreshFileTree(name: string) {
    void queryClient.refetchQueries({ queryKey: [name] });
}

export function useIpLookup(ip: string) {
    return useQuery({
        queryKey: ["ips", ip],
        staleTime: Infinity,
        gcTime: 10 * 60 * 1000,
        queryFn: async () => {
            return await ipsBatcher.fetch(ip);
        },
    });
}

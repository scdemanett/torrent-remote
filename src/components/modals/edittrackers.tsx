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

import React, { useCallback, useContext, useEffect, useMemo } from "react";
import type { ModalState } from "./common";
import { SaveCancelModal, TorrentsNames } from "./common";
import { useForm } from "react-hook-form";
import { useSetTrackers, useTorrentDetails } from "queries";
import { notifications } from "notifications";
import { ConfigContext } from "config";
import { useCapabilities, useServerSelectedTorrents, useServerTorrentData } from "backend/context";
import { formatTrackerTiers, parseTrackerTiers } from "backend/trackers";
import type { TorrentId, Tracker } from "backend/types";
import { Button } from "components/ui/button";
import { LoadingOverlay } from "components/ui/loader";
import { RhfTextarea } from "components/formfields";

interface FormValues {
    trackerList: string,
}

interface EditTrackersProps extends ModalState {
    /** edit only this torrent instead of every selected one */
    torrentId?: TorrentId,
}

/** The torrent's trackers as text, one per line with an empty line between tiers */
function trackersToText(trackers: Tracker[], withTiers: boolean): string {
    if (!withTiers) return trackers.map((t) => t.announce).join("\n");
    const tiers = new Map<number, string[]>();
    for (const tracker of trackers) {
        const tier = tiers.get(tracker.tier);
        if (tier === undefined) tiers.set(tracker.tier, [tracker.announce]);
        else tier.push(tracker.announce);
    }
    return formatTrackerTiers([...tiers.entries()].sort((a, b) => a[0] - b[0]).map(([, urls]) => urls));
}

export function EditTrackers(props: EditTrackersProps) {
    const { trackerTiers } = useCapabilities();
    const config = useContext(ConfigContext);
    const serverData = useServerTorrentData();
    const selected = useServerSelectedTorrents();

    const torrentId = useMemo(() => {
        if (props.torrentId !== undefined) return props.torrentId;
        if (serverData.current === undefined || !selected.has(serverData.current)) {
            return [...selected][0];
        }
        return serverData.current;
    }, [props.torrentId, selected, serverData]);

    const targetIds = useMemo(
        () => props.torrentId !== undefined ? [props.torrentId] : [...selected],
        [props.torrentId, selected]);

    const { data: torrent, isPending } = useTorrentDetails(
        torrentId, props.opened, false, true);

    const form = useForm<FormValues>({ defaultValues: { trackerList: "" } });

    const { reset } = form;
    useEffect(() => {
        if (torrent === undefined) return;
        reset({ trackerList: trackersToText(torrent.trackers, trackerTiers) });
    }, [trackerTiers, reset, torrent]);

    const setTrackers = useSetTrackers();

    const onSave = useCallback(() => {
        if (torrentId === undefined || torrent === undefined) return;
        setTrackers(
            {
                torrentIds: targetIds,
                tiers: parseTrackerTiers(form.getValues("trackerList")),
            },
            {
                onError: (e) => {
                    console.error("Failed to update torrent properties", e);
                    notifications.show({
                        message: "Error updating torrent",
                        color: "red",
                    });
                },
            },
        );
        props.close();
    }, [torrentId, torrent, setTrackers, targetIds, form, props]);

    const addDefaultTrackers = useCallback(() => {
        let list = form.getValues("trackerList");
        if (!list.endsWith("\n")) list += "\n";
        list += config.values.interface.defaultTrackers.join("\n");
        form.setValue("trackerList", list);
    }, [config, form]);

    return <>
        {props.opened
            && <SaveCancelModal
                opened={props.opened}
                size="lg"
                onClose={props.close}
                onSave={onSave}
                title="Edit torrent trackers"
                bodyClassName="relative min-h-[25rem]"
            >
                <LoadingOverlay visible={isPending} />
                <div className="grid grid-cols-12 items-center gap-2">
                    <div className="col-span-12">
                        <TorrentsNames torrentIds={props.torrentId !== undefined ? targetIds : undefined} />
                    </div>
                    <div className="col-span-8">
                        {trackerTiers
                            ? "Tracker list, one per line, empty line between tiers"
                            : "Tracker list, one per line"}
                    </div>
                    <div className="col-span-4">
                        <Button onClick={addDefaultTrackers}>Add default list</Button>
                    </div>
                    <div className="col-span-12">
                        <RhfTextarea
                            control={form.control}
                            name="trackerList"
                            minRows={10}
                            maxRows={25}
                            className="resize-y"
                            autoComplete="off"
                            autoCorrect="off"
                            autoCapitalize="off"
                            spellCheck="false"
                        />
                    </div>
                </div>
            </SaveCancelModal>}
    </>;
}

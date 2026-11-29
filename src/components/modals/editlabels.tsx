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

import type { ModalState } from "./common";
import { SaveCancelModal, TorrentLabels, TorrentsNames } from "./common";
import React, { useCallback, useEffect, useState } from "react";
import { useMutateTorrent } from "queries";
import { notifications } from "notifications";
import { useBackend, useCapabilities, useLabelNames, useServerSelectedTorrents, useServerTorrentData } from "backend/context";
import { BackendNames } from "backend/types";

export function EditLabelsModal(props: ModalState) {
    const { opened, close } = props;
    const serverData = useServerTorrentData();
    const serverSelected = useServerSelectedTorrents();
    const canLabel = useCapabilities().labels;
    const names = useLabelNames();
    const unsupportedMessage = `${names.Many} are not supported by this version of ${BackendNames[useBackend().kind]}`;
    const [labels, setLabels] = useState<string[]>([]);

    const calculateInitialLabels = useCallback(() => {
        const selected = serverData.torrents.filter(
            (t) => serverSelected.has(t.id)) ?? [];
        const labels: string[] = [];
        selected.forEach((t) => {
            t.labels.forEach((l) => {
                if (!labels.includes(l)) labels.push(l);
            });
        });
        return labels;
    }, [serverData.torrents, serverSelected]);

    useEffect(() => {
        if (opened) setLabels(calculateInitialLabels());
    }, [calculateInitialLabels, opened]);

    const { mutate } = useMutateTorrent();

    const onSave = useCallback(() => {
        if (!canLabel) {
            notifications.show({
                title: `Can not set ${names.many}`,
                message: unsupportedMessage,
                color: "red",
            });
            close();
            return;
        }
        mutate(
            {
                torrentIds: Array.from(serverSelected),
                changes: { labels },
            },
            {
                onSuccess: () => {
                    notifications.show({
                        message: `${names.Many} are updated`,
                        color: "green",
                    });
                },
                onError: (error) => {
                    notifications.show({
                        title: `Failed to update ${names.many}`,
                        message: String(error),
                        color: "red",
                    });
                },
            },
        );
        close();
    }, [canLabel, unsupportedMessage, names, mutate, serverSelected, labels, close]);

    return <>
        {props.opened
            && <SaveCancelModal
                opened={props.opened}
                size="lg"
                onClose={props.close}
                onSave={onSave}
                title={`Edit torrent ${names.many}`}
            >
                {!canLabel
                    ? <div className="text-lg text-destructive">{unsupportedMessage}</div>
                    : <>
                        <div className="mb-2">{`Enter new ${names.many} for`}</div>
                        <TorrentsNames />
                    </>}
                <div className="min-h-[17rem]">
                    <TorrentLabels
                        labels={labels}
                        setLabels={setLabels}
                        disabled={!canLabel}
                        initiallyOpened
                    />
                </div>
            </SaveCancelModal>}
    </>;
}

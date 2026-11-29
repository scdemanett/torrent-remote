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

import type { ModalState } from "./common";
import { CategoryInput, SaveCancelModal, TorrentsNames } from "./common";
import React, { useCallback, useEffect, useState } from "react";
import { useMutateTorrent } from "queries";
import { notifications } from "notifications";
import { useServerSelectedTorrents, useServerTorrentData } from "backend/context";

export function EditCategoryModal(props: ModalState) {
    const { opened, close } = props;
    const serverData = useServerTorrentData();
    const serverSelected = useServerSelectedTorrents();
    const [category, setCategory] = useState("");

    useEffect(() => {
        if (!opened) return;
        // start from the category the selected torrents share, if they do
        const categories = new Set(
            serverData.torrents.filter((t) => serverSelected.has(t.id)).map((t) => t.category));
        setCategory(categories.size === 1 ? [...categories][0] : "");
        // only when the dialog opens, the list refreshes underneath it
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [opened]);

    const { mutate } = useMutateTorrent();

    const onSave = useCallback(() => {
        mutate(
            {
                torrentIds: Array.from(serverSelected),
                changes: { category: category.trim() },
            },
            {
                onSuccess: () => {
                    notifications.show({
                        message: "Category is updated",
                        color: "green",
                    });
                },
                onError: (error) => {
                    notifications.show({
                        title: "Failed to update category",
                        message: String(error),
                        color: "red",
                    });
                },
            },
        );
        close();
    }, [mutate, serverSelected, category, close]);

    return <>
        {opened
            && <SaveCancelModal
                opened={opened}
                size="lg"
                onClose={close}
                onSave={onSave}
                title="Set category"
            >
                <div className="mb-2">Choose a category for</div>
                <TorrentsNames />
                <div className="my-4">
                    <CategoryInput
                        category={category}
                        setCategory={setCategory}
                        inputLabel="Category (leave empty for none, a new name creates it)"
                        enabled={opened}
                        autoFocus
                    />
                </div>
            </SaveCancelModal>}
    </>;
}

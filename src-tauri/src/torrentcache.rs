// Torrent Remote - remote GUI for torrent daemons
// Copyright (C) 2023  qu1ck (mail at qu1ck.org)
// Copyright (C) 2026  Steven Demanett
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published
// by the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

//! Remembers the last known state of every torrent of every server and shows
//! a notification when a download finishes. Knows nothing about any particular
//! torrent daemon: the frontend and the background poller both hand it the
//! same short summaries.

use std::{collections::HashMap, sync::Arc};

use serde::Deserialize;
use tauri::{
    async_runtime::{self, Mutex},
    AppHandle, Manager, State,
};
use crate::notification::show_download_complete;
use crate::sound::play_ping;

/// The only thing about a torrent's status that matters here
#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum CompletionState {
    Downloading,
    /// Seeding, or waiting in the queue to seed
    Done,
    Other,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
pub struct TorrentSummary {
    /// The info hash
    pub id: String,
    pub name: String,
    pub state: CompletionState,
}

#[derive(Default)]
pub struct TorrentCache {
    server_data: HashMap<String, HashMap<String, CompletionState>>,
}

#[derive(Default)]
pub struct TorrentCacheHandle(Arc<Mutex<TorrentCache>>);

/// Names of the torrents that were downloading the last time and are done now
fn finished_downloads<'a>(
    previous: &HashMap<String, CompletionState>,
    torrents: &'a [TorrentSummary],
) -> Vec<&'a str> {
    torrents
        .iter()
        .filter(|t| {
            t.state == CompletionState::Done
                && previous.get(&t.id) == Some(&CompletionState::Downloading)
        })
        .map(|t| t.name.as_str())
        .collect()
}

/// Takes the complete list of a server's torrents, `server` being its url.
pub async fn process_torrents(
    app: &AppHandle,
    torrents: Vec<TorrentSummary>,
    server: &str,
    toast: bool,
    sound: bool,
) {
    let cache_handle: State<TorrentCacheHandle> = app.state();
    let mut cache = cache_handle.0.lock().await;

    if let Some(previous) = cache.server_data.get(server) {
        let finished = finished_downloads(previous, &torrents);
        if toast {
            for name in &finished {
                show_download_complete(app, name);
            }
        }
        if sound && !finished.is_empty() {
            async_runtime::spawn_blocking(play_ping);
        }
    }

    cache.server_data.insert(
        server.into(),
        torrents.into_iter().map(|t| (t.id, t.state)).collect(),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(id: &str, state: CompletionState) -> TorrentSummary {
        TorrentSummary {
            id: id.into(),
            name: format!("torrent {id}"),
            state,
        }
    }

    fn previous(entries: &[(&str, CompletionState)]) -> HashMap<String, CompletionState> {
        entries.iter().map(|(id, s)| (id.to_string(), *s)).collect()
    }

    #[test]
    fn reports_a_download_that_finished() {
        let before = previous(&[("a", CompletionState::Downloading)]);
        let now = [summary("a", CompletionState::Done)];
        assert_eq!(finished_downloads(&before, &now), vec!["torrent a"]);
    }

    #[test]
    fn ignores_torrents_that_were_not_downloading() {
        let before = previous(&[
            ("stopped", CompletionState::Other),
            ("seeding", CompletionState::Done),
        ]);
        let now = [
            summary("stopped", CompletionState::Done),
            summary("seeding", CompletionState::Done),
            // added already complete since the last poll
            summary("new", CompletionState::Done),
        ];
        assert!(finished_downloads(&before, &now).is_empty());
    }

    #[test]
    fn ignores_downloads_that_stopped_or_are_still_running() {
        let before = previous(&[
            ("paused", CompletionState::Downloading),
            ("running", CompletionState::Downloading),
        ]);
        let now = [
            summary("paused", CompletionState::Other),
            summary("running", CompletionState::Downloading),
        ];
        assert!(finished_downloads(&before, &now).is_empty());
    }

    #[test]
    fn parses_what_the_frontend_sends() {
        let parsed: Vec<TorrentSummary> = serde_json::from_str(
            r#"[{"id":"aa","name":"x","state":"downloading"},{"id":"bb","name":"y","state":"done"},{"id":"cc","name":"z","state":"other"}]"#,
        )
        .unwrap();
        assert_eq!(parsed[0], summary_named("aa", "x", CompletionState::Downloading));
        assert_eq!(parsed[1].state, CompletionState::Done);
        assert_eq!(parsed[2].state, CompletionState::Other);
    }

    fn summary_named(id: &str, name: &str, state: CompletionState) -> TorrentSummary {
        TorrentSummary {
            id: id.into(),
            name: name.into(),
            state,
        }
    }
}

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
//! same short updates.
//!
//! An update is either the complete list of a server's torrents or only what
//! changed since the previous one, so a server with thousands of torrents
//! does not have to be described again every few seconds. Whoever starts
//! feeding a server (the window after a tab switch, the poller after its
//! configuration changed) begins with a complete list.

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

/// What is new about one torrent. In a list of changes the name or the state
/// may be missing when it did not change. A complete list has every name; a
/// state may still be missing for a torrent that is in between two, having
/// its data checked or moved, and then it keeps the one it had.
#[derive(Deserialize, Debug, Clone, PartialEq)]
pub struct TorrentChange {
    /// The info hash
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub state: Option<CompletionState>,
}

#[derive(Deserialize, Debug, Clone, Default, PartialEq)]
#[serde(default)]
pub struct TorrentUpdate {
    /// `changes` is the complete list, torrents not in it are gone
    pub full: bool,
    pub changes: Vec<TorrentChange>,
    /// Torrents that were removed, only used when not `full`
    pub removed: Vec<String>,
}

#[derive(Debug, PartialEq)]
struct Known {
    name: String,
    state: CompletionState,
}

type ServerTorrents = HashMap<String, Known>;

#[derive(Default)]
pub struct TorrentCache {
    server_data: HashMap<String, ServerTorrents>,
}

#[derive(Default)]
pub struct TorrentCacheHandle(Arc<Mutex<TorrentCache>>);

fn just_finished(before: Option<CompletionState>, now: CompletionState) -> bool {
    before == Some(CompletionState::Downloading) && now == CompletionState::Done
}

/// Brings `known` up to date and returns the names of the torrents that were
/// downloading before and are done now.
fn apply_update(known: &mut ServerTorrents, update: TorrentUpdate) -> Vec<String> {
    let mut finished = Vec::new();

    if update.full {
        let previous = std::mem::take(known);
        for change in update.changes {
            let Some(name) = change.name else {
                continue;
            };
            let before = previous.get(&change.id).map(|k| k.state);
            let state = change.state.or(before).unwrap_or(CompletionState::Other);
            if just_finished(before, state) {
                finished.push(name.clone());
            }
            known.insert(change.id, Known { name, state });
        }
        return finished;
    }

    for change in update.changes {
        match known.get_mut(&change.id) {
            Some(torrent) => {
                if let Some(name) = change.name {
                    torrent.name = name;
                }
                if let Some(state) = change.state {
                    if just_finished(Some(torrent.state), state) {
                        finished.push(torrent.name.clone());
                    }
                    torrent.state = state;
                }
            }
            None => {
                // a torrent that was just added, it can not have finished yet
                if let Some(name) = change.name {
                    let state = change.state.unwrap_or(CompletionState::Other);
                    known.insert(change.id, Known { name, state });
                }
            }
        }
    }
    for id in update.removed {
        known.remove(&id);
    }
    finished
}

/// `server` is the url of the server the update is about.
pub async fn process_torrents(
    app: &AppHandle,
    update: TorrentUpdate,
    server: &str,
    toast: bool,
    sound: bool,
) {
    let cache_handle: State<TorrentCacheHandle> = app.state();
    let mut cache = cache_handle.0.lock().await;

    // Nothing is known about a server before its first update, so nothing
    // can be reported as finished by it either.
    let finished = apply_update(cache.server_data.entry(server.into()).or_default(), update);

    if toast {
        for name in &finished {
            show_download_complete(app, name);
        }
    }
    if sound && !finished.is_empty() {
        async_runtime::spawn_blocking(play_ping);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use CompletionState::{Done, Downloading, Other};

    fn torrent(id: &str, state: CompletionState) -> TorrentChange {
        TorrentChange {
            id: id.into(),
            name: Some(format!("torrent {id}")),
            state: Some(state),
        }
    }

    fn full(changes: Vec<TorrentChange>) -> TorrentUpdate {
        TorrentUpdate {
            full: true,
            changes,
            removed: vec![],
        }
    }

    fn partial(changes: Vec<TorrentChange>, removed: &[&str]) -> TorrentUpdate {
        TorrentUpdate {
            full: false,
            changes,
            removed: removed.iter().map(|id| id.to_string()).collect(),
        }
    }

    fn state_only(id: &str, state: CompletionState) -> TorrentChange {
        TorrentChange {
            id: id.into(),
            name: None,
            state: Some(state),
        }
    }

    fn known(entries: Vec<TorrentChange>) -> ServerTorrents {
        let mut torrents = ServerTorrents::new();
        apply_update(&mut torrents, full(entries));
        torrents
    }

    #[test]
    fn first_list_reports_nothing() {
        let mut torrents = ServerTorrents::new();
        let finished = apply_update(&mut torrents, full(vec![torrent("a", Done), torrent("b", Downloading)]));
        assert!(finished.is_empty());
        assert_eq!(torrents.len(), 2);
    }

    #[test]
    fn full_list_reports_a_download_that_finished() {
        let mut torrents = known(vec![torrent("a", Downloading), torrent("b", Downloading)]);
        let finished = apply_update(&mut torrents, full(vec![torrent("a", Done), torrent("b", Downloading)]));
        assert_eq!(finished, vec!["torrent a"]);
    }

    #[test]
    fn full_list_ignores_torrents_that_were_not_downloading() {
        let mut torrents = known(vec![torrent("stopped", Other), torrent("seeding", Done)]);
        let finished = apply_update(
            &mut torrents,
            full(vec![
                torrent("stopped", Done),
                torrent("seeding", Done),
                // added already complete since the last update
                torrent("new", Done),
            ]),
        );
        assert!(finished.is_empty());
    }

    #[test]
    fn full_list_keeps_the_state_of_a_torrent_that_gives_none() {
        let checking = |id: &str| TorrentChange {
            id: id.into(),
            name: Some(format!("torrent {id}")),
            state: None,
        };
        let mut torrents = known(vec![torrent("a", Downloading)]);
        // downloaded, now being checked: still the download it was
        assert!(apply_update(&mut torrents, full(vec![checking("a"), checking("new")])).is_empty());
        assert_eq!(torrents["a"].state, Downloading);
        assert_eq!(torrents["new"].state, Other);
        // and it finishes when the check is over
        assert_eq!(
            apply_update(&mut torrents, full(vec![torrent("a", Done), torrent("new", Done)])),
            vec!["torrent a"]
        );
    }

    #[test]
    fn full_list_forgets_torrents_that_are_gone() {
        let mut torrents = known(vec![torrent("a", Downloading), torrent("b", Done)]);
        apply_update(&mut torrents, full(vec![torrent("b", Done)]));
        assert!(!torrents.contains_key("a"));
        assert_eq!(torrents.len(), 1);
    }

    #[test]
    fn change_reports_a_finished_download_by_its_known_name() {
        let mut torrents = known(vec![torrent("a", Downloading), torrent("b", Downloading)]);
        let finished = apply_update(&mut torrents, partial(vec![state_only("a", Done)], &[]));
        assert_eq!(finished, vec!["torrent a"]);
        // b was not mentioned and is still downloading
        assert_eq!(torrents["b"].state, Downloading);
        // and is reported when its turn comes
        assert_eq!(
            apply_update(&mut torrents, partial(vec![state_only("b", Done)], &[])),
            vec!["torrent b"]
        );
    }

    #[test]
    fn change_without_a_state_keeps_the_state() {
        let mut torrents = known(vec![torrent("a", Downloading)]);
        let rename = TorrentChange {
            id: "a".into(),
            name: Some("renamed".into()),
            state: None,
        };
        assert!(apply_update(&mut torrents, partial(vec![rename], &[])).is_empty());
        assert_eq!(torrents["a"], Known { name: "renamed".into(), state: Downloading });
        assert_eq!(
            apply_update(&mut torrents, partial(vec![state_only("a", Done)], &[])),
            vec!["renamed"]
        );
    }

    #[test]
    fn change_ignores_downloads_that_stopped() {
        let mut torrents = known(vec![torrent("a", Downloading)]);
        assert!(apply_update(&mut torrents, partial(vec![state_only("a", Other)], &[])).is_empty());
        // stopped, then found complete: that is not a download finishing
        assert!(apply_update(&mut torrents, partial(vec![state_only("a", Done)], &[])).is_empty());
    }

    #[test]
    fn change_adds_new_torrents_and_drops_removed_ones() {
        let mut torrents = known(vec![torrent("a", Downloading)]);
        let finished = apply_update(&mut torrents, partial(vec![torrent("new", Done)], &["a"]));
        assert!(finished.is_empty());
        assert!(torrents.contains_key("new"));
        assert!(!torrents.contains_key("a"));
        // a change for a torrent that is not known and has no name is skipped
        apply_update(&mut torrents, partial(vec![state_only("ghost", Done)], &[]));
        assert!(!torrents.contains_key("ghost"));
    }

    #[test]
    fn parses_what_the_frontend_sends() {
        let update: TorrentUpdate = serde_json::from_str(
            r#"{"full":false,"changes":[{"id":"aa","name":"x","state":"downloading"},{"id":"bb","state":"done"},{"id":"cc","name":"z"}],"removed":["dd"]}"#,
        )
        .unwrap();
        assert!(!update.full);
        assert_eq!(update.changes[0], TorrentChange { id: "aa".into(), name: Some("x".into()), state: Some(Downloading) });
        assert_eq!(update.changes[1], state_only("bb", Done));
        assert_eq!(update.changes[2].state, None);
        assert_eq!(update.removed, vec!["dd"]);

        let full: TorrentUpdate = serde_json::from_str(r#"{"full":true,"changes":[{"id":"aa","name":"x","state":"other"}]}"#).unwrap();
        assert!(full.full);
        assert!(full.removed.is_empty());
        assert_eq!(full.changes[0].state, Some(Other));
    }
}

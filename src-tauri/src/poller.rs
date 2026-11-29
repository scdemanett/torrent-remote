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

//! Polls the servers the frontend is not showing (other tabs, or all of them
//! while the window is closed) so finished downloads are still noticed.
//!
//! To support another daemon add its kind to `BackendKind` and a module with
//! a `poll` function next to `transmission` and `qbittorrent`.

use serde::Deserialize;
use std::{collections::HashMap, sync::Arc, time::Duration};
use tauri::{
    async_runtime::{self, JoinHandle, Mutex},
    AppHandle, Manager, State,
};

use crate::torrentcache::{process_torrents, TorrentUpdate};
use crate::tray::{self, TrayState};

#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum BackendKind {
    #[default]
    Transmission,
    Qbittorrent,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    /// Servers saved before other daemons were supported have no type
    #[serde(default, rename = "type")]
    pub kind: BackendKind,
    pub url: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub accept_invalid_certs: bool,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
pub struct PollerConfig {
    name: String,
    connection: Connection,
    interval: u64,
    /// The tray icon shows the state of this server. The frontend says so for
    /// the server of its current tab when it closes; while it runs it reports
    /// that server itself, and the servers of the other tabs are not what the
    /// icon is about.
    #[serde(default)]
    tray: bool,
}

/// What one request to a server came to
pub enum PollOutcome {
    Torrents {
        update: TorrentUpdate,
        /// Where the server's stream of changes is now, see `PollerConfigData`
        sync_id: u64,
    },
    /// The server wants the request repeated with this token: Transmission's
    /// session id, qBittorrent's login cookie
    Retry(String),
    Failed,
    /// The server turned the user name and password down. Asking again would
    /// only get the address banned, so this server is left alone until its
    /// configuration changes.
    Rejected,
}

#[derive(Debug)]
struct PollerConfigData {
    config: PollerConfig,
    /// The token the server last handed out, see `PollOutcome::Retry`
    token: Option<String>,
    /// For servers that can report only what changed: the id of the last
    /// response, sent along to get the changes since. 0 asks for everything,
    /// which is where every new configuration starts.
    sync_id: u64,
    join_handle: JoinHandle<()>,
}

#[derive(Default)]
pub struct Poller {
    configs: HashMap<String, PollerConfigData>,
    toast: bool,
    sound: bool,
    app_handle: Option<AppHandle>,
}

impl Poller {
    pub fn set_app_handle(&mut self, app_handle: &AppHandle) {
        self.app_handle = Some(app_handle.clone());
    }

    /// The frontend calls this whenever its tabs change. A server whose
    /// configuration is the same as before is left as it is: its task keeps
    /// its login and its place in the server's changes, and one that stopped
    /// because its password was turned down stays stopped. Starting it over
    /// would try that password again, a few times of which get the address
    /// banned.
    pub fn set_configs(&mut self, mut configs: Vec<PollerConfig>, toast: bool, sound: bool) {
        // a task has these from when it was started
        let same_notifications = self.toast == toast && self.sound == sound;
        self.toast = toast;
        self.sound = sound;

        let mut old_configs = std::mem::take(&mut self.configs);

        configs.drain(..).for_each(|c| match old_configs.remove(&c.name) {
            Some(old) if keeps_running(&old.config, &c, same_notifications) => {
                self.configs.insert(c.name.clone(), old);
            }
            Some(old) => {
                old.join_handle.abort();
                self.add_config(c);
            }
            None => self.add_config(c),
        });

        old_configs.drain().for_each(|(_, c)| {
            c.join_handle.abort();
        });
    }

    fn add_config(&mut self, config: PollerConfig) {
        if let Some(app) = &self.app_handle {
            let join_handle = async_runtime::spawn(polling_task(
                app.clone(),
                config.name.clone(),
                self.toast,
                self.sound,
            ));
            self.configs.insert(
                config.name.clone(),
                PollerConfigData {
                    config,
                    token: None,
                    sync_id: 0,
                    join_handle,
                },
            );
        }
    }
}

/// Whether the task polling a server can go on as it is for a new configuration
fn keeps_running(old: &PollerConfig, new: &PollerConfig, same_notifications: bool) -> bool {
    same_notifications && old == new
}

#[derive(Default)]
pub struct PollerHandle(pub Arc<Mutex<Poller>>);

async fn polling_task(app: AppHandle, name: String, toast: bool, sound: bool) {
    let poller_handle: State<PollerHandle> = app.state();
    let interval;
    let reports_to_tray;

    {
        let poller = poller_handle.0.lock().await;
        let config = &poller.configs.get(&name).unwrap().config;
        interval = config.interval;
        reports_to_tray = config.tray;
    }

    loop {
        tokio::time::sleep(Duration::from_secs(interval)).await;

        // Acquire lock only to get copies of data needed for polling
        let poller = poller_handle.0.lock().await;
        let data = poller.configs.get(&name).unwrap();
        let connection = data.config.connection.clone();
        let token = data.token.clone();
        let sync_id = data.sync_id;
        drop(poller);

        let mut new_token = None;
        let mut outcome = poll(&app, &connection, token, sync_id).await;
        if let PollOutcome::Retry(token) = outcome {
            // once more with the token the server asked for
            outcome = poll(&app, &connection, Some(token.clone()), sync_id).await;
            new_token = Some(token);
        }

        let rejected = matches!(outcome, PollOutcome::Rejected);
        let mut new_sync_id = None;
        let connected = match outcome {
            PollOutcome::Torrents { update, sync_id } => {
                process_torrents(&app, update, connection.url.as_str(), toast, sound).await;
                new_sync_id = Some(sync_id);
                true
            }
            _ => false,
        };

        // The frontend owns the tray state while it runs, for the server it
        // shows. Only the task that was handed that server reports here, and
        // only until the window is back: the server of another tab would grey
        // the icon when it fails, or call a busy server idle when it answers.
        if reports_to_tray && main_window_hidden(&app) {
            tray::set_tray_state(
                &app,
                if connected { TrayState::Idle } else { TrayState::Disconnected },
            );
        }
        if connected {
            // Reaquire lock to keep the token and the position for the next round
            let mut poller = poller_handle.0.lock().await;
            let data = poller.configs.get_mut(&name).unwrap();
            if let Some(token) = new_token {
                data.token = Some(token);
            }
            if let Some(sync_id) = new_sync_id {
                data.sync_id = sync_id;
            }
        };
        if rejected {
            log::warn!("No longer polling {name}: its user name or password is wrong");
            return;
        }
    }
}

fn main_window_hidden(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_none_or(|w| !w.is_visible().unwrap_or(false))
}

async fn poll(
    app: &AppHandle,
    connection: &Connection,
    token: Option<String>,
    sync_id: u64,
) -> PollOutcome {
    let clients = app.state::<crate::HttpClients>();
    let client = if connection.accept_invalid_certs { &clients.insecure } else { &clients.default };

    match connection.kind {
        BackendKind::Transmission => transmission::poll(client, connection, token).await,
        BackendKind::Qbittorrent => qbittorrent::poll(client, connection, token, sync_id).await,
    }
}

fn failed(what: &str, error: impl std::fmt::Debug) -> PollOutcome {
    log::warn!("{what} during polling: {error:?}");
    PollOutcome::Failed
}

mod transmission {
    use serde::Deserialize;

    use super::{failed, Connection, PollOutcome};
    use crate::torrentcache::{CompletionState, TorrentChange, TorrentUpdate};

    const SESSION_HEADER: &str = "X-Transmission-Session-Id";
    const TORRENT_GET_BODY: &str = r#"
{
    "method": "torrent-get",
    "arguments": {
        "fields": ["hashString","name","status"]
    }
}"#;

    #[derive(Deserialize, Debug)]
    #[serde(rename_all = "camelCase")]
    struct Torrent {
        hash_string: String,
        name: String,
        status: i64,
    }

    #[derive(Deserialize, Debug, Default)]
    #[serde(default)]
    struct Arguments {
        torrents: Vec<Torrent>,
    }

    #[derive(Deserialize, Debug, Default)]
    #[serde(default)]
    struct ServerResponse {
        result: String,
        arguments: Option<Arguments>,
    }

    /// See tr_torrent_activity: 4 is downloading, 5 queued to seed, 6 seeding.
    /// 1 and 2 are waiting to be checked and being checked, which says
    /// nothing either way: the torrent keeps the state it had.
    fn completion_state(status: i64) -> Option<CompletionState> {
        match status {
            1 | 2 => None,
            4 => Some(CompletionState::Downloading),
            5 | 6 => Some(CompletionState::Done),
            _ => Some(CompletionState::Other),
        }
    }

    /// The complete list every time: only three fields are asked for, which
    /// keeps it small, and the daemon's "recently active" shortcut covers the
    /// last minute only, less than the usual time between two rounds.
    pub fn parse(response: &[u8]) -> Option<TorrentUpdate> {
        let response = serde_json::from_slice::<ServerResponse>(response)
            .inspect_err(|e| log::warn!("Failed to parse server response {e:?}"))
            .ok()?;
        if response.result != "success" {
            log::warn!("Server returned error {}", response.result);
        }
        let Some(Arguments { torrents }) = response.arguments else {
            log::warn!("Server returned no arguments!");
            return None;
        };
        Some(TorrentUpdate {
            full: true,
            changes: torrents
                .into_iter()
                .map(|t| TorrentChange {
                    id: t.hash_string,
                    name: Some(t.name),
                    state: completion_state(t.status),
                })
                .collect(),
            removed: vec![],
        })
    }

    pub async fn poll(
        client: &reqwest::Client,
        connection: &Connection,
        session: Option<String>,
    ) -> PollOutcome {
        let mut req = client
            .post(connection.url.clone())
            .header(reqwest::header::CONTENT_TYPE, "application/json");
        if let Some(session) = session {
            req = req.header(SESSION_HEADER, session);
        }
        if !connection.username.is_empty() || !connection.password.is_empty() {
            req = req.basic_auth(&connection.username, Some(&connection.password));
        }

        let response = match req.body(TORRENT_GET_BODY).send().await {
            Ok(response) => response,
            Err(e) => return failed("Error", e),
        };

        if response.status().as_u16() == 409 {
            // the daemon hands out a new session id this way
            return match response.headers().get(SESSION_HEADER).map(|v| v.to_str()) {
                Some(Ok(session)) => PollOutcome::Retry(session.to_string()),
                _ => failed("409 without a session id", response.status()),
            };
        }
        if !response.status().is_success() {
            return failed("Unexpected status code", response.status());
        }
        match response.bytes().await {
            Ok(bytes) => parse(&bytes).map_or(PollOutcome::Failed, |update| {
                PollOutcome::Torrents { update, sync_id: 0 }
            }),
            Err(e) => failed("Failed to read response", e),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn parses_a_torrent_list() {
            let update = parse(
                br#"{"result":"success","arguments":{"torrents":[
                    {"hashString":"aa","name":"one","status":4},
                    {"hashString":"bb","name":"two","status":6},
                    {"hashString":"cc","name":"three","status":5},
                    {"hashString":"dd","name":"four","status":0},
                    {"hashString":"ee","name":"five","status":2}
                ]}}"#,
            )
            .unwrap();
            assert!(update.full);
            let torrents = update.changes;
            assert_eq!(torrents.len(), 5);
            // being checked: whatever it was before
            assert_eq!(torrents[4].state, None);
            assert_eq!(torrents[0].id, "aa");
            assert_eq!(torrents[0].name.as_deref(), Some("one"));
            assert_eq!(torrents[0].state, Some(CompletionState::Downloading));
            assert_eq!(torrents[1].state, Some(CompletionState::Done));
            assert_eq!(torrents[2].state, Some(CompletionState::Done));
            assert_eq!(torrents[3].state, Some(CompletionState::Other));
        }

        #[test]
        fn rejects_what_is_not_a_torrent_list() {
            assert!(parse(br#"{"result":"unauthorized"}"#).is_none());
            assert!(parse(b"<html>").is_none());
        }
    }
}

mod qbittorrent {
    use std::collections::HashMap;

    use serde::Deserialize;

    use super::{failed, Connection, PollOutcome};
    use crate::torrentcache::{CompletionState, TorrentChange, TorrentUpdate};

    /// A torrent in sync/maindata: only what changed since the last response
    #[derive(Deserialize, Debug, Default)]
    #[serde(default)]
    struct Torrent {
        name: Option<String>,
        state: Option<String>,
        progress: Option<f64>,
    }

    #[derive(Deserialize, Debug, Default)]
    #[serde(default)]
    struct MainData {
        rid: u64,
        full_update: bool,
        /// by info hash
        torrents: HashMap<String, Torrent>,
        torrents_removed: Vec<String>,
    }

    /// The same split the frontend makes, see src/backend/qbittorrent/mapping.ts
    ///
    /// A torrent that is being moved is downloading or done going by its
    /// progress. A list of changes may not say what that is: then nothing is
    /// reported and the torrent keeps the state it had. A download the server
    /// moves when it completes would otherwise never be seen to finish.
    /// The same goes for one whose data is being checked, which a server can
    /// be set to do with every download that completes.
    fn completion_state(state: &str, progress: Option<f64>) -> Option<CompletionState> {
        Some(match state {
            "downloading" | "stalledDL" | "forcedDL" | "metaDL" | "forcedMetaDL" | "allocating" => {
                CompletionState::Downloading
            }
            "uploading" | "stalledUP" | "forcedUP" | "queuedUP" => CompletionState::Done,
            "checkingDL" | "checkingUP" | "checkingResumeData" => return None,
            "moving" => {
                if progress? >= 1.0 {
                    CompletionState::Done
                } else {
                    CompletionState::Downloading
                }
            }
            _ => CompletionState::Other,
        })
    }

    /// Returns the update and the response id to ask for changes from next time
    pub fn parse(response: &[u8]) -> Option<(TorrentUpdate, u64)> {
        let data = serde_json::from_slice::<MainData>(response)
            .inspect_err(|e| log::warn!("Failed to parse server response {e:?}"))
            .ok()?;
        let update = TorrentUpdate {
            full: data.full_update,
            changes: data
                .torrents
                .into_iter()
                .map(|(hash, t)| TorrentChange {
                    id: hash,
                    name: t.name,
                    state: t.state.as_deref().and_then(|s| completion_state(s, t.progress)),
                })
                .collect(),
            removed: data.torrents_removed,
        };
        Some((update, data.rid))
    }

    /// The address of the web interface. The frontend takes the address of
    /// the api itself as well, see src/backend/qbittorrent/backend.ts
    fn base_url(connection: &Connection) -> &str {
        let url = connection.url.trim_end_matches('/');
        url.strip_suffix("/api/v2").unwrap_or(url)
    }

    /// The name=value pair of the session cookie in a login response. The
    /// cookie is called SID before qBittorrent 5.2 and QBT_SID_<port> since.
    pub fn session_cookie<'a>(set_cookie: impl Iterator<Item = &'a str>) -> Option<String> {
        set_cookie
            .filter_map(|header| header.split(';').next())
            .map(str::trim)
            .find(|pair| {
                let name = pair.split('=').next().unwrap_or_default();
                name == "SID" || name.starts_with("QBT_SID")
            })
            .map(str::to_string)
    }

    enum LoginError {
        /// Wrong user name or password
        Rejected,
        /// Anything else, which may be different the next time
        Failed,
    }

    impl From<LoginError> for PollOutcome {
        fn from(error: LoginError) -> Self {
            match error {
                LoginError::Rejected => PollOutcome::Rejected,
                LoginError::Failed => PollOutcome::Failed,
            }
        }
    }

    /// Returns the session cookie, an empty one if the server lets us in
    /// without (authentication can be turned off for some networks).
    async fn login(client: &reqwest::Client, connection: &Connection) -> Result<String, LoginError> {
        let base = base_url(connection);
        let response = client
            .post(format!("{base}/api/v2/auth/login"))
            // the server refuses requests whose origin is not its own address
            .header(reqwest::header::REFERER, base)
            .form(&[
                ("username", connection.username.as_str()),
                ("password", connection.password.as_str()),
            ])
            .send()
            .await
            .inspect_err(|e| log::warn!("Error logging in during polling: {e:?}"))
            .map_err(|_| LoginError::Failed)?;

        // a wrong password is answered with 401 since API 2.14.0
        if response.status().as_u16() == 401 {
            log::warn!("Login refused during polling: wrong user name or password");
            return Err(LoginError::Rejected);
        }
        if !response.status().is_success() {
            // 403 is an address that is banned for now
            log::warn!("Login refused during polling: {:?}", response.status());
            return Err(LoginError::Failed);
        }
        let cookie = session_cookie(
            response
                .headers()
                .get_all(reqwest::header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok()),
        );
        // older versions answer a wrong password with 200 and "Fails."
        let body = response.text().await.unwrap_or_default();
        if body.trim() == "Fails." {
            log::warn!("Login refused during polling: wrong user name or password");
            return Err(LoginError::Rejected);
        }
        Ok(cookie.unwrap_or_default())
    }

    /// Asks for what changed since `sync_id`; the server answers with the
    /// complete list for 0 or when it no longer knows that response.
    pub async fn poll(
        client: &reqwest::Client,
        connection: &Connection,
        cookie: Option<String>,
        sync_id: u64,
    ) -> PollOutcome {
        let Some(cookie) = cookie else {
            return match login(client, connection).await {
                Ok(cookie) => PollOutcome::Retry(cookie),
                Err(e) => e.into(),
            };
        };

        let base = base_url(connection);
        let mut req = client
            .get(format!("{base}/api/v2/sync/maindata?rid={sync_id}"))
            .header(reqwest::header::REFERER, base);
        if !cookie.is_empty() {
            req = req.header(reqwest::header::COOKIE, cookie);
        }

        let response = match req.send().await {
            Ok(response) => response,
            Err(e) => return failed("Error", e),
        };

        if response.status().as_u16() == 403 || response.status().as_u16() == 401 {
            // the session expired; the caller retries once, so a login that
            // keeps being rejected ends as a failure
            return match login(client, connection).await {
                Ok(cookie) => PollOutcome::Retry(cookie),
                Err(e) => e.into(),
            };
        }
        if !response.status().is_success() {
            return failed("Unexpected status code", response.status());
        }
        match response.bytes().await {
            Ok(bytes) => parse(&bytes).map_or(PollOutcome::Failed, |(update, sync_id)| {
                PollOutcome::Torrents { update, sync_id }
            }),
            Err(e) => failed("Failed to read response", e),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn state_of<'a>(update: &'a TorrentUpdate, id: &str) -> &'a TorrentChange {
            update.changes.iter().find(|c| c.id == id).unwrap()
        }

        #[test]
        fn parses_the_complete_list() {
            let (update, sync_id) = parse(
                br#"{"rid":4,"full_update":true,"torrents":{
                    "aa":{"name":"one","state":"downloading","size":1},
                    "bb":{"name":"two","state":"stalledUP"},
                    "cc":{"name":"three","state":"stoppedUP"},
                    "dd":{"name":"four","state":"metaDL"},
                    "ee":{"name":"five","state":"pausedDL"}
                },"server_state":{"free_space_on_disk":1}}"#,
            )
            .unwrap();
            assert_eq!(sync_id, 4);
            assert!(update.full);
            assert_eq!(update.changes.len(), 5);
            assert_eq!(state_of(&update, "aa").name.as_deref(), Some("one"));
            assert_eq!(state_of(&update, "aa").state, Some(CompletionState::Downloading));
            assert_eq!(state_of(&update, "bb").state, Some(CompletionState::Done));
            assert_eq!(state_of(&update, "cc").state, Some(CompletionState::Other));
            assert_eq!(state_of(&update, "dd").state, Some(CompletionState::Downloading));
            assert_eq!(state_of(&update, "ee").state, Some(CompletionState::Other));
        }

        #[test]
        fn a_torrent_being_moved_is_downloading_or_done_by_its_progress() {
            let (update, _) = parse(
                br#"{"rid":4,"full_update":true,"torrents":{
                    "aa":{"name":"one","state":"moving","progress":1},
                    "bb":{"name":"two","state":"moving","progress":0.4}
                }}"#,
            )
            .unwrap();
            assert_eq!(state_of(&update, "aa").state, Some(CompletionState::Done));
            assert_eq!(state_of(&update, "bb").state, Some(CompletionState::Downloading));
        }

        #[test]
        fn a_move_without_progress_leaves_the_state_as_it_was() {
            // a finished download the server moves: downloading, moving, uploading.
            // Calling "moving" anything else would hide that it just finished.
            let (update, _) = parse(br#"{"rid":5,"torrents":{"aa":{"state":"moving"}}}"#).unwrap();
            assert_eq!(state_of(&update, "aa").state, None);
        }

        #[test]
        fn parses_changes_with_only_the_fields_that_changed() {
            let (update, sync_id) = parse(
                br#"{"rid":5,"torrents":{
                    "aa":{"state":"uploading","progress":1},
                    "bb":{"upspeed":100}
                },"torrents_removed":["cc"]}"#,
            )
            .unwrap();
            assert_eq!(sync_id, 5);
            assert!(!update.full);
            assert_eq!(state_of(&update, "aa").state, Some(CompletionState::Done));
            assert_eq!(state_of(&update, "aa").name, None);
            assert_eq!(state_of(&update, "bb").state, None);
            assert_eq!(update.removed, vec!["cc"]);
        }

        #[test]
        fn a_check_leaves_the_state_as_it_was() {
            let (update, _) = parse(
                br#"{"rid":5,"torrents":{"aa":{"state":"checkingDL","progress":0.2},"bb":{"state":"checkingUP"}}}"#,
            )
            .unwrap();
            assert_eq!(state_of(&update, "aa").state, None);
            assert_eq!(state_of(&update, "bb").state, None);
        }

        #[test]
        fn finds_the_web_interface_whichever_address_was_saved() {
            let connection = |url: &str| Connection {
                kind: crate::poller::BackendKind::Qbittorrent,
                url: url.into(),
                username: String::new(),
                password: String::new(),
                accept_invalid_certs: false,
            };
            assert_eq!(base_url(&connection("http://pc:8080")), "http://pc:8080");
            assert_eq!(base_url(&connection("http://pc:8080/")), "http://pc:8080");
            assert_eq!(base_url(&connection("http://pc:8080/api/v2/")), "http://pc:8080");
            assert_eq!(base_url(&connection("https://pc/qbt/api/v2")), "https://pc/qbt");
        }

        #[test]
        fn parses_a_response_with_nothing_new() {
            let (update, sync_id) = parse(br#"{"rid":6}"#).unwrap();
            assert_eq!(sync_id, 6);
            assert!(!update.full && update.changes.is_empty() && update.removed.is_empty());
        }

        #[test]
        fn rejects_what_is_not_a_sync_response() {
            assert!(parse(b"Forbidden").is_none());
        }

        #[test]
        fn finds_the_session_cookie_under_either_name() {
            assert_eq!(
                session_cookie(["SID=abc123; HttpOnly; SameSite=Strict; path=/"].into_iter()),
                Some("SID=abc123".to_string())
            );
            assert_eq!(
                session_cookie(["other=1; path=/", "QBT_SID_9090=xyz; HttpOnly"].into_iter()),
                Some("QBT_SID_9090=xyz".to_string())
            );
            assert_eq!(session_cookie(["theme=dark"].into_iter()), None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_is_only_started_over_when_something_about_it_changed() {
        let config = |password: &str, interval: u64| -> PollerConfig {
            serde_json::from_str(&format!(
                r#"{{"name":"pc","interval":{interval},"connection":{{"type":"qbittorrent","url":"http://pc:8080","username":"admin","password":"{password}"}}}}"#
            ))
            .unwrap()
        };
        // a tab was switched: the same servers again
        assert!(keeps_running(&config("x", 60), &config("x", 60), true));
        // the password was corrected, which is when to try it again
        assert!(!keeps_running(&config("x", 60), &config("y", 60), true));
        assert!(!keeps_running(&config("x", 60), &config("x", 30), true));
        assert!(!keeps_running(&config("x", 60), &config("x", 60), false));
    }

    #[test]
    fn connections_without_a_type_are_transmission() {
        let config: PollerConfig = serde_json::from_str(
            r#"{"name":"nas","interval":60,"connection":{"url":"http://nas:9091/transmission/rpc","username":"","password":""}}"#,
        )
        .unwrap();
        assert_eq!(config.connection.kind, BackendKind::Transmission);
        assert!(!config.connection.accept_invalid_certs);
        // the server of a tab in the background
        assert!(!config.tray);
    }

    #[test]
    fn reads_the_backend_type_the_frontend_saves() {
        let config: PollerConfig = serde_json::from_str(
            r#"{"name":"pc","interval":60,"connection":{"type":"qbittorrent","url":"http://pc:8080","username":"admin","password":"x","acceptInvalidCerts":true}}"#,
        )
        .unwrap();
        assert_eq!(config.connection.kind, BackendKind::Qbittorrent);
        assert!(config.connection.accept_invalid_certs);
    }

    #[test]
    fn reads_which_server_the_tray_icon_is_about() {
        let config: PollerConfig = serde_json::from_str(
            r#"{"name":"nas","interval":60,"tray":true,"connection":{"url":"http://nas:9091/transmission/rpc","username":"","password":""}}"#,
        )
        .unwrap();
        assert!(config.tray);
    }
}

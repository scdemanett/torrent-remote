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

use crate::torrentcache::{process_torrents, TorrentSummary};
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
}

/// What one request to a server came to
pub enum PollOutcome {
    Torrents(Vec<TorrentSummary>),
    /// The server wants the request repeated with this token: Transmission's
    /// session id, qBittorrent's login cookie
    Retry(String),
    Failed,
}

#[derive(Debug)]
struct PollerConfigData {
    config: PollerConfig,
    /// The token the server last handed out, see `PollOutcome::Retry`
    token: Option<String>,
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

    pub fn set_configs(&mut self, mut configs: Vec<PollerConfig>, toast: bool, sound: bool) {
        self.toast = toast;
        self.sound = sound;

        let mut old_configs = std::mem::take(&mut self.configs);
        old_configs.drain().for_each(|(_, c)| {
            c.join_handle.abort();
        });

        configs.drain(..).for_each(|c| {
            self.add_config(c);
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
                    join_handle,
                },
            );
        }
    }
}

#[derive(Default)]
pub struct PollerHandle(pub Arc<Mutex<Poller>>);

async fn polling_task(app: AppHandle, name: String, toast: bool, sound: bool) {
    let poller_handle: State<PollerHandle> = app.state();
    let interval;

    {
        let poller = poller_handle.0.lock().await;
        let config = &poller.configs.get(&name).unwrap().config;
        interval = config.interval;
    }

    loop {
        tokio::time::sleep(Duration::from_secs(interval)).await;

        // Acquire lock only to get copies of data needed for polling
        let poller = poller_handle.0.lock().await;
        let data = poller.configs.get(&name).unwrap();
        let connection = data.config.connection.clone();
        let token = data.token.clone();
        drop(poller);

        let mut new_token = None;
        let mut outcome = poll(&app, &connection, token).await;
        if let PollOutcome::Retry(token) = outcome {
            // once more with the token the server asked for
            outcome = poll(&app, &connection, Some(token.clone())).await;
            new_token = Some(token);
        }

        let connected = match outcome {
            PollOutcome::Torrents(torrents) => {
                process_torrents(&app, torrents, connection.url.as_str(), toast, sound).await;
                true
            }
            _ => false,
        };

        // While the window is open the frontend owns the tray state for the
        // server it shows; the poller only reports for a hidden window.
        if main_window_hidden(&app) {
            tray::set_tray_state(
                &app,
                if connected { TrayState::Idle } else { TrayState::Disconnected },
            );
        }
        if let (true, Some(token)) = (connected, new_token) {
            // Reaquire lock to keep the token for the next round
            let mut poller = poller_handle.0.lock().await;
            let data = poller.configs.get_mut(&name).unwrap();
            data.token = Some(token);
        };
    }
}

fn main_window_hidden(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_none_or(|w| !w.is_visible().unwrap_or(false))
}

async fn poll(app: &AppHandle, connection: &Connection, token: Option<String>) -> PollOutcome {
    let clients = app.state::<crate::HttpClients>();
    let client = if connection.accept_invalid_certs { &clients.insecure } else { &clients.default };

    match connection.kind {
        BackendKind::Transmission => transmission::poll(client, connection, token).await,
        BackendKind::Qbittorrent => qbittorrent::poll(client, connection, token).await,
    }
}

fn failed(what: &str, error: impl std::fmt::Debug) -> PollOutcome {
    log::warn!("{what} during polling: {error:?}");
    PollOutcome::Failed
}

mod transmission {
    use serde::Deserialize;

    use super::{failed, Connection, PollOutcome};
    use crate::torrentcache::{CompletionState, TorrentSummary};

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

    /// See tr_torrent_activity: 4 is downloading, 5 queued to seed, 6 seeding
    fn completion_state(status: i64) -> CompletionState {
        match status {
            4 => CompletionState::Downloading,
            5 | 6 => CompletionState::Done,
            _ => CompletionState::Other,
        }
    }

    pub fn parse(response: &[u8]) -> Option<Vec<TorrentSummary>> {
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
        Some(
            torrents
                .into_iter()
                .map(|t| TorrentSummary {
                    id: t.hash_string,
                    name: t.name,
                    state: completion_state(t.status),
                })
                .collect(),
        )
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
            Ok(bytes) => parse(&bytes).map_or(PollOutcome::Failed, PollOutcome::Torrents),
            Err(e) => failed("Failed to read response", e),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn parses_a_torrent_list() {
            let torrents = parse(
                br#"{"result":"success","arguments":{"torrents":[
                    {"hashString":"aa","name":"one","status":4},
                    {"hashString":"bb","name":"two","status":6},
                    {"hashString":"cc","name":"three","status":5},
                    {"hashString":"dd","name":"four","status":0}
                ]}}"#,
            )
            .unwrap();
            assert_eq!(torrents.len(), 4);
            assert_eq!(torrents[0].id, "aa");
            assert_eq!(torrents[0].name, "one");
            assert_eq!(torrents[0].state, CompletionState::Downloading);
            assert_eq!(torrents[1].state, CompletionState::Done);
            assert_eq!(torrents[2].state, CompletionState::Done);
            assert_eq!(torrents[3].state, CompletionState::Other);
        }

        #[test]
        fn rejects_what_is_not_a_torrent_list() {
            assert!(parse(br#"{"result":"unauthorized"}"#).is_none());
            assert!(parse(b"<html>").is_none());
        }
    }
}

mod qbittorrent {
    use serde::Deserialize;

    use super::{failed, Connection, PollOutcome};
    use crate::torrentcache::{CompletionState, TorrentSummary};

    #[derive(Deserialize, Debug)]
    struct Torrent {
        hash: String,
        name: String,
        state: String,
    }

    /// The same split the frontend makes, see src/backend/qbittorrent/mapping.ts
    fn completion_state(state: &str) -> CompletionState {
        match state {
            "downloading" | "stalledDL" | "forcedDL" | "metaDL" | "forcedMetaDL" | "allocating" => {
                CompletionState::Downloading
            }
            "uploading" | "stalledUP" | "forcedUP" | "queuedUP" => CompletionState::Done,
            _ => CompletionState::Other,
        }
    }

    pub fn parse(response: &[u8]) -> Option<Vec<TorrentSummary>> {
        let torrents = serde_json::from_slice::<Vec<Torrent>>(response)
            .inspect_err(|e| log::warn!("Failed to parse server response {e:?}"))
            .ok()?;
        Some(
            torrents
                .into_iter()
                .map(|t| TorrentSummary {
                    state: completion_state(&t.state),
                    id: t.hash,
                    name: t.name,
                })
                .collect(),
        )
    }

    fn base_url(connection: &Connection) -> &str {
        connection.url.trim_end_matches('/')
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

    /// Returns the session cookie, an empty one if the server lets us in
    /// without (authentication can be turned off for some networks).
    async fn login(client: &reqwest::Client, connection: &Connection) -> Option<String> {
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
            .ok()?;

        if !response.status().is_success() {
            log::warn!("Login refused during polling: {:?}", response.status());
            return None;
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
            return None;
        }
        Some(cookie.unwrap_or_default())
    }

    pub async fn poll(
        client: &reqwest::Client,
        connection: &Connection,
        cookie: Option<String>,
    ) -> PollOutcome {
        let Some(cookie) = cookie else {
            return match login(client, connection).await {
                Some(cookie) => PollOutcome::Retry(cookie),
                None => PollOutcome::Failed,
            };
        };

        let base = base_url(connection);
        let mut req = client
            .get(format!("{base}/api/v2/torrents/info"))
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
                Some(cookie) => PollOutcome::Retry(cookie),
                None => PollOutcome::Failed,
            };
        }
        if !response.status().is_success() {
            return failed("Unexpected status code", response.status());
        }
        match response.bytes().await {
            Ok(bytes) => parse(&bytes).map_or(PollOutcome::Failed, PollOutcome::Torrents),
            Err(e) => failed("Failed to read response", e),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn parses_a_torrent_list() {
            let torrents = parse(
                br#"[
                    {"hash":"aa","name":"one","state":"downloading","size":1},
                    {"hash":"bb","name":"two","state":"stalledUP"},
                    {"hash":"cc","name":"three","state":"stoppedUP"},
                    {"hash":"dd","name":"four","state":"metaDL"},
                    {"hash":"ee","name":"five","state":"pausedDL"}
                ]"#,
            )
            .unwrap();
            assert_eq!(torrents[0].id, "aa");
            assert_eq!(torrents[0].state, CompletionState::Downloading);
            assert_eq!(torrents[1].state, CompletionState::Done);
            assert_eq!(torrents[2].state, CompletionState::Other);
            assert_eq!(torrents[3].state, CompletionState::Downloading);
            assert_eq!(torrents[4].state, CompletionState::Other);
        }

        #[test]
        fn rejects_what_is_not_a_torrent_list() {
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
    fn connections_without_a_type_are_transmission() {
        let config: PollerConfig = serde_json::from_str(
            r#"{"name":"nas","interval":60,"connection":{"url":"http://nas:9091/transmission/rpc","username":"","password":""}}"#,
        )
        .unwrap();
        assert_eq!(config.connection.kind, BackendKind::Transmission);
        assert!(!config.connection.accept_invalid_certs);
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
}

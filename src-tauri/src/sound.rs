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

use std::io::Cursor;

use rodio::{Decoder, DeviceSinkBuilder, Player};

static PING: &[u8] = include_bytes!("../sound/ping.mp3");

pub fn play_ping() {
    if let Ok(stream) = DeviceSinkBuilder::open_default_sink() {
        let source = Decoder::new(Cursor::new(PING)).unwrap();
        let player = Player::connect_new(stream.mixer());
        player.append(source);
        player.sleep_until_end();
    };
}

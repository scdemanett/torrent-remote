/**
 * Hand-written qBittorrent WebUI API payloads used as test fixtures, in the
 * shape of qBittorrent 5.x unless a test overrides it. Hosts and names are made up.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * A finished torrent as qBittorrent 5.x lists it, with the values a live
 * server was seen to send for one: no queue position because queueing is off,
 * the 100 day "unknown" eta, limits of -1 and -2, and dates of -1.
 */
export function seedingTorrent(overrides: Record<string, any> = {}): Record<string, any> {
    return {
        added_on: 1480902939,
        amount_left: 0,
        auto_tmm: false,
        availability: -1,
        category: "Uploads",
        comment: "",
        completed: 181010946,
        completion_on: 1480902940,
        connections_count: 0,
        connections_limit: 206,
        content_path: "D:\\Torrent Uploads\\Some Artist - Some Album (2016) [FLAC]",
        created_by: "mktorrent 1.0",
        creation_date: 1480902838,
        dl_limit: 0,
        dlspeed: 0,
        download_path: "",
        downloaded: 0,
        downloaded_session: 0,
        eta: 8640000,
        f_l_piece_prio: false,
        force_start: false,
        has_metadata: true,
        hash: "8f70ffcf37b80e26076fe50843672ec0a3e45345",
        inactive_seeding_time_limit: -2,
        infohash_v1: "8f70ffcf37b80e26076fe50843672ec0a3e45345",
        infohash_v2: "",
        last_activity: 1707491501,
        magnet_uri: "magnet:?xt=urn:btih:8f70ffcf37b80e26076fe50843672ec0a3e45345&dn=Some%20Album",
        max_inactive_seeding_time: -1,
        max_ratio: -1,
        max_seeding_time: -1,
        name: "Some Artist - Some Album (2016) [FLAC]",
        num_complete: 4,
        num_incomplete: 0,
        num_leechs: 0,
        num_seeds: 0,
        piece_size: 262144,
        pieces_have: 691,
        pieces_num: 691,
        popularity: 0.05,
        priority: 0,
        private: true,
        progress: 1,
        ratio: 2.955467179316327,
        ratio_limit: -2,
        reannounce: 2113,
        root_path: "D:\\Torrent Uploads\\Some Artist - Some Album (2016) [FLAC]",
        save_path: "D:\\Torrent Uploads",
        seeding_time: 154814301,
        seeding_time_limit: -2,
        seen_complete: 1707491692,
        seq_dl: false,
        share_limit_action: "Default",
        share_limits_mode: "Default",
        size: 181010946,
        state: "stalledUP",
        super_seeding: false,
        tags: "",
        time_active: 154809299,
        total_size: 181010946,
        total_wasted: 0,
        tracker: "https://tracker.example.org/0123456789abcdef/announce",
        trackers_count: 1,
        up_limit: 0,
        uploaded: 534971910,
        uploaded_session: 0,
        upspeed: 0,
        ...overrides,
    };
}

export function infoTorrent(overrides: Record<string, any> = {}): Record<string, any> {
    return {
        hash: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        name: "ubuntu-24.04-desktop-amd64.iso",
        state: "downloading",
        save_path: "D:\\Downloads\\linux",
        tags: "linux, iso",
        category: "Linux ISOs",
        magnet_uri: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&dn=ubuntu",
        private: false,
        total_size: 4194304000,
        size: 4194304000,
        amount_left: 2097152000,
        completed: 2097152000,
        downloaded: 2097152000,
        uploaded: 1024,
        progress: 0.5,
        ratio: 0.0001,
        dlspeed: 1048576,
        upspeed: 2048,
        eta: 2000,
        added_on: 1700000000,
        completion_on: -1,
        last_activity: 1700000500,
        time_active: 600,
        seeding_time: 0,
        num_seeds: 4,
        num_leechs: 1,
        num_complete: 40,
        num_incomplete: 3,
        tracker: "https://tracker.example.org:443/announce",
        priority: 2,
        seq_dl: false,
        force_start: false,
        dl_limit: 0,
        up_limit: 512000,
        ratio_limit: -2,
        max_ratio: 2,
        seeding_time_limit: -2,
        inactive_seeding_time_limit: -2,
        max_inactive_seeding_time: 30,
        ...overrides,
    };
}

export function properties(overrides: Record<string, any> = {}): Record<string, any> {
    return {
        comment: "a comment",
        created_by: "mktorrent",
        creation_date: 1690000000,
        piece_size: 4194304,
        pieces_num: 12,
        pieces_have: 6,
        total_wasted: 4096,
        nb_connections_limit: 100,
        ...overrides,
    };
}

export function trackers(): Array<Record<string, any>> {
    return [
        { url: "** [DHT] **", status: 2, tier: -1, num_peers: 5, num_seeds: 0, num_leeches: 0, num_downloaded: 0, msg: "" },
        { url: "** [PeX] **", status: 2, tier: -1, num_peers: 1, num_seeds: 0, num_leeches: 0, num_downloaded: 0, msg: "" },
        {
            url: "https://tracker.example.org:443/announce",
            status: 2,
            tier: 0,
            num_peers: 43,
            num_seeds: 40,
            num_leeches: 3,
            num_downloaded: 12,
            msg: "",
            next_announce: 1700001800,
        },
        {
            url: "udp://backup.example.net:6969/announce",
            status: 4,
            tier: 1,
            num_peers: -1,
            num_seeds: -1,
            num_leeches: -1,
            num_downloaded: -1,
            msg: "Connection timed out",
        },
    ];
}

export function files(): Array<Record<string, any>> {
    return [
        { index: 0, name: "album/cd1/01.flac", size: 100, progress: 1, priority: 1 },
        { index: 1, name: "album/cd1/02.flac", size: 200, progress: 0.25, priority: 6 },
        { index: 2, name: "album/cd2/01.flac", size: 300, progress: 0, priority: 0 },
        { index: 3, name: "album/cover.jpg", size: 400, progress: 1, priority: 7 },
    ];
}

export function peers(): Record<string, Record<string, any>> {
    return {
        "203.0.113.7:51413": {
            ip: "203.0.113.7",
            port: 51413,
            client: "qBittorrent/5.0.0",
            connection: "μTP",
            country: "Netherlands",
            country_code: "nl",
            flags: "D I E P",
            progress: 1,
            dl_speed: 1000,
            up_speed: 0,
        },
        "198.51.100.9:6881": {
            ip: "198.51.100.9",
            port: 6881,
            client: "Transmission 4.0.6",
            connection: "BT",
            country: "",
            country_code: "",
            flags: "U X ?",
            progress: 0.25,
            dl_speed: 0,
            up_speed: 500,
        },
    };
}

export function preferences(overrides: Record<string, any> = {}): Record<string, any> {
    return {
        save_path: "D:\\Downloads",
        temp_path_enabled: false,
        temp_path: "D:\\Downloads\\temp",
        incomplete_files_ext: true,
        add_stopped_enabled: false,
        dl_limit: 0,
        up_limit: 1024000,
        alt_dl_limit: 51200,
        alt_up_limit: 10240,
        max_ratio_enabled: true,
        max_ratio: 2,
        max_inactive_seeding_time_enabled: false,
        max_inactive_seeding_time: -1,
        listen_port: 43379,
        random_port: false,
        upnp: true,
        encryption: 0,
        max_connec: 500,
        max_connec_per_torrent: 100,
        pex: true,
        dht: true,
        lsd: false,
        queueing_enabled: true,
        max_active_downloads: 3,
        max_active_uploads: 5,
        dont_count_slow_torrents: false,
        ...overrides,
    };
}

export function serverState(overrides: Record<string, any> = {}): Record<string, any> {
    return {
        free_space_on_disk: 123456789,
        use_alt_speed_limits: false,
        dl_info_data: 1000,
        up_info_data: 2000,
        alltime_dl: 100000,
        alltime_ul: 200000,
        ...overrides,
    };
}

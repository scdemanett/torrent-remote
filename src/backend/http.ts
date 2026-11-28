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

import type { ServerConnection } from "config";

const { tauriFetch } = await import(/* webpackChunkName: "taurishim" */"taurishim");

export interface HttpRequest {
    /** Absolute, or relative to the page in the web build */
    url: string,
    method: "GET" | "POST",
    headers: Record<string, string>,
    body?: string | FormData | URLSearchParams,
}

/** Sends one request to the server. Backends take it as a parameter so tests can fake the server. */
export type HttpSend = (request: HttpRequest) => Promise<Response>;

/**
 * In the desktop app requests go through tauri-plugin-http (Rust side), which
 * has no CORS and can skip certificate checks for servers marked as such.
 * The web build talks to the server that serves it.
 */
export function httpSender(connection: ServerConnection, timeout = 15): HttpSend {
    const insecure = connection.acceptInvalidCerts === true;

    return async ({ url, method, headers, body }) => {
        const init: RequestInit = { method, headers, body };
        if (connection.url === "" || tauriFetch === undefined) {
            return await fetch(url, { ...init, redirect: "manual" });
        }
        try {
            return await tauriFetch(url, {
                ...init,
                maxRedirections: 0,
                connectTimeout: 10_000,
                signal: AbortSignal.timeout(timeout * 1000),
                danger: { acceptInvalidCerts: insecure, acceptInvalidHostnames: insecure },
            });
        } catch (e) {
            throw new Error("Network error", { cause: e });
        }
    };
}

export function connectionHostname(connection: ServerConnection): string {
    try {
        return connection.url === ""
            ? window.location.host
            : new URL(connection.url).hostname;
    } catch {
        return "unknown";
    }
}

/** Turns a response that is not a success into the error the UI shows */
export function httpError(response: Response): Error {
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
        return new Error("Server makes a redirect");
    }
    if (response.type === "error") {
        return new Error("Network error");
    }
    return new Error(`Server returned error: ${response.status} (${response.statusText})`);
}

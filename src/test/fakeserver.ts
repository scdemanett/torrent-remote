import type { HttpRequest, HttpSend } from "backend/http";

export interface FakeResponse {
    status?: number,
    headers?: Record<string, string>,
    body?: unknown,
}

/**
 * Stands in for a torrent daemon in backend tests: records every request and
 * answers with whatever the handler returns.
 */
export function fakeServer(handler: (request: HttpRequest) => FakeResponse | undefined) {
    const requests: HttpRequest[] = [];

    const send: HttpSend = async (request) => {
        requests.push(request);
        const { status = 200, headers = {}, body } = handler(request) ?? {};
        return await Promise.resolve(new Response(
            body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body),
            { status, headers },
        ));
    };

    return { send, requests };
}

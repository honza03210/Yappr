/**
 * Reads the page parameters passed by the game.
 * Parameters may be in the URL fragment (after "#") or in the query string (after "?").
 * The fragment is preferred for secrets: browsers never send it to the server or to proxies/tunnels,
 * so e.g. "#password=..." doesn't end up in any request log. The fragment wins when both have a value.
 */
const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
const queryParams = new URLSearchParams(window.location.search);

export function getUrlParam(...names: string[]): string | null {
    for (const params of [hashParams, queryParams]) {
        for (const name of names) {
            const value = params.get(name);
            if (value !== null) return value;
        }
    }
    return null;
}

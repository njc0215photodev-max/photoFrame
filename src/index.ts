import { jwtVerify, SignJWT } from "jose";
import { Drive, DriveError } from "./drive";

interface Env {
    ASSETS: { fetch(request: Request): Promise<Response> };
    LOGIN_LIMITER: { limit(input: { key: string }): Promise<{ success: boolean }> };
    GOOGLE_DRIVE_FOLDER_ID: string;
    GOOGLE_SERVICE_ACCOUNT_JSON: string;
    ALBUM_PASSWORD: string;
    ALBUM_SESSION_SECRET: string;
}

const encoder = new TextEncoder();
const sessionAge = 60 * 60 * 24 * 90;

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
    return Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

async function sessionKey(env: Env) {
    const key = await crypto.subtle.importKey(
        "raw", encoder.encode(env.ALBUM_SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    );
    return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(env.ALBUM_PASSWORD)));
}

async function signedIn(request: Request, env: Env, name: string) {
    const token = request.headers.get("Cookie")?.split(/;\s*/).find(cookie => cookie.startsWith(name + "="));
    if (!token) return false;
    try {
        const { payload } = await jwtVerify(token.slice(name.length + 1), await sessionKey(env), {
            algorithms: ["HS256"], audience: "photo-frame", requiredClaims: ["exp"],
        });
        return payload.exp ?? false;
    } catch {
        return false;
    }
}

async function login(request: Request, env: Env, cookie: (value: string, age: number) => string) {
    const { success } = await env.LOGIN_LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") || "local" });
    if (!success) return json({ error: "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요." }, 429);

    const reader = request.body?.getReader();
    const decoder = new TextDecoder();
    let password = "";
    let bytes = 0;
    if (reader) {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.length;
            if (bytes > 3072) {
                await reader.cancel();
                return json({ error: "비밀번호가 너무 깁니다." }, 400);
            }
            password += decoder.decode(value, { stream: true });
        }
        password += decoder.decode();
    }
    if (password.length > 1024) return json({ error: "비밀번호가 너무 깁니다." }, 400);
    const digests = await Promise.all([password, env.ALBUM_PASSWORD].map(value =>
        crypto.subtle.digest("SHA-256", encoder.encode(value)),
    ));
    if (!crypto.subtle.timingSafeEqual(digests[0], digests[1])) {
        return json({ error: "비밀번호가 올바르지 않습니다." }, 401);
    }

    const token = await new SignJWT({}).setProtectedHeader({ alg: "HS256" })
        .setAudience("photo-frame").setExpirationTime(`${sessionAge}s`).sign(await sessionKey(env));
    return json({ ok: true }, 200, { "Set-Cookie": cookie(token, sessionAge) });
}

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        const url = new URL(request.url);
        const path = url.pathname;
        if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);

        const file = /^\/api\/photos\/([\w-]+)$/.exec(path);
        const authAction = path === "/api/login" || path === "/api/logout";
        if (!authAction && path !== "/api/photos" && !file) return json({ error: "요청 경로를 찾을 수 없습니다." }, 404);

        const method = authAction ? "POST" : "GET";
        if (request.method !== method) return json({ error: "지원하지 않는 요청입니다." }, 405, { Allow: method });
        const secure = url.protocol === "https:";
        if (!secure && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
            return json({ error: "HTTPS 연결이 필요합니다." }, 403);
        }
        if (authAction && request.headers.get("Origin") !== url.origin) {
            return json({ error: "이 페이지에서 로그인 또는 로그아웃해 주세요." }, 403);
        }

        const name = secure ? "__Host-album" : "album";
        const cookie = (value: string, age: number) =>
            `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? "; Secure" : ""}`;

        if (path === "/api/logout") return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
        if ((env.ALBUM_PASSWORD?.length ?? 0) < 16 || (env.ALBUM_SESSION_SECRET?.length ?? 0) < 32) {
            return json({ error: "앨범 비밀번호와 세션 비밀값을 설정해 주세요." }, 503);
        }

        try {
            if (path === "/api/login") return await login(request, env, cookie);
            const expires = await signedIn(request, env, name);
            if (!expires) return json({ error: "로그인이 필요합니다." }, 401);

            const drive = new Drive(env.GOOGLE_DRIVE_FOLDER_ID, env.GOOGLE_SERVICE_ACCOUNT_JSON);
            if (file) return await drive.photo(file[1], url.searchParams.get("v"), request.headers.get("Range"));
            const tvMode = url.searchParams.get("tv") === "1"
                || /\bweb[0o]s\b|\bLG Browser\b|\bWebAppManager\b/i.test(request.headers.get("User-Agent") ?? "");
            return json({ photos: await drive.list(!tvMode), expires });
        } catch (error) {
            if (error instanceof DriveError) return json({ error: error.message }, error.status);
            return json({ error: "요청을 처리하지 못했습니다. 설정을 확인하거나 다시 시도해 주세요." }, 500);
        }
    },
};

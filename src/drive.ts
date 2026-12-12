import { importPKCS8, SignJWT } from "jose";

const tokenUrl = "https://oauth2.googleapis.com/token";
const filesUrl = "https://www.googleapis.com/drive/v3/files";
const supportedTypes = new Set([
    "image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/bmp",
    "image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence",
]);

type Photo = { id: string; name: string; mimeType: string; version: string; createdTime: string };
type Metadata = Photo & { parents?: string[]; trashed?: boolean; capabilities?: { canDownload?: boolean } };

function photoType({ mimeType, name }: Pick<Photo, "mimeType" | "name">) {
    if (supportedTypes.has(mimeType)) return mimeType;
    if (mimeType === "application/octet-stream" && /\.hei[cf]$/i.test(name)) return "image/heic";
    return null;
}

let credentials: string | undefined;
let token: { value: string; expires: number } | undefined;

export class DriveError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
}

async function requestToken(accountJson: string) {
    let account: { client_email: string; private_key: string };
    try {
        account = JSON.parse(accountJson);
        if (!account.client_email || !account.private_key) throw new Error();
    } catch {
        throw new DriveError("Drive 서비스 계정 설정을 확인해 주세요.", 503);
    }

    const privateKey = await importPKCS8(account.private_key, "RS256");
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/drive.readonly" })
        .setProtectedHeader({ alg: "RS256" }).setIssuer(account.client_email).setAudience(tokenUrl)
        .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    const response = await fetch(tokenUrl, {
        method: "POST",
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    });
    if (!response.ok) throw new DriveError("Google Drive 인증에 실패했습니다.", 502);
    const data = await response.json<{ access_token?: string; expires_in: number }>();
    if (!data.access_token) throw new DriveError("Google Drive 인증에 실패했습니다.", 502);
    return { value: data.access_token, expires: Date.now() + (data.expires_in - 60) * 1000 };
}

async function accessToken(accountJson: string) {
    if (credentials !== accountJson) {
        credentials = accountJson;
        token = undefined;
    }
    if (token && Date.now() < token.expires) return token.value;
    const result = await requestToken(accountJson);
    if (credentials === accountJson) token = result;
    return result.value;
}

export class Drive {
    private readonly folder: string;

    constructor(folder: string, private readonly accountJson: string) {
        this.folder = folder?.trim();
        if (!this.folder || !/^[\w-]+$/.test(this.folder)) {
            throw new DriveError("Drive 폴더 ID 설정을 확인해 주세요.", 503);
        }
    }

    private async get(file: string, params: Record<string, string>) {
        const url = new URL(filesUrl + file);
        url.search = new URLSearchParams({ supportsAllDrives: "true", ...params }).toString();
        const response = await fetch(url, {
            headers: { Authorization: `Bearer ${await accessToken(this.accountJson)}` },
        });
        if (!response.ok) {
            await response.body?.cancel();
            if (file && [403, 404].includes(response.status)) throw new DriveError("사진을 찾을 수 없습니다.", 404);
            throw new DriveError("Google Drive에서 사진을 가져오지 못했습니다.", 502);
        }
        return response;
    }

    async list(includeHeic = true) {
        const photos: Photo[] = [];
        let pageToken: string | undefined;
        do {
            const response = await this.get("", {
                q: `'${this.folder}' in parents and trashed = false and (mimeType contains 'image/' or mimeType = 'application/octet-stream')`,
                fields: "nextPageToken,files(id,name,mimeType,version,createdTime,capabilities/canDownload)",
                orderBy: "createdTime desc,name",
                pageSize: "100",
                includeItemsFromAllDrives: "true",
                ...(pageToken ? { pageToken } : {}),
            });
            const page = await response.json<{ files?: Metadata[]; nextPageToken?: string }>();
            for (const photo of page.files ?? []) {
                const mimeType = photoType(photo);
                if (mimeType && (includeHeic || !/^image\/hei[cf]/.test(mimeType)) && photo.capabilities?.canDownload) {
                    const { id, name, version, createdTime } = photo;
                    photos.push({ id, name, mimeType, version, createdTime });
                }
            }
            pageToken = page.nextPageToken;
        } while (pageToken && photos.length < 500);
        return photos.slice(0, 500);
    }

    async photo(id: string, version: string | null) {
        const file = "/" + id;
        const metadata = await this.get(file, { fields: "name,mimeType,parents,trashed,version,capabilities/canDownload" });
        const photo = await metadata.json<Metadata>();
        const mimeType = photoType(photo);
        if (photo.trashed || !photo.parents?.includes(this.folder) || !mimeType
            || !photo.capabilities?.canDownload) {
            throw new DriveError("사진을 찾을 수 없습니다.", 404);
        }
        if (version && version !== photo.version) throw new DriveError("사진이 변경되었습니다. 목록을 다시 불러와 주세요.", 409);
        const media = await this.get(file, { alt: "media" });
        return new Response(media.body, {
            headers: {
                "Content-Type": mimeType,
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Cross-Origin-Resource-Policy": "same-origin",
            },
        });
    }
}

const cacheName = "photo-frame-private-v1";
const listKey = "/saved-photo-list";

export const photoUrl = photo => `/api/photos/${encodeURIComponent(photo.id)}?v=${encodeURIComponent(photo.version ?? "")}`;

export const offlineSupported = "serviceWorker" in navigator && "caches" in window;
export const offlineReady = offlineSupported
    ? navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).catch(() => null)
    : Promise.resolve(null);

export async function rememberList(data, signal) {
    const cache = await caches.open(cacheName);
    signal.throwIfAborted();
    await cache.put(listKey, Response.json(data));
    const keep = new Set(data.photos.map(photo => new URL(photoUrl(photo), location.origin).href));
    const keys = await cache.keys();
    await Promise.all(keys.filter(request => new URL(request.url).pathname !== listKey && !keep.has(request.url))
        .map(request => cache.delete(request)));
    return new Set(keys.map(request => request.url).filter(url => keep.has(url)));
}

export async function savedList() {
    if (!offlineSupported) return null;
    const cache = await caches.open(cacheName);
    const entry = await cache.match(listKey);
    if (!entry) return null;
    const { photos, expires } = await entry.json();
    if (Date.now() >= expires * 1000) return { photos: [], expires };
    const keys = new Set((await cache.keys()).map(request => request.url));
    return { photos: photos.filter(photo => keys.has(new URL(photoUrl(photo), location.origin).href)), expires };
}

export async function readPhoto(photo, { signal, online, persist }) {
    const url = photoUrl(photo);
    const cache = persist ? await caches.open(cacheName).catch(() => null) : null;
    const saved = await cache?.match(url).catch(() => null);
    signal.throwIfAborted();
    if (saved) return { blob: await saved.blob(), stored: true };
    if (!online) return {};

    const request = new AbortController();
    const abort = () => request.abort();
    const timeout = setTimeout(abort, 20_000);
    signal.addEventListener("abort", abort, { once: true });
    let blob;
    try {
        const response = await fetch(url, { signal: request.signal, cache: "no-store" });
        if (response.status === 401) return { signedOut: true };
        const mimeType = response.headers.get("Content-Type")?.split(";")[0].trim();
        if (!response.ok || mimeType !== photo.mimeType) {
            await response.body?.cancel();
            return {};
        }
        blob = await response.blob();
    } finally {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
    }
    signal.throwIfAborted();
    if (!cache) return { blob };
    try {
        await cache.put(url, new Response(blob));
        return { blob, stored: true };
    } catch (error) {
        return { blob, full: error.name === "QuotaExceededError" };
    }
}

export async function clearSavedPhotos() {
    if (offlineSupported) await caches.delete(cacheName);
}

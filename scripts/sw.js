const shell = "photo-frame-shell-__BUILD_ID__";
const assets = [
    "/", "/album.css", "/album.js", "/offline.js", "/album.webmanifest", "/icon-192.png", "/icon-512.png",
    "/display.js", "/display-time.js", "/display-panel.js", "/time-picker.js",
    "/heic.js", "/heic-worker.js", "/vendor/heic-to/decoder.js", "/video.js",
];

self.addEventListener("install", event => {
    const requests = assets.map(asset => new Request(asset, { cache: "reload" }));
    event.waitUntil(caches.open(shell).then(cache => cache.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
    event.waitUntil((async () => {
        for (const key of await caches.keys()) {
            if (key.startsWith("photo-frame-shell-") && key !== shell) await caches.delete(key);
        }
        await self.clients.claim();
    })());
});

self.addEventListener("fetch", event => {
    const url = new URL(event.request.url);
    if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
    const key = event.request.mode === "navigate" && url.pathname === "/" ? "/" : url.pathname;
    if (!assets.includes(key)) return;

    event.respondWith((async () => {
        const cache = await caches.open(shell);
        try {
            const response = await fetch(event.request);
            if (response.ok) return response;
        } catch {
            // Use the installed shell when the network is unavailable.
        }
        return await cache.match(key) ?? Response.error();
    })());
});

const videoProbe = document.createElement("video");

export function isVideo(item) {
    return item.mimeType.startsWith("video/");
}

export function canPlayVideo(item) {
    return Boolean(videoProbe.canPlayType(item.mimeType)
        || (item.mimeType === "video/quicktime" && videoProbe.canPlayType("video/mp4")));
}

export function stopVideo(element) {
    if (!(element instanceof HTMLVideoElement)) return;
    element.onerror = null;
    element.onended = null;
    element.ontimeupdate = null;
    element.onvolumechange = null;
    element.pause();
    element.removeAttribute("src");
    element.load();
}

export function loadVideo(source, signal, preload = false) {
    const video = document.createElement("video");
    video.defaultMuted = true;
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const timeout = setTimeout(failed, 15_000);
        let frameTimeout;
        function cleanup() {
            clearTimeout(timeout);
            clearTimeout(frameTimeout);
            signal.removeEventListener("abort", failed);
            video.removeEventListener("error", failed);
            video.removeEventListener("loadedmetadata", loaded);
            video.removeEventListener("loadeddata", ready);
        }
        function failed() {
            cleanup();
            stopVideo(video);
            reject(new Error("Video could not be loaded"));
        }
        function loaded() {
            if (!(video.duration > 0 && video.duration <= 30) || !video.videoWidth) {
                failed();
                return;
            }
            if (preload && video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
                // Some mobile browsers defer the first frame until play() is called.
                video.addEventListener("loadeddata", ready, { once: true });
                frameTimeout = setTimeout(ready, 750);
                return;
            }
            ready();
        }
        function ready() {
            cleanup();
            resolve(video);
        }
        signal.addEventListener("abort", failed, { once: true });
        video.addEventListener("error", failed, { once: true });
        video.addEventListener("loadedmetadata", loaded, { once: true });
        video.src = source;
    });
}

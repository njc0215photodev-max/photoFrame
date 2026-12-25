import { createDisplay } from "./display.js?v=3";
import { clearSavedPhotos, offlineReady, offlineSupported, photoUrl, readPhoto, rememberList, savedList } from "./offline.js";
import { decodeHeic, isHeicPhoto, stopHeicDecoding } from "./heic.js";
import { canPlayVideo, isVideo, loadVideo, stopVideo } from "./video.js";

const ui = Object.fromEntries(
    [...document.querySelectorAll("[id]")].map(element => [element.id, element]),
);
const storageKey = "photo-frame-playback";
const logoutKey = "photo-frame-pending-logout";
const sleepPauseKey = "photo-frame-sleep-paused-v1";
const offlineKey = "photo-frame-offline-enabled";
const tvMode = new URLSearchParams(location.search).get("tv") === "1"
    || /\bweb[0o]s\b|\bLG Browser\b|\bWebAppManager\b/i.test(navigator.userAgent);
let saved = {};
let offlineEnabled = false;
try {
    saved = JSON.parse(localStorage.getItem(storageKey)) || {};
} catch {
    // Playback still works when browser storage is unavailable.
}
try { offlineEnabled = offlineSupported && localStorage.getItem(offlineKey) === "1"; } catch {}
const offlineToggle = ui["offline-enabled"];
offlineToggle.checked = offlineEnabled;
ui["offline-setting"].hidden = !offlineSupported;
ui.order.value = ["newest", "oldest", "random"].includes(saved.order) ? saved.order : "random";
const intervalSelect = ui["photo-interval"];
if ([...intervalSelect.options].some(option => option.value === saved.interval)) {
    intervalSelect.value = saved.interval;
}
ui.play.hidden = intervalSelect.value === "0";
let photos = [];
let sequence = [];
let current = typeof saved.photo === "string" ? saved.photo : "";
let playing = true;
let refreshing = false;
let driveRefreshTimer;
let lastDriveCheck = 0;
let syncLabelTimer;
const driveRefreshInterval = 60 * 60_000;
const syncButton = ui["sync-photos"];
let session = 0;
let timer;
let displayedKey = "";
let displayedId = "";
let requestedKey = "";
let renderVersion = 0;
const preloadCount = 3;
const videoPreloadBudget = 64 * 1024 * 1024;
const preloads = new Map();
let albumController = new AbortController();
const photoRequests = new Map();
const unusableVideos = new Set();
let immersive = false;
let closeTimer;
let offline = false;
let albumData;
let syncing;
let pictureUrl;
let pendingLogout = false;
let recoveryTimer;
let lastRecovery = -Infinity;
try { pendingLogout = localStorage.getItem(logoutKey) === "1"; } catch {}

let screenLock;
let screenLockPending = false;
let screenLockRetry;
const screenStatus = ui["screen-status"];

function shouldKeepScreenOn() {
    if (ui.album.hidden || document.visibilityState !== "visible") return false;
    if (frame.sleeping) return frame.keepScreenOn;
    return !ui.photo.hidden && (playing || intervalSelect.value === "0");
}

function showScreenStatus(message) {
    screenStatus.hidden = !message;
    if (screenStatus.textContent !== message) screenStatus.textContent = message;
}

function retryScreenLock() {
    if (!shouldKeepScreenOn()) return;
    showScreenStatus("화면 유지 재시도 중");
    clearTimeout(screenLockRetry);
    screenLockRetry = setTimeout(updateScreenLock, 10_000);
}

async function updateScreenLock() {
    if (!shouldKeepScreenOn()) {
        clearTimeout(screenLockRetry);
        screenLockRetry = undefined;
        showScreenStatus("");
        const previous = screenLock;
        screenLock = undefined;
        if (previous) await previous.release().catch(() => {});
        return;
    }
    if (!navigator.wakeLock) {
        showScreenStatus("화면 유지 미지원");
        return;
    }
    if (screenLock || screenLockPending) return;

    clearTimeout(screenLockRetry);
    screenLockRetry = undefined;
    screenLockPending = true;
    try {
        const lock = await navigator.wakeLock.request("screen");
        if (!shouldKeepScreenOn()) {
            await lock.release();
            return;
        }
        if (lock.released) {
            retryScreenLock();
            return;
        }
        screenLock = lock;
        showScreenStatus("");
        lock.addEventListener("release", () => {
            if (screenLock !== lock) return;
            screenLock = undefined;
            retryScreenLock();
        }, { once: true });
    } catch {
        retryScreenLock();
    } finally {
        screenLockPending = false;
        // The page may have woken while a late lock was being released.
        if (!screenLock && shouldKeepScreenOn() && !screenLockRetry) retryScreenLock();
    }
}

function setPendingLogout(value) {
    pendingLogout = value;
    try {
        if (value) localStorage.setItem(logoutKey, "1");
        else localStorage.removeItem(logoutKey);
    } catch {}
}

async function finishLogout() {
    if (!pendingLogout) return;
    const response = await fetch("/api/logout", { method: "POST" });
    if (!response.ok) throw new Error("로그아웃을 완료하지 못했습니다.");
    setPendingLogout(false);
}

const closeFullscreen = ui["close-fullscreen"];
const openFullscreen = ui["open-fullscreen"];
const toggleSettings = ui["toggle-settings"];
const footer = ui.album.querySelector("footer");
const videoControls = ui["video-controls"];
const videoSeek = ui["video-seek"];
let seekPointer;
const standalone = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
const appleTouchDevice = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 0 && /Macintosh/i.test(navigator.userAgent));
const autoHideControls = standalone || appleTouchDevice || matchMedia("(pointer: coarse)").matches;
let controlsTimer;
let keyboardControls = false;

// Safari can retain a viewport offset after the keyboard or fullscreen UI closes.
function fitAppleViewport() {
    const viewport = window.visualViewport;
    if (!appleTouchDevice || ui.album.hidden || (viewport && viewport.scale !== 1)) return;
    if (window.scrollY) window.scrollTo(0, 0);
    let height = viewport?.height || window.innerHeight;
    if (document.fullscreenElement) {
        // iPad can still subtract the status bar in fullscreen. Exclude smaller windows.
        const fullHeight = innerWidth === screen.width ? screen.height
            : innerWidth === screen.height ? screen.width : 0;
        if (height >= fullHeight * 0.9) height = Math.max(height, fullHeight);
    }
    ui.album.style.top = `${Math.max(0, viewport?.offsetTop || 0)}px`;
    ui.album.style.height = `${height}px`;
}

if (appleTouchDevice) {
    let frame;
    const scheduleFit = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(fitAppleViewport);
    };
    window.visualViewport?.addEventListener("resize", scheduleFit);
    window.visualViewport?.addEventListener("scroll", scheduleFit);
    window.addEventListener("resize", scheduleFit);
    window.addEventListener("scroll", scheduleFit);
    window.addEventListener("pageshow", scheduleFit);
    document.addEventListener("fullscreenchange", scheduleFit);
    document.addEventListener("visibilitychange", scheduleFit);
}

function hideControls() {
    clearTimeout(controlsTimer);
    videoControls.hidden = true;
    toggleSettings.setAttribute("aria-expanded", "false");
    ui.album.classList.add("controls-hidden");
}

toggleSettings.onclick = () => {
    videoControls.hidden = true;
    const expanded = toggleSettings.getAttribute("aria-expanded") === "true";
    toggleSettings.setAttribute("aria-expanded", String(!expanded));
    showControls();
};

function showControls() {
    if (frame.sleeping || frame.isOpen() || ui.album.hidden) return;
    clearTimeout(controlsTimer);
    const temporary = autoHideControls || immersive;
    if (!temporary && videoControls.hidden) return;
    if (temporary) ui.album.classList.remove("controls-hidden");
    if (ui.photo.hidden || !photos.length || seekPointer !== undefined) return;
    controlsTimer = setTimeout(() => {
        if (frame.isOpen()) return;
        if (keyboardControls && ui.album.querySelector("footer :focus-visible, #video-controls :focus-visible")) return;
        if (autoHideControls || immersive) hideControls();
        else videoControls.hidden = true;
    }, 4000);
}

ui.stage.addEventListener("click", event => {
    if (ui.photo.hidden || !photos.length || videoControls.contains(event.target)) return;
    if (ui.photo instanceof HTMLVideoElement) {
        if (!videoControls.hidden) {
            videoControls.hidden = true;
            if (autoHideControls || immersive) hideControls();
            return;
        }
        toggleSettings.setAttribute("aria-expanded", "false");
        videoControls.hidden = false;
        updatePlayer();
        showControls();
    } else if (autoHideControls || immersive) {
        if (ui.album.classList.contains("controls-hidden")) showControls();
        else hideControls();
    }
});

ui.stage.addEventListener("keydown", event => {
    if (event.target !== ui.photo || !(ui.photo instanceof HTMLVideoElement)) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    ui.photo.click();
    if (!videoControls.hidden) ui["video-play"].focus({ preventScroll: true });
});

videoControls.addEventListener("pointerdown", () => {
    keyboardControls = false;
    showControls();
});
videoControls.addEventListener("keydown", () => {
    keyboardControls = true;
    showControls();
});
videoControls.addEventListener("focusout", () => {
    if (!videoControls.hidden) showControls();
});

if (autoHideControls) {
    ui.album.classList.add("auto-hide-controls");
    footer.addEventListener("pointerdown", () => {
        keyboardControls = false;
        showControls();
    });
    ui.album.addEventListener("pointermove", event => {
        if (event.pointerType === "mouse" && !ui.album.classList.contains("controls-hidden")) showControls();
    });
    footer.addEventListener("focusout", () => {
        if (!ui.album.classList.contains("controls-hidden")) showControls();
    });
    document.addEventListener("keydown", () => {
        keyboardControls = true;
        showControls();
    });
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") showControls();
    });
    window.addEventListener("pageshow", showControls);
}

function revealClose() {
    if (!immersive || appleTouchDevice || frame.sleeping || frame.isOpen()) return;
    closeFullscreen.hidden = false;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
        if (!closeFullscreen.matches(":focus-visible")) closeFullscreen.hidden = true;
    }, 3000);
}

async function enterFullscreen() {
    try {
        await document.documentElement.requestFullscreen({ navigationUI: "hide" });
    } catch {
        status("이 브라우저에서는 전체 화면으로 전환할 수 없습니다.");
    }
}

function leaveFullscreen(restoreFocus = false) {
    if (!immersive) return;
    immersive = false;
    clearTimeout(closeTimer);
    closeFullscreen.hidden = true;
    ui.album.classList.remove("immersive", "controls-hidden");
    openFullscreen.textContent = "전체 화면";
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    showControls();
    if (restoreFocus) openFullscreen.focus({ preventScroll: true });
}

openFullscreen.onclick = () => {
    if (immersive) leaveFullscreen(true);
    else void enterFullscreen();
};
closeFullscreen.onclick = () => leaveFullscreen(true);
closeFullscreen.onblur = () => { if (!closeFullscreen.hidden) revealClose(); };
ui.album.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse" && (event.movementX || event.movementY)) revealClose();
});
ui.album.addEventListener("pointerdown", () => {
    keyboardControls = false;
    revealClose();
});
document.addEventListener("keydown", event => {
    if (!immersive || frame.sleeping || frame.isOpen()) return;
    if (event.key === "Escape") leaveFullscreen(true);
    else {
        if (event.key === "Tab" && !autoHideControls) {
            keyboardControls = true;
            showControls();
        }
        revealClose();
    }
});
document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) {
        leaveFullscreen(true);
        return;
    }
    if (ui.album.hidden) {
        void document.exitFullscreen().catch(() => {});
        return;
    }
    immersive = true;
    hideControls();
    ui.album.classList.add("immersive");
    openFullscreen.textContent = "전체 화면 닫기";
    revealClose();
});

function status(message = "", retry = false) {
    ui.status.hidden = !message;
    ui.status.textContent = message;
    ui.retry.hidden = !retry;
}

function cancelPhotoRequests() {
    albumController.abort();
    releasePreloads();
    stopHeicDecoding();
    albumController = new AbortController();
    photoRequests.clear();
    syncing = undefined;
}

function showLogin(message = "") {
    frame.deactivate();
    try { sessionStorage.removeItem(sleepPauseKey); } catch {}
    cancelPhotoRequests();
    unusableVideos.clear();
    leaveFullscreen();
    clearTimeout(controlsTimer);
    clearTimeout(driveRefreshTimer);
    clearTimeout(syncLabelTimer);
    syncButton.disabled = false;
    syncButton.textContent = "최신화";
    clearTimeout(recoveryTimer);
    recoveryTimer = undefined;
    lastRecovery = -Infinity;
    ui.album.classList.remove("controls-hidden");
    toggleSettings.setAttribute("aria-expanded", "false");
    photos = [];
    sequence = [];
    clearPicture();
    ui.album.hidden = true;
    ui.password.value = "";
    ui.login.hidden = false;
    ui["offline-status"].textContent = "";
    status(message);
}

function clearPictureUrl() {
    if (pictureUrl) URL.revokeObjectURL(pictureUrl);
    pictureUrl = undefined;
}

function releasePreload(key) {
    const entry = preloads.get(key);
    preloads.delete(key);
    entry.controller.abort();
    void entry.ready.then(picture => {
        if (picture) discardPicture(picture);
    });
}

function releasePreloads(keep) {
    for (const key of preloads.keys()) {
        if (!keep?.has(key)) releasePreload(key);
    }
}

function discardPicture({ image, url }) {
    stopVideo(image);
    if (url) URL.revokeObjectURL(url);
}

function clearPicture() {
    renderVersion++;
    clearTimeout(timer);
    timer = undefined;
    resetPlayer();
    ui.photo.removeAttribute("src");
    clearPictureUrl();
    ui.photo.hidden = true;
    void updateScreenLock();
    displayedKey = "";
    displayedId = "";
    requestedKey = "";
}

function getPhoto(photo, signal = albumController.signal) {
    // A download shared with offline sync must outlive individual preload slots.
    if (offlineEnabled) signal = albumController.signal;
    const key = photoUrl(photo);
    let request = photoRequests.get(key);
    if (!request || request.signal.aborted) {
        const pending = readPhoto(photo, { signal, online: !offline, persist: offlineEnabled }).then(async result => {
            if (result.signedOut && !signal.aborted) {
                showLogin("로그인 기간이 끝났습니다. 다시 로그인해 주세요.");
                await clearSavedPhotos().catch(() => {});
            }
            return result;
        }).finally(() => {
            if (photoRequests.get(key) === request) photoRequests.delete(key);
        });
        request = { pending, signal };
        photoRequests.set(key, request);
    }
    return request.pending;
}

async function decodePhoto(photo, preload) {
    const signal = preload && AbortSignal.any
        ? AbortSignal.any([albumController.signal, preload.controller.signal])
        : albumController.signal;
    let url;
    try {
        if (isVideo(photo)) {
            let cached;
            if (preload?.videoBytes) {
                preload.downloading = true;
                cached = await getPhoto(photo, signal);
                preload.downloading = false;
            } else if (offlineEnabled) {
                cached = await readPhoto(photo, { signal, online: false, persist: true }).catch(() => null);
            }
            signal.throwIfAborted();
            if (cached?.blob) url = URL.createObjectURL(cached.blob);
            if (!url && offline) return;
            const image = await loadVideo(url ?? photoUrl(photo), signal, Boolean(preload));
            return { image, url };
        }
        const { blob } = await getPhoto(photo, signal);
        signal.throwIfAborted();
        if (!blob) return;
        url = URL.createObjectURL(blob);
        const image = new Image();
        image.alt = "";
        image.src = url;
        try {
            await image.decode();
        } catch (error) {
            if (tvMode || !isHeicPhoto(photo)) throw error;
            signal.throwIfAborted();
            const jpeg = await decodeHeic(blob);
            signal.throwIfAborted();
            URL.revokeObjectURL(url);
            url = URL.createObjectURL(jpeg);
            image.src = url;
            await image.decode();
        }
        return { image, url };
    } catch {
        if (url) URL.revokeObjectURL(url);
    }
}

function photoAt(step) {
    if (!sequence.length) return;
    const index = Math.max(0, sequence.indexOf(current));
    const id = sequence[(index + step + sequence.length) % sequence.length];
    return photos.find(photo => photo.id === id);
}

function preloadNext() {
    if (frame.sleeping || requestedKey || ui.album.hidden) return;
    const upcoming = new Map();
    for (let step = 1; step <= preloadCount && step < sequence.length; step++) {
        const photo = photoAt(step);
        upcoming.set(photoUrl(photo), photo);
    }
    releasePreloads(upcoming);

    // Start only one background decode at a time, in playback order.
    let remaining = videoPreloadBudget;
    for (const entry of preloads.values()) {
        if (entry.loading) return;
        remaining -= entry.videoBytes;
    }
    for (const [key, photo] of upcoming) {
        if (preloads.has(key)) continue;
        const size = isVideo(photo) ? Number(photo.size) : 0;
        const videoBytes = size > 0 && size <= remaining ? size : 0;
        const entry = { controller: new AbortController(), loading: true, videoBytes };
        preloads.set(key, entry);
        entry.ready = decodePhoto(photo, entry).finally(() => {
            entry.loading = false;
            if (preloads.get(key) === entry) preloadNext();
        });
        return;
    }
}

function arrange() {
    if (ui.order.value !== "random") {
        const direction = ui.order.value === "oldest" ? 1 : -1;
        sequence = photos.map(photo => ({ photo, time: Date.parse(photo.createdTime) || 0 }))
            .sort((a, b) => direction * (a.time - b.time)
                || a.photo.name.localeCompare(b.photo.name) || a.photo.id.localeCompare(b.photo.id))
            .map(({ photo }) => photo.id);
        return;
    }
    const available = new Set(photos.map(photo => photo.id));
    sequence = sequence.filter(id => available.delete(id));
    for (const id of available) {
        const index = Math.floor(Math.random() * (sequence.length + 1));
        sequence.splice(index, 0, id);
    }
}

function schedule() {
    clearTimeout(timer);
    timer = undefined;
    // Only the video's ended event advances a clip, even when the interval changes.
    if (frame.sleeping || ui.photo instanceof HTMLVideoElement) return;
    const delay = Number(intervalSelect.value) * 1000;
    if (playing && delay && sequence.length > 1 && !requestedKey) timer = setTimeout(() => {
        timer = undefined;
        move(1);
    }, delay);
}

function resetPlayer() {
    videoControls.hidden = true;
    seekPointer = undefined;
    stopVideo(ui.photo);
}

function formatTime(seconds) {
    return `0:${String(Math.floor(seconds)).padStart(2, "0")}`;
}

function updateProgress() {
    const media = ui.photo;
    if (videoControls.hidden || !(media instanceof HTMLVideoElement)) return;
    if (seekPointer === undefined) videoSeek.value = String(media.currentTime);
    const elapsed = formatTime(videoSeek.valueAsNumber);
    ui["video-elapsed"].textContent = elapsed;
    videoSeek.setAttribute("aria-valuetext", `${elapsed} / ${formatTime(media.duration)}`);
}

function updatePlayer() {
    const media = ui.photo;
    const active = playing && !media.ended;
    ui.play.textContent = active ? "일시정지" : "재생";
    if (videoControls.hidden || !(media instanceof HTMLVideoElement)) return;
    const play = ui["video-play"];
    const sound = ui["video-mute"];
    play.classList.toggle("on", active);
    play.setAttribute("aria-label", active ? "일시정지" : "재생");
    sound.classList.toggle("on", !media.muted);
    sound.setAttribute("aria-label", media.muted ? "음소거 해제" : "음소거");
    videoSeek.max = String(media.duration);
    ui["video-duration"].textContent = formatTime(media.duration);
    updateProgress();
}

ui["video-mute"].onclick = () => {
    ui.photo.muted = !ui.photo.muted;
    updatePlayer();
};
videoSeek.onpointerdown = event => {
    seekPointer = event.pointerId;
    ui.photo.pause();
};
videoSeek.oninput = () => {
    ui.photo.currentTime = videoSeek.valueAsNumber;
    updateProgress();
    showControls();
};
function finishSeek(event) {
    if (event.pointerId !== seekPointer) return;
    seekPointer = undefined;
    if (ui.photo.ended) videoEnded();
    else updateVideoPlayback();
    showControls();
}
window.addEventListener("pointerup", finishSeek);
window.addEventListener("pointercancel", finishSeek);

function videoEnded() {
    if (frame.sleeping || !ui.photo.ended || displayedId !== current || seekPointer !== undefined) return;
    updatePlayer();
    if (playing && intervalSelect.value !== "0") move(1);
}

function updateVideoPlayback() {
    if (frame.sleeping) return;
    const media = ui.photo;
    updatePlayer();
    ui.play.hidden = intervalSelect.value === "0" && !(media instanceof HTMLVideoElement);
    if (!(media instanceof HTMLVideoElement) || media.hidden) return;
    media.loop = sequence.length === 1 && intervalSelect.value !== "0";
    if (playing && !media.ended && media.paused && seekPointer === undefined) {
        void media.play().catch(error => {
            if (!frame.sleeping && media === ui.photo && displayedId === current && playing && error.name !== "AbortError") {
                if (error.name === "NotAllowedError") {
                    playing = false;
                    updatePlayer();
                    void updateScreenLock();
                    videoControls.hidden = false;
                    showControls();
                    return;
                }
                skipVideo(displayedId, displayedKey);
            }
        });
    } else if (!playing) {
        media.pause();
    }
}

function skipVideo(id, key) {
    const next = sequence[(sequence.indexOf(id) + 1) % sequence.length];
    unusableVideos.add(key);
    photos = photos.filter(photo => photo.id !== id);
    arrange();
    if (displayedId === id) clearPicture();
    if (sequence.includes(next)) current = next;
    if (!sequence.length) status("이 기기에서 재생할 수 있는 사진이나 동영상이 없습니다.", true);
    void display();
}

function rememberPlayback() {
    try {
        localStorage.setItem(storageKey, JSON.stringify({ photo: current, order: ui.order.value, interval: intervalSelect.value }));
    } catch {
        // A private browsing session may disallow persistent storage.
    }
}

async function display() {
    if (frame.sleeping) return;
    const index = Math.max(0, sequence.indexOf(current));
    const photo = photos.find(item => item.id === sequence[index]);
    ui.previous.disabled = ui.next.disabled = sequence.length < 2;
    if (!photo) {
        releasePreloads();
        clearPicture();
        showControls();
        ui.position.textContent = "";
        ui.filename.textContent = "";
        updateVideoPlayback();
        return;
    }

    current = photo.id;
    const key = photoUrl(photo);
    if (key === requestedKey) return;
    const version = ++renderVersion;
    requestedKey = "";
    if (key !== displayedKey) {
        requestedKey = key;
        clearTimeout(timer);
        timer = undefined;
        // A manual advance can overtake a full download. Start streaming immediately.
        if (preloads.get(key)?.downloading) releasePreload(key);
        const preloaded = preloads.get(key);
        preloads.delete(key);
        let picture = await (preloaded ? preloaded.ready : decodePhoto(photo));
        if (picture?.image.error) {
            discardPicture(picture);
            picture = undefined;
        }
        if (!picture && preloaded && version === renderVersion) picture = await decodePhoto(photo);
        if (version !== renderVersion) {
            if (picture) discardPicture(picture);
            return;
        }
        requestedKey = "";
        if (!picture) {
            if (isVideo(photo)) {
                skipVideo(photo.id, key);
                return;
            }
            if (ui.photo.hidden) status("사진을 불러오는 중입니다. 잠시 후 자동으로 다시 시도합니다.", true);
            queueAlbumRecovery();
            preloadNext();
            schedule();
            return;
        }
        const previous = ui.photo;
        resetPlayer();
        picture.image.id = previous.id;
        previous.replaceWith(picture.image);
        ui.photo = picture.image;
        clearPictureUrl();
        pictureUrl = picture.url;
        displayedKey = key;
        displayedId = photo.id;
        if (picture.image instanceof HTMLVideoElement) {
            const video = picture.image;
            video.tabIndex = 0;
            video.setAttribute("aria-label", "동영상 재생 도구 표시 또는 숨기기");
            video.setAttribute("aria-controls", "video-controls");
            video.ontimeupdate = updateProgress;
            video.onvolumechange = updatePlayer;
            video.onended = videoEnded;
            video.onerror = () => {
                if (!frame.sleeping && video === ui.photo && displayedId === current && !video.hidden) skipVideo(photo.id, key);
            };
        }
        if (previous.hidden) {
            showControls();
            void updateScreenLock();
        }
    }
    ui.position.textContent = `${sequence.indexOf(photo.id) + 1} / ${sequence.length}`;
    ui.filename.textContent = photo.name;
    rememberPlayback();
    updateVideoPlayback();
    if (!timer) schedule();
    preloadNext();
}

function move(step) {
    if (frame.sleeping) return;
    if (offline && Date.now() >= albumData.expires * 1000) {
        void clearSavedPhotos().catch(() => {});
        return showLogin("오프라인 이용 기간이 끝났습니다. 인터넷에 연결해 다시 로그인해 주세요.");
    }
    if (sequence.length < 2) return;
    current = sequence[(sequence.indexOf(current) + step + sequence.length) % sequence.length];
    status();
    display();
}

function showAlbum(data, isOffline) {
    if (offline !== isOffline) {
        releasePreloads();
        ui["offline-status"].textContent = isOffline ? "오프라인 · 기기에 저장한 사진 재생 중" : "";
    }
    offline = isOffline;
    photos = data.photos.filter(photo => {
        if (tvMode && isHeicPhoto(photo)) return false;
        if (!isVideo(photo)) return true;
        // Older offline lists can include clips larger than the current per-file limit.
        const size = Number(photo.size);
        return Number.isSafeInteger(size) && size > 0 && size <= videoPreloadBudget
            && !unusableVideos.has(photoUrl(photo)) && canPlayVideo(photo);
    });
    albumData = photos === data.photos ? data : { ...data, photos };
    arrange();
    ui.login.hidden = true;
    ui.album.hidden = false;
    frame.activate();
    fitAppleViewport();
    if (displayedId && !sequence.includes(displayedId)) {
        clearPicture();
        ui.filename.textContent = "";
    }
    if (sequence.length) {
        const index = sequence.indexOf(displayedId);
        ui.position.textContent = `${index < 0 ? "–" : index + 1} / ${sequence.length}`;
    }
    if (photos.length) status();
    else status(data.photos.length
        ? "이 기기에서 재생할 수 있는 사진이나 동영상이 없습니다."
        : "Drive 폴더에 재생할 수 있는 사진이나 동영상이 없습니다.");
    display();
}

function queueAlbumRecovery(delay = 0) {
    if (frame.sleeping || recoveryTimer || ui.album.hidden || !navigator.onLine) return;
    recoveryTimer = setTimeout(() => {
        recoveryTimer = undefined;
        if (ui.album.hidden || document.visibilityState !== "visible") return;
        if (refreshing) {
            queueAlbumRecovery(2000);
            return;
        }
        lastRecovery = Date.now();
        void refresh();
    }, Math.max(delay, lastRecovery + 30_000 - Date.now()));
}

async function refresh() {
    if (frame.sleeping || refreshing) return;
    refreshing = true;
    syncButton.disabled = true;
    const requestSession = session;
    try {
        if (pendingLogout) {
            showLogin();
            await finishLogout();
            return;
        }
        lastDriveCheck = Date.now();
        const response = await fetch(tvMode ? "/api/photos?tv=1" : "/api/photos", {
            cache: "no-store",
            signal: AbortSignal.timeout?.(12_000),
        }).catch(() => null);
        if (requestSession !== session) return;
        if (!response) {
            const savedData = offlineEnabled ? await savedList().catch(() => null) : null;
            if (requestSession !== session) return;
            const data = offlineEnabled ? savedData : null;
            if (data && Date.now() >= data.expires * 1000) {
                showLogin("오프라인 이용 기간이 끝났습니다. 인터넷에 연결해 다시 로그인해 주세요.");
                await clearSavedPhotos().catch(() => {});
                return;
            }
            if (data?.photos.length) {
                showAlbum(data, true);
                queueAlbumRecovery(5000);
                return;
            }
            if (navigator.onLine && !ui.album.hidden && !offline) {
                queueAlbumRecovery(5000);
                return;
            }
            if (!ui.album.hidden) {
                showAlbum({ ...albumData, photos: [] }, true);
                ui["offline-status"].textContent = offlineEnabled ? "오프라인에서 재생할 수 있는 사진이 없습니다." : "";
            }
            return status(offlineEnabled ? "인터넷에 연결하거나 기기에 사진을 저장한 뒤 이용해 주세요."
                : "인터넷에 연결해 주세요. 오프라인 저장 옵션이 꺼져 있습니다.", true);
        }
        if (response.status === 401) {
            showLogin();
            await clearSavedPhotos().catch(() => {});
            return;
        }
        const data = await response.json();
        if (requestSession !== session) return;
        if (!response.ok) throw new Error(data.error);
        clearTimeout(recoveryTimer);
        recoveryTimer = undefined;
        showAlbum(data, false);
        void syncOfflinePhotos(albumData);
        return true;
    } catch (error) {
        if (requestSession === session) {
            queueAlbumRecovery(5000);
            if (ui.photo.hidden) status(error.message || "사진 목록을 불러오지 못했습니다.", true);
        }
    } finally {
        if (requestSession === session) {
            refreshing = false;
            syncButton.disabled = false;
            scheduleDriveRefresh();
        }
    }
}

ui.previous.onclick = () => move(-1);
ui.next.onclick = () => move(1);
ui["video-play"].onclick = ui.play.onclick = () => {
    playing = !playing || (ui.photo instanceof HTMLVideoElement && ui.photo.ended);
    if (playing && ui.photo instanceof HTMLVideoElement && ui.photo.ended) ui.photo.currentTime = 0;
    schedule();
    updateVideoPlayback();
    void updateScreenLock();
};
ui.order.onchange = () => {
    rememberPlayback();
    sequence = [];
    arrange();
    display();
};
intervalSelect.onchange = () => {
    rememberPlayback();
    if (playing && intervalSelect.value !== "0" && ui.photo instanceof HTMLVideoElement && ui.photo.ended) {
        if (sequence.length > 1) {
            move(1);
            return;
        }
        ui.photo.currentTime = 0;
    }
    schedule();
    updateVideoPlayback();
    void updateScreenLock();
};
ui.retry.onclick = () => refresh();
syncButton.onclick = async () => {
    if (!navigator.onLine) {
        status("인터넷에 연결한 뒤 최신화를 눌러 주세요.");
        return;
    }
    if (refreshing) return;
    clearTimeout(syncLabelTimer);
    syncButton.textContent = "최신화 중…";
    const synced = await refresh();
    if (ui.album.hidden) return;
    syncButton.textContent = synced ? "최신화 완료" : "최신화 실패";
    syncLabelTimer = setTimeout(() => { syncButton.textContent = "최신화"; }, 2500);
};

async function syncOfflinePhotos(data) {
    if (frame.sleeping || syncing || offline || !offlineEnabled) return;
    const signal = albumController.signal;
    syncing = signal;
    const feedback = ui["offline-status"];
    try {
        if (!await offlineReady) throw new Error();
        signal.throwIfAborted();
        const keys = await rememberList(data, signal);
        const missing = new Set(data.photos.filter(photo => !keys.has(new URL(photoUrl(photo), location.origin).href)));
        let stored = data.photos.length - missing.size;
        while (missing.size) {
            if (signal.aborted || offline || albumData !== data) return;
            feedback.textContent = `오프라인 저장 중 · ${stored} / ${data.photos.length}장`;
            const next = photoAt(1);
            const photo = missing.has(next) ? next : missing.values().next().value;
            missing.delete(photo);
            const result = await getPhoto(photo).catch(() => ({}));
            if (signal.aborted || offline || albumData !== data) return;
            if (result.full) {
                feedback.textContent = `저장 공간이 부족합니다. ${stored}장 저장됨`;
                return;
            }
            if (result.stored) stored++;
        }
        feedback.textContent = !stored && !data.photos.length ? "" : stored === data.photos.length
            ? `${stored}장 오프라인 저장 완료`
            : `${stored} / ${data.photos.length}장 저장됨 · 다음 목록 갱신 때 다시 시도합니다.`;
    } catch {
        if (!signal.aborted && !offline) feedback.textContent = "오프라인 저장을 완료하지 못했습니다.";
    } finally {
        if (syncing === signal) {
            syncing = undefined;
            if (!offline && albumData !== data) void syncOfflinePhotos(albumData);
        }
    }
}

function setOfflinePreference(enabled) {
    if (offlineEnabled === enabled) return;
    offlineEnabled = enabled;
    offlineToggle.checked = enabled;
    cancelPhotoRequests();
    renderVersion++;
    requestedKey = "";
    ui["offline-status"].textContent = "";
    if (ui.album.hidden) return;
    if (offline) {
        if (!enabled) clearPicture();
        void refresh();
    } else {
        void display();
        if (enabled) void syncOfflinePhotos(albumData);
    }
}

offlineToggle.onchange = () => {
    const enabled = offlineToggle.checked;
    try { localStorage.setItem(offlineKey, enabled ? "1" : "0"); } catch {}
    setOfflinePreference(enabled);
};

ui["login-form"].onsubmit = async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector("button");
    button.disabled = true;
    status();
    try {
        await finishLogout();
        const response = await fetch("/api/login", { method: "POST", body: ui.password.value });
        if (!response.ok) throw new Error((await response.json()).error);
        await refresh();
        ui.password.value = "";
    } catch (error) {
        status(error.message || "로그인에 실패했습니다.");
    } finally {
        button.disabled = false;
    }
};

ui.logout.onclick = async () => {
    ui.logout.disabled = true;
    try {
        session++;
        refreshing = false;
        setPendingLogout(true);
        showLogin();
        await clearSavedPhotos().catch(() => {});
        await finishLogout();
    } catch {
        status("이 기기에서 로그아웃했습니다. 인터넷에 연결하면 서버 로그아웃을 완료합니다.");
    } finally {
        ui.logout.disabled = false;
    }
};

function refreshOpenAlbum() {
    if (Date.now() - lastDriveCheck >= driveRefreshInterval
        && !ui.album.hidden && document.visibilityState === "visible" && navigator.onLine) void refresh();
    else scheduleDriveRefresh();
}

function scheduleDriveRefresh() {
    clearTimeout(driveRefreshTimer);
    if (frame.sleeping || refreshing || ui.album.hidden || document.visibilityState !== "visible" || !navigator.onLine) return;
    const delay = Math.max(0, driveRefreshInterval - (Date.now() - lastDriveCheck));
    driveRefreshTimer = setTimeout(refreshOpenAlbum, delay);
}

function silenceVideo(media) {
    if (!(media instanceof HTMLVideoElement)) return;
    media.muted = true;
    media.pause();
}

// Media keys can issue play even when the on-screen controls are hidden.
ui.stage.addEventListener("play", event => {
    if (frame.sleeping) silenceVideo(event.target);
}, true);

// Leave the selected file, video position, play/pause intent and interval intact.
// A reload in the same tab during this sleep period also retains a manual pause.
function onSleepChange(sleeping, sleepEnd) {
    if (sleeping) {
        clearTimeout(timer);
        timer = undefined;
        clearTimeout(recoveryTimer);
        recoveryTimer = undefined;
        clearTimeout(driveRefreshTimer);
        clearTimeout(closeTimer);
        closeFullscreen.hidden = true;
        hideControls();
        seekPointer = undefined;
        silenceVideo(ui.photo);
        try {
            if (sessionStorage.getItem(sleepPauseKey) === String(sleepEnd)) playing = false;
            if (!playing) sessionStorage.setItem(sleepPauseKey, String(sleepEnd));
        } catch {}
        // Reject late media decodes, including a preload promoted to current.
        renderVersion++;
        requestedKey = "";
        cancelPhotoRequests();
    } else {
        try { sessionStorage.removeItem(sleepPauseKey); } catch {}
        if (!immersive) ui.album.classList.remove("controls-hidden");
        if (Date.now() >= albumData.expires * 1000) {
            clearPicture();
            void refresh();
        } else {
            if (ui.photo.error) clearPicture();
            // The ended event may have been delivered just after sleep began.
            if (playing && intervalSelect.value !== "0" && ui.photo.ended && displayedId === current) {
                if (sequence.length > 1) current = photoAt(1).id;
                else ui.photo.currentTime = 0;
            }
            void display();
            if (!immersive) showControls();
            const connectionChanged = offline ? navigator.onLine : !navigator.onLine;
            if (connectionChanged || (navigator.onLine && Date.now() - lastDriveCheck >= driveRefreshInterval)) {
                void refresh();
            } else {
                scheduleDriveRefresh();
                void syncOfflinePhotos(albumData);
            }
        }
    }
    void updateScreenLock();
}

const frame = createDisplay({ tvMode, onSleepChange, updateScreenLock, onClose: showControls });
ui.status.hidden = frame.sleepDue();
document.addEventListener("visibilitychange", refreshOpenAlbum);
ui.album.addEventListener("click", updateScreenLock);
window.addEventListener("online", () => { if (ui.login.hidden || pendingLogout) void refresh(); });
window.addEventListener("offline", () => { if (ui.login.hidden) void refresh(); });
window.addEventListener("storage", event => {
    if (event.key === offlineKey) {
        setOfflinePreference(offlineSupported && event.newValue === "1");
        return;
    }
    if (event.key !== logoutKey || event.newValue !== "1") return;
    pendingLogout = true;
    session++;
    refreshing = false;
    showLogin();
});
void refresh();


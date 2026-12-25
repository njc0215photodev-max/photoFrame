import { defaultSettings, displayState, validateSettings, validTouch } from "./display-time.js?v=2";
import { createDisplayPanel } from "./display-panel.js?v=3";

const settingsKey = "photo-frame-display-v1";
const overrideKey = "photo-frame-sleep-override-v1";

function read(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function store(key, value) {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch {
        return false;
    }
}

function loadSettings() {
    const value = read(settingsKey);
    // Older v1 devices have valid brightness and sleep schedules but no touch settings.
    if (!value || typeof value !== "object") return defaultSettings();
    if (!validTouch(value.touch)) value.touch = defaultSettings().touch;
    return validateSettings(value) ? defaultSettings() : value;
}

export function createDisplay({ tvMode, onSleepChange, updateScreenLock, onClose }) {
    const dimmer = document.getElementById("media-dimmer");
    let settings = loadSettings();
    let exception = read(overrideKey);
    let draft;
    let touchUntil = 0;
    let active = false;
    let sleeping = false;
    let deadline;
    let lastSlot = -1;
    let lastLevel = 100;

    // The fixed overlay survives media replacement. Leave an ongoing fade alone
    // on unrelated focus, visibility or fullscreen events.
    function setLevel(level, fade = 0, immediate = false) {
        if (level === lastLevel && !immediate) return;
        dimmer.style.transition = fade ? `opacity ${fade}s linear` : "none";
        dimmer.style.opacity = String((100 - level) / 100);
        lastLevel = level;
    }

    function viewing(state, now) {
        return state.sleeping && exception?.end === state.sleepEnd
            && Number.isSafeInteger(exception.until) && exception.until <= state.sleepEnd
            && exception.until > now.getTime();
    }

    function previewLevel(now) {
        const level = displayState(draft.settings, now).level;
        return draft.touch ? Math.max(level, draft.settings.touch.level) : level;
    }

    function sync(force = false) {
        if (!active) return;
        clearTimeout(deadline);
        const now = new Date();
        const state = displayState(settings, now);
        const temporary = viewing(state, now);
        if (exception && !temporary) {
            exception = null;
            store(overrideKey, null);
        }
        const wasSleeping = sleeping;
        sleeping = state.sleeping && !temporary;
        const changed = sleeping !== wasSleeping;
        // Timed viewing stays bright through a reload. Skipping tonight simply
        // restores the normal brightness schedule until the next sleep period.
        const fullView = temporary && exception.full === true;
        if (changed || sleeping || fullView || !settings.touch.enabled || settings.mode === "default") touchUntil = 0;
        const remaining = touchUntil - now.getTime();
        const returning = touchUntil > 0 && !panel.isOpen()
            && (remaining <= 0 || remaining > settings.touch.hold * 1000);
        if (returning) touchUntil = 0;
        if (!sleeping) {
            let level = state.level;
            if (fullView) level = 100;
            else if (touchUntil) level = Math.max(level, settings.touch.level);
            if (draft && !changed) level = previewLevel(now);
            let fade = 0;
            if (!force && !changed && !draft) {
                if (returning) fade = settings.touch.fade;
                else if (lastSlot !== state.slot) fade = settings.fade;
            }
            setLevel(level, fade, changed || force);
        }
        lastSlot = state.slot;
        if (changed) {
            panel.setSleeping(sleeping);
            onSleepChange(sleeping, state.sleepEnd);
        }
        if (!active) return;
        let next = temporary ? Math.min(state.next, exception.until) : state.next;
        if (touchUntil && !panel.isOpen()) next = Math.min(next, touchUntil);
        // One deadline for every feature. Bound clock drift after manual device
        // clock/time zone changes, and don't poll at all with no schedule.
        if (Number.isFinite(next)) {
            deadline = setTimeout(() => sync(), Math.max(1, Math.min(300_000, next - Date.now())));
        }
    }

    const panel = createDisplayPanel({
        tvMode,
        getSettings: () => settings,
        preview(value, touch) {
            draft = value && { settings: value, touch };
            if (draft && !sleeping) setLevel(previewLevel(new Date()), 0, true);
        },
        save(value, brightness) {
            draft = null;
            if (brightness) touchUntil = 0;
            const { enabled, start, end } = settings.sleep;
            if (enabled !== value.sleep.enabled || start !== value.sleep.start || end !== value.sleep.end) {
                exception = null;
                store(overrideKey, null);
            }
            settings = value;
            const saved = store(settingsKey, value);
            sync(true);
            void updateScreenLock();
            return saved;
        },
        override(minutes) {
            const now = new Date();
            const { sleepEnd } = displayState(settings, now);
            if (sleepEnd) {
                const until = minutes === "today" ? sleepEnd : Math.min(sleepEnd, now.getTime() + minutes * 60_000);
                exception = { end: sleepEnd, until, full: minutes !== "today" };
                store(overrideKey, exception);
            }
            sync(true);
        },
        onClose() {
            if (active && !sleeping) {
                if (touchUntil) touchUntil = Date.now() + settings.touch.hold * 1000;
                sync(true);
            }
            onClose();
        },
    });

    // Only interacting with the media starts a boost. Toolbar clicks and
    // seeking extend it; auto-advance, focus and pointer motion never do.
    const album = document.getElementById("album");
    const stage = document.getElementById("stage");
    function interact(event) {
        if (!active || sleeping || panel.isOpen() || !settings.touch.enabled || settings.mode === "default") return;
        if (stage.contains(event.target) && event.type === "click") {
            touchUntil = Date.now() + settings.touch.hold * 1000;
            sync(true);
        } else if (touchUntil) {
            // The pending deadline will recheck the extended time.
            touchUntil = Date.now() + settings.touch.hold * 1000;
        }
    }
    for (const name of ["click", "input", "keydown"]) album.addEventListener(name, interact, true);

    function resume() {
        if (!active) return;
        sync();
        void updateScreenLock();
    }
    for (const name of ["visibilitychange", "fullscreenchange", "resume"]) {
        document.addEventListener(name, resume);
    }
    window.addEventListener("pageshow", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("storage", event => {
        if (event.key !== settingsKey && event.key !== overrideKey && event.key !== null) return;
        touchUntil = 0;
        settings = loadSettings();
        exception = read(overrideKey);
        if (active) {
            panel.close();
            sync(true);
            void updateScreenLock();
        }
    });

    return {
        get sleeping() { return sleeping; },
        get keepScreenOn() { return settings.sleep.method === "black"; },
        isOpen: panel.isOpen,
        sleepDue() {
            const now = new Date();
            const state = displayState(settings, now);
            return state.sleeping && !viewing(state, now);
        },
        activate() {
            if (active) return;
            active = true;
            sync(true);
        },
        deactivate() {
            active = false;
            touchUntil = 0;
            clearTimeout(deadline);
            panel.close();
            if (sleeping) panel.setSleeping(false);
            sleeping = false;
            draft = null;
            lastSlot = -1;
        },
    };
}

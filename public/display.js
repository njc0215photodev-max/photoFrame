import { defaultSettings, displayState, validateSettings } from "./display-time.js?v=1";
import { createDisplayPanel } from "./display-panel.js?v=1";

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
    return validateSettings(value) ? defaultSettings() : value;
}

export function createDisplay({ onSleepChange, updateScreenLock, onClose }) {
    const dimmer = document.getElementById("media-dimmer");
    let settings = loadSettings();
    let exception = read(overrideKey);
    let draft;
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
        const fade = !force && !draft && !changed && lastSlot !== state.slot ? settings.fade : 0;
        lastSlot = state.slot;
        if (!sleeping) {
            const level = draft && !changed ? displayState(draft, now).level : state.level;
            setLevel(level, fade, changed || force);
        }
        if (changed) {
            panel.setSleeping(sleeping);
            onSleepChange(sleeping, state.sleepEnd);
        }
        if (!active) return;
        const next = temporary ? Math.min(state.next, exception.until) : state.next;
        // One deadline for every feature. Bound clock drift after manual device
        // clock/time zone changes, and don't poll at all with no schedule.
        if (Number.isFinite(next)) {
            deadline = setTimeout(() => sync(), Math.max(1, Math.min(300_000, next - Date.now())));
        }
    }

    const panel = createDisplayPanel({
        getSettings: () => settings,
        preview(value) {
            draft = value;
            if (!sleeping) setLevel(displayState(draft || settings, new Date()).level, 0, true);
        },
        save(value) {
            draft = null;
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
                exception = { end: sleepEnd, until };
                store(overrideKey, exception);
            }
            sync(true);
        },
        onClose,
    });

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
            clearTimeout(deadline);
            panel.close();
            if (sleeping) panel.setSleeping(false);
            sleeping = false;
            draft = null;
            lastSlot = -1;
        },
    };
}

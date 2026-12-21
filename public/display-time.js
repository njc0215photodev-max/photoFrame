export function defaultSettings() {
    return {
        mode: "default",
        manual: 70,
        slots: [
            { start: "07:00", level: 70 },
            { start: "09:00", level: 100 },
            { start: "18:00", level: 80 },
            { start: "21:00", level: 50 },
        ],
        fade: 5,
        touch: { enabled: true, level: 100, hold: 10, fade: 3 },
        sleep: { enabled: false, start: "23:00", end: "07:00", method: "black" },
    };
}

function validLevel(level) {
    return Number.isInteger(level) && level >= 10 && level <= 100 && level % 5 === 0;
}

export function validTouch(touch) {
    return typeof touch?.enabled === "boolean" && validLevel(touch.level)
        && [5, 10, 15, 30, 60].includes(touch.hold) && [0, 3, 5, 10, 30].includes(touch.fade);
}

function validTime(time) {
    return typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

export function validateSettings(settings) {
    if (!["default", "manual", "auto"].includes(settings?.mode)) return "밝기 방식을 선택해 주세요.";
    if (![0, 3, 5, 10, 30].includes(settings.fade)) return "밝기 전환 시간을 선택해 주세요.";
    if (!validTouch(settings.touch)) return "터치 시 밝기와 유지 시간, 복귀 시간을 확인해 주세요.";
    const { manual, slots, sleep } = settings;
    if (!Array.isArray(slots) || slots.length !== 4) return "네 시간대를 모두 설정해 주세요.";
    const starts = Array.from(slots, slot => slot?.start);
    if (!starts.every(validTime)) return "각 시간대의 시작 시각을 확인해 주세요.";
    if (!validLevel(manual) || !slots.every(slot => validLevel(slot.level))) {
        return "밝기는 10%에서 100%까지 5% 단위로 설정해 주세요.";
    }
    if (new Set(starts).size !== starts.length) return "시간대마다 시작 시각을 다르게 설정해 주세요.";
    // Fixed-width HH:mm strings are ordered by time. One full cycle crosses midnight exactly once.
    const wraps = starts.filter((time, i) => time > starts[(i + 1) % starts.length]);
    if (wraps.length !== 1) return "아침, 주간, 저녁, 야간 순서로 시작 시각을 설정해 주세요.";
    if (typeof sleep?.enabled !== "boolean" || !["black", "off"].includes(sleep.method)) {
        return "취침 모드 사용 여부와 방식을 확인해 주세요.";
    }
    if (!validTime(sleep.start) || !validTime(sleep.end)) return "취침 시각과 기상 시각을 확인해 주세요.";
    if (sleep.start === sleep.end) return "취침 시각과 기상 시각을 다르게 설정해 주세요.";
    return "";
}

// Use calendar days instead of adding 24 hours. A repeated time fires at its first
// occurrence, and a skipped local time takes effect at the end of the DST gap.
function localTime(now, day, clock) {
    const [hour, minute] = clock.split(":").map(Number);
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hour, minute);
    if (at.getHours() !== hour || at.getMinutes() !== minute) {
        const target = hour * 60 + minute;
        const previous = new Date(at.getTime() - 60_000);
        while (previous.getDate() === at.getDate() && previous.getHours() * 60 + previous.getMinutes() >= target) {
            at.setTime(previous.getTime());
            previous.setTime(at.getTime() - 60_000);
        }
    }
    return at.getTime();
}

function boundary(now, clock) {
    const today = localTime(now, 0, clock);
    const passed = today <= now.getTime();
    return { clock, passed, next: passed ? localTime(now, 1, clock) : today };
}

function inRange(start, end) {
    return start.clock < end.clock ? start.passed && !end.passed : start.passed || !end.passed;
}

export function displayState(settings, now) {
    const { mode, manual, slots, sleep } = settings;
    const state = {
        level: mode === "manual" ? manual : 100,
        slot: -1,
        sleeping: false,
        sleepEnd: 0,
        next: Infinity,
    };
    if (mode === "auto") {
        const times = slots.map(slot => boundary(now, slot.start));
        state.slot = times.findIndex((time, i) => inRange(time, times[(i + 1) % times.length]));
        state.level = slots[state.slot].level;
        state.next = Math.min(...times.map(time => time.next));
    }
    if (sleep.enabled) {
        const start = boundary(now, sleep.start);
        const end = boundary(now, sleep.end);
        state.sleeping = inRange(start, end);
        if (state.sleeping) state.sleepEnd = end.next;
        state.next = Math.min(state.next, start.next, end.next);
    }
    return state;
}

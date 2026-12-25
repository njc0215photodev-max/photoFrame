import { createTimePicker } from "./time-picker.js?v=1";
import { defaultSettings, validateSettings } from "./display-time.js?v=2";

export function createDisplayPanel({ tvMode, getSettings, preview, save, override, onClose }) {
    const byId = id => document.getElementById(id);
    const album = byId("album");
    const panel = byId("display-panel");
    const blackout = byId("sleep-blackout");
    const menu = byId("sleep-menu");
    const error = byId("display-error");
    const modes = [...panel.querySelectorAll('[name="brightness-mode"]')];
    const manual = byId("manual-level");
    const fade = byId("brightness-fade");
    const touchOptions = byId("touch-options");
    const touchEnabled = byId("touch-enabled");
    const touchLevel = byId("touch-level");
    const touchHold = byId("touch-hold");
    const touchFade = byId("touch-fade");
    const enabled = byId("sleep-enabled");
    const start = byId("sleep-start");
    const end = byId("sleep-end");
    const method = byId("sleep-method");
    const notice = byId("display-notice");
    let menuTimer;
    let noticeTimer;
    let pendingNotice = false;
    let opener;
    let base;
    let previewing = false;

    const slots = ["아침", "주간", "저녁", "야간"].map((label, index) => {
        const row = byId("brightness-slot").content.firstElementChild.cloneNode(true);
        const time = row.querySelector("input[type=time]");
        const range = row.querySelector("input[type=range]");
        row.querySelector("span").textContent = label;
        time.id = "slot-start-" + index;
        range.id = "slot-level-" + index;
        row.querySelector("output").setAttribute("for", range.id);
        time.setAttribute("aria-label", label + " 시작");
        range.setAttribute("aria-label", label + " 밝기");
        byId("brightness-slots").appendChild(row);
        return { time, range };
    });

    const clock = tvMode ? null : createTimePicker(panel, [start, end, ...slots.map(slot => slot.time)]);

    function populate(settings) {
        base = settings;
        for (const input of modes) input.checked = input.value === base.mode;
        manual.value = base.manual;
        fade.value = base.fade;
        touchEnabled.checked = base.touch.enabled;
        touchLevel.value = base.touch.level;
        touchHold.value = base.touch.hold;
        touchFade.value = base.touch.fade;
        slots.forEach(({ time, range }, index) => {
            time.value = base.slots[index].start;
            range.value = base.slots[index].level;
        });
        enabled.checked = base.sleep.enabled;
        start.value = base.sleep.start;
        end.value = base.sleep.end;
        method.value = base.sleep.method;
        clock?.sync();
    }

    function readDraft() {
        const mode = modes.find(input => input.checked).value;
        // Ignore unfinished time edits in sections the user subsequently disabled.
        return {
            mode, manual: Number(manual.value), fade: Number(fade.value),
            touch: {
                enabled: touchEnabled.checked, level: Number(touchLevel.value),
                hold: Number(touchHold.value), fade: Number(touchFade.value),
            },
            slots: mode === "auto" ? slots.map(({ time, range }) => ({
                start: time.value, level: Number(range.value),
            })) : base.slots,
            sleep: enabled.checked ? {
                enabled: true, start: start.value, end: end.value, method: method.value,
            } : { ...base.sleep, enabled: false },
        };
    }

    function refresh(event) {
        const draft = readDraft();
        byId("manual-options").hidden = draft.mode !== "manual";
        byId("auto-options").hidden = draft.mode !== "auto";
        touchOptions.hidden = draft.mode === "default";
        byId("touch-settings").hidden = !touchEnabled.checked;
        byId("sleep-schedule").hidden = !enabled.checked;
        const hint = method.value === "off"
            ? "기기의 화면 꺼짐 설정을 따릅니다. 기상 시간에 화면을 직접 켜야 할 수 있습니다."
            : "검은 화면에서도 LCD 백라이트는 켜져 있을 수 있습니다.";
        if (byId("sleep-hint").textContent !== hint) byId("sleep-hint").textContent = hint;
        for (const range of [manual, touchLevel, ...slots.map(slot => slot.range)]) {
            const text = range.value + "%";
            if (range.nextElementSibling.value !== text) range.nextElementSibling.value = text;
        }
        const message = validateSettings(draft);
        if (error.textContent !== message) error.textContent = message;
        error.hidden = !message;
        byId("display-save").disabled = Boolean(message);
        if (!message && previewing) {
            const touch = touchEnabled.checked && touchOptions.contains(event?.target ?? null);
            preview(draft, touch);
        }
    }

    function isOpen() {
        return !panel.hidden || !menu.hidden;
    }

    function blockBackground(value) {
        for (const element of [byId("stage"), byId("close-fullscreen"), album.querySelector("footer"), byId("retry")]) {
            element.inert = value;
        }
    }

    function hideDialog() {
        clearTimeout(menuTimer);
        if (!isOpen()) return;
        menu.hidden = panel.hidden = true;
        clock?.cancel();
        album.classList.remove("display-editing");
        if (previewing) preview(null);
        previewing = false;
    }

    function close() {
        if (!isOpen()) return;
        hideDialog();
        if (!blackout.hidden) {
            blackout.focus({ preventScroll: true });
        } else {
            blockBackground(false);
            onClose?.();
            opener?.focus({ preventScroll: true });
        }
    }

    function openSettings(brightness) {
        clearTimeout(menuTimer);
        menu.hidden = true;
        opener = brightness ? byId("open-brightness") : byId("open-sleep");
        byId("display-title").textContent = opener.textContent;
        byId("brightness-options").hidden = !brightness;
        byId("sleep-options").hidden = brightness;
        byId("reset-hint").hidden = true;
        populate(getSettings());
        refresh();
        previewing = brightness;
        panel.hidden = false;
        album.classList.add("display-editing");
        blockBackground(true);
        panel.querySelector(".display-options").scrollTop = 0;
        (brightness ? modes.find(input => input.checked) : enabled).focus({ preventScroll: true });
    }

    byId("open-brightness").onclick = () => openSettings(true);
    byId("open-sleep").onclick = byId("sleep-settings").onclick = () => openSettings(false);
    panel.oninput = refresh;
    panel.onchange = event => {
        // Older TV browsers sometimes issue only change for selects and times.
        if (event.target.type !== "range") refresh(event);
    };
    byId("display-reset").onclick = () => {
        populate(defaultSettings());
        previewing = true;
        byId("reset-hint").hidden = false;
        refresh();
        byId("reset-hint").scrollIntoView({ block: "nearest" });
    };
    byId("display-cancel").onclick = close;
    function showNotice() {
        pendingNotice = !blackout.hidden;
        if (pendingNotice) return;
        notice.hidden = false;
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => { notice.hidden = true; }, 4500);
    }

    byId("display-save").onclick = () => {
        const draft = readDraft();
        if (validateSettings(draft)) return;
        const brightness = opener === byId("open-brightness");
        previewing = false;
        close();
        if (!save(draft, brightness)) showNotice();
    };

    function restartMenuTimer() {
        clearTimeout(menuTimer);
        menuTimer = setTimeout(close, 10_000);
    }

    blackout.onclick = () => {
        menu.hidden = false;
        restartMenuTimer();
        menu.querySelector("button").focus({ preventScroll: true });
    };
    byId("sleep-return").onclick = close;
    for (const button of menu.querySelectorAll("[data-view]")) {
        button.onclick = () => {
            close();
            override(button.dataset.view === "today" ? "today" : Number(button.dataset.view));
        };
    }

    function setSleeping(sleeping) {
        blackout.hidden = !sleeping;
        album.classList.toggle("sleeping", sleeping);
        if (sleeping) {
            opener = null;
            notice.hidden = true;
            clearTimeout(noticeTimer);
        } else if (pendingNotice) showNotice();
        // A scheduled change must not trigger the user's close/hold callback.
        hideDialog();
        blockBackground(sleeping);
        if (sleeping) blackout.focus({ preventScroll: true });
    }

    // Use regular DOM layers for browsers without <dialog>. Keep keyboard navigation
    // within the active panel even on TVs that do not support inert.
    for (const layer of [panel, menu, blackout]) {
        layer.onpointerdown = layer.onpointermove = event => event.stopPropagation();
        if (layer !== blackout) layer.onclick = event => {
            if (event.target === layer && !clock?.cancel()) close();
        };
    }
    document.addEventListener("keydown", event => {
        if (!isOpen()) {
            if (!blackout.hidden) {
                event.stopPropagation();
                if (event.key === "Tab") event.preventDefault();
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    if (!event.repeat) blackout.click();
                }
            }
            return;
        }
        if (!menu.hidden) restartMenuTimer();
        if (event.key === "Escape") {
            event.stopPropagation();
            event.preventDefault();
            if (!clock?.cancel()) close();
        } else if (event.key === "Tab") {
            const active = menu.hidden ? panel : menu;
            const controls = [...active.querySelectorAll("input, select, button")].filter(control =>
                !control.disabled && control.getClientRects().length && (control.type !== "radio" || control.checked));
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (!active.contains(event.target) || event.target === (event.shiftKey ? first : last)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            }
        }
    }, true);

    return { setSleeping, close, isOpen };
}

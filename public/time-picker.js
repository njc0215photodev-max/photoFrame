// Android's native time dialog can clip its confirmation buttons in landscape.
// Leave other platforms' native controls alone, including keyboard entry on PC.
export function createTimePicker(panel, fields) {
    const android = /Android/i.test(navigator.userAgent) || navigator.userAgentData?.platform === "Android";
    // Chrome on large Android tablets can identify as desktop Linux.
    const desktopTablet = /X11; Linux/.test(navigator.userAgent) && navigator.maxTouchPoints > 0;
    if ((!android && !desktopTablet) || !CSS.supports("aspect-ratio", "1")) return;

    const byId = id => document.getElementById(id);
    const card = byId("display-title").parentElement;
    const picker = byId("time-picker");
    if (!picker) return; // An older cached page can still use its native fields.
    const face = byId("clock-face");
    const hand = byId("clock-hand");
    const hours = byId("clock-hour");
    const minutes = byId("clock-minute");
    const less = byId("clock-less");
    const more = byId("clock-more");
    const digits = n => String(n).padStart(2, "0");
    let current, hour, minute, editingHour, drag;

    const triggers = fields.map(field => {
        const label = field.getAttribute("aria-label") || field.parentElement.textContent.trim();
        const button = document.createElement("button");
        button.id = field.id + "-picker";
        button.className = "time-trigger";
        field.type = "hidden";
        field.after(button);
        button.onclick = () => {
            current = { field, button };
            [hour, minute] = field.value.split(":").map(Number);
            byId("time-title").textContent = label + " · 24시간제";
            panel.setAttribute("aria-labelledby", "time-title");
            card.hidden = true;
            picker.hidden = false;
            showUnit(true);
        };
        return () => {
            button.textContent = field.value;
            button.setAttribute("aria-label", label + " " + field.value);
        };
    });
    function sync() {
        for (const update of triggers) update();
    }

    function cancel() {
        if (!current) return false;
        const { button } = current;
        current = null;
        drag = null;
        picker.hidden = true;
        card.hidden = false;
        panel.setAttribute("aria-labelledby", "display-title");
        if (!panel.hidden) button.focus({ preventScroll: true });
        return true;
    }

    function draw() {
        hours.textContent = digits(hour);
        minutes.textContent = digits(minute);
        hours.setAttribute("aria-label", hour + "시");
        minutes.setAttribute("aria-label", minute + "분");
        const value = editingHour ? hour : minute;
        const inner = editingHour && hour >= 1 && hour <= 12;
        hand.style.height = inner ? "26%" : "41%";
        hand.style.transform = "rotate(" + value * (editingHour ? 30 : 6) + "deg)";
        for (const button of face.querySelectorAll("button:not([hidden])")) {
            button.setAttribute("aria-pressed", Number(button.value) === value);
        }
    }

    function showUnit(isHour) {
        editingHour = isHour;
        hours.setAttribute("aria-pressed", isHour);
        minutes.setAttribute("aria-pressed", !isHour);
        less.textContent = isHour ? "−1시간" : "−1분";
        more.textContent = isHour ? "+1시간" : "+1분";
        for (const button of face.querySelectorAll("button")) {
            button.hidden = isHour !== button.hasAttribute("data-hour");
        }
        draw();
        (isHour ? hours : minutes).focus({ preventScroll: true });
    }

    // One reusable dial for all six fields. The inner ring is 1–12, the outer 13–23 and 00.
    function mark(unit, value, angle, radius) {
        const button = document.createElement("button");
        button.dataset[unit] = button.value = value;
        button.textContent = digits(value);
        button.setAttribute("aria-label", value + (unit === "hour" ? "시" : "분"));
        button.style.left = (50 + Math.sin(angle) * radius) + "%";
        button.style.top = (50 - Math.cos(angle) * radius) + "%";
        button.onclick = () => {
            if (unit === "hour") {
                hour = value;
                showUnit(false);
            } else {
                minute = value;
                draw();
            }
        };
        face.appendChild(button);
    }
    for (let index = 0; index < 12; index++) {
        const angle = index * Math.PI / 6;
        mark("hour", index || 12, angle, 26);
        mark("hour", index ? index + 12 : 0, angle, 41);
        mark("minute", index * 5, angle, 41);
    }

    // Drag the hand for single-minute precision. A simple tap on a number
    // still selects that exact mark, even at the edge of its touch target.
    face.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        const rect = face.getBoundingClientRect();
        drag = { x: event.clientX, y: event.clientY, rect, hour, minute };
    };
    face.onpointermove = event => {
        if (!drag || !event.isPrimary || !event.buttons) return;
        if (!drag.moved) {
            if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
            drag.moved = true;
            face.setPointerCapture(event.pointerId);
        }
        const { left, top, width } = drag.rect;
        const x = (event.clientX - left) / width - 0.5;
        const y = (event.clientY - top) / width - 0.5;
        const radius = Math.hypot(x, y);
        if (radius < 0.1) return;
        const turn = 1 + Math.atan2(x, -y) / (2 * Math.PI);
        const before = editingHour ? hour : minute;
        if (editingHour) {
            const tick = Math.round(turn * 12) % 12;
            hour = radius < 0.335 ? (tick || 12) : (tick ? tick + 12 : 0);
        } else {
            minute = Math.round(turn * 60) % 60;
        }
        if ((editingHour ? hour : minute) !== before) draw();
    };
    face.onpointerup = event => {
        if (!drag || !event.isPrimary) return;
        if (drag.moved && editingHour) showUnit(false);
        drag = null;
    };
    face.onpointercancel = event => {
        if (!drag || !event.isPrimary) return;
        ({ hour, minute } = drag);
        drag = null;
        draw();
    };

    function step(delta) {
        if (editingHour) hour = (hour + delta + 24) % 24;
        else minute = (minute + delta + 60) % 60;
        draw();
    }
    less.onclick = () => step(-1);
    more.onclick = () => step(1);
    hours.onclick = () => showUnit(true);
    minutes.onclick = () => showUnit(false);
    byId("time-cancel").onclick = cancel;
    byId("time-apply").onclick = () => {
        const { field } = current;
        field.value = digits(hour) + ":" + digits(minute);
        cancel();
        // Use the same draft, validation and preview as native inputs. Only 저장 persists.
        sync();
        field.dispatchEvent(new Event("change", { bubbles: true }));
    };
    return { sync, cancel };
}

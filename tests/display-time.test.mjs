import test from "node:test";
import assert from "node:assert/strict";
import { defaultSettings, displayState, validateSettings } from "../public/display-time.js";

const at = (clock, day = 1) => new Date(2026, 0, day, ...clock.split(":").map(Number));

test("기본과 수동 밝기는 취침을 켜지 않으면 예약이 필요 없다", () => {
    const settings = defaultSettings();
    assert.equal(validateSettings(settings), "");
    assert.deepEqual(displayState(settings, at("02:00")), {
        level: 100, slot: -1, sleeping: false, sleepEnd: 0, next: Infinity,
    });
    settings.mode = "manual";
    for (const level of [10, 50, 100]) {
        settings.manual = level;
        assert.equal(validateSettings(settings), "");
        assert.equal(displayState(settings, at("23:00")).level, level);
    }
});

test("터치 밝기, 유지 시간, 복귀 시간은 설정 범위 안에서만 허용한다", () => {
    const settings = defaultSettings();
    assert.deepEqual(settings.touch, { enabled: true, level: 100, hold: 10, fade: 3 });
    for (const patch of [{ enabled: 1 }, { level: 9 }, { level: 57 }, { hold: 0 }, { hold: 3600 }, { fade: 1 }]) {
        assert.ok(validateSettings({ ...settings, touch: { ...settings.touch, ...patch } }));
    }
    settings.touch = { enabled: false, level: 10, hold: 60, fade: 0 };
    assert.equal(validateSettings(settings), "");
});

test("잘못된 저장값은 거부하고 기본값은 호출마다 새로 만든다", () => {
    const settings = defaultSettings();
    for (const bad of [null, {}, [], 0, "auto"]) assert.ok(validateSettings(bad));
    for (const patch of [
        { manual: "70" }, { manual: 15.5 }, { manual: 12 }, { manual: 5 }, { manual: 105 },
        { mode: "other" }, { fade: 4 }, { slots: null }, { slots: new Array(4) },
        { sleep: null }, { sleep: { ...settings.sleep, enabled: 1 } },
        { sleep: { ...settings.sleep, method: "other" } }, { sleep: { ...settings.sleep, end: "23:00" } },
    ]) assert.ok(validateSettings({ ...settings, ...patch }));
    for (const clock of ["24:00", "7:00", "21:60", null, ["07:00"], "09:00", "11:30"]) {
        settings.slots[0].start = clock;
        assert.ok(validateSettings(settings));
    }
    assert.equal(defaultSettings().slots[0].start, "07:00");
});

test("자동 밝기의 경계는 시작 시각을 포함하고 종료 시각을 제외한다", () => {
    const settings = { ...defaultSettings(), mode: "auto" };
    for (const [clock, slot, level, next, day] of [
        ["06:59:59", 3, 50, "07:00"], ["07:00", 0, 70, "09:00"],
        ["09:00", 1, 100, "18:00"], ["18:00", 2, 80, "21:00"],
        ["21:00", 3, 50, "07:00", 2], ["00:00", 3, 50, "07:00"],
    ]) {
        const state = displayState(settings, at(clock));
        assert.equal(state.slot, slot);
        assert.equal(state.level, level);
        assert.equal(state.next, +at(next, day));
    }
    settings.slots[3].start = "00:30";
    assert.equal(validateSettings(settings), "");
    assert.equal(displayState(settings, at("00:15")).slot, 2);
    assert.equal(displayState(settings, at("00:30")).slot, 3);
});

test("취침과 밝기 예약 중 가까운 시각을 선택하고 연말 자정을 지나도 같은 취침 구간이다", () => {
    const settings = defaultSettings();
    settings.mode = "auto";
    settings.sleep.enabled = true;
    const wake = +at("07:00");
    assert.equal(displayState(settings, at("22:59:59", 0)).next, +at("23:00", 0));
    for (const date of [at("23:00", 0), at("00:00"), at("06:59:59")]) {
        assert.deepEqual(displayState(settings, date), {
            level: 50, slot: 3, sleeping: true, sleepEnd: wake, next: wake,
        });
    }
    assert.deepEqual(displayState(settings, new Date(wake)), {
        level: 70, slot: 0, sleeping: false, sleepEnd: 0, next: +at("09:00"),
    });
    settings.slots[0].start = "06:00";
    const before = displayState(settings, at("05:00"));
    assert.equal(before.next, +at("06:00"));
    assert.equal(before.sleepEnd, wake);
});

test("낮 시간 취침과 화면 꺼짐 허용은 밝기 설정과 독립적이다", () => {
    const settings = defaultSettings();
    settings.sleep = { enabled: true, method: "off", start: "13:00", end: "13:30" };
    assert.equal(displayState(settings, at("12:00")).next, +at("13:00"));
    assert.equal(displayState(settings, at("13:00")).sleepEnd, +at("13:30"));
    assert.equal(displayState(settings, at("13:30")).next, +at("13:00", 2));
    assert.equal(displayState(settings, at("23:00")).sleeping, false);
});

test("서머타임 전환일에도 현지 기상 시각을 지키고 중복된 시간에 취침을 반복하지 않는다", () => {
    const original = process.env.TZ;
    try {
        process.env.TZ = "America/New_York";
        const settings = defaultSettings();
        settings.sleep.enabled = true;
        for (const [month, day, hours] of [[2, 7, 7], [9, 31, 9]]) {
            const start = new Date(2026, month, day, 23);
            assert.equal(displayState(settings, start).sleepEnd - start, hours * 3_600_000);
        }
        settings.sleep.end = "02:30";
        const beforeGap = new Date("2026-03-08T01:59:00-05:00");
        assert.equal(displayState(settings, beforeGap).sleepEnd, Date.parse("2026-03-08T03:00:00-04:00"));
        settings.sleep.end = "01:30";
        const repeatedHour = new Date("2026-11-01T01:05:00-05:00");
        assert.equal(displayState(settings, repeatedHour).sleeping, false);
    } finally {
        if (original === undefined) delete process.env.TZ;
        else process.env.TZ = original;
    }
});

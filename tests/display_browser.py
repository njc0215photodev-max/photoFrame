"""Run after node scripts/build.cjs with python tests/display_browser.py.

Uses Python Playwright, a local Chromium and fake photos. No album credentials needed.
"""
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

PUBLIC = Path(__file__).resolve().parents[1] / "public"
KEY = "photo-frame-display-v1"
MINUTE = 60_000
HOUR = 60 * MINUTE
PHOTOS = [
    dict(id=str(i), name=f"{i}.png", mimeType="image/png", createdTime=f"2025-01-0{i}")
    for i in (3, 2, 1)
]


WAKE_LOCK = """
window.locks = {requested: 0, released: 0};
Object.defineProperty(navigator, 'wakeLock', {value: {
    async request() {
        locks.requested++;
        const lock = new EventTarget();
        lock.release = async () => {
            if (lock.released) return;
            locks.released++;
            lock.released = true;
            lock.dispatchEvent(new Event('release'));
        };
        return lock;
    }
}});
"""


class Display(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"))
        cls.addClassCleanup(cls.browser.close)

    def serve(self, route):
        path = urlsplit(route.request.url).path
        if not path.startswith("/api/"):
            file = PUBLIC / ("index.html" if path == "/" else path.lstrip("/"))
            if file.is_file() and file.resolve().is_relative_to(PUBLIC):
                return route.fulfill(path=file)
            return route.fulfill(status=404)
        self.requests.append(path)
        if not self.authorized:
            route.fulfill(status=401)
        elif path == "/api/photos":
            route.fulfill(json={"photos": self.photos, "expires": 2000000000})
        elif path == "/api/photos/clip":
            route.fulfill(path=self.clip, content_type="video/mp4")
        else:
            route.fulfill(path=PUBLIC / "icon-192.png")

    def open(self, *, sleep=False, clock="22:59:50", wakelock=True, photos=PHOTOS, touch=False, android=False):
        self.photos = photos
        self.authorized = True
        self.errors, self.requests = [], []
        mobile = dict(is_mobile=True, user_agent="Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile") if android else {}
        p = self.browser.new_page(timezone_id="Asia/Seoul", service_workers="block",
                                  has_touch=touch or android, **mobile)
        self.addCleanup(p.context.close)
        self.addCleanup(self.assertEqual, self.errors, [])
        p.on("pageerror", lambda error: self.errors.append(str(error)))
        p.set_default_timeout(3000)
        # Serve both the app and its API in memory on a secure-context origin.
        url = "http://127.0.0.1"
        p.route("**/*", self.serve)
        p.add_init_script(WAKE_LOCK if wakelock else "Object.defineProperty(navigator,'wakeLock',{value:undefined})")
        p.clock.install(time="2026-01-01T00:00:00+09:00")
        p.clock.pause_at(f"2026-01-01T{clock}+09:00")
        p.goto(url + "/build.txt")
        p.evaluate("""localStorage.setItem('photo-frame-playback',
            JSON.stringify({photo:'3', order:'newest', interval:'30'}))""")
        p.goto(url)
        expect(p.locator("#filename")).to_have_text("3.png")
        if sleep:
            p.click("#open-sleep")
            p.check("#sleep-enabled")
            p.select_option("#sleep-method", sleep)
            p.click("#display-save")
        return p

    def test_manual_preview_cancel_persist_reset(self):
        p = self.open()
        shade = p.locator("#media-dimmer")
        expect(shade).to_have_css("opacity", "0")
        expect(shade).to_have_css("pointer-events", "none")
        p.click("#open-brightness")
        p.check("input[value=manual]")
        for value, opacity in ((10, "0.9"), (100, "0"), (50, "0.5")):
            p.fill("#manual-level", str(value))
            expect(shade).to_have_css("opacity", opacity)
        p.keyboard.press("Escape")
        expect(shade).to_have_css("opacity", "0")
        p.click("#open-brightness")
        p.check("input[value=manual]")
        p.fill("#manual-level", "50")
        p.click("#display-save")
        p.reload()
        expect(p.locator("#filename")).to_have_text("3.png")
        expect(shade).to_have_css("opacity", "0.5")
        p.evaluate("document.querySelector('#media-dimmer').dataset.persistent = 1")
        p.click("#next")
        expect(p.locator("#filename")).to_have_text("2.png")
        expect(shade).to_have_attribute("data-persistent", "1")
        expect(shade).to_have_css("opacity", "0.5")
        p.click("#open-brightness")
        p.click("#display-reset")
        p.click("#display-save")
        expect(shade).to_have_css("opacity", "0")
        self.assertEqual(p.evaluate("JSON.parse(localStorage['photo-frame-playback']).photo"), "2")

    def test_touch_extends_until_idle_and_sleep_wins(self):
        p = self.open(clock="22:59:00", sleep="black")
        shade = p.locator("#media-dimmer")
        p.click("#open-brightness")
        p.check("input[value=manual]")
        p.fill("#manual-level", "10")
        p.click("#display-save")
        expect(shade).to_have_css("opacity", "0.9")
        p.click("#stage")
        expect(shade).to_have_css("opacity", "0")
        expect(shade).to_have_css("transition-duration", "0s")
        p.clock.fast_forward(9000)
        p.click("#stage")
        p.clock.fast_forward(9000)
        expect(shade).to_have_css("opacity", "0")
        p.click("#next")
        expect(p.locator("#filename")).to_have_text("2.png")
        p.clock.fast_forward(9999)
        expect(shade).to_have_css("opacity", "0")
        p.clock.fast_forward(1)
        # Playwright's virtual clock advances JS timers, not compositor animations.
        self.assertEqual(shade.evaluate("el => el.style.opacity"), "0.9")
        expect(shade).to_have_css("transition-duration", "3s")
        p.click("#stage")
        p.click("#open-sleep")
        p.clock.fast_forward(15_000)
        expect(shade).to_have_css("opacity", "0")
        p.click("#display-cancel")
        p.clock.fast_forward(9000)
        expect(shade).to_have_css("opacity", "0")
        p.click("#stage")
        p.click("#open-brightness")
        p.fill("#manual-level", "60")
        expect(shade).to_have_css("opacity", "0.4")
        p.click("#display-cancel")
        # A new touch eight seconds before the sleep boundary must not postpone it.
        p.click("#stage")
        expect(shade).to_have_css("opacity", "0")
        p.clock.fast_forward(8000)
        expect(p.locator("#sleep-blackout")).to_be_visible()
        p.clock.fast_forward(8 * HOUR)
        expect(shade).to_have_css("opacity", "0.9")

    def test_mobile_tap_across_auto_boundary(self):
        p = self.open(clock="20:59:55", touch=True)
        p.set_viewport_size({"width": 390, "height": 780})
        shade = p.locator("#media-dimmer")
        p.tap("#toggle-settings")
        p.tap("#open-brightness")
        p.check("input[value=auto]")
        p.tap("#display-save")
        expect(shade).to_have_css("opacity", "0.2")
        p.tap("#stage")
        expect(shade).to_have_css("opacity", "0")
        p.clock.fast_forward(5000)
        expect(shade).to_have_css("opacity", "0")
        p.clock.fast_forward(5000)
        self.assertEqual(shade.evaluate("el => el.style.opacity"), "0.5")
        expect(shade).to_have_css("transition-duration", "3s")

    def test_touch_disabled_then_custom_saved_settings(self):
        p = self.open()
        shade = p.locator("#media-dimmer")
        p.click("#open-brightness")
        p.check("input[value=manual]")
        p.fill("#manual-level", "40")
        p.uncheck("#touch-enabled")
        p.click("#display-save")
        p.reload()
        expect(p.locator("#photo")).to_be_visible()
        p.click("#stage")
        expect(shade).to_have_css("opacity", "0.6")
        p.click("#open-brightness")
        p.check("#touch-enabled")
        p.fill("#touch-level", "75")
        expect(shade).to_have_css("opacity", "0.25")
        p.select_option("#touch-hold", "5")
        p.select_option("#touch-fade", "0")
        p.click("#display-save")
        p.reload()
        expect(p.locator("#photo")).to_be_visible()
        p.click("#stage")
        expect(shade).to_have_css("opacity", "0.25")
        p.clock.fast_forward(4999)
        expect(shade).to_have_css("opacity", "0.25")
        p.clock.fast_forward(1)
        expect(shade).to_have_css("opacity", "0.6")
        expect(shade).to_have_css("transition-duration", "0s")
        # Simulate saved brightness from the version before touch controls.
        p.evaluate("""key => {
            const settings = JSON.parse(localStorage.getItem(key));
            delete settings.touch;
            localStorage.setItem(key, JSON.stringify(settings));
        }""", KEY)
        p.reload()
        expect(p.locator("#photo")).to_be_visible()
        expect(shade).to_have_css("opacity", "0.6")
        p.click("#stage")
        expect(shade).to_have_css("opacity", "0")

    def pick_time(self, p, field, hour, minute, *, cancel=False):
        expect(p.locator(field)).to_be_hidden()
        p.tap(field + "-picker")
        picker = p.locator("#time-picker")
        expect(picker).to_be_visible()
        for unit, value in (("hour", hour), ("minute", minute)):
            button = picker.locator(f'[data-{unit}="{value}"], [data-{unit}="{value:02}"]')
            expect(button).to_be_in_viewport(ratio=1)
            button.tap()
        expect(p.locator("#time-apply")).to_be_in_viewport(ratio=1)
        p.tap("#time-cancel" if cancel else "#time-apply")
        expect(picker).to_be_hidden()
        expect(p.locator("#display-panel")).to_be_visible()

    def test_android_landscape_sleep_picker_cancel_validate_and_save(self):
        p = self.open(android=True)
        p.set_viewport_size({"width": 640, "height": 360})
        p.tap("#toggle-settings")
        p.tap("#open-sleep")
        p.tap("#sleep-enabled")
        self.pick_time(p, "#sleep-start", 23, 30, cancel=True)
        expect(p.locator("#sleep-start")).to_have_value("23:00")
        self.pick_time(p, "#sleep-start", 23, 30)
        expect(p.locator("#sleep-start")).to_have_value("23:30")
        self.pick_time(p, "#sleep-end", 23, 30)
        expect(p.locator("#display-save")).to_be_disabled()
        self.pick_time(p, "#sleep-end", 6, 45)
        p.tap("#display-save")
        p.reload()
        expect(p.locator("#photo")).to_be_visible()
        p.tap("#toggle-settings")
        p.tap("#open-sleep")
        expect(p.locator("#sleep-start")).to_have_value("23:30")
        expect(p.locator("#sleep-end")).to_have_value("06:45")
        expect(p.locator("#sleep-start-picker")).to_be_visible()
        expect(p.locator("#sleep-end-picker")).to_be_visible()

    def test_android_tablet_drag_and_minute_steps(self):
        p = self.open(android=True)
        p.tap("#open-sleep")
        p.tap("#sleep-enabled")
        p.tap("#sleep-start-picker")
        p.tap('[data-hour="0"]')
        p.tap("#clock-less")
        expect(p.locator("#clock-minute")).to_have_text("59")
        p.keyboard.press("Escape")
        expect(p.locator("#sleep-start-picker")).to_have_text("23:00")
        p.tap("#sleep-start-picker")
        p.tap('[data-hour="0"]')
        dial = p.locator("#clock-face").bounding_box()
        start = p.locator('[data-minute="0"]').bounding_box()
        p.mouse.move(start["x"] + start["width"]/2, start["y"] + start["height"]/2)
        p.mouse.down()
        p.mouse.move(dial["x"] + dial["width"] * 0.91, dial["y"] + dial["height"]/2, steps=8)
        p.mouse.up()
        expect(p.locator("#clock-minute")).to_have_text("15")
        p.tap("#clock-more")
        p.tap("#time-apply")
        expect(p.locator("#sleep-start-picker")).to_have_text("00:16")
        p.tap("#display-save")
        self.assertEqual(p.evaluate("key => JSON.parse(localStorage.getItem(key)).sleep.start", KEY), "00:16")

    def test_tv_mode_keeps_native_fields_and_skips_heic(self):
        heic = dict(id="4", name="4.heic", mimeType="image/heic", createdTime="2025-01-04")
        p = self.open(android=True, photos=PHOTOS + [heic])
        expect(p.locator("#position")).to_have_text("2 / 4")
        p.goto("http://127.0.0.1/?tv=1")
        expect(p.locator("#position")).to_have_text("1 / 3")
        p.tap("#open-sleep")
        p.tap("#sleep-enabled")
        expect(p.locator('#sleep-start[type="time"]')).to_be_visible()

    def test_android_portrait_auto_picker_preview_and_discard(self):
        p = self.open(android=True, clock="06:45:00")
        p.set_viewport_size({"width": 360, "height": 640})
        p.tap("#toggle-settings")
        p.tap("#open-brightness")
        p.tap("input[value=auto]")
        shade = p.locator("#media-dimmer")
        expect(shade).to_have_css("opacity", "0.5")
        self.pick_time(p, "#slot-start-0", 6, 30)
        expect(p.locator("#slot-start-0")).to_have_value("06:30")
        expect(shade).to_have_css("opacity", "0.3")
        p.tap("#display-cancel")
        expect(shade).to_have_css("opacity", "0")
        self.assertIsNone(p.evaluate("key => localStorage.getItem(key)", KEY))

    def test_settings_validation_and_auto_boundary(self):
        p = self.open(clock="20:59:50")
        shade = p.locator("#media-dimmer")
        p.click("#open-brightness")
        p.check("input[value=auto]")
        p.fill("#slot-start-0", "09:00")
        expect(p.locator("#display-save")).to_be_disabled()
        expect(p.locator("#display-error")).to_be_visible()
        p.fill("#slot-start-0", "07:00")
        p.select_option("#brightness-fade", "3")
        p.click("#display-save")
        expect(shade).to_have_css("opacity", "0.2")
        p.clock.fast_forward(10_000)
        expect(shade).to_have_css("transition-duration", "3s")
        self.assertEqual(shade.evaluate("el => el.style.opacity"), "0.5")
        p.click("#open-sleep")
        p.check("#sleep-enabled")
        p.fill("#sleep-start", "07:00")
        expect(p.locator("#display-save")).to_be_disabled()
        expect(p.locator("#display-error")).to_be_visible()
        p.click("#display-cancel")
        p.clock.fast_forward(3 * HOUR)
        expect(p.locator("#sleep-blackout")).to_be_hidden()

    def test_blackout_fullscreen_and_resume_only_once(self):
        p = self.open(sleep="black")
        p.click("#open-fullscreen")
        expect(p.locator("#album")).to_have_class(re.compile(r"immersive"))
        p.clock.fast_forward(10_000)
        blackout = p.locator("#sleep-blackout")
        expect(blackout).to_be_visible()
        expect(blackout).to_have_css("background-color", "rgb(0, 0, 0)")
        self.assertTrue(p.evaluate("!!document.fullscreenElement"))
        self.assertEqual(blackout.bounding_box(), {"x": 0, "y": 0, **p.viewport_size})
        p.clock.fast_forward(HOUR)
        expect(blackout).to_be_visible()
        self.assertEqual(p.evaluate("locks"), {"requested": 1, "released": 0})
        count = len(self.requests)
        p.clock.fast_forward(7 * HOUR - 1)
        expect(blackout).to_be_visible()
        self.assertEqual(len(self.requests), count)
        p.clock.fast_forward(1)
        expect(blackout).to_be_hidden()
        self.assertTrue(p.evaluate("!!document.fullscreenElement"))
        expect(p.locator("#filename")).to_have_text("3.png")
        for _ in range(5):
            p.evaluate("window.dispatchEvent(new Event('focus'))")
        p.clock.run_for(30_100)
        expect(p.locator("#filename")).to_have_text("2.png")

    def test_fullscreen_settings_and_normal_toolbar_after_exit(self):
        p = self.open()
        p.click("#open-fullscreen")
        p.click("#stage")
        p.click("#open-brightness")
        p.check("input[value=manual]")
        p.fill("#manual-level", "10")
        p.click("#display-save")
        expect(p.locator("#media-dimmer")).to_have_css("opacity", "0.9")
        self.assertTrue(p.evaluate("!!document.fullscreenElement"))
        p.click("#open-fullscreen")
        p.clock.fast_forward(5000)
        expect(p.locator("footer")).to_be_visible()

    @unittest.skipUnless(shutil.which("ffmpeg"), "영상 생성에 FFmpeg가 필요합니다")
    def test_video_muting_and_resume(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.clip = Path(folder.name) / "clip.mp4"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "color=white:s=160x120:d=25",
                        "-f", "lavfi", "-i", "sine=duration=25", "-c:v", "libx264", "-c:a", "aac",
                        "-movflags", "faststart", str(self.clip)], check=True)
        clip = dict(id="clip", name="clip.mp4", size=self.clip.stat().st_size,
                    mimeType="video/mp4", createdTime="2025-01-04")
        p = self.open(sleep="black", photos=[clip, *PHOTOS], clock="22:59:30")
        p.click("#open-brightness")
        p.check("input[value=manual]")
        p.fill("#manual-level", "10")
        p.select_option("#touch-fade", "0")
        p.click("#display-save")
        p.click("#previous")
        video = p.locator("video#photo")
        expect(video).to_have_js_property("paused", False)
        p.clock.fast_forward(20_000)
        expect(p.locator("#media-dimmer")).to_have_css("opacity", "0.9")
        video.click()
        expect(p.locator("#media-dimmer")).to_have_css("opacity", "0")
        p.click("#video-mute")
        expect(video).to_have_js_property("muted", False)
        p.clock.fast_forward(10_000)
        expect(video).to_have_js_property("muted", True)
        expect(video).to_have_js_property("paused", True)
        # A media key can request play while controls are hidden.
        video.evaluate("v => v.play().catch(() => {})")
        expect(video).to_have_js_property("paused", True)
        p.clock.fast_forward(8 * HOUR)
        expect(video).to_have_js_property("paused", False)
        expect(video).to_have_js_property("muted", True)
        p.click("#play")
        p.clock.fast_forward(16 * HOUR)
        p.clock.fast_forward(8 * HOUR)
        expect(video).to_have_js_property("paused", True)

    def test_sleep_menu_timeout_temporary_today_and_next_night(self):
        p = self.open(sleep="black")
        shade = p.locator("#media-dimmer")
        p.click("#open-brightness")
        p.check("input[value=auto]")
        p.click("#display-save")
        p.clock.fast_forward(10_000)
        blackout = p.locator("#sleep-blackout")
        blackout.click()
        p.clock.fast_forward(10_001)
        expect(p.locator("#sleep-menu")).to_be_hidden()
        for minutes in (10, 30, 60):
            blackout.click()
            p.click(f"[data-view='{minutes}']")
            expect(shade).to_have_css("opacity", "0")
            p.reload()
            expect(p.locator("#photo")).to_be_visible()
            p.clock.fast_forward(minutes * MINUTE - 1)
            expect(blackout).to_be_hidden()
            expect(shade).to_have_css("opacity", "0")
            p.clock.fast_forward(1)
            expect(blackout).to_be_visible()
        blackout.click()
        p.click("[data-view=today]")
        expect(shade).to_have_css("opacity", "0.5")
        p.reload()
        expect(p.locator("#photo")).to_be_visible()
        expect(shade).to_have_css("opacity", "0.5")
        p.clock.fast_forward(22 * HOUR)
        expect(blackout).to_be_hidden()
        p.clock.fast_forward(HOUR)
        expect(blackout).to_be_visible()
        blackout.click()
        p.click("#sleep-settings")
        p.uncheck("#sleep-enabled")
        p.click("#display-save")
        expect(blackout).to_be_hidden()

    def test_off_releases_lock_until_foreground(self):
        p = self.open(sleep="off")
        p.clock.fast_forward(10_000)
        p.clock.fast_forward(2 * HOUR)
        self.assertEqual(p.evaluate("locks"), {"requested": 1, "released": 1})
        # Simulate suspended timers until the browser returns after the wake boundary.
        p.evaluate("""Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
            document.dispatchEvent(new Event('visibilitychange'))""")
        p.clock.set_system_time("2026-01-02T07:10:00+09:00")
        p.evaluate("delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange'))")
        expect(p.locator("#sleep-blackout")).to_be_hidden()
        self.assertEqual(p.evaluate("locks"), {"requested": 2, "released": 1})

    def test_repeated_sleep_and_wake_with_deferred_lock(self):
        p = self.open(sleep="off")
        p.evaluate("() => { navigator.wakeLock.request = () => new Promise(done => window.resolveLock = done) }")
        p.clock.fast_forward(10_000)
        for day in range(2):
            p.clock.fast_forward(8 * HOUR)
            expect(p.locator("#sleep-blackout")).to_be_hidden()
            p.clock.fast_forward(16 * HOUR)
            expect(p.locator("#sleep-blackout")).to_be_visible()
            p.evaluate("""window.resolveLock({release:async () => locks.released++})""")
            self.assertEqual(p.evaluate("locks.released"), day + 2)

    def test_schedule_does_not_stack_timers(self):
        p = self.open(sleep="off")
        p.select_option("#photo-interval", "0")
        p.click("#open-brightness")
        p.check("input[value=auto]")
        p.click("#display-save")
        # Count the site's timers. The single deadline is the only one left
        # while the page is asleep with the screen lock released.
        p.evaluate("""() => {
            const start = window.setTimeout, cancel = window.clearTimeout;
            const pending = window.pending = new Set();
            window.setTimeout = (fn, ms, ...args) => {
                const id = start(() => { pending.delete(id); fn(...args) }, ms);
                pending.add(id);
                return id;
            };
            window.clearTimeout = id => { pending.delete(id); cancel(id) };
        }""")
        p.clock.fast_forward(10_000)
        for day in range(5):
            for hours, opacity in [(8, "0.3"), (2, "0"), (9, "0.2"), (3, "0.5"), (2, None)]:
                p.clock.fast_forward(hours * HOUR)
                p.evaluate("() => { for (let i = 0; i < 8; i++) window.dispatchEvent(new Event('focus')) }")
                if opacity is not None:
                    self.assertEqual(p.locator("#media-dimmer").evaluate("el => el.style.opacity"), opacity)
            expect(p.locator("#sleep-blackout")).to_be_visible()
            self.assertEqual(p.evaluate("pending.size"), 1)
            self.assertEqual(p.evaluate("locks"), {"requested": day + 2, "released": day + 2})

    def test_pause_and_fixed_survive_sleep(self):
        p = self.open(sleep="black")
        p.click("#play")
        p.clock.fast_forward(10_000)
        expect(p.locator("#sleep-blackout")).to_be_visible()
        p.reload()
        expect(p.locator("#sleep-blackout")).to_be_visible()
        p.clock.fast_forward(8 * HOUR)
        # Let the initial HTTP load complete before jumping past its timeout.
        expect(p.locator("#photo")).to_be_visible()
        p.clock.fast_forward(MINUTE)
        expect(p.locator("#play")).to_have_text("재생")
        expect(p.locator("#filename")).to_have_text("3.png")
        p.click("#play")
        p.select_option("#photo-interval", "0")
        p.click("#next")
        expect(p.locator("#filename")).to_have_text("2.png")
        p.clock.fast_forward(16 * HOUR)
        expect(p.locator("#sleep-blackout")).to_be_visible()
        p.clock.fast_forward(8 * HOUR)
        p.clock.fast_forward(MINUTE)
        expect(p.locator("#filename")).to_have_text("2.png")
        expect(p.locator("#photo-interval")).to_have_value("0")

    def test_reload_sleep_and_unauthorized(self):
        p = self.open(sleep="black", wakelock=False)
        p.clock.fast_forward(10_000)
        self.requests.clear()
        p.reload()
        expect(p.locator("#sleep-blackout")).to_be_visible()
        self.assertEqual(self.requests, ["/api/photos"])
        self.authorized = False
        p.reload()
        expect(p.locator("#login")).to_be_visible()
        expect(p.locator("#sleep-blackout")).to_be_hidden()

    def test_small_screen_bad_storage_and_disabled_storage(self):
        p = self.open()
        p.set_viewport_size(dict(width=360, height=460))
        p.evaluate("key => localStorage.setItem(key, 'broken')", KEY)
        p.reload()
        expect(p.locator("#media-dimmer")).to_have_css("opacity", "0")
        p.add_init_script("Object.defineProperty(window,'localStorage',{get(){throw new Error('blocked')}})")
        p.reload()
        expect(p.locator("#album")).to_be_visible()
        p.click("#toggle-settings")
        p.click("#open-brightness")
        p.check("input[value=manual]")
        p.fill("#manual-level", "10")
        p.click("#display-save")
        expect(p.locator("#media-dimmer")).to_have_css("opacity", "0.9")
        expect(p.locator("#display-notice")).to_be_visible()
        self.assertTrue(p.evaluate("document.documentElement.scrollWidth <= innerWidth"))


if __name__ == "__main__":
    unittest.main(verbosity=2)

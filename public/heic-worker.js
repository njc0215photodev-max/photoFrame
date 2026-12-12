import { heicTo } from "/vendor/heic-to/decoder.js";

let queue = Promise.resolve();
self.onmessage = ({ data: { id, blob } }) => {
    queue = queue.then(async () => {
        try {
            const jpeg = await heicTo({ blob, type: "image/jpeg", quality: 0.9 });
            self.postMessage({ id, jpeg });
        } catch {
            self.postMessage({ id });
        }
    });
};

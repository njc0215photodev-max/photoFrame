let worker;
let nextId = 0;
const pending = new Map();

export function isHeicPhoto(photo) {
    return /^image\/hei[cf](?:-sequence)?$/i.test(photo.mimeType);
}

function stopWorker() {
    worker?.terminate();
    worker = undefined;
    for (const { reject } of pending.values()) reject(new Error("HEIC decoding stopped"));
    pending.clear();
}

export function decodeHeic(blob) {
    if (!worker) {
        worker = new Worker("/heic-worker.js", { type: "module" });
        worker.onerror = stopWorker;
        worker.onmessage = ({ data: { id, jpeg } }) => {
            const request = pending.get(id);
            if (!request) return;
            pending.delete(id);
            if (jpeg) request.resolve(jpeg);
            else request.reject(new Error("This HEIC photo could not be decoded"));
        };
    }
    return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        try {
            worker.postMessage({ id, blob });
        } catch (error) {
            pending.delete(id);
            reject(error);
        }
    });
}

export { stopWorker as stopHeicDecoding };

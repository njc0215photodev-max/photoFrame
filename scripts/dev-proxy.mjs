// Only expose the album settings to the local Worker.
process.env.CLOUDFLARE_INCLUDE_PROCESS_ENV = 'false';
const { unstable_startWorker } = await import('wrangler');
const bindings = {};
for (const name of ['GOOGLE_DRIVE_FOLDER_ID', 'GOOGLE_SERVICE_ACCOUNT_JSON', 'ALBUM_PASSWORD', 'ALBUM_SESSION_SECRET']) {
    if (process.env[name]) bindings[name] = { type: 'plain_text', value: process.env[name] };
}

const worker = await unstable_startWorker({
    config: 'wrangler.jsonc',
    bindings,
    dev: {
        server: { hostname: '127.0.0.1', port: 8799 },
        inspector: false,
        logLevel: 'error',
        // Route Worker fetch calls through Node's environment proxy.
        outboundService: request => fetch(request.url, request),
    },
});
console.log(String(await worker.url));

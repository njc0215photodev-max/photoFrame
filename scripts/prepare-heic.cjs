const { copyFileSync, mkdirSync } = require("node:fs");
const { dirname, join } = require("node:path");

const decoder = require.resolve("heic-to/next");
const packageDirectory = join(dirname(decoder), "../..");
const assets = join(__dirname, "../public/vendor/heic-to");
mkdirSync(assets, { recursive: true });
copyFileSync(decoder, join(assets, "decoder.js"));
copyFileSync(join(packageDirectory, "LICENSE"), join(assets, "LICENSE.txt"));

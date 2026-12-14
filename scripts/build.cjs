const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
require("./prepare-heic.cjs");

const now = new Date(process.env.PHOTO_FRAME_BUILD_TIME || Date.now());
const id = now.toLocaleString("sv-SE", { timeZone: "Asia/Seoul", hour12: false }).replace(/\D/g, "");
if (!/^\d{14}$/.test(id)) throw new Error("Invalid build time");

const output = join(__dirname, "../public");
for (const name of ["index.html", "sw.js"]) {
    const template = readFileSync(join(__dirname, name), "utf8");
    writeFileSync(join(output, name), template.replaceAll("__BUILD_ID__", id));
}
writeFileSync(join(output, "build.txt"), id + "\n");
console.log("Build " + id + " (KST)");

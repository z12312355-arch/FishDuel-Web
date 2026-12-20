"use strict";
const {createHash} = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Run after the last HTML substitution, including any scheduled-content overlay.
// Hash the actual entry (pack and script names included), not the display version.
function stampRelease(site, privatePack = "") {
  const index = path.join(site, "index.html");
  const html = fs.readFileSync(index, "utf8")
    .replace(/\r?\n  <meta name="fishduel-release" content="[a-f0-9]{32}">/, "");
  if (!html.includes("<head>")) throw Error("Missing game entry head");
  const id = createHash("sha256").update(html).update("\0").update(privatePack).digest("hex").slice(0, 32);
  const tag = '<meta name="fishduel-release" content="' + id + '">';
  fs.writeFileSync(index, html.replace("<head>", "<head>\n  " + tag));
  fs.writeFileSync(path.join(site, "release.json"), JSON.stringify({id}));
}

module.exports = stampRelease;
if (require.main === module) stampRelease(process.argv[2]);

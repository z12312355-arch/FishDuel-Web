"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const header = Buffer.from("FDSL1");
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

function key(context) {
  const secret = process.env.LAB_PRIVATE_KEY || "";
  const raw = /^[a-f0-9]{64}$/i.test(secret) ? Buffer.from(secret, "hex")
    : /^[a-zA-Z0-9_+\/-]{43}=?$/.test(secret) ? Buffer.from(secret, "base64") : null;
  if (!raw || raw.length !== 32) throw Error("Missing key");
  return crypto.hkdfSync("sha256", raw, "FishDuel lab v1", context, 32);
}
function seal(data, context) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(context), iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([header, iv, cipher.getAuthTag(), encrypted]);
}
function open(data, context) {
  const h = header.length;
  if (data.length < h + 28 || !data.subarray(0, h).equals(header)) throw Error("Invalid file");
  const dec = crypto.createDecipheriv("aes-256-gcm", key(context), data.subarray(h, h+12));
  dec.setAAD(Buffer.from(context));
  dec.setAuthTag(data.subarray(h+12, h+28));
  return Buffer.concat([dec.update(data.subarray(h+28)), dec.final()]);
}
function referee(action, expected, plain, cached) {
  if (!/^[0-9a-f]{64}$/.test(expected) || !["open","seal"].includes(action)) throw Error("Invalid version");
  const context = "referee/v1/" + expected;
  const data = action === "seal" ? fs.readFileSync(plain) : open(fs.readFileSync(cached), context);
  if (hash(data) !== expected) throw Error("Invalid referee digest");
  const dest = action === "seal" ? cached : plain;
  fs.mkdirSync(path.dirname(dest), {recursive:true,mode:0o700});
  fs.writeFileSync(dest, action === "seal" ? seal(data, context) : data, {flag:"wx", mode:0o600});
}
if (require.main === module) {
  try { referee(...process.argv.slice(2)); }
  catch { console.error("Referee validation failed"); process.exitCode = 1; }
}
module.exports = {seal, open, referee};

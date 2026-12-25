"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const {createCipheriv, createDecipheriv, createHash, randomBytes} = require("node:crypto");
const delivery = require("./game_delivery.cjs");

// This file runs only at build time. The public artifact and build cache both
// contain IV || ciphertext || GCM tag. No key, manifest or clear game is copied.
module.exports = async function stageGame(output, object = process.env.FISHDUEL_PRIVATE_PACK) {
  const {SUPABASE_URL:origin, SUPABASE_SERVICE_ROLE_KEY:secret} = process.env;
  if (origin !== "https://cpxfavsrpawykhghsydo.supabase.co") throw Error("Invalid release origin");
  const asset = delivery(object, secret);
  const key = Buffer.from(asset.key, "base64");
  const cache = path.resolve(".vercel/cache/fishduel", object === process.env.FISHDUEL_PRIVATE_PACK ? "game-v1.bin" : "game-v070.bin");
  const target = path.join(output, asset.path.slice(1));
  function check(bytes) {
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (!digest.startsWith(asset.id) || bytes.subarray(0,4).toString() !== "GDPC")
      throw Error("Game release mismatch");
    return digest;
  }
  function verify(sealed) {
    const dec = createDecipheriv("aes-256-gcm", key, sealed.subarray(0,12));
    dec.setAuthTag(sealed.subarray(-16));
    return check(Buffer.concat([dec.update(sealed.subarray(12,-16)), dec.final()]));
  }
  let data, digest;
  try {
    data = await fs.readFile(cache);
    digest = verify(data);
  } catch {
    const response = await fetch(origin + "/storage/v1/object/authenticated/" + object,{
      headers: {apikey:secret, Authorization:"Bearer " + secret},
      cache:"no-store", redirect:"error", signal:AbortSignal.timeout(60000)
    });
    if (response.status !== 200) throw Error("Private game unavailable");
    const bytes = Buffer.from(await response.arrayBuffer());
    digest = check(bytes);
    const iv = randomBytes(12);
    const enc = createCipheriv("aes-256-gcm", key, iv);
    data = Buffer.concat([iv, enc.update(bytes), enc.final(), enc.getAuthTag()]);
    if (verify(data) !== digest) throw Error("Game delivery verification failed");
    try {
      await fs.mkdir(path.dirname(cache), {recursive:true, mode:0o700});
      await fs.writeFile(cache, data, {mode:0o600});
    } catch {
      console.warn("Game cache write skipped.");
    }
    console.log("Verified sealed player game. Storage downloads: 1");
  }
  await fs.writeFile(target, data);
  console.log("Staged encrypted player game", digest, data.length);
};

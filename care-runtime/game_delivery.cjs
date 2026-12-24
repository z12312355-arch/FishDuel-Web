"use strict";
const {hkdfSync} = require("node:crypto");

// One key per player package. Never derive or return material for a referee,
// an arbitrary Storage path, or a name provided by a client.
module.exports = function delivery(object, secret) {
  const id = /^fishduel-release\/game-([0-9a-f]{16})\.pck$/.exec(object)?.[1];
  if (!id || !secret) throw Error("Missing game release");
  const derive = use => Buffer.from(hkdfSync("sha256", secret,
    "FishDuel game delivery v1", use + ":" + object, 32));
  return {
    id,
    path: "/fd-game-" + derive("path").toString("hex") + ".bin",
    key: derive("content").toString("base64")
  };
};

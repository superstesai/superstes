// Where anvil and forge are: the ANVIL or FORGE variable, then the same line in .env, then PATH. Reads no other line of .env.
import fs from "node:fs";
export function tool(name) {
  const key = name.toUpperCase(), file = new URL("../.env", import.meta.url);
  return process.env[key] || (fs.existsSync(file) && fs.readFileSync(file, "utf8").match(new RegExp(`^${key}=(.+?)\s*$`, "m"))?.[1]) || name;
}

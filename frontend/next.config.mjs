// Next launched from frontend/ does not read the parent .env, so load the single root file
// explicitly. Only NEXT_PUBLIC_* values reach the browser bundle.
import {existsSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const rootEnv = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

/** @type {import("next").NextConfig} */
const nextConfig = {
  reactStrictMode: true,
};

export default nextConfig;

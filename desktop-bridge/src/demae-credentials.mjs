import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const systemdCredentialDirectory = "/run/credentials/foundr1-desktop-bridge.service";

export const DEMAE_KEYCHAIN_SERVICE = "jp.foundr1.desktop-bridge.demae-can";

const ACCOUNTS = {
  handleCode: "handle-code",
  loginId: "login-id",
  password: "password"
};

async function readKeychainValue(account, run = execFileAsync) {
  try {
    const { stdout } = await run("/usr/bin/security", [
      "find-generic-password", "-s", DEMAE_KEYCHAIN_SERVICE, "-a", account, "-w"
    ], { encoding: "utf8", maxBuffer: 4096 });
    return String(stdout ?? "").replace(/[\r\n]+$/u, "");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && Number(error.code) === 44) return "";
    throw new Error("demae_can_keychain_unavailable", { cause: error });
  }
}

export function isSystemdCredentialMount(directory, fileStat, directoryStat, mountInfo) {
  if (directory !== systemdCredentialDirectory
    || !fileStat.isFile() || fileStat.uid !== 0 || fileStat.gid !== 0 || (fileStat.mode & 0o7777) !== 0o440
    || !directoryStat.isDirectory() || directoryStat.uid !== 0 || directoryStat.gid !== 0
    || (directoryStat.mode & 0o7777) !== 0o550 || directoryStat.dev !== fileStat.dev) return false;

  const mounts = mountInfo.split("\n").map(line => line.split(" ")).filter(fields => fields[4] === directory);
  if (mounts.length !== 1) return false;
  const [mount] = mounts;
  const fsType = mount.indexOf("-") + 1;
  if (fsType < 7 || mount[3] !== "/" || mount[fsType] !== "tmpfs") return false;
  const mountFlags = mount[5].split(",");
  const superblockFlags = mount[fsType + 2]?.split(",") ?? [];
  return ["nosuid", "nodev", "noexec", "nosymfollow"].every(flag => mountFlags.includes(flag))
    && (superblockFlags.includes("ro") || mountFlags.includes("ro"));
}

async function isPrivateLinuxCredential(directory, stat) {
  if ((stat.mode & 0o077) === 0) return true;
  if (directory !== systemdCredentialDirectory || (stat.mode & 0o7777) !== 0o440) return false;
  // systemd exposes its service-user ACL through the group mode bits. Accept
  // the ACL mask only on this unit's protected credential mount.
  try {
    const [directoryStat, mountInfo] = await Promise.all([
      lstat(directory),
      readFile("/proc/self/mountinfo", "utf8")
    ]);
    return isSystemdCredentialMount(directory, stat, directoryStat, mountInfo);
  } catch {
    return false;
  }
}

async function loadLinuxDemaeCredentials(env) {
  const directory = env.CREDENTIALS_DIRECTORY;
  if (typeof directory !== "string" || !path.isAbsolute(directory) || directory.includes("\0")) {
    throw Error("demae_can_credentials_missing");
  }
  let file;
  try {
    file = await open(path.join(directory, "foundr1-demae-login"), constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 2 || stat.size > 16384 || !await isPrivateLinuxCredential(directory, stat)) {
      throw Error("invalid");
    }
    const bytes = await file.readFile();
    if (bytes.length > 16384) throw Error("invalid");
    const data = JSON.parse(bytes.toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)
      || JSON.stringify(Object.keys(data).sort()) !== JSON.stringify(["handleCode", "loginId", "password"])) {
      throw Error("invalid");
    }
    for (const [key, limit] of [["handleCode", 256], ["loginId", 256], ["password", 4096]]) {
      const value = data[key];
      if (typeof value !== "string" || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) {
        throw Error("invalid");
      }
    }
    return { handleCode: data.handleCode, loginId: data.loginId, password: data.password };
  } catch (error) {
    // Keep filenames, parser diagnostics and credential data out of logs and receipts.
    throw Error(error?.code === "ENOENT" ? "demae_can_credentials_missing" : "demae_can_credentials_invalid");
  } finally {
    await file?.close().catch(() => undefined);
  }
}

export async function loadDemaeCredentials(input = {}) {
  const options = typeof input === "function" ? { platform: "darwin", run: input } : input;
  const platform = options.platform ?? process.platform;
  if (platform === "linux") return loadLinuxDemaeCredentials(options.env ?? process.env);
  if (platform !== "darwin") throw Error("demae_can_credentials_missing");
  const run = options.run ?? execFileAsync;
  const [handleCode, loginId, password] = await Promise.all([
    readKeychainValue(ACCOUNTS.handleCode, run),
    readKeychainValue(ACCOUNTS.loginId, run),
    readKeychainValue(ACCOUNTS.password, run)
  ]);
  if (!handleCode || !loginId || !password) throw new Error("demae_can_credentials_missing");
  return { handleCode, loginId, password };
}

export const DEMAE_KEYCHAIN_ACCOUNTS = ACCOUNTS;

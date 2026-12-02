import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { DEMAE_KEYCHAIN_SERVICE, isSystemdCredentialMount, loadDemaeCredentials } from "../src/demae-credentials.mjs";

test("loads all Demae credentials from the macOS Keychain service", async () => {
  const values = new Map([["handle-code", "store-code"], ["login-id", "operator"], ["password", "secret"]]);
  const calls = [];
  const credentials = await loadDemaeCredentials(async (file, args) => {
    calls.push({ file, args });
    return { stdout: `${values.get(args[args.indexOf("-a") + 1])}\n` };
  });
  assert.deepEqual(credentials, { handleCode: "store-code", loginId: "operator", password: "secret" });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(({ file, args }) => file === "/usr/bin/security" && args.includes(DEMAE_KEYCHAIN_SERVICE)));
});

test("reports missing Demae credentials without exposing partial values", async () => {
  await assert.rejects(
    loadDemaeCredentials(async (_file, args) => ({ stdout: args.includes("password") ? "" : "present\n" })),
    { message: "demae_can_credentials_missing" }
  );
});

const systemdDirectory = "/run/credentials/foundr1-desktop-bridge.service";
const credentialMount = `266 34 0:57 / ${systemdDirectory} rw,nosuid,nodev,noexec,relatime,nosymfollow shared:285 - tmpfs none ro,size=1024k,mode=700,noswap`;
const fileStat = { isFile: () => true, mode: 0o100440, uid: 0, gid: 0, dev: 57 };
const directoryStat = { isDirectory: () => true, mode: 0o40550, uid: 0, gid: 0, dev: 57 };

test("recognizes the service credential ACL on systemd's read-only tmpfs", () => {
  assert.equal(isSystemdCredentialMount(systemdDirectory, fileStat, directoryStat, credentialMount), true);
});

test("rejects a group-readable credential outside the protected unit mount", () => {
  const cases = [
    ["/run/credentials/other.service", fileStat, directoryStat, credentialMount],
    [systemdDirectory, { ...fileStat, mode: 0o100444 }, directoryStat, credentialMount],
    [systemdDirectory, { ...fileStat, uid: 1000 }, directoryStat, credentialMount],
    [systemdDirectory, { ...fileStat, gid: 1000 }, directoryStat, credentialMount],
    [systemdDirectory, { ...fileStat, dev: 23 }, directoryStat, credentialMount],
    [systemdDirectory, fileStat, { ...directoryStat, mode: 0o40750 }, credentialMount],
    [systemdDirectory, fileStat, { ...directoryStat, uid: 1000 }, credentialMount],
    [systemdDirectory, fileStat, directoryStat, credentialMount.replace("none ro", "none rw")],
    [systemdDirectory, fileStat, directoryStat, credentialMount.replace("tmpfs", "ext4")],
    [systemdDirectory, fileStat, directoryStat, credentialMount.replace(",nosymfollow", "")],
    [systemdDirectory, fileStat, directoryStat, `${credentialMount}\n${credentialMount}`]
  ];
  for (const args of cases) assert.equal(isSystemdCredentialMount(...args), false);
});

test("loads private Linux files and rejects untrusted ACL masks and links", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "demae-credentials-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "foundr1-demae-login");
  const data = { handleCode: "store-code", loginId: "operator", password: "example" };
  const options = { platform: "linux", env: { CREDENTIALS_DIRECTORY: directory } };

  await assert.rejects(loadDemaeCredentials(options), { message: "demae_can_credentials_missing" });
  await writeFile(file, JSON.stringify(data), { mode: 0o600 });
  assert.deepEqual(await loadDemaeCredentials(options), data);
  await chmod(file, 0o440);
  await assert.rejects(loadDemaeCredentials(options), { message: "demae_can_credentials_invalid" });
  await rm(file);
  await writeFile(path.join(directory, "target"), JSON.stringify(data), { mode: 0o600 });
  await symlink("target", file);
  await assert.rejects(loadDemaeCredentials(options), { message: "demae_can_credentials_invalid" });
});

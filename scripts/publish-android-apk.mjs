import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const appConfigs = {
  store: {
    title: "Foundr1 STORE",
    packageName: "jp.foundr1.store",
    legacyFileName: "foundr1-store-latest.apk",
    buildType: "release"
  },
  "os-mobile": {
    title: "Foundr1 OS",
    description: "本部発注の通知に対応。旧版と同じ端末にインストールできます。OSのアカウントでログインしてください。",
    packageName: "jp.foundr1.os.mobile",
    downloadFilePrefix: "os",
    legacyFileName: "foundr1-os-mobile-latest.apk",
    gradleFlavor: "os",
    buildType: "release",
    initialVersionName: "0.1.8",
    initialVersionCode: 8,
    signerSha256: "043563376a2e0d52d253896559d0c8616e17cd1c277a7e153399e7d06e8aec58"
  },
  member: {
    title: "Foundr1 MEMBER",
    packageName: "jp.foundr1.member",
    legacyFileName: "foundr1-member-latest.apk"
  },
  staff: {
    title: "Foundr1 STAFF",
    packageName: "jp.foundr1.staff",
    legacyFileName: "foundr1-staff-latest.apk"
  },
  bridge: {
    title: "Foundr1 Delivery Bridge",
    packageName: "jp.foundr1.bridge",
    legacyFileName: "foundr1-bridge-latest.apk",
    initialVersionName: "1.0.0"
  }
};

const flavor = process.argv[2];
const skipBuild = process.argv.includes("--skip-build");
const versionCodeArg = process.argv.find((arg) => arg.startsWith("--version-code="));
const versionNameArg = process.argv.find((arg) => arg.startsWith("--version-name="));

if (!flavor || !appConfigs[flavor]) {
  console.error(`Usage: node scripts/publish-android-apk.mjs <${Object.keys(appConfigs).join("|")}> [--skip-build]`);
  process.exit(1);
}

const repoRoot = process.cwd();
const androidRoot = join(repoRoot, "Foundr1Android");
const appConfig = appConfigs[flavor];
const buildType = appConfig.buildType ?? "debug";
const gradleFlavor = appConfig.gradleFlavor ?? flavor;
const gradleTask = `assemble${gradleFlavor[0].toUpperCase()}${gradleFlavor.slice(1)}${buildType[0].toUpperCase()}${buildType.slice(1)}`;
const outputDir = join(androidRoot, "app", "build", "outputs", "apk", gradleFlavor, buildType);
const metadataPath = join(outputDir, "output-metadata.json");
const downloadsDir = join(repoRoot, "public", "downloads");
const appDownloadDir = join(downloadsDir, flavor);
const appVersionPath = join(appDownloadDir, "version.json");

function readPreviousVersion() {
  try {
    return JSON.parse(readFileSync(appVersionPath, "utf8"));
  } catch {
    return null;
  }
}

function formatTokyoDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return { year, month, day };
}

function parseArgValue(arg) {
  return arg ? arg.slice(arg.indexOf("=") + 1).trim() : "";
}

const previousVersion = readPreviousVersion();
const previousVersionCode = Number(previousVersion?.versionCode ?? 0);
const nextVersionCode = Number(parseArgValue(versionCodeArg)) || Math.max(appConfig.initialVersionCode ?? 1, previousVersionCode + 1);
const dateKey = formatTokyoDateKey();
const previousVersionName = String(previousVersion?.versionName ?? "").trim();
const semanticVersionMatch = previousVersionName.match(/^(\d+)\.(\d+)\.(\d+)$/);
const automaticVersionName = semanticVersionMatch
  ? `${semanticVersionMatch[1]}.${semanticVersionMatch[2]}.${Number(semanticVersionMatch[3]) + 1}`
  : appConfigs[flavor].initialVersionName ?? `0.1.${nextVersionCode}`;
const nextVersionName = parseArgValue(versionNameArg) || automaticVersionName;

if (!skipBuild) {
  execFileSync("./gradlew", [gradleTask], {
    cwd: androidRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      FOUNDR1_ANDROID_VERSION_CODE: String(nextVersionCode),
      FOUNDR1_ANDROID_VERSION_NAME: nextVersionName
    }
  });
}

const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
const element = metadata.elements?.[0];
if (!element?.outputFile) {
  throw new Error(`Cannot find APK output in ${metadataPath}`);
}
if (appConfig.signerSha256 && metadata.applicationId !== appConfig.packageName) {
  throw new Error(`APK package mismatch in ${metadataPath}`);
}

function formatDownloadFileName(flavor, versionName) {
  const safeVersion = String(versionName || "latest").replace(/[^0-9A-Za-z._-]/g, "-");
  return `foundr1-${flavor}-${safeVersion}.apk`;
}

const sourceApk = join(outputDir, element.outputFile);
const resolvedVersionName = String(element.versionName ?? nextVersionName);
const targetFileName = formatDownloadFileName(appConfig.downloadFilePrefix ?? flavor, resolvedVersionName);
const targetApk = join(appDownloadDir, targetFileName);
const latestApk = join(appDownloadDir, "latest.apk");
const legacyApk = join(downloadsDir, appConfigs[flavor].legacyFileName);
const apkBytes = readFileSync(sourceApk);
const apkSha256 = createHash("sha256").update(apkBytes).digest("hex");

if (appConfig.signerSha256) {
  const localProperties = join(androidRoot, "local.properties");
  const localSdk = existsSync(localProperties) ? readFileSync(localProperties, "utf8").match(/^sdk\.dir\s*=\s*(.+)$/m)?.[1].trim() : undefined;
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || localSdk;
  const buildTools = sdk ? join(sdk, "build-tools") : null;
  const signer = buildTools && existsSync(buildTools) ? readdirSync(buildTools)
    .sort((left, right) => right.localeCompare(left, "en", { numeric: true }))
    .map(version => join(buildTools, version, "apksigner"))
    .find(existsSync) : undefined;
  const verification = execFileSync(signer ?? "apksigner", ["verify", "--print-certs", sourceApk], { encoding: "utf8" });
  const certificates = [...verification.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})$/gm)];
  if (certificates.length !== 1 || certificates[0][1] !== appConfig.signerSha256) {
    throw new Error("APK signing certificate does not match the published Foundr1 OS certificate.");
  }
  if (Number(element.versionCode) < previousVersionCode
    || (Number(element.versionCode) === previousVersionCode && apkSha256 !== previousVersion?.sha256)) {
    throw new Error("Foundr1 OS APK publication requires a higher versionCode for a changed APK.");
  }
}

mkdirSync(appDownloadDir, { recursive: true });
copyFileSync(sourceApk, targetApk);
copyFileSync(sourceApk, latestApk);
copyFileSync(sourceApk, legacyApk);

const apkStat = statSync(sourceApk);
const gitCommit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
  cwd: repoRoot,
  encoding: "utf8"
}).trim();
const gitSubject = execFileSync("git", ["log", "-1", "--pretty=%s"], {
  cwd: repoRoot,
  encoding: "utf8"
}).trim();

const version = {
  app: flavor,
  title: appConfigs[flavor].title,
  ...(appConfig.description ? { description: appConfig.description } : {}),
  packageName: appConfigs[flavor].packageName,
  versionName: resolvedVersionName,
  versionCode: Number(element.versionCode ?? nextVersionCode),
  releaseLabel: `${dateKey.year}.${dateKey.month}.${dateKey.day}.${nextVersionCode}`,
  buildType,
  fileName: targetFileName,
  downloadPath: `/downloads/${flavor}/${targetFileName}`,
  latestDownloadPath: `/downloads/${flavor}/latest.apk`,
  legacyDownloadPath: `/downloads/${appConfigs[flavor].legacyFileName}`,
  sizeBytes: apkStat.size,
  sha256: apkSha256,
  builtAt: new Date().toISOString(),
  gitCommit,
  gitSubject
};

writeFileSync(join(appDownloadDir, "version.json"), `${JSON.stringify(version, null, 2)}\n`);
console.log(`Published ${version.title} ${version.versionName} (${version.versionCode}) to ${version.downloadPath}`);

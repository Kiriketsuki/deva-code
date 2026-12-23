// The publish job runs this with the Node.js of the runner and no installed packages, so it
// imports only built-in modules.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const CHECKSUMS_FILE = "SHA256SUMS";

const CLI_ARCHIVE = /^deva-.+\.(?:tar\.gz|zip)$/;

const archiveName = (version, platformKey) =>
  `deva-${version}-${platformKey}.${platformKey.startsWith("win32") ? "zip" : "tar.gz"}`;

async function sha256(file) {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Writes one line for each CLI archive in `directory`. Each platform in `requiredPlatforms` must
 * have its archive. `deva update` and the install scripts refuse an archive without a line.
 */
export async function writeReleaseChecksums({ directory, version, requiredPlatforms }) {
  const archives = (await NodeFSP.readdir(directory))
    .filter((name) => CLI_ARCHIVE.test(name))
    .sort();
  const foreign = archives.filter((name) => !name.startsWith(`deva-${version}-`));
  if (foreign.length > 0) {
    throw new Error(`These CLI archives are not of version ${version}: ${foreign.join(", ")}`);
  }
  const missing = requiredPlatforms
    .map((platformKey) => archiveName(version, platformKey))
    .filter((name) => !archives.includes(name));
  if (missing.length > 0) throw new Error(`These CLI archives are missing: ${missing.join(", ")}`);
  if (archives.length === 0) return null;

  const lines = [];
  for (const name of archives)
    lines.push(`${await sha256(NodePath.join(directory, name))}  ${name}\n`);
  const text = lines.join("");
  await NodeFSP.writeFile(NodePath.join(directory, CHECKSUMS_FILE), text);
  return text;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href
) {
  const [directory, version, ...requiredPlatforms] = process.argv.slice(2);
  if (!directory || !version) {
    throw new Error("Usage: write-release-checksums.mjs <directory> <version> [platform...]");
  }
  const text = await writeReleaseChecksums({ directory, version, requiredPlatforms });
  process.stdout.write(text ?? "This release has no CLI archive.\n");
}

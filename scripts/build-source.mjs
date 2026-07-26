import {
  mkdir,
  readFile,
  readdir,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(scriptDirectory, "..");
const packageMetadata = JSON.parse(
  await readFile(path.join(projectDirectory, "package.json"), "utf8")
);
const archiveRoot = `${packageMetadata.name}-${packageMetadata.version}`;
const outputDirectory = path.join(projectDirectory, "dist");
const outputPath = path.join(outputDirectory, `${archiveRoot}-source.zip`);
const excludedTopLevelNames = new Set([
  "dist",
  "node_modules",
  "web-ext-artifacts"
]);
const crcTable = createCrcTable();

function createCrcTable() {
  return Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1
        ? 0xedb88320 ^ (value >>> 1)
        : value >>> 1;
    }
    return value >>> 0;
  });
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function uint16(value) {
  const buffer = Buffer.allocUnsafe(2);
  buffer.writeUInt16LE(value);
  return buffer;
}

function uint32(value) {
  const buffer = Buffer.allocUnsafe(4);
  buffer.writeUInt32LE(value >>> 0);
  return buffer;
}

async function listSourceFiles(directory, relativeDirectory = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name, "en")
  )) {
    if (
      relativeDirectory === "" &&
      excludedTopLevelNames.has(entry.name)
    ) {
      continue;
    }

    const relativePath = path.posix.join(relativeDirectory, entry.name);
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listSourceFiles(absolutePath, relativePath));
    } else if (entry.isFile()) {
      files.push({ absolutePath, relativePath });
    }
  }
  return files;
}

function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const entry of entries) {
    const filename = Buffer.from(
      `${archiveRoot}/${entry.relativePath}`,
      "utf8"
    );
    const compressed = deflateRawSync(entry.contents, { level: 9 });
    const checksum = crc32(entry.contents);
    const generalPurposeFlags = 0x0800;
    const compressionMethod = 8;
    const dosTime = 0;
    const dosDate = 0x0021;

    const localHeader = Buffer.concat([
      uint32(0x04034b50),
      uint16(20),
      uint16(generalPurposeFlags),
      uint16(compressionMethod),
      uint16(dosTime),
      uint16(dosDate),
      uint32(checksum),
      uint32(compressed.length),
      uint32(entry.contents.length),
      uint16(filename.length),
      uint16(0),
      filename
    ]);
    localParts.push(localHeader, compressed);

    const centralHeader = Buffer.concat([
      uint32(0x02014b50),
      uint16((3 << 8) | 20),
      uint16(20),
      uint16(generalPurposeFlags),
      uint16(compressionMethod),
      uint16(dosTime),
      uint16(dosDate),
      uint32(checksum),
      uint32(compressed.length),
      uint32(entry.contents.length),
      uint16(filename.length),
      uint16(0),
      uint16(0),
      uint16(0),
      uint16(0),
      uint32(0o100644 << 16),
      uint32(localOffset),
      filename
    ]);
    centralParts.push(centralHeader);
    localOffset += localHeader.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const endOfCentralDirectory = Buffer.concat([
    uint32(0x06054b50),
    uint16(0),
    uint16(0),
    uint16(entries.length),
    uint16(entries.length),
    uint32(centralDirectory.length),
    uint32(localOffset),
    uint16(0)
  ]);
  return Buffer.concat([
    ...localParts,
    centralDirectory,
    endOfCentralDirectory
  ]);
}

const sourceFiles = await listSourceFiles(projectDirectory);
const entries = await Promise.all(sourceFiles.map(async (file) => ({
  relativePath: file.relativePath,
  contents: await readFile(file.absolutePath)
})));
const archive = createZip(entries);

await mkdir(outputDirectory, { recursive: true });
await writeFile(outputPath, archive);
process.stdout.write(
  `Created ${path.relative(projectDirectory, outputPath)} ` +
  `with ${entries.length} source files.\n`
);

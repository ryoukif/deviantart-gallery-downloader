import {
  mkdir,
  readFile,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(scriptDirectory, "..");
const metadata = JSON.parse(
  await readFile(path.join(projectDirectory, "package.json"), "utf8")
);
const artifactsDirectory = path.join(projectDirectory, "dist");
const webExtName = metadata.name.replace(/-/g, "_");
const sourcePath = path.join(
  artifactsDirectory,
  `${webExtName}-${metadata.version}.zip`
);
const outputPath = path.join(
  artifactsDirectory,
  `${metadata.name}-${metadata.version}-unsigned.xpi`
);

await mkdir(artifactsDirectory, { recursive: true });
await writeFile(outputPath, await readFile(sourcePath));
process.stdout.write(
  `Created ${path.relative(projectDirectory, outputPath)} from the validated ` +
  "web-ext archive.\n"
);

import { copyFile, cp, mkdir } from "node:fs/promises";

const output = "dist/explorer";
await mkdir(output, { recursive: true });
await cp("public", output, { recursive: true });
await copyFile("index.html", output + "/index.html");

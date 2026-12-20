// Next 16 static export writes per-segment prefetch payloads as nested files
// (out/mint/__next.mint/__PAGE__.txt), but the client router requests them by a flat,
// dot-joined name (out/mint/__next.mint.__PAGE__.txt). Plain static hosts such as
// GitHub Pages then return 404 and in-app navigation renders an empty page.
// This copies each nested payload to the flat name the client asks for.
import fs from "node:fs";
import path from "node:path";

const out = path.resolve(process.argv[2] ?? "out");
let copied = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith("__next.")) flatten(dir, full, entry.name);
      else walk(full);
    }
  }
}

// `base` holds the segment folder `folder` named `prefix`; write every file under it as
// base/<prefix>.<rest joined by dots>.
function flatten(base, folder, prefix) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    const name = `${prefix}.${entry.name}`;
    if (entry.isDirectory()) flatten(base, full, name);
    else {
      fs.copyFileSync(full, path.join(base, name));
      copied++;
    }
  }
}

if (!fs.existsSync(out)) {
  console.error(`flatten-segments: ${out} not found`);
  process.exit(1);
}
walk(out);
console.log(`flatten-segments: wrote ${copied} flat prefetch file(s)`);

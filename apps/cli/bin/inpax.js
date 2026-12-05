#!/usr/bin/env node
process.argv.splice(2, 0, "inpa");
await import("../dist/index.js");

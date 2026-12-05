#!/usr/bin/env node
process.argv.splice(2, 0, "ediabas");
await import("../dist/index.js");

#!/usr/bin/env node
process.argv.splice(2, 0, "nfs");
await import("../dist/index.js");

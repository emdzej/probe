#!/usr/bin/env node
process.argv.splice(2, 0, "ncs");
await import("../dist/index.js");

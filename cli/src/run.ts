#!/usr/bin/env node
const [, , command] = process.argv;

const commands = [
  "crawl",
  "discover-subdomains",
  "prefilter",
  "classify",
  "generate",
  "publish",
  "run",
] as const;

function printUsage() {
  console.log(`Usage: dtw <command> [options]\n\nCommands:\n  ${commands.join("\n  ")}\n\n(Not implemented yet — scaffolding only, see M1+.)`);
}

if (!command || !(commands as readonly string[]).includes(command)) {
  printUsage();
  process.exit(command ? 1 : 0);
}

console.log(`[dtw] "${command}" is scaffolded but not implemented yet (see plan milestone for this stage).`);

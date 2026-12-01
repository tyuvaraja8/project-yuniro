// A test hook, loaded with `node --import scripts/block-network.mjs ...`. It makes any attempt to
// reach beyond this machine fail loudly and leave an "EGRESS-ATTEMPT" line on stderr: outbound
// sockets (anything but loopback or a local pipe), every kind of name lookup, fetch, WebSocket, UDP
// and starting other programs. The offline test runs the shipped bundle under it (AC-10).
//
// It patches the built-in modules and then re-syncs the named ESM exports, so
// `import { spawn } from "node:child_process"` is covered as well as `require` and default imports.
// It is a safety net for tests, not a sandbox: code that works around Node's own API (for example
// native add-ons) is out of its reach, and the shipped bundle contains none.
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import module from "node:module";
import net from "node:net";
import { stderr } from "node:process";
import { URL } from "node:url";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1", "[::1]"]);
const isLoopback = (host) =>
  host === undefined || host === "" || LOOPBACK.has(String(host).toLowerCase());

function refuse(kind, target) {
  stderr.write(`EGRESS-ATTEMPT ${kind} ${target}\n`);
  throw new Error(`EGRESS BLOCKED: ${kind} ${target}`);
}

/** A local pipe or socket path stays on this machine; a network share path does not. */
function isNetworkPath(path) {
  const p = String(path);
  return p.startsWith("\\\\") && !p.startsWith("\\\\.\\") && !p.startsWith("\\\\?\\");
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // Node passes the arguments as one array: [options, callback]
  const list = Array.isArray(args[0]) ? args[0] : args;
  const first = list[0];
  let host;
  if (typeof first === "object" && first !== null) {
    host = first.path ? (isNetworkPath(first.path) ? first.path : "localhost") : first.host;
  } else if (typeof first === "string" && Number.isNaN(Number(first))) {
    host = isNetworkPath(first) ? first : "localhost"; // a pipe path
  } else host = list[1];
  if (!isLoopback(host)) refuse("connect", host);
  return connect.apply(this, args);
};

const lookup = dns.lookup;
dns.lookup = function (hostname, ...rest) {
  if (!isLoopback(hostname)) refuse("dns.lookup", hostname);
  return lookup.call(this, hostname, ...rest);
};
const promisesLookup = dns.promises.lookup;
dns.promises.lookup = (hostname, ...rest) => {
  if (!isLoopback(hostname)) refuse("dns.promises.lookup", hostname);
  return promisesLookup(hostname, ...rest);
};

// every other kind of lookup, and the Resolver classes
for (const holder of [dns, dns.promises]) {
  for (const name of Object.keys(holder)) {
    if (name === "reverse" || name.startsWith("resolve") || name === "lookupService") {
      if (typeof holder[name] === "function") {
        holder[name] = (target) => refuse(`dns.${name}`, target);
      }
    }
  }
  holder.Resolver = class {
    constructor() {
      refuse("dns.Resolver", "new");
    }
  };
}

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" ? input : (input.url ?? String(input)));
  if (!isLoopback(url.hostname)) refuse("fetch", url.hostname);
  return realFetch(input, init);
};

if (typeof globalThis.WebSocket === "function") {
  globalThis.WebSocket = class {
    constructor(url) {
      refuse("websocket", url);
    }
  };
}

const send = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function (...args) {
  refuse("udp", "send");
  return send.apply(this, args);
};

for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  childProcess[name] = () => refuse("process", name);
}

// make `import { spawn } from "node:child_process"` and friends see the patched functions
module.syncBuiltinESMExports();

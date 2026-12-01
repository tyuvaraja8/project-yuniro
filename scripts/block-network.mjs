// A test hook, loaded with `node --import scripts/block-network.mjs ...`. It makes any attempt to
// reach beyond this machine fail loudly and leave an "EGRESS-ATTEMPT" line on stderr: outbound
// sockets (anything but loopback), name lookups, fetch, UDP and starting other programs. The
// offline test runs the shipped bundle under it (AC-10).
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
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

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // Node passes the arguments as one array: [options, callback]
  const list = Array.isArray(args[0]) ? args[0] : args;
  const first = list[0];
  let host;
  if (typeof first === "object" && first !== null) host = first.path ? "localhost" : first.host;
  else if (typeof first === "string" && Number.isNaN(Number(first)))
    host = "localhost"; // a pipe path
  else host = list[1];
  if (!isLoopback(host)) refuse("connect", host);
  return connect.apply(this, args);
};

const lookup = dns.lookup;
dns.lookup = function (hostname, ...rest) {
  if (!isLoopback(hostname)) refuse("dns.lookup", hostname);
  return lookup.call(this, hostname, ...rest);
};
for (const name of ["resolve", "resolve4", "resolve6", "resolveAny", "reverse"]) {
  dns[name] = (target) => refuse(`dns.${name}`, target);
}
const promisesLookup = dns.promises.lookup;
dns.promises.lookup = (hostname, ...rest) => {
  if (!isLoopback(hostname)) refuse("dns.promises.lookup", hostname);
  return promisesLookup(hostname, ...rest);
};

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" ? input : (input.url ?? String(input)));
  if (!isLoopback(url.hostname)) refuse("fetch", url.hostname);
  return realFetch(input, init);
};

const send = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function (...args) {
  refuse("udp", "send");
  return send.apply(this, args);
};

for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  childProcess[name] = () => refuse("process", name);
}

/**
 * Hosts that must not receive an API key.
 * Pass a WHATWG hostname (`URL.hostname`), including bracketed IPv6.
 * The URL parser canonicalizes decimal, hex, and short IPv4 before this runs.
 */

const NAME_SUFFIXES = ['.localhost', '.local', '.internal', '.localhost.localdomain'];
const LOOPBACK_NAMES = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback']);

function canonicalHost(hostname: string) {
  let host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

/** True for loopback, link-local, private, and shared CGNAT addresses. */
function privateIpv4(a: number, b: number) {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * Dotted IPv4. `true` means private or ambiguous (leading zeros).
 * `false` means a global dotted address. `undefined` means not dotted IPv4.
 */
function classifyDottedIpv4(host: string): boolean | undefined {
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return;
  const text = ipv4.slice(1);
  if (text.some(part => part.length > 1 && part.startsWith('0'))) return true;
  const parts = text.map(Number);
  if (parts.some(part => part > 255)) return true;
  return privateIpv4(parts[0], parts[1]);
}

function hextet(value: string) {
  if (!/^[0-9a-f]{1,4}$/.test(value)) return;
  return Number.parseInt(value, 16);
}

function hextets(value: string) {
  if (!value) return [] as number[];
  const groups: number[] = [];
  for (const part of value.split(':')) {
    const parsed = hextet(part);
    if (parsed === undefined) return;
    groups.push(parsed);
  }
  return groups;
}

/** Eight hextets, or undefined when the text is not a plain IPv6 address. */
function expandIpv6(host: string): number[] | undefined {
  let text = host.split('%')[0] ?? '';
  if (text.includes('.')) {
    const last = text.lastIndexOf(':');
    const tail = text.slice(last + 1);
    // Ambiguous or non-global tails fail closed. A global tail is expanded below.
    if (classifyDottedIpv4(tail) !== false) return;
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail)!;
    const nums = match.slice(1).map(Number);
    const hi = (nums[0] << 8) | nums[1];
    const lo = (nums[2] << 8) | nums[3];
    text = `${text.slice(0, last)}:${hi.toString(16)}:${lo.toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return;
  const left = hextets(halves[0] ?? '');
  if (!left) return;
  if (halves.length === 1) return left.length === 8 ? left : undefined;
  const right = hextets(halves[1] ?? '');
  if (!right || left.length + right.length > 7) return;
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

function embeddedPrivate(hi: number, lo: number) {
  return privateIpv4(hi >> 8, hi & 255);
}

function privateIpv6(groups: number[]) {
  const first = groups[0];
  if (first >= 0xfe80 && first <= 0xfebf) return true;
  if (first >= 0xfec0 && first <= 0xfeff) return true;
  if (first >= 0xfc00 && first <= 0xfdff) return true;
  if ((first & 0xff00) === 0xff00) return true;
  // Teredo, and the local-use NAT64 prefix, are not global unicast.
  if (first === 0x2001 && groups[1] === 0) return true;
  if (first === 0x64 && groups[1] === 0xff9b && groups[2] === 1) return true;
  // IPv4-mapped (::ffff:0:0/96) and deprecated IPv4-compatible (::/96).
  if (groups.slice(0, 5).every(part => part === 0) && (groups[5] === 0xffff || groups[5] === 0)) return embeddedPrivate(groups[6], groups[7]);
  // 6to4 stores the IPv4 address in the next 32 bits.
  if (first === 0x2002) return embeddedPrivate(groups[1], groups[2]);
  // Well-known NAT64 prefix 64:ff9b::/96.
  if (first === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every(part => part === 0)) return embeddedPrivate(groups[6], groups[7]);
  return false;
}

export function isPrivateHost(hostname: string) {
  const host = canonicalHost(hostname);
  if (!host || LOOPBACK_NAMES.has(host) || NAME_SUFFIXES.some(suffix => host.endsWith(suffix)) || host === '0.0.0.0' || host === '::' || host === '::1') return true;
  const dotted = classifyDottedIpv4(host);
  if (dotted !== undefined) return dotted;
  if (!host.includes(':')) return false;
  const groups = expandIpv6(host);
  if (!groups) return true;
  return privateIpv6(groups);
}

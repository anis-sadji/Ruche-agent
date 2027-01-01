import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import path from 'path';

// Files the system runs (or that launch something) when opened. Opening a
// document from the conversation must never start a program.
const EXECUTABLE_EXTENSIONS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.ps1', '.psm1', '.psd1', '.ps1xml', '.vbs', '.vbe', '.js', '.jse', '.mjs', '.cjs',
  '.wsf', '.wsh', '.wsc', '.sct', '.hta', '.msi', '.msp', '.mst', '.msc', '.scr', '.pif', '.cpl', '.dll', '.jar',
  '.reg', '.inf', '.lnk', '.url', '.scf', '.application', '.appref-ms', '.appx', '.appxbundle', '.msix',
  '.msixbundle', '.appinstaller', '.gadget', '.chm', '.hlp', '.settingcontent-ms', '.library-ms', '.search-ms',
  '.diagcab', '.iso', '.img', '.vhd', '.vhdx', '.py', '.pyw', '.pyz', '.pyzw', '.sh', '.xll', '.wll', '.rdp',
  // Linux and macOS
  '.desktop', '.appimage', '.run', '.command', '.app', '.pkg', '.dmg', '.deb', '.rpm', '.bash', '.zsh', '.workflow', '.scpt'
]);

export function isExecutableFile(filePath: string): boolean {
  // Windows ignores trailing dots and spaces ("a.exe." runs a.exe), and
  // "a.exe::$DATA" is another name for the same file.
  const name = path.win32.basename(filePath).replace(/:.*$/, '').replace(/[. ]+$/, '');
  return EXECUTABLE_EXTENSIONS.has(path.extname(name).toLowerCase());
}

// UNC paths (\\server\share) would send the Windows login to that server.
export function isNetworkPath(filePath: string): boolean {
  return /^[\\/]{2}/.test(filePath);
}

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]
] as [string, number][]) {
  blocked.addSubnet(address, prefix, 'ipv4');
}
// Only global unicast (2000::/3) is public; these are the exceptions in it
// that wrap an IPv4 address.
blocked.addSubnet('2001::', 32, 'ipv6');
blocked.addSubnet('2002::', 16, 'ipv6');
const globalUnicast = new net.BlockList();
globalUnicast.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return globalUnicast.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
  return false;
}

// Checked on the address actually used for the connection, so a public name
// that resolves to the local network is refused too.
const publicLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 4);
    const list = addresses as dns.LookupAddress[];
    if (list.length === 0 || list.some((entry) => !isPublicAddress(entry.address))) {
      return callback(new Error(`Refused: ${hostname} is not a public address`), '', 4);
    }
    if (options.all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

export const publicHttpAgent = new http.Agent({ lookup: publicLookup });
export const publicHttpsAgent = new https.Agent({ lookup: publicLookup });

// A literal IP never goes through the lookup above.
export function isPublicUrl(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return net.isIP(host) === 0 || isPublicAddress(host);
}

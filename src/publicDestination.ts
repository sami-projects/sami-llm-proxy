// Проверка исходящего адреса общая для HTTP-запросов и туннелей CONNECT.
import dns from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

function subnets(cidrs: string[]): BlockList {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [address, bits] = cidr.split('/');
    list.addSubnet(address, Number(bits), isIP(address) === 6 ? 'ipv6' : 'ipv4');
  }
  return list;
}

// Специальные назначения IANA и multicast недоступны через публичный прокси.
const nonPublicIPv4 = subnets([
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
]);
const nonPublicIPv6 = subnets(['2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20']);
const globalIPv6 = subnets(['2000::/3']);
const ipv4OrMapped = subnets(['0.0.0.0/0']);
const publicExceptions = subnets([
  '192.0.0.9/32', '192.0.0.10/32', '2001:1::1/128', '2001:1::2/128', '2001:1::3/128',
  '2001:3::/32', '2001:4:112::/48', '2001:20::/28', '2001:30::/28',
]);

function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (!version || address.includes('%')) return false;
  const family = version === 6 ? 'ipv6' : 'ipv4';
  if (publicExceptions.check(address, family)) return true;
  // BlockList проверяет IPv4-mapped IPv6 по тем же IPv4-подсетям.
  if (ipv4OrMapped.check(address, family)) return !nonPublicIPv4.check(address, family);
  return globalIPv6.check(address, 'ipv6') && !nonPublicIPv6.check(address, 'ipv6');
}

export const DESTINATION_DENIED = 'ERR_PROXY_DESTINATION_DENIED';

export function isForbiddenLiteral(hostname: string): boolean {
  // Node обходит lookup для числового назначения. Его проверяем до создания сокета.
  return isIP(hostname) !== 0 && !isPublicAddress(hostname);
}

export const lookupPublicDestination: LookupFunction = (hostname, options, callback) => {
  // Проверяем весь ответ резолвера и передаём эти же адреса самому сокету.
  // Семейство и порядок из запроса Node сохраняют обычную логику выбора адреса.
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, '', 0);
      return;
    }
    if (addresses.length === 0 || addresses.some(({ address, family }) =>
      isIP(address) !== family || !isPublicAddress(address))) {
      const denied = Object.assign(new Error('Destination address is not public'), { code: DESTINATION_DENIED });
      callback(denied, '', 0);
      return;
    }
    if (options.all) {
      callback(null, addresses);
    } else {
      const { address, family } = addresses[0];
      callback(null, address, family);
    }
  });
};

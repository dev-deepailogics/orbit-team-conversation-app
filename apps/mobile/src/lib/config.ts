// Your machine's LAN IP, reachable from physical devices on the same Wi-Fi (and from emulators/simulators).
// ponytail: changes when the router reassigns it (`ipconfig getifaddr en0`); move to react-native-config when you add staging builds.
// const DEV_SERVER_URL =
//   'https://rqg7k0gf05u8qtuezlq0th9l.169.58.226.210.sslip.io';
// orbit.wondercraftz.com serves /api but not /socket.io (no realtime, everyone shows offline): use zerorbits.com.
const DEV_SERVER_URL = 'https://zerorbits.com';
// const DEV_SERVER_URL = 'http://localhost:4000';
// Same domain as DOMAIN / NEXT_PUBLIC_SERVER_URL in docker-compose.prod.yml.
const PROD_SERVER_URL = 'https://zerorbits.com';

export const SERVER_URL = __DEV__ ? DEV_SERVER_URL : PROD_SERVER_URL;

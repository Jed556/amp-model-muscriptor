// Run explicitly once, away from a release or CI job. Never log the private key.
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
writeFileSync('.amp-model-signing.pem', privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 });
writeFileSync('.amp-model-signing.pub', raw.toString('base64') + '\n', { flag: 'wx' });
console.log('Wrote .amp-model-signing.pem (private) and .amp-model-signing.pub (public).');

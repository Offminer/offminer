// Records a deployment in web/assets/js/deployments.js so the site finds the contracts.
//   node tools/set-deployment.js <robinhood|local> <OffMiner address> <OFFM address> [deploy block]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [net, miner, offm, block = '0'] = process.argv.slice(2);
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
if (!['robinhood', 'local'].includes(net) || !isAddr(miner) || !isAddr(offm)) {
  console.error('usage: node tools/set-deployment.js <robinhood|local> <OffMiner> <OFFM> [block]');
  process.exit(1);
}

const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'web/assets/js/deployments.js');
const text = readFileSync(file, 'utf8');
const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
json[net] = { miner, offm, block: Number(block) };
writeFileSync(
  file,
  `// Contract addresses per network. Written by tools/set-deployment.js; empty means not deployed.\nexport default ${JSON.stringify(json, null, 2)};\n`,
);
console.log(`deployments.${net} =`, json[net]);

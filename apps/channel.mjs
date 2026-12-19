// Stage an immutable pair of release files, then replace the signed index last.
// To publish, serve the staged directory under /static/apps/ on mcp.kuky.solutions.
import {readFileSync, writeFileSync, mkdirSync, renameSync} from 'node:fs';
import {createHash, createPrivateKey, createPublicKey, sign, verify} from 'node:crypto';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
const base = dirname(fileURLToPath(import.meta.url));
const version = readFileSync(join(base,'Cargo.toml'),'utf8').match(/^version = "(\d+\.\d+\.\d+)"$/m)[1];
const source = join(base,'../dist/apps');
const stage = join(base,'../dist/app-channel');
const key = createPrivateKey(readFileSync(process.env.KL_SIGNING_KEY || join(homedir(),'kukylink-release-keys/update-ed25519.pem')));
const pub = createPublicKey(key);
if (pub.asymmetricKeyType !== 'ed25519' || !pub.export({type:'spki',format:'der'}).subarray(-32).equals(readFileSync(join(base,'assets/update.pub')))) throw Error('Chave incorreta');
const manifest = {product:'kukylink-gui',version};
mkdirSync(stage,{recursive:true});
for (const [platform,name] of Object.entries({android:`kukylink-android-${version}.apk`, windows:`kukylink-setup-${version}.exe`})) {
    const file = readFileSync(join(source,name));
    if (!file.length || file.length > 100*1024*1024) throw Error(name);
    manifest[platform] = {size:file.length,sha256:createHash('sha256').update(file).digest('hex')};
    writeFileSync(join(stage,name),file);
}
const payload=JSON.stringify(manifest);
const signature=sign(null,Buffer.from(payload),key);
if (!verify(null,Buffer.from(payload),pub,signature)) throw Error('Assinatura inválida');
writeFileSync(join(stage,'channel.tmp'),JSON.stringify({payload,signature:signature.toString('hex')}));
renameSync(join(stage,'channel.tmp'),join(stage,'channel.json'));
console.log('Canal preparado em',stage);

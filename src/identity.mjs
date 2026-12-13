import {createPublicKey,verify,createHash,randomBytes} from 'node:crypto';
const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function decode58(s){if(typeof s!=='string'||!s.length||s.length>100)throw Error('Invalid base58');let n=0n;for(const c of s){const i=alphabet.indexOf(c);if(i<0)throw Error('Invalid base58');n=n*58n+BigInt(i)}const hex=n.toString(16);const tail=n?Buffer.from(hex.length%2?'0'+hex:hex,'hex'):Buffer.alloc(0);return Buffer.concat([Buffer.alloc(s.match(/^1*/)[0].length),tail])}
export function encode58(b){let n=BigInt('0x'+(Buffer.from(b).toString('hex')||'0'));let s='';while(n){s=alphabet[Number(n%58n)]+s;n/=58n}let i=0;while(i<b.length&&b[i]===0)i++;return '1'.repeat(i)+s}
export function walletOK(w){try{return decode58(w).length===32}catch{return false}}
export function verifyWallet(wallet,message,signature){try{const key=decode58(wallet);const sig=Buffer.from(signature,'base64');if(key.length!==32||sig.length!==64)return false;const pub=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),key]),format:'der',type:'spki'});return verify(null,Buffer.from(message),pub,sig)}catch{return false}}
export const digest=s=>createHash('sha256').update(s).digest('hex');
export const secret=()=>randomBytes(32).toString('hex');

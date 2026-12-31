'use strict';
const crypto = require('crypto');
const { ENCRYPTION_KEY } = require('../config');
const KEY = crypto.createHash('sha256').update(ENCRYPTION_KEY,'utf8').digest();
function encryptSecret(value) {
 if (typeof value !== 'string' || !value) throw new Error('Secret must be a non-empty string');
 const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',KEY,iv);
 const ciphertext=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
 return [iv.toString('base64'),cipher.getAuthTag().toString('base64'),ciphertext.toString('base64')].join(':');
}
function decryptSecret(payload) {
 const parts=String(payload).split(':'); if(parts.length!==3) throw new Error('Invalid encrypted secret');
 const [iv,tag,data]=parts.map(x=>Buffer.from(x,'base64'));
 const decipher=crypto.createDecipheriv('aes-256-gcm',KEY,iv); decipher.setAuthTag(tag);
 return Buffer.concat([decipher.update(data),decipher.final()]).toString('utf8');
}
module.exports={encryptSecret,decryptSecret};
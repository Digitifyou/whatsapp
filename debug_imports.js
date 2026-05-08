import * as baileys from '@whiskeysockets/baileys';
console.log('Keys:', Object.keys(baileys));
console.log('Default type:', typeof baileys.default);
console.log('useMultiFileAuthState type:', typeof baileys.useMultiFileAuthState);
if (baileys.default && typeof baileys.default === 'function') {
    console.log('Default is a function (likely makeWASocket)');
}

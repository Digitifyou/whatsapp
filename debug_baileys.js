(async () => {
    const baileys = await import('baileys');
    console.log('Keys:', Object.keys(baileys));
    console.log('Default keys:', baileys.default ? Object.keys(baileys.default) : 'No default');
    console.log('useMultiFileAuthState type:', typeof baileys.useMultiFileAuthState);
    console.log('default.useMultiFileAuthState type:', baileys.default ? typeof baileys.default.useMultiFileAuthState : 'No default');
})();

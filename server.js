const express = require('express');
const qrcode = require('qrcode');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { Client, LocalAuth } = require('whatsapp-web.js');

// --- CONFIGURATION ---
const PORT = process.env.PORT || 3001;
const SESSIONS_DIR = path.join(__dirname, 'sessions');

if (!fs.existsSync(SESSIONS_DIR)) {
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Multi-tenant storage
const clients = new Map();
const webhooks = new Map(); // tenantId -> webhookUrl
const logs = new Map();     // tenantId -> Array of logs
const stats = new Map();    // tenantId -> { sent: 0, received: 0, errors: 0 }

/**
 * Initialize or retrieve a WhatsApp client for a tenant
 */
async function getClient(tenantId) {
    if (clients.has(tenantId)) return clients.get(tenantId);

    if (!logs.has(tenantId)) logs.set(tenantId, []);
    if (!stats.has(tenantId)) stats.set(tenantId, { sent: 0, received: 0, errors: 0 });

    const updateStats = (key) => {
        const s = stats.get(tenantId);
        s[key]++;
    };

    const addLog = (type, data) => {
        const tenantLogs = logs.get(tenantId);
        tenantLogs.unshift({ timestamp: new Date(), type, ...data });
        if (tenantLogs.length > 100) tenantLogs.pop();
    };

    const client = new Client({
        authStrategy: new LocalAuth({
            clientId: `tenant_${tenantId}`,
            dataPath: SESSIONS_DIR
        }),
        puppeteer: {
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        }
    });

    const session = { client, qr: null, status: 'INITIALIZING', tenantId };
    clients.set(tenantId, session);

    client.on('qr', async (qr) => {
        session.qr = await qrcode.toDataURL(qr);
        session.status = 'WAITING_FOR_QR';
        addLog('SYSTEM', { message: 'QR Code Generated' });
    });

    client.on('ready', () => {
        session.status = 'CONNECTED';
        session.qr = null;
        addLog('SYSTEM', { message: 'WhatsApp Connected' });
    });

    client.on('message', async (msg) => {
        if (msg.from === 'status@broadcast' || msg.isGroupMsg) return;

        updateStats('received');
        addLog('INCOMING', { from: msg.from, body: msg.body });

        const webhookUrl = webhooks.get(tenantId) || 'http://localhost:8000/api/whatsapp_webhook.php';
        
        try {
            await fetch(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    event: 'message.created',
                    tenantId: tenantId,
                    message: {
                        id: msg.id._serialized,
                        from: msg.from,
                        body: msg.body,
                        timestamp: msg.timestamp
                    }
                })
            });
            addLog('WEBHOOK', { message: 'Dispatched message.created' });
        } catch (err) {
            addLog('ERROR', { message: 'Webhook failed', details: err.message });
        }
    });

    client.on('message_ack', async (msg, ack) => {
        // ack: 1 (Sent), 2 (Delivered), 3 (Read)
        const events = { 1: 'sent', 2: 'delivered', 3: 'read' };
        const eventName = events[ack] || 'updated';
        
        const webhookUrl = webhooks.get(tenantId);
        if (webhookUrl) {
            fetch(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    event: `message.${eventName}`,
                    tenantId: tenantId,
                    messageId: msg.id._serialized,
                    ack
                })
            }).catch(() => {});
        }
    });

    client.on('auth_failure', (msg) => {
        updateStats('errors');
        session.status = 'DISCONNECTED';
        addLog('ERROR', { message: 'Auth Failure', details: msg });
        clients.delete(tenantId);
    });

    client.on('disconnected', (reason) => {
        session.status = 'DISCONNECTED';
        addLog('SYSTEM', { message: 'Disconnected', reason });
        clients.delete(tenantId);
    });

    client.initialize().catch(err => {
        updateStats('errors');
        addLog('ERROR', { message: 'Init failed', details: err.message });
        clients.delete(tenantId);
    });

    return session;
}

// --- API ROUTES ---

app.get('/api/sessions', (req, res) => {
    const sessionList = Array.from(clients.values()).map(s => ({
        tenantId: s.tenantId,
        status: s.status,
        hasQr: !!s.qr,
        stats: stats.get(s.tenantId)
    }));
    res.json(sessionList);
});

app.get('/api/:tenantId/status', async (req, res) => {
    const { tenantId } = req.params;
    let session = clients.get(tenantId);

    if (!session) {
        try {
            session = await getClient(tenantId);
        } catch (err) {
            return res.status(500).json({ status: 'ERROR', error: err.message });
        }
    }

    res.json({
        tenantId,
        status: session.status,
        qr: session.qr,
        webhookUrl: webhooks.get(tenantId) || 'http://localhost:8000/api/whatsapp_webhook.php',
        logs: logs.get(tenantId) || [],
        stats: stats.get(tenantId)
    });
});


app.get('/api/:tenantId/chats', async (req, res) => {
    const { tenantId } = req.params;
    const session = clients.get(tenantId);
    if (!session || session.status !== 'CONNECTED') {
        return res.status(400).json({ error: 'WhatsApp not connected' });
    }

    try {
        const chats = await session.client.getChats();
        const simplifiedChats = chats.map(c => ({
            id: c.id._serialized,
            name: c.name,
            unreadCount: c.unreadCount,
            timestamp: c.timestamp,
            lastMessage: c.lastMessage ? { body: c.lastMessage.body, fromMe: c.lastMessage.fromMe } : null
        }));
        res.json(simplifiedChats);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch chats', details: err.message });
    }
});

app.get('/api/:tenantId/chats/:chatId/messages', async (req, res) => {
    const { tenantId, chatId } = req.params;
    const session = clients.get(tenantId);
    if (!session || session.status !== 'CONNECTED') {
        return res.status(400).json({ error: 'WhatsApp not connected' });
    }

    try {
        const chat = await session.client.getChatById(chatId);
        const messages = await chat.fetchMessages({ limit: 50 });
        const simplifiedMessages = messages.map(m => ({
            id: m.id._serialized,
            body: m.body,
            from: m.from,
            to: m.to,
            fromMe: m.fromMe,
            timestamp: m.timestamp,
            type: m.type,
            hasMedia: m.hasMedia
        }));
        res.json(simplifiedMessages);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch messages', details: err.message });
    }
});

app.get('/api/:tenantId/contacts', async (req, res) => {
    const { tenantId } = req.params;
    const session = clients.get(tenantId);
    if (!session || session.status !== 'CONNECTED') {
        return res.status(400).json({ error: 'WhatsApp not connected' });
    }

    try {
        const contacts = await session.client.getContacts();
        const simplifiedContacts = contacts.filter(c => c.isMyContact).map(c => ({
            id: c.id._serialized,
            name: c.name,
            number: c.number,
            isGroup: c.isGroup
        }));
        res.json(simplifiedContacts);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch contacts', details: err.message });
    }
});

app.post('/api/:tenantId/webhook', (req, res) => {
    const { tenantId } = req.params;
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL is required' });
    webhooks.set(tenantId, url);
    res.json({ success: true, webhookUrl: url });
});

app.post('/api/:tenantId/send', async (req, res) => {
    const { tenantId } = req.params;
    const { number, message } = req.body;

    if (!number || !message) {
        return res.status(400).json({ error: 'Number and message are required' });
    }

    const session = clients.get(tenantId);
    if (!session || session.status !== 'CONNECTED') {
        return res.status(400).json({ error: 'WhatsApp not connected for this tenant' });
    }

    try {
        let formattedNumber = number.replace(/\D/g, '');
        if (!formattedNumber.includes('@')) {
            formattedNumber += '@c.us';
        }

        await session.client.sendMessage(formattedNumber, message);
        
        const updateStats = (key) => {
            const s = stats.get(tenantId);
            if (s) s[key]++;
        };
        const addLog = (type, data) => {
            const tenantLogs = logs.get(tenantId);
            if (tenantLogs) {
                tenantLogs.unshift({ timestamp: new Date(), type, ...data });
                if (tenantLogs.length > 100) tenantLogs.pop();
            }
        };

        updateStats('sent');
        addLog('OUTGOING', { to: formattedNumber, body: message });

        res.json({ success: true, message: 'Message sent' });
    } catch (err) {
        res.status(500).json({ error: 'Failed to send message', details: err.message });
    }
});

app.post('/api/:tenantId/broadcast', async (req, res) => {
    const { tenantId } = req.params;
    const { contacts, message, delay = 3000 } = req.body; // contacts is array of numbers

    if (!contacts || !Array.isArray(contacts) || !message) {
        return res.status(400).json({ error: 'Contacts array and message are required' });
    }

    const session = clients.get(tenantId);
    if (!session || session.status !== 'CONNECTED') {
        return res.status(400).json({ error: 'WhatsApp not connected' });
    }

    res.json({ success: true, message: `Broadcast started for ${contacts.length} contacts` });

    // Background process
    for (const number of contacts) {
        try {
            let formattedNumber = number.replace(/\D/g, '');
            if (!formattedNumber.includes('@')) formattedNumber += '@c.us';
            
            await session.client.sendMessage(formattedNumber, message);
            
            const s = stats.get(tenantId);
            if (s) s.sent++;
            
            const tenantLogs = logs.get(tenantId);
            if (tenantLogs) {
                tenantLogs.unshift({ timestamp: new Date(), type: 'BROADCAST', to: formattedNumber, body: message });
                if (tenantLogs.length > 100) tenantLogs.pop();
            }

            // Random delay to mimic human behavior (optional refinement)
            await new Promise(r => setTimeout(r, delay + Math.random() * 1000));
        } catch (err) {
            console.error(`Broadcast failed for ${number}:`, err.message);
        }
    }
});



app.post('/api/:tenantId/logout', async (req, res) => {
    const { tenantId } = req.params;
    const session = clients.get(tenantId);

    if (session) {
        try {
            await session.client.logout();
            await session.client.destroy();
        } catch (e) {
            console.error(`[ERR] Logout error for ${tenantId}:`, e);
        }
        
        // LocalAuth stores sessions in SESSIONS_DIR/session-tenant_{tenantId}
        const sessionPath = path.join(SESSIONS_DIR, `session-tenant_${tenantId}`);
        if (fs.existsSync(sessionPath)) {
            try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (e) {}
        }

        clients.delete(tenantId);
        res.json({ success: true });
    } else {
        // Even if not in memory, try to clean up the directory
        const sessionPath = path.join(SESSIONS_DIR, `session-tenant_${tenantId}`);
        if (fs.existsSync(sessionPath)) {
            try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (e) {}
        }
        res.json({ success: true, message: 'Session cleaned up' });
    }
});

app.listen(PORT, () => {
    console.log(`[API] WhatsApp Gateway (Standalone wweb.js) running on port ${PORT}`);
});



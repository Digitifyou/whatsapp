document.addEventListener('alpine:init', () => {
    Alpine.data('gatewayApp', () => ({
        sessions: [],
        selectedId: null,
        activeTab: 'dashboard',
        statusData: { status: 'NONE', qr: null, webhookUrl: '', logs: [], stats: { sent: 0, received: 0, errors: 0 } },
        showAddModal: false,
        newTenantId: '',
        testMsg: { number: '', body: '' },
        curlSnippet: '',
        chats: [],
        messages: [],
        contacts: [],
        contactSearch: '',
        selectedChatId: null,
        currentChatName: '',
        replyText: '',
        campaign: { rawList: '', message: '', delay: 3000 },
        pollInterval: null,

        get filteredContacts() {
            if (!this.contactSearch) return this.contacts;
            const s = this.contactSearch.toLowerCase();
            return this.contacts.filter(c => (c.name || '').toLowerCase().includes(s) || c.number.includes(s));
        },

        init() {
            this.fetchSessions();
            setInterval(() => {
                this.fetchSessions();
                if (this.selectedId) {
                    if (this.activeTab === 'inbox') this.fetchChats();
                    if (this.activeTab === 'contacts' && this.contacts.length === 0) this.fetchContacts();
                }
            }, 5000);
        },

        async fetchSessions() {
            try {
                const res = await fetch('/api/sessions');
                this.sessions = await res.json();
            } catch (e) {
                console.error('Failed to fetch sessions');
            }
        },

        async selectSession(id) {
            this.selectedId = id;
            this.activeTab = 'dashboard';
            this.selectedChatId = null;
            this.messages = [];
            this.contacts = [];
            this.updateCurlSnippet();
            if (this.pollInterval) clearInterval(this.pollInterval);
            this.fetchStatus();
            this.pollInterval = setInterval(() => {
                this.fetchStatus();
                if (this.activeTab === 'inbox' && this.selectedChatId) this.fetchMessages(this.selectedChatId);
            }, 3000);
        },

        async fetchStatus() {
            if (!this.selectedId) return;
            try {
                const res = await fetch(`/api/${this.selectedId}/status`);
                this.statusData = await res.json();
            } catch (e) {
                console.error('Status fetch failed');
            }
        },

        async fetchChats() {
            if (!this.selectedId) return;
            try {
                const res = await fetch(`/api/${this.selectedId}/chats`);
                this.chats = await res.json();
            } catch (e) {
                console.error('Chats fetch failed');
            }
        },

        async fetchContacts() {
            if (!this.selectedId) return;
            try {
                const res = await fetch(`/api/${this.selectedId}/contacts`);
                this.contacts = await res.json();
            } catch (e) {
                console.error('Contacts fetch failed');
            }
        },

        async selectChat(chat) {
            this.selectedChatId = chat.id;
            this.currentChatName = chat.name || chat.id;
            this.messages = [];
            this.fetchMessages(chat.id);
        },

        async startChatFromContact(contact) {
            this.activeTab = 'inbox';
            this.selectedChatId = contact.id;
            this.currentChatName = contact.name || contact.number;
            this.fetchMessages(contact.id);
        },

        async launchCampaign() {
            const numbers = this.campaign.rawList.split('\n').map(n => n.trim()).filter(n => n);
            if (numbers.length === 0 || !this.campaign.message) return;
            
            if (!confirm(`Launch broadcast to ${numbers.length} contacts?`)) return;

            try {
                const res = await fetch(`/api/${this.selectedId}/broadcast`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contacts: numbers,
                        message: this.campaign.message,
                        delay: parseInt(this.campaign.delay)
                    })
                });
                const data = await res.json();
                if (data.success) {
                    alert('Campaign launched in background');
                    this.activeTab = 'logs';
                }
            } catch (e) {
                alert('Campaign failed');
            }
        },

        async sendReply() {
            if (!this.replyText.trim() || !this.selectedChatId) return;
            const body = this.replyText;
            const chatId = this.selectedChatId;
            this.replyText = '';
            
            try {
                await fetch(`/api/${this.selectedId}/send`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ number: chatId, message: body })
                });
                this.fetchMessages(chatId);
            } catch (e) {
                alert('Failed to send reply');
            }
        },

        formatTime(ts) {
            if (!ts) return '';
            const date = (typeof ts === 'number') ? new Date(ts * 1000) : new Date(ts);
            return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        },

        updateCurlSnippet() {
            if (!this.selectedId) {
                this.curlSnippet = '';
                return;
            }
            this.curlSnippet = `curl -X POST http://localhost:3001/api/${this.selectedId}/send \\\n  -H "Content-Type: application/json" \\\n  -d '{"number": "NUMBER", "message": "Hello!"}'`;
        },

        async updateWebhook() {
            try {
                const res = await fetch(`/api/${this.selectedId}/webhook`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ url: this.statusData.webhookUrl })
                });
                const data = await res.json();
                if (data.success) alert('Webhook updated');
            } catch (e) {
                alert('Failed to update webhook');
            }
        },

        async addTenant() {
            if (!this.newTenantId) return;
            this.selectSession(this.newTenantId);
            this.showAddModal = false;
            this.newTenantId = '';
        },

        async sendTest() {
            if (!this.testMsg.number || !this.testMsg.body) {
                alert('Fill all fields');
                return;
            }
            try {
                const res = await fetch(`/api/${this.selectedId}/send`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        number: this.testMsg.number,
                        message: this.testMsg.body
                    })
                });
                const data = await res.json();
                if (data.success) {
                    this.testMsg.body = '';
                    this.fetchStatus();
                } else {
                    alert('Error: ' + data.error);
                }
            } catch (e) {
                alert('Connection failure');
            }
        },

        async logout(id) {
            if (!confirm(`Logout ${id}?`)) return;
            try {
                await fetch(`/api/${id}/logout`, { method: 'POST' });
                this.selectedId = null;
                if (this.pollInterval) clearInterval(this.pollInterval);
                this.fetchSessions();
            } catch (e) {
                alert('Logout failed');
            }
        }


    }));
});


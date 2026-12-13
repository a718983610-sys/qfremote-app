const { createClient } = require('../sdk');
const c = createClient({ baseUrl: process.env.QF_BASE || 'https://app.qfremote.top', apiKey: process.env.QF_API_KEY });
c.listKeys().then(r => console.log(r.status, JSON.stringify(r.json)));

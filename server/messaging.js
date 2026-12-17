import crypto from 'node:crypto';

/**
 * Messaging provider interface: send({ channel: 'sms' | 'whatsapp', to: '+9198...', body }) -> { ref }
 * Throw on failure; the notifier retries.
 *
 *   mock   - prints messages to the server log (default; nothing leaves the machine)
 *   twilio - real SMS and WhatsApp through Twilio's REST API
 *
 * Other providers (MSG91, Gupshup, Meta WhatsApp Cloud API, ...) only need a send() like these.
 */
export function mockProvider({ log = console.log } = {}) {
  return {
    name: 'mock',
    async send({ channel, to, body }) {
      log(`[messaging:mock] ${channel.toUpperCase()} to ${to}: ${body}`);
      return { ref: `mock_${crypto.randomBytes(6).toString('hex')}` };
    },
  };
}

/**
 * Twilio. WhatsApp note: messages a business starts outside a 24-hour customer conversation must use a
 * template approved by Meta. Create one in Twilio (Content Template Builder) with variables
 * {{1}} = food court, {{2}} = order number, {{3}} = stalls, and set TWILIO_WHATSAPP_READY_CONTENT_SID.
 * Without it the plain text body is sent, which works in the Twilio sandbox and inside a 24-hour window.
 */
export function twilioProvider({ accountSid, authToken, smsFrom, whatsappFrom, whatsappReadyContentSid, fetchImpl = fetch }) {
  if (!accountSid || !authToken) throw new Error('Twilio needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN');
  if (!smsFrom && !whatsappFrom) throw new Error('Twilio needs TWILIO_SMS_FROM and/or TWILIO_WHATSAPP_FROM');
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
  const authHeader = 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');

  return {
    name: 'twilio',
    async send({ channel, to, body, template }) {
      const form = new URLSearchParams();
      if (channel === 'whatsapp') {
        if (!whatsappFrom) throw new Error('WhatsApp is not configured (TWILIO_WHATSAPP_FROM)');
        form.set('From', `whatsapp:${whatsappFrom}`);
        form.set('To', `whatsapp:${to}`);
        if (template?.event === 'ready' && whatsappReadyContentSid) {
          form.set('ContentSid', whatsappReadyContentSid);
          form.set('ContentVariables', JSON.stringify(template.variables));
        } else form.set('Body', body);
      } else {
        if (!smsFrom) throw new Error('SMS is not configured (TWILIO_SMS_FROM)');
        form.set('From', smsFrom);
        form.set('To', to);
        form.set('Body', body);
      }
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`Twilio ${res.status}: ${data.message || 'request failed'}`);
      return { ref: data.sid || '' };
    },
  };
}

export function getMessagingProvider(config) {
  if (config.notifyProvider === 'mock') return mockProvider();
  if (config.notifyProvider === 'twilio') return twilioProvider(config.twilio);
  throw new Error(`Unknown NOTIFY_PROVIDER "${config.notifyProvider}"`);
}

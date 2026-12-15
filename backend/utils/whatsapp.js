// WhatsApp Business Cloud API client (Meta Graph API)
// Docs: https://developers.facebook.com/docs/whatsapp/cloud-api
//
// Required env vars:
//   WHATSAPP_ACCESS_TOKEN   - permanent system-user token with whatsapp_business_messaging
//   WHATSAPP_PHONE_NUMBER_ID - the WABA phone number ID (not the phone number itself)
// Optional:
//   WHATSAPP_API_VERSION    - default v21.0
//   WHATSAPP_TEMPLATE_NAME  - approved template name. When set, sends a template
//                             message (required for business-initiated chats outside
//                             the 24h customer service window). Template body should
//                             have 3 variables in order: {{1}} recipient display name,
//                             {{2}} occasion + date, {{3}} store name.
//   WHATSAPP_TEMPLATE_LANG  - default en_US

const axios = require('axios');

function isConfigured() {
  return Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

// Stored as "+91XXXXXXXXXX" -> Meta wants "91XXXXXXXXXX" (no +)
function normalizePhone(phone) {
  return String(phone || '').replace(/[^\d]/g, '');
}

/**
 * @param {object} args
 * @param {string} args.to        - recipient phone, any format
 * @param {string} args.text      - free-form message body
 * @param {string[]} [args.templateParams] - body variables when using a template
 * @returns {Promise<{configured:boolean, success?:boolean, messageId?:string, error?:string}>}
 */
async function sendWhatsAppMessage({ to, text, templateParams }) {
  if (!isConfigured()) {
    return { configured: false, success: false, error: 'WhatsApp API is not configured' };
  }

  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const version = process.env.WHATSAPP_API_VERSION || 'v21.0';
  const url = `https://graph.facebook.com/${version}/${phoneNumberId}/messages`;

  const toNumber = normalizePhone(to);
  if (!toNumber) {
    return { configured: true, success: false, error: 'Invalid recipient phone number' };
  }

  let payload;
  const templateName = process.env.WHATSAPP_TEMPLATE_NAME;

  if (templateName) {
    const params = (templateParams && templateParams.length ? templateParams : [text])
      .map((p) => ({ type: 'text', text: String(p).slice(0, 1024) }));
    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: toNumber,
      type: 'template',
      template: {
        name: templateName,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANG || 'en_US' },
        components: [{ type: 'body', parameters: params }],
      },
    };
  } else {
    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: toNumber,
      type: 'text',
      text: { preview_url: false, body: String(text).slice(0, 4096) },
    };
  }

  try {
    const response = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      timeout: 20000,
    });
    return {
      configured: true,
      success: true,
      messageId: response.data?.messages?.[0]?.id || null,
    };
  } catch (error) {
    const metaError = error.response?.data?.error;
    const detail = metaError
      ? `${metaError.code || ''} ${metaError.message || ''} ${(metaError.error_data?.details || '')}`.trim()
      : error.message;
    return { configured: true, success: false, error: detail };
  }
}

module.exports = { sendWhatsAppMessage, isConfigured, normalizePhone };

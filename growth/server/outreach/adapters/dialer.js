// Power dialer adapter. With Twilio credentials it places real calls through
// Twilio's REST API. Without them it refuses: a made-up call result is worse than none.
import { config } from '../config.js';

export const dialerProvider = () => (config.twilio.accountSid && config.twilio.authToken && config.twilio.fromNumber ? 'twilio' : 'off');

export async function placeCall({ to, bridgeTo }) {
  if (dialerProvider() === 'twilio') {
    const { accountSid, authToken, fromNumber } = config.twilio;
    // Connect the prospect, then bridge to the rep's own phone.
    const twiml = bridgeTo ? `<Response><Dial>${bridgeTo}</Dial></Response>` : '<Response><Say>Connecting your call.</Say><Pause length="30"/></Response>';
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls.json`, {
      method: 'POST',
      headers: { authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: to, From: fromNumber, Twiml: twiml, MachineDetection: 'Enable' }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.message || `Twilio error ${res.status}`);
    return { provider: 'twilio', status: body.status, sid: body.sid };
  }
  throw Object.assign(new Error('Calling needs a phone service, and none is connected'), { status: 400 });
}

// Optional on purpose: the app runs in simulate mode before Twilio is set up.
declare namespace Cloudflare {
  interface Env {
    TWILIO_ACCOUNT_SID?: string
    TWILIO_AUTH_TOKEN?: string
  }
}
interface Env {
  TWILIO_ACCOUNT_SID?: string
  TWILIO_AUTH_TOKEN?: string
}

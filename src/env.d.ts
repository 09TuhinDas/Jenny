// Optional on purpose: the app runs in simulate mode before these are set up.
interface OptionalSecrets {
  TWILIO_ACCOUNT_SID?: string
  TWILIO_AUTH_TOKEN?: string
  GROQ_API_KEY?: string
  RESEND_API_KEY?: string
  ADMIN_EMAIL?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  TOKEN_ENC_KEY?: string
}
declare namespace Cloudflare {
  interface Env extends OptionalSecrets {}
}
interface Env extends OptionalSecrets {}

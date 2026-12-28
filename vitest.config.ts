import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          ADMIN_PASSWORD: 'test-password',
          SESSION_SECRET: 'test-session-secret',
          SIMULATE: 'false',
          TWILIO_ACCOUNT_SID: 'ACtest',
          TWILIO_AUTH_TOKEN: '12345',
          APP_URL: 'https://app.test',
          GROQ_API_KEY: 'test-groq',
          RESEND_API_KEY: 'test-resend',
          ADMIN_EMAIL: 'admin@example.com',
          GOOGLE_CLIENT_ID: 'test-google',
          GOOGLE_CLIENT_SECRET: 'test-google-secret',
          TOKEN_ENC_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
          TEST_MIGRATIONS: await readD1Migrations('./migrations'),
        },
      },
    })),
  ],
})

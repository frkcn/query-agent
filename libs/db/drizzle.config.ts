import { defineConfig } from 'drizzle-kit'

/** Migrations run as qa_owner (owner of every object). Never `drizzle-kit push`. */
export default defineConfig({
  dialect: 'postgresql',
  schema: ['./src/schema/auth.ts', './src/schema/app.ts'],
  out: './migrations',
  dbCredentials: { url: process.env.DATABASE_URL_OWNER ?? '' },
})

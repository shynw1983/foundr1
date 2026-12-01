import { neon, neonConfig } from "@neondatabase/serverless";
import { instrumentNeonFetch } from "./foundr1-traffic-diagnostics";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set.");
}

neonConfig.fetchFunction = instrumentNeonFetch(neonConfig.fetchFunction ?? ((...args: Parameters<typeof fetch>) => fetch(...args)));

export const sql = neon(process.env.DATABASE_URL);

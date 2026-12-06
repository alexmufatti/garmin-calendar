// Login Garmin con token salvati su file: il login vero (sso.garmin.com, soggetto a rate limit)
// si fa solo quando i token mancano o non funzionano più.
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { GarminConnect } from 'garmin-connect';

const TOKEN_DIR = path.resolve(__dirname, '..', '.garmin-tokens');

export async function garminSession(): Promise<GarminConnect> {
  const gc = new GarminConnect({ username: process.env.GARMIN_EMAIL!, password: process.env.GARMIN_PASSWORD! });
  if (fs.existsSync(path.join(TOKEN_DIR, 'oauth1_token.json'))) {
    try {
      gc.loadTokenByFile(TOKEN_DIR);
      await gc.getUserProfile();
      return gc;
    } catch (e) {
      console.warn(`token salvati non validi, rifaccio il login: ${(e as any)?.message ?? e}`);
    }
  }
  await gc.login();
  fs.mkdirSync(TOKEN_DIR, { recursive: true, mode: 0o700 });
  gc.exportTokenToFile(TOKEN_DIR);
  return gc;
}

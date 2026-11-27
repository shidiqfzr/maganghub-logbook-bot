import path from 'node:path';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import { PROJECT_ROOT } from '../src/config.js';

dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

async function main(): Promise<void> {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const pager = await ai.models.list();
  for await (const model of pager) {
    const actions = (model.supportedActions ?? []).join(',');
    if (actions.includes('generateContent') && (model.name ?? '').includes('flash')) {
      console.log(`${model.name} | ${model.displayName ?? ''}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

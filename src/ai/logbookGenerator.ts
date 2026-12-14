import { GoogleGenAI, Type } from '@google/genai';

export interface LogbookEntry {
  uraianAktivitas: string;
  pembelajaran: string;
  kendala: string;
}

export interface LogbookFieldLengths {
  uraianAktivitas: number;
  pembelajaran: number;
  kendala: number;
}

export interface GenerateOptions {
  minChars?: number;
  maxAttempts?: number;
  dateLabel?: string;
}

export interface StructuredGenerator {
  generateJson(prompt: string): Promise<LogbookEntry>;
}

const SYSTEM_INSTRUCTIONS = `Kamu adalah asisten penulisan logbook magang profesional untuk portal Monev MagangHub Kemnaker.
Tugasmu mengubah poin-poin singkat dari peserta magang menjadi 3 kolom logbook dalam Bahasa Indonesia yang rapi, semi-formal, profesional, natural, dan jujur sesuai poin pengguna.

Aturan wajib:
1. Semua 3 kolom (uraianAktivitas, pembelajaran, kendala) HARUS ditulis dalam Bahasa Indonesia yang jelas, mengalir, dan berbentuk paragraf naratif singkat (tanpa bullet markdown, tanpa emoji).
2. SETIAP kolom WAJIB memiliki panjang minimal 200 karakter (idealnya 240 hingga 340 karakter agar aman melewati batas minimum).
3. Jangan mengarang pekerjaan teknis besar yang tidak disebut pengguna. Kembangkan poin pengguna secara realistis dan profesional (misalnya menjelaskan alur kerja, kolaborasi, pengecekan hasil, atau evaluasi).
4. Jika pengguna tidak menyebutkan kendala secara eksplisit, tulis refleksi kendala/tantangan kecil yang wajar secara profesional (misalnya penyesuaian alur kerja, ketelitian verifikasi data/hasil, atau manajemen waktu antar tugas, serta bagaimana hal tersebut dapat diatasi dengan baik) agar tetap jujur dan memenuhi syarat minimal 200 karakter.
5. Gunakan sudut pandang orang pertama yang sopan ("Hari ini saya...", "Melalui kegiatan ini saya mempelajari...", "Kendala yang dihadapi...").`;

const DEFAULT_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-flash-latest',
];

export function isRetriableModelError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /(503|504|429|UNAVAILABLE|DEADLINE_EXCEEDED|RESOURCE_EXHAUSTED|high demand|overloaded|timeout|NOT_FOUND|404)/i.test(
    msg,
  );
}

export class OpenAiStructuredGenerator implements StructuredGenerator {
  constructor(
    private readonly apiKey: string,
    private readonly model = 'gpt-4o-mini',
  ) {}

  async generateJson(prompt: string): Promise<LogbookEntry> {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0.4,
        messages: [
          { role: 'system', content: SYSTEM_INSTRUCTIONS },
          { role: 'user', content: prompt },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'maganghub_logbook_entry',
            strict: true,
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                uraianAktivitas: {
                  type: 'string',
                  description:
                    'Uraian aktivitas magang hari ini dalam Bahasa Indonesia semi-formal, minimal 240 karakter.',
                },
                pembelajaran: {
                  type: 'string',
                  description:
                    'Pembelajaran yang diperoleh dari aktivitas hari ini dalam Bahasa Indonesia semi-formal, minimal 240 karakter.',
                },
                kendala: {
                  type: 'string',
                  description:
                    'Kendala atau tantangan yang dialami beserta cara mengatasinya dalam Bahasa Indonesia semi-formal, minimal 240 karakter.',
                },
              },
              required: ['uraianAktivitas', 'pembelajaran', 'kendala'],
            },
          },
        },
      }),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`OpenAI API error (${response.status}): ${errBody || response.statusText}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) {
      throw new Error(`OpenAI (${this.model}) returned an empty response.`);
    }

    const parsed = JSON.parse(text) as Partial<LogbookEntry>;
    return {
      uraianAktivitas: sanitizeField(parsed.uraianAktivitas),
      pembelajaran: sanitizeField(parsed.pembelajaran),
      kendala: sanitizeField(parsed.kendala),
    };
  }
}

export class GeminiStructuredGenerator implements StructuredGenerator {
  private readonly ai: GoogleGenAI;
  private readonly modelChain: string[];

  constructor(
    apiKey: string,
    primaryModel = 'gemini-3.5-flash-lite',
    fallbackModels: string[] = DEFAULT_FALLBACK_MODELS,
  ) {
    this.ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 20_000 } });
    this.modelChain = Array.from(new Set([primaryModel, ...fallbackModels]));
  }

  async generateJson(prompt: string): Promise<LogbookEntry> {
    let lastError: unknown;

    for (const model of this.modelChain) {
      try {
        const response = await this.ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction: SYSTEM_INSTRUCTIONS,
            temperature: 0.4,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                uraianAktivitas: {
                  type: Type.STRING,
                  description:
                    'Uraian aktivitas magang hari ini dalam Bahasa Indonesia semi-formal, minimal 240 karakter.',
                },
                pembelajaran: {
                  type: Type.STRING,
                  description:
                    'Pembelajaran yang diperoleh dari aktivitas hari ini dalam Bahasa Indonesia semi-formal, minimal 240 karakter.',
                },
                kendala: {
                  type: Type.STRING,
                  description:
                    'Kendala atau tantangan yang dialami beserta cara mengatasinya dalam Bahasa Indonesia semi-formal, minimal 240 karakter.',
                },
              },
              required: ['uraianAktivitas', 'pembelajaran', 'kendala'],
            },
          },
        });

        const text = response.text?.trim();
        if (!text) {
          throw new Error(`Model ${model} returned an empty response.`);
        }

        const parsed = JSON.parse(text) as Partial<LogbookEntry>;
        return {
          uraianAktivitas: sanitizeField(parsed.uraianAktivitas),
          pembelajaran: sanitizeField(parsed.pembelajaran),
          kendala: sanitizeField(parsed.kendala),
        };
      } catch (error) {
        lastError = error;
        if (!isRetriableModelError(error)) {
          throw error;
        }
        console.warn(
          `[Gemini] Model ${model} unavailable, trying next fallback model...`,
        );
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Semua model Gemini sedang sibuk. Silakan coba lagi sebentar lagi.');
  }
}

export function sanitizeField(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

export function getFieldLengths(entry: LogbookEntry): LogbookFieldLengths {
  return {
    uraianAktivitas: entry.uraianAktivitas.trim().length,
    pembelajaran: entry.pembelajaran.trim().length,
    kendala: entry.kendala.trim().length,
  };
}

export function findShortFields(entry: LogbookEntry, minChars: number): Array<{
  field: keyof LogbookEntry;
  label: string;
  length: number;
}> {
  const checks: Array<{ field: keyof LogbookEntry; label: string }> = [
    { field: 'uraianAktivitas', label: 'Uraian Aktivitas' },
    { field: 'pembelajaran', label: 'Pembelajaran yang Diperoleh' },
    { field: 'kendala', label: 'Kendala yang Dialami' },
  ];

  return checks
    .map(({ field, label }) => ({
      field,
      label,
      length: entry[field].trim().length,
    }))
    .filter((item) => item.length < minChars);
}

export class LogbookGenerator {
  constructor(private readonly client: StructuredGenerator) {}

  async generate(rawNotes: string, options: GenerateOptions = {}): Promise<LogbookEntry> {
    const minChars = options.minChars ?? 200;
    const maxAttempts = options.maxAttempts ?? 3;
    const cleanedNotes = rawNotes.trim();

    if (!cleanedNotes) {
      throw new Error('Poin aktivitas tidak boleh kosong.');
    }

    const basePrompt = [
      options.dateLabel ? `Tanggal logbook: ${options.dateLabel}` : null,
      `Poin-poin singkat dari peserta magang:\n${cleanedNotes}`,
      `Pastikan SETIAP dari 3 kolom (uraianAktivitas, pembelajaran, kendala) minimal ${minChars} karakter (targetkan ${minChars + 45}–${minChars + 130} karakter per kolom).`,
    ]
      .filter(Boolean)
      .join('\n\n');

    return this.generateWithLengthGuard(basePrompt, minChars, maxAttempts);
  }

  async refine(
    previousDraft: LogbookEntry,
    editInstructions: string,
    originalNotes: string,
    options: GenerateOptions = {},
  ): Promise<LogbookEntry> {
    const minChars = options.minChars ?? 200;
    const maxAttempts = options.maxAttempts ?? 3;

    const basePrompt = [
      options.dateLabel ? `Tanggal logbook: ${options.dateLabel}` : null,
      `Poin awal peserta magang:\n${originalNotes.trim()}`,
      `Draf sebelumnya:\n- Uraian Aktivitas: ${previousDraft.uraianAktivitas}\n- Pembelajaran: ${previousDraft.pembelajaran}\n- Kendala: ${previousDraft.kendala}`,
      `Permintaan revisi dari peserta magang:\n${editInstructions.trim()}`,
      `Perbarui draf sesuai revisi di atas. Pastikan SETIAP dari 3 kolom tetap minimal ${minChars} karakter (targetkan ${minChars + 45}–${minChars + 130} karakter per kolom).`,
    ]
      .filter(Boolean)
      .join('\n\n');

    return this.generateWithLengthGuard(basePrompt, minChars, maxAttempts);
  }

  private async generateWithLengthGuard(
    basePrompt: string,
    minChars: number,
    maxAttempts: number,
  ): Promise<LogbookEntry> {
    let prompt = basePrompt;
    let lastEntry: LogbookEntry | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const raw = await this.client.generateJson(prompt);
      const entry: LogbookEntry = {
        uraianAktivitas: sanitizeField(raw.uraianAktivitas),
        pembelajaran: sanitizeField(raw.pembelajaran),
        kendala: sanitizeField(raw.kendala),
      };
      lastEntry = entry;

      const shortFields = findShortFields(entry, minChars);
      if (shortFields.length === 0) {
        return entry;
      }

      const feedback = shortFields
        .map(
          (f) =>
            `- ${f.label} saat ini baru ${f.length} karakter (kurang dari minimum ${minChars} karakter). Perpanjang menjadi minimal ${minChars + 40} karakter.`,
        )
        .join('\n');

      prompt = `${basePrompt}\n\nPERBAIKAN WAJIB (percobaan ${attempt + 1}):\n${feedback}\n\nHasil sebelumnya:\n${JSON.stringify(entry, null, 2)}`;
    }

    const remaining = lastEntry ? findShortFields(lastEntry, minChars) : [];
    const detail = remaining.map((f) => `${f.label} (${f.length}/${minChars})`).join(', ');
    throw new Error(
      `Gagal menghasilkan logbook yang memenuhi syarat minimal ${minChars} karakter setelah ${maxAttempts} percobaan. Kolom kurang panjang: ${detail}`,
    );
  }
}

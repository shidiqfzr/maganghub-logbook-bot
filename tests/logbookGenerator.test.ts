import { describe, expect, it, vi } from 'vitest';
import {
  findShortFields,
  getFieldLengths,
  LogbookGenerator,
  type LogbookEntry,
  type StructuredGenerator,
} from '../src/ai/logbookGenerator.js';

const validEntry: LogbookEntry = {
  uraianAktivitas:
    'Hari ini saya mengerjakan integrasi endpoint autentikasi pengguna pada aplikasi web serta melakukan pengujian respons API bersama tim pengembang untuk memastikan alur login berjalan stabil.',
  pembelajaran:
    'Melalui kegiatan ini saya mempelajari cara mengelola token sesi dengan aman, memahami struktur validasi request pada backend, serta menerapkan praktik debugging API yang lebih terstruktur.',
  kendala:
    'Kendala yang dihadapi adalah sempat muncul error konfigurasi CORS saat pengujian dari lingkungan lokal, namun hal tersebut berhasil diatasi setelah menyesuaikan daftar origin yang diizinkan pada server.',
};

describe('LogbookGenerator', () => {
  it('returns entry immediately when all 3 fields are >= 100 chars', async () => {
    const mockClient: StructuredGenerator = {
      generateJson: vi.fn().mockResolvedValue(validEntry),
    };

    const generator = new LogbookGenerator(mockClient);
    const result = await generator.generate('- bikin API auth\n- fix bug CORS', { minChars: 100 });

    expect(mockClient.generateJson).toHaveBeenCalledTimes(1);
    const lengths = getFieldLengths(result);
    expect(lengths.uraianAktivitas).toBeGreaterThanOrEqual(100);
    expect(lengths.pembelajaran).toBeGreaterThanOrEqual(100);
    expect(lengths.kendala).toBeGreaterThanOrEqual(100);
  });

  it('retries with corrective feedback when any field is shorter than 100 chars', async () => {
    const shortEntry: LogbookEntry = {
      uraianAktivitas: validEntry.uraianAktivitas,
      pembelajaran: 'Belajar API saja.',
      kendala: 'Tidak ada kendala.',
    };

    const generateJson = vi
      .fn()
      .mockResolvedValueOnce(shortEntry)
      .mockResolvedValueOnce(validEntry);

    const generator = new LogbookGenerator({ generateJson });
    const result = await generator.generate('- coding API', { minChars: 100, maxAttempts: 3 });

    expect(generateJson).toHaveBeenCalledTimes(2);
    const secondPrompt = generateJson.mock.calls[1]?.[0] as string;
    expect(secondPrompt).toContain('Pembelajaran yang Diperoleh');
    expect(secondPrompt).toContain('Kendala yang Dialami');
    expect(findShortFields(result, 100)).toHaveLength(0);
  });

  it('throws a descriptive error if fields stay short after maxAttempts', async () => {
    const shortEntry: LogbookEntry = {
      uraianAktivitas: 'Terlalu pendek',
      pembelajaran: 'Terlalu pendek',
      kendala: 'Terlalu pendek',
    };

    const generator = new LogbookGenerator({
      generateJson: vi.fn().mockResolvedValue(shortEntry),
    });

    await expect(
      generator.generate('- test', { minChars: 100, maxAttempts: 2 }),
    ).rejects.toThrow(/minimal 100 karakter/i);
  });

  it('supports refining an existing draft with edit instructions', async () => {
    const generateJson = vi.fn().mockResolvedValue(validEntry);
    const generator = new LogbookGenerator({ generateJson });

    const refined = await generator.refine(
      validEntry,
      'Tambahkan bahwa saya ikut daily standup pagi',
      '- bikin API auth',
      { minChars: 100 },
    );

    expect(generateJson).toHaveBeenCalledTimes(1);
    const prompt = generateJson.mock.calls[0]?.[0] as string;
    expect(prompt).toContain('daily standup pagi');
    expect(findShortFields(refined, 100)).toHaveLength(0);
  });
});

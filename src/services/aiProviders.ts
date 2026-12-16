export type AiProvider = 'openai' | 'custom';

export const OPENAI_MODELS = [
  'gpt-4o-mini',
  'gpt-4o',
  'gpt-4.1-mini',
  'gpt-4.1',
  'gpt-5-mini',
  'gpt-5',
  'o4-mini',
];

export const AI_PROVIDERS: Record<
  AiProvider,
  { label: string; baseUrl: string; model: string; models?: string[] }
> = {
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    models: OPENAI_MODELS,
  },
  custom: {
    label: '自定义 (OpenAI 兼容)',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
};

export function normalizeProvider(value: any): AiProvider {
  return value === 'custom' ? 'custom' : 'openai';
}

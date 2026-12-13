import { h } from 'vue'

export const API_LIMIT_REACHED = 'openai_api_limit_reached'

export function apiErrorText(code, fallback = code) {
  if (code !== API_LIMIT_REACHED) return fallback
  return ['OpenAI API limit reached. ', h('a', {
    href: 'https://platform.openai.com/settings/organization/billing/overview',
    target: '_blank', rel: 'noopener noreferrer', style: { color: 'inherit', textDecoration: 'underline' },
  }, 'Replenish API credits')]
}

import type { DivergenceCode } from '@depix-kit/reconcile';

/**
 * Portuguese copy for the panel. The reconcile package speaks English; the
 * panel UI is in Portuguese. Keep the keys in sync with `DIVERGENCES`.
 */
export const DIVERGENCE_PT: Record<DivergenceCode, { title: string; action: string }> = {
  DUPLICATE_WEBHOOK: {
    title: 'Webhook entregue mais de uma vez',
    action: 'Nada a fazer. As repetições têm o mesmo X-Webhook-Id e foram ignoradas.',
  },
  DUPLICATE_PAYLOAD: {
    title: 'Mesmo conteúdo de webhook com outro id',
    action: 'Confira se o evento não foi aplicado duas vezes no seu sistema.',
  },
  WEBHOOK_NOT_CONFIRMED: {
    title: 'Webhook ainda não confirmado por consulta',
    action: 'Consulte o status antes de agir com base no webhook.',
  },
  STATUS_MISMATCH: {
    title: 'Webhook e consulta discordam',
    action: 'Confie na consulta de status e revise o que o webhook disparou.',
  },
  MISSING_WEBHOOK: {
    title: 'Status mudou sem webhook',
    action: 'Verifique o cadastro do webhook e os logs do seu endpoint.',
  },
  NOT_IN_LIST: {
    title: 'Depósito sumiu de GET /deposits',
    action: 'Consulte o depósito pelo id e fale com o suporte se ele não existir mais.',
  },
  UNEXPECTED_TRANSITION: {
    title: 'Status mudou numa direção inesperada',
    action: 'Revise a linha do tempo e pergunte ao suporte se parecer errado.',
  },
  OUT_OF_ORDER: {
    title: 'Webhook mais antigo que o status confirmado',
    action: 'Nada a fazer. Não foi aplicado porque uma consulta já mostrou um estado posterior.',
  },
  POST_TERMINAL_CHANGE: {
    title: 'Mudança depois de um estado que parecia final',
    action: 'Um depósito foi devolvido (MED) ou um saque voltou. Ajuste o saldo.',
  },
  UNKNOWN_STATUS: {
    title: 'Status precisa de revisão manual',
    action: 'Consulte de novo mais tarde; se continuar, fale com o suporte informando o id.',
  },
  AMOUNT_MISMATCH: {
    title: 'Valores não batem',
    action: 'Confira o valor; o principal de um MED nem sempre é o valor em disputa.',
  },
  ORPHAN_MED: {
    title: 'MED de um depósito desconhecido',
    action: 'Procure o depósito pelo qrId; ele pode ser anterior aos seus registros.',
  },
  STALE_PENDING: {
    title: 'Ainda pendente depois de expirar',
    action: 'Consulte o depósito; o status expirado pode ainda não ter sido visto.',
  },
  INDETERMINATE_CREATE: {
    title: 'POST sem resultado conhecido',
    action: 'Rode a recuperação antes de criar outro: a API não tem chave de idempotência.',
  },
  REMOTE_NOT_FOUND: {
    title: 'A API não conhece este id',
    action: 'Confira o id e fale com o suporte informando-o.',
  },
  LIST_TRUNCATED: {
    title: 'Lista de depósitos ainda limitada a 200 linhas',
    action: 'Alguns depósitos não puderam ser listados; consulte-os pelo id.',
  },
  WEBHOOK_AUTH_FAILED: {
    title: 'Webhook recusado na autenticação',
    action: 'Confira o segredo compartilhado; o corpo foi descartado sem leitura.',
  },
};

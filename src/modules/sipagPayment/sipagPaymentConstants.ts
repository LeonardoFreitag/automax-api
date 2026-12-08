/**
 * Vocabulário do canal sipagPayment (SmartPOS Sipag / Sicoob).
 *
 * Tudo que o módulo precisa fica aqui dentro: nada é importado do stonePayment
 * (nem o contrário), para que uma mudança num adquirente não alcance o outro.
 */
export const SIPAG_PROVIDER = 'SIPAG';

export const SIPAG_PAYMENT_STATUSES = [
  'pending',
  'sent_to_terminal',
  'approved',
  'declined',
  'canceled',
  'error',
  'expired',
] as const;

export type SipagPaymentStatus = typeof SIPAG_PAYMENT_STATUSES[number];

/** Estados em que o pedido ainda está em andamento. */
export const SIPAG_OPEN_STATUSES: SipagPaymentStatus[] = [
  'pending',
  'sent_to_terminal',
];

/** Desfechos que o app pode informar no PATCH /result. */
export const SIPAG_RESULT_STATUSES = [
  'approved',
  'declined',
  'canceled',
  'error',
] as const;

export type SipagResultStatus = typeof SIPAG_RESULT_STATUSES[number];

export function isOpenStatus(status: string): boolean {
  return SIPAG_OPEN_STATUSES.includes(status as SipagPaymentStatus);
}

export const SIPAG_OPERATIONS = ['payment', 'cancellation'] as const;

export const SIPAG_TRANSACTION_TYPES = [
  'DEBIT',
  'CREDIT',
  'VOUCHER',
  'INSTANT_PAYMENT',
] as const;

/** Pix na maquineta. */
export const SIPAG_PIX_TRANSACTION_TYPE = 'INSTANT_PAYMENT';

export const SIPAG_INSTALLMENT_TYPES = ['NONE', 'MERCHANT', 'ISSUER'] as const;

/** A Sipag aceita até 99 parcelas no parcelado emissor. */
export const SIPAG_MAX_INSTALLMENTS = 99;

export const SIPAG_DEFAULT_EXPIRES_IN_MINUTES = 7;
export const SIPAG_MAX_EXPIRES_IN_MINUTES = 180;

export const SIPAG_MAX_EXTERNAL_REF_LENGTH = 64;

/** Teto do long-polling de GET /sipagPayment/pending (`wait`, em segundos). */
export const SIPAG_MAX_WAIT_SECONDS = 25;

/** Quem provocou uma transição (auditoria). */
export type SipagEventSource = 'pdv' | 'app' | 'job';

/**
 * Campos de desfecho que o app pode mandar no PATCH /result e que têm coluna
 * própria. O que vier fora desta lista é preservado em `rawResult`.
 */
export const SIPAG_RESULT_STRING_FIELDS = [
  'authorizationCode',
  'nsu',
  'rrn',
  'brand',
  'panMasked',
  'cardholderName',
  'entryMode',
  'pixId',
  'pixEndToEndId',
  'merchantId',
  'responseCode',
  'displayMessage',
  'terminalModel',
] as const;

export type SipagResultStringField = typeof SIPAG_RESULT_STRING_FIELDS[number];

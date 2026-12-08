import { SipagPayment } from '@prisma/client';

/** Colunas de texto opcionais: saem como "" em vez de null. */
const NULLABLE_STRING_FIELDS = [
  'targetPaymentId',
  'terminalModel',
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
  'refundedByOrderId',
  'consumedBySale',
  'description',
] as const;

export type ISipagPaymentResponse = Omit<SipagPayment, 'rawResult'>;

/**
 * Formato de resposta do contrato.
 *
 * Textos sem valor saem como string vazia (o contrato fala em "vazio", e os
 * PDVs Delphi leem os campos como string — um `null` JSON não é string).
 * Datas e `installmentCount` sem valor continuam `null`. `rawResult` é
 * diagnóstico interno e não faz parte do contrato.
 */
export default function presentSipagPayment(
  payment: SipagPayment,
): ISipagPaymentResponse {
  const { rawResult: _rawResult, ...rest } = payment;
  const response = { ...rest } as ISipagPaymentResponse;

  NULLABLE_STRING_FIELDS.forEach(field => {
    if (response[field] === null || response[field] === undefined) {
      response[field] = '';
    }
  });

  return response;
}

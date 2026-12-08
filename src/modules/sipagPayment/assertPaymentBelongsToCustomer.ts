import { SipagPayment } from '@prisma/client';
import AppError from '@shared/errors/AppError';

/**
 * Isolamento entre customers: o `customerId` vem sempre do token (resolvido
 * pelo `ensureAuthenticated`), nunca do corpo. Um id de outro customer é
 * recusado tanto na leitura quanto na escrita.
 */
export default function assertPaymentBelongsToCustomer(
  payment: SipagPayment | undefined | null,
  customerId: string,
): SipagPayment {
  if (!payment) {
    throw new AppError('Pedido de pagamento não encontrado', 404);
  }

  if (!customerId || payment.customerId !== customerId) {
    throw new AppError(
      'Este pedido de pagamento pertence a outro customer.',
      403,
    );
  }

  return payment;
}

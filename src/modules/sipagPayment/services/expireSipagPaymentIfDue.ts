import { SipagPayment } from '@prisma/client';
import ISipagPaymentRepository from '@modules/sipagPayment/repositories/ISipagPaymentRepository';
import { isOpenStatus } from '@modules/sipagPayment/sipagPaymentConstants';

/**
 * Reforço do job de expiração: quem lê um pedido em andamento já vencido o
 * marca como `expired` na hora, sem esperar a próxima varredura (o PDV faz
 * polling a cada 2,5 s e não deve ver um "pending" vencido por até 1 min).
 *
 * Devolve sempre o estado real gravado: se o app respondeu entre a leitura e
 * a escrita, o compare-and-set falha e a releitura traz o desfecho.
 */
export default async function expireSipagPaymentIfDue(
  repository: ISipagPaymentRepository,
  payment: SipagPayment,
  now = new Date(),
): Promise<SipagPayment> {
  if (
    !isOpenStatus(payment.status) ||
    payment.expiresAt.getTime() > now.getTime()
  ) {
    return payment;
  }

  const expired = await repository.transition({
    id: payment.id,
    fromStatus: payment.status,
    data: { status: 'expired', finishedAt: now },
    event: { source: 'job', detail: 'expiração na leitura' },
  });

  return expired ?? (await repository.findById(payment.id)) ?? payment;
}

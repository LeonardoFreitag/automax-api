import { injectable, inject } from 'tsyringe';
import { SipagPayment } from '@prisma/client';
import AppError from '@shared/errors/AppError';
import ISipagPaymentRepository from '@modules/sipagPayment/repositories/ISipagPaymentRepository';
import assertPaymentBelongsToCustomer from '@modules/sipagPayment/assertPaymentBelongsToCustomer';

/**
 * Cancelamento pedido pelo PDV.
 *
 * - `pending`: o app ainda não pegou — vira `canceled` e some da fila.
 * - `sent_to_terminal`: a cobrança já está na maquineta. Só marca
 *   `cancelRequested`; o app decide se ainda consegue abortar.
 * - status final: 409.
 */
@injectable()
class CancelSipagPaymentService {
  constructor(
    @inject('SipagPaymentRepository')
    private sipagPaymentRepository: ISipagPaymentRepository,
  ) {}

  public async execute(id: string, customerId: string): Promise<SipagPayment> {
    let payment = assertPaymentBelongsToCustomer(
      await this.sipagPaymentRepository.findById(id),
      customerId,
    );

    // Cada volta só se repete se o app mudou o status entre a leitura e a
    // escrita; no máximo pending -> sent_to_terminal -> final.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let updated: SipagPayment | undefined;

      if (payment.status === 'pending') {
        // eslint-disable-next-line no-await-in-loop
        updated = await this.sipagPaymentRepository.transition({
          id,
          fromStatus: 'pending',
          data: { status: 'canceled', finishedAt: new Date() },
          event: { source: 'pdv', detail: 'cancelado pelo PDV' },
        });
      } else if (payment.status === 'sent_to_terminal') {
        // eslint-disable-next-line no-await-in-loop
        updated = await this.sipagPaymentRepository.requestCancel(id, {
          source: 'pdv',
        });
      } else {
        break;
      }

      if (updated) {
        return updated;
      }

      // eslint-disable-next-line no-await-in-loop
      payment = await this.sipagPaymentRepository.findById(id);
    }

    throw new AppError(
      `Pedido já finalizado (status: ${payment.status}); não é possível cancelar.`,
      409,
    );
  }
}

export default CancelSipagPaymentService;

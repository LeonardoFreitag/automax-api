import { injectable, inject } from 'tsyringe';
import ISipagPaymentRepository from '@modules/sipagPayment/repositories/ISipagPaymentRepository';

const BATCH_SIZE = 200;

/**
 * Varredura do job: marca `expired` tudo que está `pending` ou
 * `sent_to_terminal` com `expiresAt` vencido.
 *
 * Cada pedido é expirado com compare-and-set, então rodar em mais de uma
 * instância da API (ou junto com um desfecho chegando) é seguro: quem perde a
 * corrida simplesmente não altera nada.
 */
@injectable()
class ExpireSipagPaymentsService {
  constructor(
    @inject('SipagPaymentRepository')
    private sipagPaymentRepository: ISipagPaymentRepository,
  ) {}

  public async execute(now = new Date()): Promise<number> {
    const due = await this.sipagPaymentRepository.listExpirable(
      now,
      BATCH_SIZE,
    );

    const results = await Promise.all(
      due.map(payment =>
        this.sipagPaymentRepository.transition({
          id: payment.id,
          fromStatus: payment.status,
          data: { status: 'expired', finishedAt: now },
          event: { source: 'job', detail: 'expiração' },
        }),
      ),
    );

    return results.filter(Boolean).length;
  }
}

export default ExpireSipagPaymentsService;

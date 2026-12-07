import { injectable, inject } from 'tsyringe';
import { SipagPayment } from '@prisma/client';
import AppError from '@shared/errors/AppError';
import ISipagPaymentRepository from '@modules/sipagPayment/repositories/ISipagPaymentRepository';
import assertPaymentBelongsToCustomer from '@modules/sipagPayment/assertPaymentBelongsToCustomer';
import expireSipagPaymentIfDue from '@modules/sipagPayment/services/expireSipagPaymentIfDue';

interface IRequest {
  id: string;
  /** Vem do token do app, não do corpo. */
  customerId: string;
  terminalModel?: string;
}

/**
 * O app pegou o pedido: `pending` -> `sent_to_terminal`.
 *
 * É um claim atômico (compare-and-set no banco): com dois apps configurados
 * com o mesmo `terminalId`, só um sai de `pending`; o outro recebe 409 e
 * descarta o pedido. 409 também quando o pedido expirou ou foi cancelado.
 */
@injectable()
class MarkSipagPaymentSentService {
  constructor(
    @inject('SipagPaymentRepository')
    private sipagPaymentRepository: ISipagPaymentRepository,
  ) {}

  public async execute({
    id,
    customerId,
    terminalModel,
  }: IRequest): Promise<SipagPayment> {
    const found = assertPaymentBelongsToCustomer(
      await this.sipagPaymentRepository.findById(id),
      customerId,
    );

    // Vencido e ainda não varrido pelo job: não entrega para cobrança.
    let payment = await expireSipagPaymentIfDue(
      this.sipagPaymentRepository,
      found,
    );

    if (payment.status === 'pending') {
      const model = terminalModel?.trim();

      const updated = await this.sipagPaymentRepository.transition({
        id,
        fromStatus: 'pending',
        data: {
          status: 'sent_to_terminal',
          sentAt: new Date(),
          ...(model ? { terminalModel: model } : {}),
        },
        event: { source: 'app', detail: model },
      });

      if (updated) {
        return updated;
      }

      payment = (await this.sipagPaymentRepository.findById(id)) ?? payment;
    }

    throw new AppError(
      `Pedido não está mais pendente (status: ${payment.status}).`,
      409,
    );
  }
}

export default MarkSipagPaymentSentService;

import { injectable, inject } from 'tsyringe';
import { SipagPayment } from '@prisma/client';
import ISipagPaymentRepository from '@modules/sipagPayment/repositories/ISipagPaymentRepository';
import assertPaymentBelongsToCustomer from '@modules/sipagPayment/assertPaymentBelongsToCustomer';
import expireSipagPaymentIfDue from '@modules/sipagPayment/services/expireSipagPaymentIfDue';

/**
 * Consulta do pedido: polling do PDV (2,5 s) e releitura de `cancelRequested`
 * pelo app.
 */
@injectable()
class ShowSipagPaymentService {
  constructor(
    @inject('SipagPaymentRepository')
    private sipagPaymentRepository: ISipagPaymentRepository,
  ) {}

  public async execute(id: string, customerId: string): Promise<SipagPayment> {
    const payment = assertPaymentBelongsToCustomer(
      await this.sipagPaymentRepository.findById(id),
      customerId,
    );

    return expireSipagPaymentIfDue(this.sipagPaymentRepository, payment);
  }
}

export default ShowSipagPaymentService;

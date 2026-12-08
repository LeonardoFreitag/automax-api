import { injectable, inject } from 'tsyringe';
import { SipagPayment } from '@prisma/client';
import ISipagPaymentRepository from '@modules/sipagPayment/repositories/ISipagPaymentRepository';
import { SIPAG_MAX_WAIT_SECONDS } from '@modules/sipagPayment/sipagPaymentConstants';

interface IRequest {
  customerId: string;
  terminalId: string;
  /** Long-polling: segundos para segurar a resposta enquanto a fila está vazia. */
  waitSeconds?: number;
  /** true quando o cliente desistiu da conexão (encerra a espera). */
  isAborted?: () => boolean;
}

const WAIT_STEP_MS = 1000;

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/**
 * Fila consumida pelo app da SmartPOS: `pending` não vencidos do terminal,
 * mais antigo primeiro.
 *
 * Com `wait` (até 25 s) a resposta fica retida enquanto a fila estiver vazia
 * e volta assim que aparecer um pedido — alternativa ao polling curto.
 */
@injectable()
class ListPendingSipagPaymentsService {
  constructor(
    @inject('SipagPaymentRepository')
    private sipagPaymentRepository: ISipagPaymentRepository,
  ) {}

  public async execute({
    customerId,
    terminalId,
    waitSeconds = 0,
    isAborted,
  }: IRequest): Promise<SipagPayment[]> {
    const wait = Math.min(
      Math.max(waitSeconds || 0, 0),
      SIPAG_MAX_WAIT_SECONDS,
    );
    const deadline = Date.now() + wait * 1000;

    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const payments = await this.sipagPaymentRepository.listPendingByTerminal(
        customerId,
        terminalId,
        new Date(),
      );

      const remaining = deadline - Date.now();

      if (payments.length > 0 || remaining <= 0 || isAborted?.()) {
        return payments;
      }

      // eslint-disable-next-line no-await-in-loop
      await sleep(Math.min(WAIT_STEP_MS, remaining));
    }
  }
}

export default ListPendingSipagPaymentsService;

import { Prisma, SipagPayment } from '@prisma/client';
import { SipagEventSource } from '@modules/sipagPayment/sipagPaymentConstants';

export interface ISipagEventInfo {
  /** pdv | app | job */
  source: SipagEventSource;
  detail?: string;
}

export interface ISipagTransition {
  id: string;
  /**
   * Status que o chamador leu. A escrita só acontece se o pedido ainda estiver
   * nele (compare-and-set) — é o que impede dois apps de cobrarem o mesmo
   * pedido e um desfecho de atropelar outro.
   */
  fromStatus: string;
  data: Prisma.SipagPaymentUncheckedUpdateInput;
  event: ISipagEventInfo;
  /**
   * Estorno aprovado: id do pagamento alvo, que recebe `refundedByOrderId`
   * na MESMA transação da mudança de status.
   */
  refundTargetId?: string;
}

export default interface ISipagPaymentRepository {
  /** Cria o pedido e registra o evento de criação. */
  create(
    data: Prisma.SipagPaymentUncheckedCreateInput,
    event: ISipagEventInfo,
  ): Promise<SipagPayment>;

  findById(id: string): Promise<SipagPayment | undefined>;

  /**
   * Fila do app: `pending` não vencidos daquele terminal, dentro do customer
   * (terminalId é texto livre e pode repetir entre clientes), mais antigo
   * primeiro.
   */
  listPendingByTerminal(
    customerId: string,
    terminalId: string,
    now: Date,
  ): Promise<SipagPayment[]>;

  /**
   * Aplica uma transição com compare-and-set e grava o evento de auditoria na
   * mesma transação. Devolve o pedido atualizado, ou `undefined` quando o
   * pedido já não estava em `fromStatus` (alguém chegou antes).
   */
  transition(transition: ISipagTransition): Promise<SipagPayment | undefined>;

  /**
   * Marca `cancelRequested` num pedido que continua em `sent_to_terminal`.
   * `undefined` se ele saiu desse status no meio do caminho.
   */
  requestCancel(
    id: string,
    event: ISipagEventInfo,
  ): Promise<SipagPayment | undefined>;

  /** Pedidos em andamento com `expiresAt` vencido (varredura do job). */
  listExpirable(now: Date, limit: number): Promise<SipagPayment[]>;
}

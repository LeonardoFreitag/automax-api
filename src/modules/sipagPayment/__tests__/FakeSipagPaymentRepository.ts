/* eslint-disable import/no-unresolved -- módulos node: nativos */
import { randomUUID } from 'node:crypto';
import { Prisma, SipagPayment } from '@prisma/client';
import ISipagPaymentRepository, {
  ISipagEventInfo,
  ISipagTransition,
} from '@modules/sipagPayment/repositories/ISipagPaymentRepository';

export interface IFakeEvent {
  paymentId: string;
  terminalId: string;
  fromStatus: string | null;
  toStatus: string;
  source: string;
  detail?: string;
}

/**
 * Repositório em memória para os testes. Reproduz a semântica que importa do
 * repositório Prisma: compare-and-set por status, `refundedByOrderId` gravado
 * junto com a transição e um evento de auditoria por mudança.
 */
export default class FakeSipagPaymentRepository
  implements ISipagPaymentRepository
{
  public payments = new Map<string, SipagPayment>();

  public events: IFakeEvent[] = [];

  private sequence = 0;

  public async create(
    data: Prisma.SipagPaymentUncheckedCreateInput,
    event: ISipagEventInfo,
  ): Promise<SipagPayment> {
    this.sequence += 1;

    const now = new Date(Date.now() + this.sequence);

    const payment = {
      id: randomUUID(),
      operation: 'payment',
      targetPaymentId: null,
      installmentType: 'NONE',
      installmentCount: null,
      expiresInMinutes: 7,
      status: 'pending',
      cancelRequested: false,
      provider: 'SIPAG',
      terminalModel: null,
      authorizationCode: null,
      nsu: null,
      rrn: null,
      brand: null,
      panMasked: null,
      cardholderName: null,
      entryMode: null,
      pixId: null,
      pixEndToEndId: null,
      merchantId: null,
      responseCode: null,
      displayMessage: null,
      rawResult: null,
      refundedByOrderId: null,
      consumed: false,
      consumedBySale: null,
      description: null,
      createdAt: now,
      updatedAt: now,
      sentAt: null,
      finishedAt: null,
      ...data,
    } as SipagPayment;

    this.payments.set(payment.id, payment);
    this.record(payment, null, event);

    return { ...payment };
  }

  public async findById(id: string): Promise<SipagPayment | undefined> {
    const payment = this.payments.get(id);

    return payment ? { ...payment } : undefined;
  }

  public async listPendingByTerminal(
    customerId: string,
    terminalId: string,
    now: Date,
  ): Promise<SipagPayment[]> {
    return [...this.payments.values()]
      .filter(
        payment =>
          payment.customerId === customerId &&
          payment.terminalId === terminalId &&
          payment.status === 'pending' &&
          payment.expiresAt.getTime() > now.getTime(),
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map(payment => ({ ...payment }));
  }

  public async transition({
    id,
    fromStatus,
    data,
    event,
    refundTargetId,
  }: ISipagTransition): Promise<SipagPayment | undefined> {
    const payment = this.payments.get(id);

    if (!payment || payment.status !== fromStatus) {
      return undefined;
    }

    Object.assign(payment, data, { updatedAt: new Date() });

    if (refundTargetId) {
      const target = this.payments.get(refundTargetId);

      if (target && !target.refundedByOrderId) {
        target.refundedByOrderId = id;
      }
    }

    this.record(payment, fromStatus, event);

    return { ...payment };
  }

  public async requestCancel(
    id: string,
    event: ISipagEventInfo,
  ): Promise<SipagPayment | undefined> {
    return this.transition({
      id,
      fromStatus: 'sent_to_terminal',
      data: { cancelRequested: true },
      event: { ...event, detail: event.detail ?? 'cancelRequested' },
    });
  }

  public async listExpirable(
    now: Date,
    limit: number,
  ): Promise<SipagPayment[]> {
    return [...this.payments.values()]
      .filter(
        payment =>
          ['pending', 'sent_to_terminal'].includes(payment.status) &&
          payment.expiresAt.getTime() < now.getTime(),
      )
      .slice(0, limit)
      .map(payment => ({ ...payment }));
  }

  /** Atalho de teste: vence o prazo do pedido sem esperar o relógio. */
  public makeDue(id: string): void {
    this.payments.get(id).expiresAt = new Date(Date.now() - 1000);
  }

  public eventsOf(id: string): IFakeEvent[] {
    return this.events.filter(event => event.paymentId === id);
  }

  private record(
    payment: SipagPayment,
    fromStatus: string | null,
    event: ISipagEventInfo,
  ): void {
    this.events.push({
      paymentId: payment.id,
      terminalId: payment.terminalId,
      fromStatus,
      toStatus: payment.status,
      source: event.source,
      detail: event.detail,
    });
  }
}

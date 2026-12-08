import ISipagPaymentRepository, {
  ISipagEventInfo,
  ISipagTransition,
} from '@modules/sipagPayment/repositories/ISipagPaymentRepository';
import { SIPAG_OPEN_STATUSES } from '@modules/sipagPayment/sipagPaymentConstants';
import { Prisma, SipagPayment } from '@prisma/client';
import { prisma } from '@shared/infra/prisma/prisma';

function logTransition(
  payment: SipagPayment,
  fromStatus: string | null,
  event: ISipagEventInfo,
): void {
  console.log(
    `[sipagPayment] ${payment.id} ${fromStatus ?? '(novo)'} -> ${
      payment.status
    } origem=${event.source} terminal=${payment.terminalId} customer=${
      payment.customerId
    } ref=${payment.externalRef}${event.detail ? ` (${event.detail})` : ''}`,
  );
}

class SipagPaymentRepository implements ISipagPaymentRepository {
  public async create(
    data: Prisma.SipagPaymentUncheckedCreateInput,
    event: ISipagEventInfo,
  ): Promise<SipagPayment> {
    const payment = await prisma.$transaction(async tx => {
      const created = await tx.sipagPayment.create({ data });

      await tx.sipagPaymentEvent.create({
        data: {
          paymentId: created.id,
          customerId: created.customerId,
          terminalId: created.terminalId,
          fromStatus: null,
          toStatus: created.status,
          source: event.source,
          detail: event.detail ?? null,
        },
      });

      return created;
    });

    logTransition(payment, null, event);

    return payment;
  }

  public async findById(id: string): Promise<SipagPayment | undefined> {
    const payment = await prisma.sipagPayment.findUnique({ where: { id } });

    return payment ?? undefined;
  }

  public async listPendingByTerminal(
    customerId: string,
    terminalId: string,
    now: Date,
  ): Promise<SipagPayment[]> {
    return prisma.sipagPayment.findMany({
      where: {
        customerId,
        terminalId,
        status: 'pending',
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  public async transition({
    id,
    fromStatus,
    data,
    event,
    refundTargetId,
  }: ISipagTransition): Promise<SipagPayment | undefined> {
    const payment = await prisma.$transaction(async tx => {
      // Compare-and-set: o WHERE por status é o que torna a transição atômica.
      const { count } = await tx.sipagPayment.updateMany({
        where: { id, status: fromStatus },
        data,
      });

      if (count !== 1) {
        return undefined;
      }

      const updated = await tx.sipagPayment.findUnique({ where: { id } });

      if (refundTargetId) {
        await tx.sipagPayment.updateMany({
          where: { id: refundTargetId, refundedByOrderId: null },
          data: { refundedByOrderId: id },
        });
      }

      await tx.sipagPaymentEvent.create({
        data: {
          paymentId: updated.id,
          customerId: updated.customerId,
          terminalId: updated.terminalId,
          fromStatus,
          toStatus: updated.status,
          source: event.source,
          detail: event.detail ?? null,
        },
      });

      return updated;
    });

    if (payment) {
      logTransition(payment, fromStatus, event);
    }

    return payment;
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
    return prisma.sipagPayment.findMany({
      where: {
        status: { in: SIPAG_OPEN_STATUSES },
        expiresAt: { lt: now },
      },
      orderBy: { expiresAt: 'asc' },
      take: limit,
    });
  }
}

export default SipagPaymentRepository;

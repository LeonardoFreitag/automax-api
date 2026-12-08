import { Request, Response } from 'express';
import { container } from 'tsyringe';
import AppError from '@shared/errors/AppError';
import CreateSipagPaymentService from '@modules/sipagPayment/services/CreateSipagPaymentService';
import ShowSipagPaymentService from '@modules/sipagPayment/services/ShowSipagPaymentService';
import CancelSipagPaymentService from '@modules/sipagPayment/services/CancelSipagPaymentService';
import ListPendingSipagPaymentsService from '@modules/sipagPayment/services/ListPendingSipagPaymentsService';
import MarkSipagPaymentSentService from '@modules/sipagPayment/services/MarkSipagPaymentSentService';
import RegisterSipagPaymentResultService from '@modules/sipagPayment/services/RegisterSipagPaymentResultService';
import presentSipagPayment from '@modules/sipagPayment/sipagPaymentPresenter';
import { SIPAG_RESULT_STRING_FIELDS } from '@modules/sipagPayment/sipagPaymentConstants';

/**
 * O customer vem sempre do token (ensureAuthenticated), nunca do corpo ou da
 * query.
 */
function customerIdFromToken(request: Request): string {
  const { customerId } = request.user;

  if (!customerId) {
    throw new AppError('Token sem customer associado.', 403);
  }

  return customerId;
}

/** Campos opcionais chegam às vezes como "" ou null; tratamos como ausentes. */
function optional<T>(value: T | '' | null | undefined): T | undefined {
  return value === '' || value === null ? undefined : value;
}

export default class SipagPaymentController {
  // PDV cria o pedido de pagamento (ou de estorno)
  public async create(request: Request, response: Response): Promise<Response> {
    const {
      customerId: bodyCustomerId,
      terminalId,
      externalRef,
      amountCents,
      operation,
      targetPaymentId,
      transactionType,
      installmentType,
      installmentCount,
      expiresInMinutes,
    } = request.body;

    const createSipagPayment = container.resolve(CreateSipagPaymentService);

    const payment = await createSipagPayment.execute({
      customerId: customerIdFromToken(request),
      bodyCustomerId: optional(bodyCustomerId),
      terminalId,
      externalRef,
      amountCents: optional(amountCents),
      operation: optional(operation),
      targetPaymentId: optional(targetPaymentId),
      transactionType: optional(transactionType),
      installmentType: optional(installmentType),
      installmentCount: optional(installmentCount),
      expiresInMinutes: optional(expiresInMinutes),
    });

    return response.status(201).json(presentSipagPayment(payment));
  }

  // PDV faz polling do status; o app relê `cancelRequested`
  public async show(request: Request, response: Response): Promise<Response> {
    const showSipagPayment = container.resolve(ShowSipagPaymentService);

    const payment = await showSipagPayment.execute(
      String(request.params.id),
      customerIdFromToken(request),
    );

    return response.json(presentSipagPayment(payment));
  }

  // PDV desiste da cobrança
  public async cancel(request: Request, response: Response): Promise<Response> {
    const cancelSipagPayment = container.resolve(CancelSipagPaymentService);

    const payment = await cancelSipagPayment.execute(
      String(request.params.id),
      customerIdFromToken(request),
    );

    return response.json(presentSipagPayment(payment));
  }

  // app consome a fila do seu terminal
  public async listPending(
    request: Request,
    response: Response,
  ): Promise<Response> {
    const { terminalId, wait } = request.query;

    let aborted = false;

    response.on('close', () => {
      aborted = !response.writableEnded;
    });

    const listPendingSipagPayments = container.resolve(
      ListPendingSipagPaymentsService,
    );

    const payments = await listPendingSipagPayments.execute({
      customerId: customerIdFromToken(request),
      terminalId: String(terminalId),
      waitSeconds: wait ? Number(wait) : 0,
      isAborted: () => aborted,
    });

    return response.json(payments.map(presentSipagPayment));
  }

  // app pegou o pedido: pending -> sent_to_terminal
  public async sent(request: Request, response: Response): Promise<Response> {
    const markSipagPaymentSent = container.resolve(MarkSipagPaymentSentService);

    const payment = await markSipagPaymentSent.execute({
      id: String(request.params.id),
      customerId: customerIdFromToken(request),
      terminalModel: optional(request.body?.terminalModel),
    });

    return response.json(presentSipagPayment(payment));
  }

  // app grava o desfecho final
  public async result(request: Request, response: Response): Promise<Response> {
    const { status, installmentCount, ...rest } = request.body;

    const fields: Record<string, string> = {};
    const extraFields: Record<string, unknown> = {};

    Object.entries(rest).forEach(([key, value]) => {
      if (SIPAG_RESULT_STRING_FIELDS.includes(key as never)) {
        // Pode chegar como número JSON; o service normaliza para texto.
        fields[key] = value as string;
      } else {
        // Campo que a lib devolveu e ainda não tem coluna: preservado.
        extraFields[key] = value;
      }
    });

    const registerSipagPaymentResult = container.resolve(
      RegisterSipagPaymentResultService,
    );

    const payment = await registerSipagPaymentResult.execute({
      id: String(request.params.id),
      customerId: customerIdFromToken(request),
      status,
      fields,
      installmentCount: optional(installmentCount),
      extraFields,
    });

    return response.json(presentSipagPayment(payment));
  }
}

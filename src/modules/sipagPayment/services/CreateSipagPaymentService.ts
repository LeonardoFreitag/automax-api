import { injectable, inject } from 'tsyringe';
import { Prisma, SipagPayment } from '@prisma/client';
import AppError from '@shared/errors/AppError';
import ISipagPaymentRepository from '@modules/sipagPayment/repositories/ISipagPaymentRepository';
import {
  SIPAG_DEFAULT_EXPIRES_IN_MINUTES,
  SIPAG_INSTALLMENT_TYPES,
  SIPAG_MAX_EXPIRES_IN_MINUTES,
  SIPAG_MAX_EXTERNAL_REF_LENGTH,
  SIPAG_MAX_INSTALLMENTS,
  SIPAG_OPERATIONS,
  SIPAG_PROVIDER,
  SIPAG_TRANSACTION_TYPES,
} from '@modules/sipagPayment/sipagPaymentConstants';

interface IRequest {
  /** Sempre o customer do token; o do corpo é só conferido contra este. */
  customerId: string;
  bodyCustomerId?: string;
  terminalId: string;
  externalRef: string;
  amountCents?: number;
  /** payment (default) | cancellation */
  operation?: string;
  /** Estorno: uuid do pagamento aprovado a estornar. */
  targetPaymentId?: string;
  transactionType?: string;
  installmentType?: string;
  installmentCount?: number;
  expiresInMinutes?: number;
}

type IOperationFields = Pick<
  Prisma.SipagPaymentUncheckedCreateInput,
  | 'amountCents'
  | 'transactionType'
  | 'installmentType'
  | 'installmentCount'
  | 'targetPaymentId'
  | 'nsu'
  | 'rrn'
  | 'pixId'
  | 'authorizationCode'
>;

/**
 * Cria um pedido na fila da SmartPOS Sipag.
 *
 * - **payment**: o PDV pede uma cobrança.
 * - **cancellation** (estorno): o PDV aponta um pagamento aprovado; a API
 *   copia para o pedido de estorno o que o app precisa para executá-lo
 *   (`transactionType`, `nsu`, `rrn`, `pixId`, `authorizationCode`,
 *   `amountCents` do alvo) — o app não consulta o alvo. Falha de regra de
 *   negócio aqui é 422; corpo mal formado é 400.
 */
@injectable()
class CreateSipagPaymentService {
  constructor(
    @inject('SipagPaymentRepository')
    private sipagPaymentRepository: ISipagPaymentRepository,
  ) {}

  public async execute(request: IRequest): Promise<SipagPayment> {
    const { customerId, bodyCustomerId } = request;
    const operation = request.operation || 'payment';

    if (!customerId) {
      throw new AppError('Token sem customer associado.', 403);
    }

    // O corpo pode trazer customerId (está no contrato), mas quem manda é o
    // token. Divergência = PDV configurado com o usuário do cliente errado.
    if (bodyCustomerId && bodyCustomerId !== customerId) {
      throw new AppError(
        'O customerId enviado não corresponde ao customer do token.',
        403,
      );
    }

    if (!SIPAG_OPERATIONS.includes(operation as never)) {
      throw new AppError(
        `operation inválida. Valores aceitos: ${SIPAG_OPERATIONS.join(', ')}`,
      );
    }

    const terminalId = request.terminalId?.trim();
    const externalRef = request.externalRef?.trim();

    if (!terminalId) {
      throw new AppError('terminalId é obrigatório');
    }

    if (!externalRef || externalRef.length > SIPAG_MAX_EXTERNAL_REF_LENGTH) {
      throw new AppError(
        `externalRef é obrigatório e deve ter até ${SIPAG_MAX_EXTERNAL_REF_LENGTH} caracteres`,
      );
    }

    const minutes =
      request.expiresInMinutes ?? SIPAG_DEFAULT_EXPIRES_IN_MINUTES;

    if (
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > SIPAG_MAX_EXPIRES_IN_MINUTES
    ) {
      throw new AppError(
        `expiresInMinutes deve estar entre 1 e ${SIPAG_MAX_EXPIRES_IN_MINUTES}`,
      );
    }

    const specific =
      operation === 'cancellation'
        ? await this.buildCancellation(request)
        : this.buildPayment(request);

    return this.sipagPaymentRepository.create(
      {
        customerId,
        terminalId,
        externalRef,
        operation,
        status: 'pending',
        cancelRequested: false,
        provider: SIPAG_PROVIDER,
        expiresInMinutes: minutes,
        expiresAt: new Date(Date.now() + minutes * 60 * 1000),
        consumed: false,
        ...specific,
      },
      { source: 'pdv', detail: operation },
    );
  }

  private buildPayment({
    amountCents,
    transactionType,
    installmentType,
    installmentCount,
  }: IRequest): IOperationFields {
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      throw new AppError('amountCents deve ser um inteiro maior que zero');
    }

    if (!SIPAG_TRANSACTION_TYPES.includes(transactionType as never)) {
      throw new AppError(
        `transactionType inválido. Valores aceitos: ${SIPAG_TRANSACTION_TYPES.join(
          ', ',
        )}`,
      );
    }

    const type = installmentType || 'NONE';

    if (!SIPAG_INSTALLMENT_TYPES.includes(type as never)) {
      throw new AppError(
        `installmentType inválido. Valores aceitos: ${SIPAG_INSTALLMENT_TYPES.join(
          ', ',
        )}`,
      );
    }

    const count = installmentCount ?? null;

    if (type === 'NONE') {
      // À vista: tolera installmentCount ausente, 0 ou 1; mais que isso é
      // pedido contraditório.
      if (count !== null && count > 1) {
        throw new AppError(
          'installmentCount só é aceito com installmentType MERCHANT ou ISSUER',
        );
      }

      return {
        amountCents,
        transactionType,
        installmentType: 'NONE',
        installmentCount: null,
      };
    }

    if (
      !Number.isInteger(count) ||
      count < 2 ||
      count > SIPAG_MAX_INSTALLMENTS
    ) {
      throw new AppError(
        `installmentCount deve estar entre 2 e ${SIPAG_MAX_INSTALLMENTS} quando installmentType é ${type}`,
      );
    }

    return {
      amountCents,
      transactionType,
      installmentType: type,
      installmentCount: count,
    };
  }

  /**
   * Estorno total: o que vale é o pagamento alvo. `transactionType` e
   * `amountCents` do corpo são ignorados em favor dos dele.
   */
  private async buildCancellation({
    customerId,
    targetPaymentId,
  }: IRequest): Promise<IOperationFields> {
    if (!targetPaymentId) {
      throw new AppError(
        'targetPaymentId é obrigatório para operation = cancellation',
        422,
      );
    }

    const target = await this.sipagPaymentRepository.findById(targetPaymentId);

    // Alvo de outro customer conta como inexistente: não confirmamos nem que
    // o id existe.
    if (!target || target.customerId !== customerId) {
      throw new AppError('Pagamento a estornar não encontrado.', 422);
    }

    if (target.operation !== 'payment') {
      throw new AppError(
        'O pedido informado em targetPaymentId não é um pagamento.',
        422,
      );
    }

    if (target.refundedByOrderId) {
      throw new AppError('pagamento já estornado', 422);
    }

    if (target.status !== 'approved') {
      throw new AppError(
        `Só é possível estornar um pagamento aprovado (status atual: ${target.status}).`,
        422,
      );
    }

    return {
      targetPaymentId: target.id,
      amountCents: target.amountCents,
      transactionType: target.transactionType,
      installmentType: target.installmentType,
      installmentCount: target.installmentCount,
      nsu: target.nsu,
      rrn: target.rrn,
      pixId: target.pixId,
      authorizationCode: target.authorizationCode,
    };
  }
}

export default CreateSipagPaymentService;

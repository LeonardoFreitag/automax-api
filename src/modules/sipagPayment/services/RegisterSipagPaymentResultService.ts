import { injectable, inject } from 'tsyringe';
import { Prisma, SipagPayment } from '@prisma/client';
import AppError from '@shared/errors/AppError';
import ISipagPaymentRepository from '@modules/sipagPayment/repositories/ISipagPaymentRepository';
import assertPaymentBelongsToCustomer from '@modules/sipagPayment/assertPaymentBelongsToCustomer';
import {
  SIPAG_PIX_TRANSACTION_TYPE,
  SIPAG_RESULT_STATUSES,
  SIPAG_RESULT_STRING_FIELDS,
  SipagResultStringField,
  isOpenStatus,
} from '@modules/sipagPayment/sipagPaymentConstants';

type IResultFields = Partial<Record<SipagResultStringField, string>>;

interface IRequest {
  id: string;
  /** Vem do token do app, não do corpo. */
  customerId: string;
  /** approved | declined | canceled | error */
  status: string;
  /** Campos de desfecho com coluna própria. */
  fields?: IResultFields;
  installmentCount?: number;
  /** O que o app mandou a mais; preservado em `rawResult`. */
  extraFields?: Record<string, unknown>;
}

/**
 * Normaliza o que veio do app: texto vazio conta como "não informado" (não
 * apaga o que já está gravado — num estorno, por exemplo, o `nsu` copiado do
 * alvo) e `panMasked` fica só com os 4 últimos dígitos, venha como vier.
 */
function normalizeFields(fields: IResultFields = {}): IResultFields {
  const normalized: IResultFields = {};

  SIPAG_RESULT_STRING_FIELDS.forEach(field => {
    const raw = fields[field];

    if (raw === undefined || raw === null) {
      return;
    }

    let value = String(raw).trim();

    if (field === 'panMasked') {
      value = value.replace(/\D/g, '').slice(-4);
    }

    if (value !== '') {
      normalized[field] = value;
    }
  });

  return normalized;
}

/** O desfecho reenviado é o mesmo que já está gravado? */
function isSameResult(
  payment: SipagPayment,
  status: string,
  fields: IResultFields,
  installmentCount?: number,
): boolean {
  if (payment.status !== status) {
    return false;
  }

  if (
    installmentCount !== undefined &&
    installmentCount !== null &&
    payment.installmentCount !== installmentCount
  ) {
    return false;
  }

  return Object.entries(fields).every(
    ([field, value]) => payment[field as SipagResultStringField] === value,
  );
}

/**
 * Desfecho final informado pelo app da SmartPOS.
 *
 * - Aceito a partir de `sent_to_terminal`, ou de `pending` (o app pode ter
 *   perdido a resposta do PATCH /sent).
 * - Pedido `expired` + desfecho `approved`: ACEITO. O cliente pagou; o PDV
 *   mostra como órfão e o operador resolve. Outros desfechos pós-expiração
 *   são 409.
 * - Idempotente: o mesmo desfecho reenviado devolve 200 sem alterar nada
 *   (o app reenvia até receber 200 ou 409). Desfecho diferente em cima de um
 *   status final é 409.
 * - Estorno aprovado grava `refundedByOrderId` no pagamento alvo na mesma
 *   transação.
 * - `approved` de pagamento exige o dado que vira `cAut` na NFC-e:
 *   `authorizationCode` (cartão) ou `pixEndToEndId` (Pix). Sem ele, 422 — o
 *   app corrige e reenvia.
 */
@injectable()
class RegisterSipagPaymentResultService {
  constructor(
    @inject('SipagPaymentRepository')
    private sipagPaymentRepository: ISipagPaymentRepository,
  ) {}

  public async execute({
    id,
    customerId,
    status,
    fields: rawFields,
    installmentCount,
    extraFields,
  }: IRequest): Promise<SipagPayment> {
    if (!SIPAG_RESULT_STATUSES.includes(status as never)) {
      throw new AppError(
        `status inválido. Valores aceitos: ${SIPAG_RESULT_STATUSES.join(', ')}`,
      );
    }

    const fields = normalizeFields(rawFields);

    let payment = assertPaymentBelongsToCustomer(
      await this.sipagPaymentRepository.findById(id),
      customerId,
    );

    // A volta só se repete quando outro ator (job, PDV, outra instância do
    // app) mudou o status entre a leitura e a escrita.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const fromStatus = payment.status;
      const lateApproval = fromStatus === 'expired' && status === 'approved';

      if (!isOpenStatus(fromStatus) && !lateApproval) {
        if (isSameResult(payment, status, fields, installmentCount)) {
          return payment;
        }

        throw new AppError(
          `Pedido já finalizado (status: ${fromStatus}); o desfecho não pode ser alterado.`,
          409,
        );
      }

      this.assertApprovalData(payment, status, fields);

      const data: Prisma.SipagPaymentUncheckedUpdateInput = {
        ...fields,
        status,
        finishedAt: new Date(),
      };

      if (installmentCount !== undefined && installmentCount !== null) {
        data.installmentCount = installmentCount;
      }

      if (extraFields && Object.keys(extraFields).length > 0) {
        data.rawResult = extraFields as Prisma.InputJsonValue;
      }

      const isApprovedRefund =
        payment.operation === 'cancellation' &&
        status === 'approved' &&
        Boolean(payment.targetPaymentId);

      // eslint-disable-next-line no-await-in-loop
      const updated = await this.sipagPaymentRepository.transition({
        id,
        fromStatus,
        data,
        event: {
          source: 'app',
          detail: lateApproval
            ? 'aprovado após expiração (órfão para o PDV)'
            : fields.displayMessage,
        },
        refundTargetId: isApprovedRefund ? payment.targetPaymentId : undefined,
      });

      if (updated) {
        if (lateApproval) {
          console.warn(
            `[sipagPayment] ${id} aprovado APÓS expiração — pagamento órfão para o PDV (terminal=${updated.terminalId}, ref=${updated.externalRef}).`,
          );
        }

        return updated;
      }

      // eslint-disable-next-line no-await-in-loop
      payment = (await this.sipagPaymentRepository.findById(id)) ?? payment;
    }

    throw new AppError(
      'Pedido em atualização concorrente; reenvie o desfecho.',
      409,
    );
  }

  private assertApprovalData(
    payment: SipagPayment,
    status: string,
    fields: IResultFields,
  ): void {
    if (status !== 'approved' || payment.operation !== 'payment') {
      return;
    }

    if (payment.transactionType === SIPAG_PIX_TRANSACTION_TYPE) {
      if (!fields.pixEndToEndId) {
        throw new AppError(
          'pixEndToEndId é obrigatório em approved de Pix (vai para a NFC-e).',
          422,
        );
      }

      return;
    }

    if (!fields.authorizationCode) {
      throw new AppError(
        'authorizationCode é obrigatório em approved de cartão (vira o cAut da NFC-e).',
        422,
      );
    }
  }
}

export default RegisterSipagPaymentResultService;

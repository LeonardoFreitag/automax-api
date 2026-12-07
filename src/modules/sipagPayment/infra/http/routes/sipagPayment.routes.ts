import { Router } from 'express';
import { celebrate, Segments, Joi } from 'celebrate';
import SipagPaymentController from '@modules/sipagPayment/infra/http/controllers/SipagPaymentController';
import ensureAuthenticated from '@modules/users/infra/http/middlewares/ensureAuthenticated';
import {
  SIPAG_DEFAULT_EXPIRES_IN_MINUTES,
  SIPAG_INSTALLMENT_TYPES,
  SIPAG_MAX_EXPIRES_IN_MINUTES,
  SIPAG_MAX_EXTERNAL_REF_LENGTH,
  SIPAG_MAX_INSTALLMENTS,
  SIPAG_MAX_WAIT_SECONDS,
  SIPAG_OPERATIONS,
  SIPAG_RESULT_STATUSES,
  SIPAG_RESULT_STRING_FIELDS,
  SIPAG_TRANSACTION_TYPES,
} from '@modules/sipagPayment/sipagPaymentConstants';

const sipagPaymentRouter = Router();

const sipagPaymentController = new SipagPaymentController();

const idParam = {
  [Segments.PARAMS]: {
    id: Joi.string().uuid().required(),
  },
};

// ---------------------------------------------------------------- lado do PDV

// PDV cria o pedido de pagamento (ou de estorno).
//
// `.unknown(true)`: dois PDVs já compilados consomem esta rota; um campo a
// mais no corpo é ignorado em vez de derrubar a cobrança com 400.
sipagPaymentRouter.post(
  '/',
  ensureAuthenticated,
  celebrate({
    [Segments.BODY]: Joi.object({
      // Apenas conferido: o customer efetivo vem do token.
      customerId: Joi.string().allow('', null).optional(),
      terminalId: Joi.string().trim().max(64).required(),
      externalRef: Joi.string()
        .trim()
        .max(SIPAG_MAX_EXTERNAL_REF_LENGTH)
        .required(),
      operation: Joi.string()
        .valid(...SIPAG_OPERATIONS)
        .default('payment'),
      // Estorno: validado no service (existe, é do mesmo customer, está
      // aprovado, não foi estornado) com 422 — aqui só a presença, sem
      // `.uuid()`, para um id inexistente cair no 422 e não num 400.
      targetPaymentId: Joi.string()
        .allow('', null)
        .when('operation', { is: 'cancellation', then: Joi.required() }),
      // No estorno, valor e tipo vêm do pagamento alvo; o corpo é ignorado.
      amountCents: Joi.number().integer().positive().when('operation', {
        is: 'cancellation',
        then: Joi.optional(),
        otherwise: Joi.required(),
      }),
      transactionType: Joi.string()
        .valid(...SIPAG_TRANSACTION_TYPES)
        .when('operation', {
          is: 'cancellation',
          then: Joi.optional(),
          otherwise: Joi.required(),
        }),
      installmentType: Joi.string()
        .valid(...SIPAG_INSTALLMENT_TYPES)
        .allow('', null)
        .optional(),
      // A coerência com installmentType (2..99 só em MERCHANT/ISSUER) fica no
      // service.
      installmentCount: Joi.number()
        .integer()
        .min(0)
        .max(SIPAG_MAX_INSTALLMENTS)
        .allow(null)
        .optional(),
      expiresInMinutes: Joi.number()
        .integer()
        .min(1)
        .max(SIPAG_MAX_EXPIRES_IN_MINUTES)
        .default(SIPAG_DEFAULT_EXPIRES_IN_MINUTES),
    }).unknown(true),
  }),
  sipagPaymentController.create,
);

// ----------------------------------------------------------- lado do terminal

// Fila do app. Declarada antes de "/:id" para "pending" não virar um id.
sipagPaymentRouter.get(
  '/pending',
  ensureAuthenticated,
  celebrate({
    [Segments.QUERY]: {
      terminalId: Joi.string().trim().required(),
      // Long-polling opcional, em segundos.
      wait: Joi.number()
        .integer()
        .min(0)
        .max(SIPAG_MAX_WAIT_SECONDS)
        .optional(),
    },
  }),
  sipagPaymentController.listPending,
);

// PDV (polling) e app (releitura de cancelRequested)
sipagPaymentRouter.get(
  '/:id',
  ensureAuthenticated,
  celebrate(idParam),
  sipagPaymentController.show,
);

// PDV desiste da cobrança
sipagPaymentRouter.post(
  '/:id/cancel',
  ensureAuthenticated,
  celebrate(idParam),
  sipagPaymentController.cancel,
);

// app pegou o pedido
sipagPaymentRouter.patch(
  '/:id/sent',
  ensureAuthenticated,
  celebrate({
    ...idParam,
    [Segments.BODY]: Joi.object({
      terminalModel: Joi.string().allow('', null).max(40).optional(),
    }).unknown(true),
  }),
  sipagPaymentController.sent,
);

// app grava o desfecho.
//
// `.unknown(true)`: o corpo é escrito pela maquineta a partir do que a lib da
// Sipag devolve. Recusar um campo novo significaria perder o desfecho de um
// pagamento já efetuado; o que não tem coluna é preservado em `rawResult`.
sipagPaymentRouter.patch(
  '/:id/result',
  ensureAuthenticated,
  celebrate({
    ...idParam,
    [Segments.BODY]: Joi.object({
      status: Joi.string()
        .valid(...SIPAG_RESULT_STATUSES)
        .required(),
      installmentCount: Joi.number()
        .integer()
        .min(0)
        .max(SIPAG_MAX_INSTALLMENTS)
        .allow(null)
        .optional(),
      // Sem validação de formato: `nsu` já foi TID alfanumérico e hoje é o
      // NSU de 6 dígitos; `responseCode` pode ser negativo ("-2101"). Número
      // JSON também é aceito (a lib devolve alguns como inteiro) e vira texto
      // no service.
      ...Object.fromEntries(
        SIPAG_RESULT_STRING_FIELDS.map(field => [
          field,
          Joi.alternatives()
            .try(Joi.string().allow('').max(255), Joi.number())
            .allow(null)
            .optional(),
        ]),
      ),
    }).unknown(true),
  }),
  sipagPaymentController.result,
);

export default sipagPaymentRouter;

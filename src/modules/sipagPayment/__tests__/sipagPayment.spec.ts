/* eslint-disable import/no-unresolved -- módulos node: nativos */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import ExpireSipagPaymentsService from '@modules/sipagPayment/services/ExpireSipagPaymentsService';
import startTestApp, { ITestContext } from './testApp';

const CREDIT = {
  customerId: 'customer-1',
  terminalId: 'CAIXA01',
  externalRef: 'V-1234-2',
  amountCents: 15990,
  transactionType: 'CREDIT',
  installmentType: 'MERCHANT',
  installmentCount: 3,
  expiresInMinutes: 7,
};

const PIX = {
  terminalId: 'CAIXA01',
  externalRef: 'V-1235-1',
  amountCents: 5000,
  transactionType: 'INSTANT_PAYMENT',
};

const APPROVED_CARD = {
  status: 'approved',
  authorizationCode: '644098',
  nsu: '734354',
  rrn: '883600000021',
  brand: 'MASTERCARD',
  panMasked: '5000',
  installmentCount: 3,
  terminalModel: 'X990',
};

const APPROVED_PIX = {
  status: 'approved',
  pixId: 'QACLLD7PYRTDM6058567361727976899007',
  pixEndToEndId: 'E0203823220251026143000abcdef123456',
  nsu: '',
  terminalModel: 'P2',
};

const UNKNOWN_ID = 'f3b7a6c2-0000-4000-8000-000000000000';

describe('sipagPayment', () => {
  let ctx: ITestContext;

  before(async () => {
    ctx = await startTestApp();
  });

  after(async () => {
    await ctx.close();
  });

  beforeEach(() => {
    ctx.repository.payments.clear();
    ctx.repository.events = [];
  });

  const create = async (body: Record<string, unknown> = CREDIT) => {
    const response = await ctx.api('POST', '/sipagPayment', 'pdv', body);

    assert.equal(response.status, 201, JSON.stringify(response.body));

    return response.body;
  };

  const sent = (
    id: string,
    body: Record<string, unknown> = { terminalModel: 'X990' },
  ) => ctx.api('PATCH', `/sipagPayment/${id}/sent`, 'app', body);

  const result = (id: string, body: Record<string, unknown>) =>
    ctx.api('PATCH', `/sipagPayment/${id}/result`, 'app', body);

  const show = (id: string) => ctx.api('GET', `/sipagPayment/${id}`, 'pdv');

  const cancel = (id: string) =>
    ctx.api('POST', `/sipagPayment/${id}/cancel`, 'pdv');

  const queue = (user: 'app' | 'intruso' = 'app') =>
    ctx.api('GET', '/sipagPayment/pending?terminalId=CAIXA01', user);

  const finish = async (
    id: string,
    body: Record<string, unknown> = APPROVED_CARD,
  ) => {
    assert.equal((await sent(id)).status, 200);

    const response = await result(id, body);

    assert.equal(response.status, 200, JSON.stringify(response.body));

    return response.body;
  };

  const expireJob = () =>
    new ExpireSipagPaymentsService(ctx.repository).execute();

  describe('criação (PDV)', () => {
    it('cria o pedido pending com os campos do contrato', async () => {
      const startedAt = Date.now();
      const payment = await create();

      assert.equal(payment.status, 'pending');
      assert.equal(payment.provider, 'SIPAG');
      assert.equal(payment.operation, 'payment');
      assert.equal(payment.customerId, 'customer-1');
      assert.equal(payment.terminalId, 'CAIXA01');
      assert.equal(payment.externalRef, 'V-1234-2');
      assert.equal(payment.amountCents, 15990);
      assert.equal(payment.installmentType, 'MERCHANT');
      assert.equal(payment.installmentCount, 3);
      assert.equal(payment.cancelRequested, false);
      assert.equal(payment.consumed, false);
      // Textos sem valor saem como "" (os PDVs leem como string).
      assert.equal(payment.authorizationCode, '');
      assert.equal(payment.refundedByOrderId, '');
      assert.equal(payment.description, '');
      assert.equal(payment.sentAt, null);
      assert.equal(payment.finishedAt, null);
      assert.ok(!('rawResult' in payment));

      const expiresAt = new Date(payment.expiresAt).getTime();

      assert.ok(Math.abs(expiresAt - (startedAt + 7 * 60_000)) < 5_000);
    });

    it('aplica os defaults (payment, NONE, 7 minutos)', async () => {
      const payment = await create(PIX);

      assert.equal(payment.installmentType, 'NONE');
      assert.equal(payment.installmentCount, null);
      assert.equal(payment.expiresInMinutes, 7);
    });

    it('aceita parcelado emissor em até 99x e à vista com count 1', async () => {
      const issuer = await create({
        ...CREDIT,
        installmentType: 'ISSUER',
        installmentCount: 99,
      });

      assert.equal(issuer.installmentCount, 99);

      const aVista = await create({
        ...CREDIT,
        installmentType: 'NONE',
        installmentCount: 1,
      });

      assert.equal(aVista.installmentCount, null);
    });

    it('ignora campo desconhecido no corpo (PDVs já compilados)', async () => {
      const payment = await create({ ...CREDIT, campoNovo: 'x' });

      assert.equal(payment.status, 'pending');
    });

    it('exige token (401)', async () => {
      const response = await ctx.api('POST', '/sipagPayment', null, CREDIT);

      assert.equal(response.status, 401);
      assert.ok(response.body.message);
    });

    it('recusa corpo inválido com 400 e message', async () => {
      const invalid = [
        { ...CREDIT, transactionType: undefined },
        { ...CREDIT, transactionType: 'BOLETO' },
        { ...CREDIT, amountCents: 0 },
        { ...CREDIT, amountCents: 10.5 },
        { ...CREDIT, terminalId: undefined },
        { ...CREDIT, externalRef: 'x'.repeat(65) },
        { ...CREDIT, expiresInMinutes: 181 },
        { ...CREDIT, installmentCount: undefined },
        { ...CREDIT, installmentCount: 100 },
        { ...CREDIT, installmentType: 'NONE', installmentCount: 3 },
        { ...CREDIT, operation: 'refund' },
      ];

      // eslint-disable-next-line no-restricted-syntax
      for (const body of invalid) {
        // eslint-disable-next-line no-await-in-loop
        const response = await ctx.api('POST', '/sipagPayment', 'pdv', body);

        assert.equal(response.status, 400, JSON.stringify(body));
        assert.ok(response.body.message, JSON.stringify(response.body));
      }
    });

    it('recusa customerId do corpo diferente do token (403)', async () => {
      const response = await ctx.api('POST', '/sipagPayment', 'pdv', {
        ...CREDIT,
        customerId: 'customer-2',
      });

      assert.equal(response.status, 403);
    });
  });

  describe('fila do terminal', () => {
    it('lista só pending do terminal e do customer, mais antigo primeiro', async () => {
      const first = await create({ ...CREDIT, externalRef: 'V-1-1' });
      const second = await create({ ...CREDIT, externalRef: 'V-2-1' });

      await create({ ...CREDIT, terminalId: 'CAIXA02' });

      const vencido = await create({ ...CREDIT, externalRef: 'V-3-1' });

      ctx.repository.makeDue(vencido.id);

      const pego = await create({ ...CREDIT, externalRef: 'V-4-1' });

      await sent(pego.id);

      const response = await queue();

      assert.equal(response.status, 200);
      assert.deepEqual(
        response.body.map(item => item.id),
        [first.id, second.id],
      );

      // Mesmo terminalId em outro customer: fila vazia.
      assert.deepEqual((await queue('intruso')).body, []);
    });

    it('exige terminalId (400)', async () => {
      const response = await ctx.api('GET', '/sipagPayment/pending', 'app');

      assert.equal(response.status, 400);
    });

    it('long-polling: wait devolve assim que chega um pedido', async () => {
      const startedAt = Date.now();
      const waiting = ctx.api(
        'GET',
        '/sipagPayment/pending?terminalId=CAIXA01&wait=10',
        'app',
      );

      setTimeout(() => create(), 200);

      const response = await waiting;

      assert.equal(response.body.length, 1);
      assert.ok(Date.now() - startedAt < 4000);
    });
  });

  describe('máquina de estados', () => {
    it('pending -> sent_to_terminal -> approved', async () => {
      const { id } = await create();

      const claimed = await sent(id);

      assert.equal(claimed.status, 200);
      assert.equal(claimed.body.status, 'sent_to_terminal');
      assert.equal(claimed.body.terminalModel, 'X990');
      assert.ok(claimed.body.sentAt);

      const response = await result(id, APPROVED_CARD);

      assert.equal(response.status, 200);
      assert.equal(response.body.status, 'approved');
      assert.equal(response.body.authorizationCode, '644098');
      assert.equal(response.body.nsu, '734354');
      assert.equal(response.body.rrn, '883600000021');
      assert.equal(response.body.brand, 'MASTERCARD');
      assert.equal(response.body.panMasked, '5000');
      assert.ok(response.body.finishedAt);

      const shown = await show(id);

      assert.equal(shown.status, 200);
      assert.equal(shown.body.status, 'approved');
      assert.equal(shown.body.authorizationCode, '644098');
    });

    it('audita cada transição com origem e terminalId', async () => {
      const { id } = await create();

      await finish(id);

      assert.deepEqual(
        ctx.repository
          .eventsOf(id)
          .map(e => [e.fromStatus, e.toStatus, e.source, e.terminalId]),
        [
          [null, 'pending', 'pdv', 'CAIXA01'],
          ['pending', 'sent_to_terminal', 'app', 'CAIXA01'],
          ['sent_to_terminal', 'approved', 'app', 'CAIXA01'],
        ],
      );
    });

    it('/sent é atômico: só um de dois apps concorrentes pega o pedido', async () => {
      const { id } = await create();

      const responses = await Promise.all([sent(id), sent(id)]);

      assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);

      const again = await sent(id);

      assert.equal(again.status, 409);
      assert.ok(again.body.message);
    });

    it('/result é aceito direto de pending (app perdeu o /sent)', async () => {
      const { id } = await create();

      const response = await result(id, {
        status: 'declined',
        responseCode: '51',
        displayMessage: 'SALDO',
      });

      assert.equal(response.status, 200);
      assert.equal(response.body.status, 'declined');
      assert.equal(response.body.responseCode, '51');
      assert.equal(response.body.displayMessage, 'SALDO');
    });

    it('/result repetido com o mesmo conteúdo -> 200 sem alterar', async () => {
      const { id } = await create();
      const first = await finish(id);

      const again = await result(id, APPROVED_CARD);

      assert.equal(again.status, 200);
      assert.equal(again.body.finishedAt, first.finishedAt);
      assert.equal(ctx.repository.eventsOf(id).length, 3);
    });

    it('status final é imutável: desfecho diferente -> 409', async () => {
      const { id } = await create();

      await finish(id);

      const attempts = [
        { status: 'declined' },
        { status: 'canceled' },
        { ...APPROVED_CARD, authorizationCode: '000000' },
      ];

      // eslint-disable-next-line no-restricted-syntax
      for (const body of attempts) {
        // eslint-disable-next-line no-await-in-loop
        const response = await result(id, body);

        assert.equal(response.status, 409, JSON.stringify(body));
        assert.ok(response.body.message);
      }

      assert.equal((await sent(id)).status, 409);

      const shown = await show(id);

      assert.equal(shown.body.status, 'approved');
      assert.equal(shown.body.authorizationCode, '644098');
    });

    it('/result só aceita os quatro desfechos (400)', async () => {
      const { id } = await create();

      // eslint-disable-next-line no-restricted-syntax
      for (const status of ['pending', 'sent_to_terminal', 'expired', 'x']) {
        // eslint-disable-next-line no-await-in-loop
        assert.equal((await result(id, { status })).status, 400, status);
      }
    });

    it('approved de cartão exige authorizationCode (422)', async () => {
      const { id } = await create();

      const response = await result(id, {
        ...APPROVED_CARD,
        authorizationCode: '',
      });

      assert.equal(response.status, 422);

      // Nada foi gravado: o app corrige e reenvia.
      assert.equal((await show(id)).body.status, 'pending');
    });

    it('approved de Pix exige pixEndToEndId e dispensa authorizationCode', async () => {
      const { id } = await create(PIX);

      const semE2E = await result(id, { status: 'approved', pixId: 'abc' });

      assert.equal(semE2E.status, 422);

      const ok = await finish(id, APPROVED_PIX);

      assert.equal(ok.status, 'approved');
      assert.equal(ok.pixEndToEndId, APPROVED_PIX.pixEndToEndId);
      assert.equal(ok.pixId, APPROVED_PIX.pixId);
      assert.equal(ok.authorizationCode, '');
      assert.equal(ok.nsu, '');
    });

    it('guarda só os 4 últimos dígitos do cartão e preserva campos extras', async () => {
      const { id } = await create();

      const body = await finish(id, {
        ...APPROVED_CARD,
        panMasked: '5067 22** **** 5000',
        campoNovoDaLib: 'abc',
      });

      assert.equal(body.panMasked, '5000');
      assert.deepEqual(ctx.repository.payments.get(id).rawResult, {
        campoNovoDaLib: 'abc',
      });
    });
  });

  describe('cancelamento pelo PDV', () => {
    it('pending -> canceled (200) e some da fila', async () => {
      const { id } = await create();

      const canceled = await cancel(id);

      assert.equal(canceled.status, 200);
      assert.equal(canceled.body.status, 'canceled');
      assert.ok(canceled.body.finishedAt);

      assert.deepEqual((await queue()).body, []);
      assert.equal((await sent(id)).status, 409);
    });

    it('sent_to_terminal -> marca cancelRequested e mantém o status (200)', async () => {
      const { id } = await create();

      await sent(id);

      const canceled = await cancel(id);

      assert.equal(canceled.status, 200);
      assert.equal(canceled.body.status, 'sent_to_terminal');
      assert.equal(canceled.body.cancelRequested, true);

      // O app relê a flag e responde o desfecho normalmente.
      const reread = await ctx.api('GET', `/sipagPayment/${id}`, 'app');

      assert.equal(reread.body.cancelRequested, true);

      const response = await result(id, {
        status: 'canceled',
        displayMessage: 'Cancelado pelo PDV',
      });

      assert.equal(response.status, 200);
      assert.equal(response.body.status, 'canceled');
    });

    it('status final -> 409', async () => {
      const { id } = await create();

      await finish(id);

      const canceled = await cancel(id);

      assert.equal(canceled.status, 409);
      assert.ok(canceled.body.message);
      assert.equal((await show(id)).body.status, 'approved');
    });
  });

  describe('expiração', () => {
    it('job expira pending e sent_to_terminal vencidos, e só eles', async () => {
      const pending = await create();
      const noTerminal = await create();
      const emDia = await create();
      const aprovado = await create();

      await sent(noTerminal.id);
      await finish(aprovado.id);

      [pending, noTerminal, aprovado].forEach(p =>
        ctx.repository.makeDue(p.id),
      );

      assert.equal(await expireJob(), 2);
      assert.equal(await expireJob(), 0);

      const statusOf = (id: string) => ctx.repository.payments.get(id).status;

      assert.equal(statusOf(pending.id), 'expired');
      assert.equal(statusOf(noTerminal.id), 'expired');
      assert.equal(statusOf(emDia.id), 'pending');
      assert.equal(statusOf(aprovado.id), 'approved');

      const event = ctx.repository.eventsOf(noTerminal.id).pop();

      assert.deepEqual(
        [event.fromStatus, event.toStatus, event.source],
        ['sent_to_terminal', 'expired', 'job'],
      );
    });

    it('a leitura também expira o vencido (sem esperar o job)', async () => {
      const { id } = await create();

      ctx.repository.makeDue(id);

      const shown = await show(id);

      assert.equal(shown.body.status, 'expired');
      assert.ok(shown.body.finishedAt);
    });

    it('/sent de pedido vencido -> 409', async () => {
      const { id } = await create();

      ctx.repository.makeDue(id);

      assert.equal((await sent(id)).status, 409);
      assert.equal(ctx.repository.payments.get(id).status, 'expired');
    });

    it('approved que chega depois da expiração é ACEITO (órfão)', async () => {
      const { id } = await create();

      await sent(id);
      ctx.repository.makeDue(id);
      await expireJob();

      const expiredAt = ctx.repository.payments.get(id).finishedAt;

      const response = await result(id, APPROVED_CARD);

      assert.equal(response.status, 200);
      assert.equal(response.body.status, 'approved');
      assert.equal(response.body.authorizationCode, '644098');
      assert.ok(new Date(response.body.finishedAt) >= expiredAt);

      const event = ctx.repository.eventsOf(id).pop();

      assert.deepEqual(
        [event.fromStatus, event.toStatus, event.source],
        ['expired', 'approved', 'app'],
      );
      assert.match(event.detail, /expiração/);

      // Reenvio do mesmo desfecho continua idempotente.
      assert.equal((await result(id, APPROVED_CARD)).status, 200);
    });

    it('outros desfechos depois da expiração -> 409', async () => {
      const { id } = await create();

      ctx.repository.makeDue(id);
      await expireJob();

      // eslint-disable-next-line no-restricted-syntax
      for (const status of ['declined', 'canceled', 'error']) {
        // eslint-disable-next-line no-await-in-loop
        assert.equal((await result(id, { status })).status, 409, status);
      }

      assert.equal(ctx.repository.payments.get(id).status, 'expired');
    });
  });

  describe('estorno (cancellation)', () => {
    const REFUND = {
      customerId: 'customer-1',
      terminalId: 'CAIXA01',
      externalRef: 'EST-V-1234-2',
      operation: 'cancellation',
      amountCents: 15990,
      expiresInMinutes: 7,
    };

    it('copia do alvo o que o app precisa para estornar', async () => {
      const target = await create();

      await finish(target.id);

      const refund = await create({ ...REFUND, targetPaymentId: target.id });

      assert.equal(refund.status, 'pending');
      assert.equal(refund.operation, 'cancellation');
      assert.equal(refund.targetPaymentId, target.id);
      assert.equal(refund.amountCents, 15990);
      assert.equal(refund.transactionType, 'CREDIT');
      assert.equal(refund.nsu, '734354');
      assert.equal(refund.rrn, '883600000021');
      assert.equal(refund.authorizationCode, '644098');

      // Chega na fila do terminal como qualquer pedido.
      assert.deepEqual(
        (await queue()).body.map(item => item.id),
        [refund.id],
      );
    });

    it('estorno de Pix leva o pixId do alvo', async () => {
      const target = await create(PIX);

      await finish(target.id, APPROVED_PIX);

      const refund = await create({
        ...REFUND,
        amountCents: undefined,
        targetPaymentId: target.id,
      });

      assert.equal(refund.transactionType, 'INSTANT_PAYMENT');
      assert.equal(refund.pixId, APPROVED_PIX.pixId);
      assert.equal(refund.amountCents, 5000);
    });

    it('aprovado grava refundedByOrderId no alvo; segundo estorno -> 422', async () => {
      const target = await create();

      await finish(target.id);

      const refund = await create({ ...REFUND, targetPaymentId: target.id });

      // Estorno aprovado não exige authorizationCode.
      const body = await finish(refund.id, {
        status: 'approved',
        nsu: '999001',
      });

      assert.equal(body.status, 'approved');
      assert.equal(body.nsu, '999001');
      // O que o app não mandou continua sendo o dado copiado do alvo.
      assert.equal(body.rrn, '883600000021');

      const shown = await show(target.id);

      assert.equal(shown.body.status, 'approved');
      assert.equal(shown.body.refundedByOrderId, refund.id);

      const second = await ctx.api('POST', '/sipagPayment', 'pdv', {
        ...REFUND,
        targetPaymentId: target.id,
      });

      assert.equal(second.status, 422);
      assert.equal(second.body.message, 'pagamento já estornado');
    });

    it('estorno recusado não marca o alvo e permite nova tentativa', async () => {
      const target = await create();

      await finish(target.id);

      const refund = await create({ ...REFUND, targetPaymentId: target.id });

      await finish(refund.id, { status: 'declined' });

      assert.equal((await show(target.id)).body.refundedByOrderId, '');

      await create({ ...REFUND, targetPaymentId: target.id });
    });

    it('guardas do alvo -> 422', async () => {
      const naoAprovado = await create();
      const aprovado = await create();

      await finish(aprovado.id);

      const estorno = await create({ ...REFUND, targetPaymentId: aprovado.id });

      const cases: Array<[string, 'pdv' | 'intruso', string]> = [
        ['alvo não aprovado', 'pdv', naoAprovado.id],
        ['alvo inexistente', 'pdv', UNKNOWN_ID],
        ['alvo que é um estorno', 'pdv', estorno.id],
        ['alvo de outro customer', 'intruso', aprovado.id],
        ['alvo vazio', 'pdv', ''],
      ];

      // eslint-disable-next-line no-restricted-syntax
      for (const [label, user, targetPaymentId] of cases) {
        // eslint-disable-next-line no-await-in-loop
        const response = await ctx.api('POST', '/sipagPayment', user, {
          ...REFUND,
          customerId: undefined,
          targetPaymentId,
        });

        assert.equal(response.status, 422, label);
        assert.ok(response.body.message, label);
      }

      const semCampo = await ctx.api('POST', '/sipagPayment', 'pdv', REFUND);

      assert.equal(semCampo.status, 400);
    });
  });

  // Comportamento do app validado na Gertec X990 contra o simulador local.
  describe('desfecho do app na X990 (nsu real, rrn, panMasked, responseCode)', () => {
    const REFUND = {
      terminalId: 'CAIXA01',
      externalRef: 'EST-V-1234-2',
      operation: 'cancellation',
    };

    const X990_CARD = {
      status: 'approved',
      authorizationCode: '644098',
      nsu: '717844',
      rrn: '734000717844',
      panMasked: '5000',
      brand: 'MASTERCARD',
      terminalModel: 'X990',
    };

    const refundFields = (payment: Record<string, unknown>) => ({
      nsu: payment.nsu,
      rrn: payment.rrn,
      authorizationCode: payment.authorizationCode,
      pixId: payment.pixId,
    });

    it('nsu de 6 dígitos, rrn de 12 e panMasked são gravados e voltam no GET', async () => {
      const { id } = await create();

      await finish(id, X990_CARD);

      const shown = await show(id);

      assert.equal(shown.status, 200);
      assert.equal(shown.body.nsu, '717844');
      assert.equal(shown.body.rrn, '734000717844');
      assert.equal(shown.body.panMasked, '5000');
    });

    it('não valida formato: aceita o TID antigo no nsu e preserva zeros à esquerda', async () => {
      const antigo = await create();
      const zeros = await create();

      await finish(antigo.id, { ...X990_CARD, nsu: '201poiv8nmkr', rrn: '' });
      await finish(zeros.id, {
        ...X990_CARD,
        nsu: '000844',
        rrn: '000000717844',
        panMasked: '0007',
      });

      assert.equal((await show(antigo.id)).body.nsu, '201poiv8nmkr');
      assert.equal((await show(antigo.id)).body.rrn, '');

      const shown = (await show(zeros.id)).body;

      assert.equal(shown.nsu, '000844');
      assert.equal(shown.rrn, '000000717844');
      assert.equal(shown.panMasked, '0007');
    });

    it('aceita os campos como número JSON e grava como texto', async () => {
      const { id } = await create();

      const body = await finish(id, {
        ...X990_CARD,
        nsu: 717844,
        rrn: 734000717844,
        panMasked: 5000,
        authorizationCode: 644098,
      });

      assert.equal(body.nsu, '717844');
      assert.equal(body.rrn, '734000717844');
      assert.equal(body.panMasked, '5000');
      assert.equal(body.authorizationCode, '644098');

      // Reenvio idêntico continua idempotente.
      const again = await result(id, {
        ...X990_CARD,
        nsu: 717844,
        rrn: 734000717844,
      });

      assert.equal(again.status, 200);
    });

    it('estorno traz rrn/nsu/authorizationCode do alvo no POST, na fila e no GET', async () => {
      const target = await create();

      await finish(target.id, X990_CARD);

      const refund = await create({ ...REFUND, targetPaymentId: target.id });

      const expected = {
        nsu: '717844',
        rrn: '734000717844',
        authorizationCode: '644098',
        pixId: '',
      };

      assert.deepEqual(refundFields(refund), expected);

      const pending = await queue();

      assert.equal(pending.status, 200);
      assert.equal(pending.body.length, 1);
      assert.equal(pending.body[0].id, refund.id);
      assert.deepEqual(refundFields(pending.body[0]), expected);

      assert.deepEqual(refundFields((await show(refund.id)).body), expected);

      // Depois de pego pelo app, o GET continua trazendo o RRN original.
      assert.equal((await sent(refund.id)).status, 200);
      assert.deepEqual(refundFields((await show(refund.id)).body), expected);
    });

    it('estorno de Pix traz pixId (e nsu/rrn quando o alvo tem)', async () => {
      const target = await create(PIX);

      await finish(target.id, {
        ...APPROVED_PIX,
        nsu: '717845',
        rrn: '734000717845',
      });

      const refund = await create({ ...REFUND, targetPaymentId: target.id });
      const expected = {
        nsu: '717845',
        rrn: '734000717845',
        authorizationCode: '',
        pixId: APPROVED_PIX.pixId,
      };

      assert.deepEqual(refundFields(refund), expected);
      assert.deepEqual(refundFields((await queue()).body[0]), expected);
      assert.deepEqual(refundFields((await show(refund.id)).body), expected);
    });

    it('nsu e rrn em texto voltam idênticos, com zeros à esquerda, também no estorno', async () => {
      const target = await create();

      await finish(target.id, {
        ...X990_CARD,
        authorizationCode: '044098',
        nsu: '017199',
        rrn: '017199900171',
      });

      const shown = (await show(target.id)).body;

      assert.equal(shown.nsu, '017199');
      assert.equal(shown.rrn, '017199900171');
      assert.equal(shown.authorizationCode, '044098');

      const refund = await create({ ...REFUND, targetPaymentId: target.id });
      const expected = {
        nsu: '017199',
        rrn: '017199900171',
        authorizationCode: '044098',
        pixId: '',
      };

      assert.deepEqual(refundFields(refund), expected);
      assert.deepEqual(refundFields((await queue()).body[0]), expected);
      assert.deepEqual(refundFields((await show(refund.id)).body), expected);
    });

    it('venda Pix: /result grava pixId e pixEndToEndId e o GET devolve os dois', async () => {
      const { id } = await create(PIX);

      await finish(id, APPROVED_PIX);

      const shown = await show(id);

      assert.equal(shown.status, 200);
      assert.equal(shown.body.status, 'approved');
      assert.equal(shown.body.pixId, APPROVED_PIX.pixId);
      assert.equal(shown.body.pixEndToEndId, APPROVED_PIX.pixEndToEndId);
    });

    it('alvo antigo (sem rrn, nsu = TID) não bloqueia o estorno: rrn vai vazio', async () => {
      const target = await create();

      await finish(target.id, {
        status: 'approved',
        authorizationCode: '644098',
        nsu: '201poiv8nmkr',
      });

      const refund = await create({ ...REFUND, targetPaymentId: target.id });

      assert.equal(refund.status, 'pending');
      assert.equal(refund.rrn, '');
      assert.equal(refund.nsu, '201poiv8nmkr');
      assert.equal(refund.authorizationCode, '644098');
      assert.equal((await queue()).body[0].rrn, '');

      // E o estorno conclui normalmente.
      const done = await finish(refund.id, { status: 'approved' });

      assert.equal(done.status, 'approved');
      assert.equal((await show(target.id)).body.refundedByOrderId, refund.id);
    });

    it('alvo sem nsu nem rrn também pode ser estornado', async () => {
      const target = await create();

      await finish(target.id, {
        status: 'approved',
        authorizationCode: '644098',
      });

      const refund = await create({ ...REFUND, targetPaymentId: target.id });

      assert.deepEqual(refundFields(refund), {
        nsu: '',
        rrn: '',
        authorizationCode: '644098',
        pixId: '',
      });
    });

    it('cancelamento pelo operador: canceled com responseCode "-2101"', async () => {
      const { id } = await create();

      const body = await finish(id, {
        status: 'canceled',
        responseCode: '-2101',
        displayMessage: 'Operação cancelada pelo operador',
      });

      assert.equal(body.status, 'canceled');
      assert.equal(body.responseCode, '-2101');

      const shown = await show(id);

      assert.equal(shown.body.status, 'canceled');
      assert.equal(shown.body.responseCode, '-2101');

      // Reenvio do mesmo desfecho: 200.
      const again = await result(id, {
        status: 'canceled',
        responseCode: '-2101',
      });

      assert.equal(again.status, 200);
    });

    it('responseCode negativo como número JSON vira o mesmo texto', async () => {
      const { id } = await create();

      const body = await finish(id, {
        status: 'canceled',
        responseCode: -2101,
      });

      assert.equal(body.responseCode, '-2101');
    });
  });

  describe('isolamento por customer', () => {
    it('outro customer não lê nem altera o pedido (403); id inexistente é 404', async () => {
      const { id } = await create();

      const calls: Array<[string, string, Record<string, unknown>?]> = [
        ['GET', `/sipagPayment/${id}`],
        ['POST', `/sipagPayment/${id}/cancel`],
        ['PATCH', `/sipagPayment/${id}/sent`, {}],
        ['PATCH', `/sipagPayment/${id}/result`, APPROVED_CARD],
      ];

      // eslint-disable-next-line no-restricted-syntax
      for (const [method, path, body] of calls) {
        // eslint-disable-next-line no-await-in-loop
        const response = await ctx.api(method, path, 'intruso', body);

        assert.equal(response.status, 403, `${method} ${path}`);
      }

      assert.equal(ctx.repository.payments.get(id).status, 'pending');

      assert.equal((await show(UNKNOWN_ID)).status, 404);
      assert.equal((await show('abc')).status, 400);
    });
  });
});

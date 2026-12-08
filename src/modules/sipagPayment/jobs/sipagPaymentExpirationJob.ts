import { container } from 'tsyringe';
import ExpireSipagPaymentsService from '@modules/sipagPayment/services/ExpireSipagPaymentsService';

/** O contrato pede varredura em no máximo 1 min. */
const DEFAULT_INTERVAL_MS = 30_000;

/**
 * Job periódico de expiração do canal sipagPayment. Chamado uma vez na subida
 * do servidor. Fica dentro do módulo: não usa nem altera nada do stonePayment.
 */
export default function startSipagPaymentExpirationJob(
  intervalMs = DEFAULT_INTERVAL_MS,
): NodeJS.Timeout {
  let running = false;

  const run = async (): Promise<void> => {
    // Não empilha execuções se o banco estiver lento.
    if (running) {
      return;
    }

    running = true;

    try {
      const expireSipagPayments = container.resolve(ExpireSipagPaymentsService);

      await expireSipagPayments.execute();
    } catch (err) {
      console.error('[sipagPayment] falha no job de expiração', err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(run, intervalMs);

  // Não segura o processo vivo num shutdown.
  timer.unref();

  return timer;
}

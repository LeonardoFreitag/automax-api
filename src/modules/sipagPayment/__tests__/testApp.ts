/* eslint-disable import/no-unresolved -- módulos node: nativos */
import 'reflect-metadata';
import 'express-async-errors';
import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import express, { NextFunction, Request, Response } from 'express';
import { errors } from 'celebrate';
import { sign } from 'jsonwebtoken';
import { container } from 'tsyringe';
import authConfig from '@config/auth';
import AppError from '@shared/errors/AppError';
import sipagPaymentRouter from '@modules/sipagPayment/infra/http/routes/sipagPayment.routes';
import FakeSipagPaymentRepository from './FakeSipagPaymentRepository';

/** Usuários de integração: PDV e app no mesmo customer, e um de outro cliente. */
const USERS = {
  pdv: { id: 'user-pdv', customerId: 'customer-1' },
  app: { id: 'user-app', customerId: 'customer-1' },
  intruso: { id: 'user-intruso', customerId: 'customer-2' },
};

export type TestUser = keyof typeof USERS;

interface IApiResponse {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export interface ITestContext {
  repository: FakeSipagPaymentRepository;
  api(
    method: string,
    path: string,
    user: TestUser | null,
    body?: unknown,
  ): Promise<IApiResponse>;
  close(): Promise<void>;
}

/**
 * Sobe o router real do módulo (celebrate, ensureAuthenticated, controller,
 * services) sobre um repositório em memória, com o mesmo tratamento de erro
 * do server.ts. Não toca no banco.
 */
export default async function startTestApp(): Promise<ITestContext> {
  const repository = new FakeSipagPaymentRepository();

  container.clearInstances();
  container.registerInstance('SipagPaymentRepository', repository);
  container.registerInstance('UserRepository', {
    findById: async (id: string) => {
      const user = Object.values(USERS).find(item => item.id === id);

      return user ? { ...user, isActivated: true } : undefined;
    },
  });

  const app = express();

  app.use(express.json());
  app.use('/sipagPayment', sipagPaymentRouter);
  app.use(errors());
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      return res
        .status(err.statusCode)
        .json({ status: 'erro', message: err.message });
    }

    console.error(err);

    return res.status(500).json({ status: 'error', message: 'Internal' });
  });

  const server: Server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });

  const { port } = server.address() as AddressInfo;

  const tokenOf = (user: TestUser): string =>
    sign({}, authConfig.jwt.secret, {
      subject: USERS[user].id,
      expiresIn: '5m',
    });

  return {
    repository,
    async api(method, path, user, body) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(user ? { authorization: `Bearer ${tokenOf(user)}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      const text = await response.text();

      return { status: response.status, body: text ? JSON.parse(text) : null };
    },
    close: () =>
      new Promise(resolve => {
        server.close(() => resolve());
      }),
  };
}

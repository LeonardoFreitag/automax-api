/* eslint-disable import/no-unresolved -- módulos node: nativos */
import 'reflect-metadata';
import 'express-async-errors';
import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import express, { NextFunction, Request, Response } from 'express';
import { errors } from 'celebrate';
import { decode, sign } from 'jsonwebtoken';
import { container } from 'tsyringe';
import authConfig from '@config/auth';
import AppError from '@shared/errors/AppError';
import sessionsRouter from '@modules/users/infra/http/routes/sessions.routes';

const USER = {
  id: 'user-pdv',
  customerId: 'customer-1',
  email: 'pdv@teste.com',
  password: 'segredo',
  isActivated: true,
};

interface IStoredToken {
  id: string;
  userId: string;
  refreshToken: string;
  expiresDate: Date;
}

/**
 * Repositório em memória que reproduz as duas restrições do banco que
 * importam aqui: `refreshToken` é único (P2002 no Prisma) e a linha some ao
 * ser apagada.
 */
class FakeUserRefreshTokensRepository {
  public tokens: IStoredToken[] = [];

  private nextId = 1;

  public async generate(data: Omit<IStoredToken, 'id'>): Promise<IStoredToken> {
    if (this.tokens.some(item => item.refreshToken === data.refreshToken)) {
      throw new Error(
        'Unique constraint failed on the fields: (`refreshToken`) [P2002]',
      );
    }

    const token = { ...data, id: String(this.nextId) };

    this.nextId += 1;
    this.tokens.push(token);

    return token;
  }

  public async findByUserIdAndRefreshToken(
    userId: string,
    refreshToken: string,
  ): Promise<IStoredToken | undefined> {
    return this.tokens.find(
      item => item.userId === userId && item.refreshToken === refreshToken,
    );
  }

  public async deleteById(id: string): Promise<void> {
    this.tokens = this.tokens.filter(item => item.id !== id);
  }

  public async deleteAllByUserId(userId: string): Promise<void> {
    this.tokens = this.tokens.filter(item => item.userId !== userId);
  }
}

describe('sessões (POST /users/sessions e /refreshToken)', () => {
  let server: Server;
  let baseUrl: string;
  let repository: FakeUserRefreshTokensRepository;

  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    return { status: response.status, body: await response.json() };
  };

  const login = () =>
    post('/users/sessions', { email: USER.email, password: USER.password });

  const refresh = (refreshToken: string) =>
    post('/users/sessions/refreshToken', { refreshToken });

  before(async () => {
    // Relógio parado: todas as chamadas de um teste caem no mesmo segundo,
    // que é a condição do erro (o `iat` do JWT tem resolução de 1 s).
    mock.timers.enable({
      apis: ['Date'],
      now: new Date('2026-12-08T12:00:00Z'),
    });

    const app = express();

    app.use(express.json());
    app.use('/users/sessions', sessionsRouter);
    app.use(errors());
    app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ message: err.message });
      }

      // Mesmo comportamento do server.ts: erro não previsto vira 500.
      return res.status(500).json({ message: 'Internal server error' });
    });

    server = await new Promise(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });

    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    mock.timers.reset();
    await new Promise(resolve => {
      server.close(() => resolve(undefined));
    });
  });

  beforeEach(() => {
    repository = new FakeUserRefreshTokensRepository();

    container.clearInstances();
    container.registerInstance('UserRefreshTokensRepository', repository);
    container.registerInstance('UserRepository', {
      findByEmail: async (email: string) =>
        email === USER.email ? USER : undefined,
      findById: async (id: string) => (id === USER.id ? USER : undefined),
    });
    container.registerInstance('HashProvider', {
      compareHash: async (payload: string, hashed: string) =>
        payload === hashed,
    });
  });

  it('dois logins do mesmo usuário no mesmo segundo -> 200 nos dois (antes: 500 no segundo)', async () => {
    const first = await login();
    const second = await login();

    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.notEqual(first.body.refreshToken, second.body.refreshToken);
  });

  it('logins simultâneos (PDV AutoMax, PDV Mettre e maquineta) -> todos 200', async () => {
    const responses = await Promise.all([login(), login(), login()]);

    assert.deepEqual(
      responses.map(response => response.status),
      [200, 200, 200],
    );
    assert.equal(
      new Set(responses.map(response => response.body.refreshToken)).size,
      3,
    );
  });

  it('cada login é uma sessão independente: o novo não apaga o refresh token do anterior', async () => {
    const pdv = await login();
    const maquineta = await login();

    assert.equal(repository.tokens.length, 2);

    // A sessão mais antiga continua renovando depois do login mais novo...
    const renewed = await refresh(pdv.body.refreshToken);

    assert.equal(renewed.status, 200, JSON.stringify(renewed.body));

    // ...e a renovação dela só troca o próprio token: o da outra segue válido.
    assert.equal(repository.tokens.length, 2);
    assert.equal((await refresh(maquineta.body.refreshToken)).status, 200);

    // O refresh token usado deixa de valer (rotação).
    assert.equal((await refresh(pdv.body.refreshToken)).status, 404);
  });

  it('renovar no mesmo segundo do login -> 200 (antes: 500)', async () => {
    const session = await login();
    const renewed = await refresh(session.body.refreshToken);

    assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
    assert.notEqual(renewed.body.refreshToken, session.body.refreshToken);
  });

  it('duas renovações simultâneas com o mesmo refresh token não dão 500', async () => {
    const session = await login();

    const responses = await Promise.all([
      refresh(session.body.refreshToken),
      refresh(session.body.refreshToken),
    ]);

    responses.forEach(response => {
      assert.notEqual(response.status, 500, JSON.stringify(response.body));
    });
    assert.ok(responses.some(response => response.status === 200));
  });

  it('refresh token emitido antes da correção (sem jti) continua válido', async () => {
    // Exatamente como o código anterior assinava.
    const legacy = sign({ email: USER.email }, authConfig.jwt.secret_refresh, {
      subject: USER.id,
      expiresIn: authConfig.jwt.expiresInRefresh,
    });

    assert.equal((decode(legacy) as { jti?: string }).jti, undefined);

    await repository.generate({
      userId: USER.id,
      refreshToken: legacy,
      expiresDate: new Date('2027-01-07T12:00:00Z'),
    });

    const renewed = await refresh(legacy);

    assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
    assert.ok((decode(renewed.body.refreshToken) as { jti?: string }).jti);
  });

  it('o token de acesso não muda de formato (mesma assinatura, sem jti)', async () => {
    const session = await login();
    const payload = decode(session.body.token) as Record<string, unknown>;

    assert.deepEqual(Object.keys(payload).sort(), ['exp', 'iat', 'sub']);
    assert.equal(payload.sub, USER.id);
  });
});

import IUserRefreshTokensRepository from '@modules/users/repositories/IUserRefreshTokensRepository';

import { ICreateUserRefreshToken } from '@modules/users/dtos/ICreateUserRefreshTokenDTO';
import { prisma } from '@shared/infra/prisma/prisma';
import { UserRefreshTokens } from '@prisma/client';

class UserRefreshTokensRepository implements IUserRefreshTokensRepository {
  public async findByUserIdAndRefreshToken(
    userId: string,
    refreshToken: string,
  ): Promise<UserRefreshTokens | undefined> {
    const userRefreshToken = await prisma.userRefreshTokens.findFirst({
      where: {
        userId,
        refreshToken,
      },
    });

    return userRefreshToken;
  }

  public async generate({
    expiresDate,
    userId,
    refreshToken,
  }: ICreateUserRefreshToken): Promise<UserRefreshTokens> {
    const userRefreshToken = await prisma.userRefreshTokens.create({
      data: {
        expiresDate,
        userId,
        refreshToken,
      },
    });

    return userRefreshToken;
  }

  // deleteMany, e não delete: duas renovações simultâneas com o mesmo refresh
  // token apagam a mesma linha, e o `delete` lança P2025 (500) na segunda.
  public async deleteById(id: string): Promise<void> {
    await prisma.userRefreshTokens.deleteMany({
      where: {
        id,
      },
    });
  }

  /**
   * Descarta todos os refresh tokens do usuário. Usado ao desativar: sem isso a
   * credencial continuaria válida por 30 dias, ainda que inútil.
   */
  public async deleteAllByUserId(userId: string): Promise<void> {
    await prisma.userRefreshTokens.deleteMany({
      where: {
        userId,
      },
    });
  }
}

export default UserRefreshTokensRepository;

# Módulo `sipagPayment` — ponte PDV ↔ SmartPOS Sipag (Sicoob)

Fila de pedidos de pagamento/estorno entre o PDV (FrenteDeCaixa do AutoMax e
Frente do Mettre) e o app AutoMax instalado na maquineta Sipag.

```
PDV  --POST /sipagPayment-->  API  <--GET /sipagPayment/pending--  App (SmartPOS)
 |                             |   <--PATCH /:id/sent ------------- |
 +--GET /sipagPayment/:id------+   <--PATCH /:id/result ----------- +
 +--POST /:id/cancel---------->+
```

A API **não fala com a Sipag**: a cobrança acontece na maquineta (app → lib da
Sipag). Aqui só ficam pedidos e desfechos; não há credencial Sipag na API.

Módulo **isolado**: tabelas (`sipag_payments`, `sipag_payment_events`), rotas,
validações e código próprios. Nada é compartilhado com o `stonePayment`.

## Autenticação e isolamento

`POST /users/sessions` (email/senha) → `token` (JWT, 1 dia) + `refreshToken` +
`user.customerId`; `POST /users/sessions/refreshToken` renova. Todas as rotas
exigem `Authorization: Bearer <token>`.

O customer de cada requisição vem **do token**. PDV e app usam usuários de
integração do mesmo customer. `customerId` no corpo do POST é só conferido
(divergente → 403). Pedido de outro customer → 403; id inexistente → 404.

## Erros

`{"status":"erro","message":"..."}` (regras: 401/403/404/409/422) ou
`{"statusCode":400,"error":"Bad Request","message":"..."}` (validação do
corpo). Nos dois casos a explicação está em `message`.

| HTTP | Quando |
| ---- | ------ |
| 400  | corpo/parâmetro inválido |
| 401  | sem token, token inválido/expirado, usuário desativado |
| 403  | pedido (ou `customerId` do corpo) de outro customer |
| 404  | pedido não encontrado |
| 409  | transição não permitida: pedido já finalizado, já pego por outro app |
| 422  | regra de negócio: guardas do estorno; `approved` sem o dado da NFC-e |

## Estados

`pending` → `sent_to_terminal` → `approved` \| `declined` \| `canceled` \| `error`
`pending` / `sent_to_terminal` → `expired`

| status             | significado |
| ------------------ | ----------- |
| `pending`          | criado pelo PDV, ainda não pego pelo app |
| `sent_to_terminal` | o app pegou e está cobrando |
| `approved`         | pagamento (ou estorno) concluído |
| `declined`         | recusado pela adquirente/cartão |
| `canceled`         | cancelado pelo PDV (em `pending`) ou pelo operador no aparelho |
| `error`            | falha técnica no terminal |
| `expired`          | ninguém concluiu até `expiresAt` |

Só para frente; status final é imutável (tentativa de alterar → 409). Única
exceção: `expired` → `approved` (ver "Expiração").

## Pedido (resposta de todas as rotas)

| Campo | Tipo | Notas |
| ----- | ---- | ----- |
| `id` | uuid | |
| `customerId`, `terminalId`, `externalRef` | string | |
| `operation` | `payment` \| `cancellation` | |
| `targetPaymentId` | uuid \| `""` | só em estorno |
| `amountCents` | int | |
| `transactionType` | `DEBIT` \| `CREDIT` \| `VOUCHER` \| `INSTANT_PAYMENT` | `INSTANT_PAYMENT` = Pix |
| `installmentType` | `NONE` \| `MERCHANT` \| `ISSUER` | |
| `installmentCount` | int \| null | null quando à vista |
| `expiresInMinutes`, `expiresAt` | int, datetime | |
| `status`, `cancelRequested` | string, bool | |
| `provider` | string | sempre `"SIPAG"` |
| `terminalModel`, `authorizationCode`, `nsu`, `rrn`, `brand`, `panMasked`, `cardholderName`, `entryMode`, `pixId`, `pixEndToEndId`, `merchantId`, `responseCode`, `displayMessage` | string | desfecho, informado pelo app |
| `refundedByOrderId` | uuid \| `""` | no pagamento original, quando um estorno dele é aprovado |
| `consumed`, `consumedBySale`, `description` | bool, string, string | reservados (sempre `false` / `""` nesta fase) |
| `createdAt`, `updatedAt`, `sentAt`, `finishedAt` | datetime \| null | |

Textos sem valor vêm como **string vazia**, nunca `null`. Datas e
`installmentCount` sem valor vêm `null`.

## Rotas — lado do PDV

### `POST /sipagPayment` → 201

```json
{"customerId":"c1","terminalId":"CAIXA01","externalRef":"V-1234-2","amountCents":15990,
 "transactionType":"CREDIT","installmentType":"MERCHANT","installmentCount":3,"expiresInMinutes":7}
```

| Campo | Regra |
| ----- | ----- |
| `terminalId` | obrigatório, até 64 |
| `externalRef` | obrigatório, até 64 |
| `amountCents` | inteiro > 0 (obrigatório em `payment`) |
| `transactionType` | obrigatório em `payment` |
| `installmentType` | default `NONE` |
| `installmentCount` | 2..99, obrigatório com `MERCHANT`/`ISSUER`; com `NONE`, omitir (0/1 são tolerados) |
| `expiresInMinutes` | 1..180, default 7 |
| `operation` | default `payment` |
| `targetPaymentId` | obrigatório em `cancellation` |

Campos desconhecidos no corpo são ignorados.

**Estorno** (`operation: "cancellation"`):

```json
{"customerId":"c1","terminalId":"CAIXA01","externalRef":"EST-V-1234-2",
 "operation":"cancellation","targetPaymentId":"8f1c...","amountCents":15990,"expiresInMinutes":7}
```

O alvo precisa ser um **pagamento `approved` do mesmo customer**. Senão, 422:
alvo não encontrado, alvo que não é pagamento, alvo não aprovado, ou
`"pagamento já estornado"` (alvo com `refundedByOrderId`).

O pedido de estorno nasce com os dados do alvo que o app precisa:
`transactionType`, `amountCents`, `installmentType/Count`, `nsu`, `rrn`,
`pixId`, `authorizationCode`. O estorno é total: `amountCents` e
`transactionType` do corpo são ignorados em favor dos do alvo.

Esses campos copiados aparecem no pedido de estorno em `GET /pending` e em
`GET /:id`. O app confere o estorno comparando o `rrn` do pedido com o
"RRN ORIGINAL" impresso pela Sipag. Alvo sem `rrn`/`nsu` (pagamentos antigos)
**não bloqueia** o estorno: o campo vai `""`. Nenhuma guarda 422 olha o
formato de `nsu`/`rrn`.

### `GET /sipagPayment/:id` → 200

Pedido completo. Polling do PDV (2,5 s); o app usa para reler
`cancelRequested`.

### `POST /sipagPayment/:id/cancel`

| Status atual | Resultado |
| ------------ | --------- |
| `pending` | vira `canceled` — 200 |
| `sent_to_terminal` | `cancelRequested = true`, status mantido — 200 (o app decide se consegue abortar) |
| final | 409 |

## Rotas — lado do terminal (app)

### `GET /sipagPayment/pending?terminalId=CAIXA01` → 200

Lista de pedidos `pending` não vencidos daquele terminal **dentro do customer
do token**, mais antigo primeiro. `[]` quando não há nada.

Long-polling opcional: `&wait=25` (0..25 s) segura a resposta enquanto a fila
estiver vazia e devolve assim que chegar um pedido.

### `PATCH /sipagPayment/:id/sent` → 200

Corpo: `{"terminalModel":"X990"}` (opcional). `pending` → `sent_to_terminal`,
grava `sentAt`. É um claim atômico: de dois apps com o mesmo `terminalId`, só
um recebe 200. Qualquer outro status (outro app pegou, expirou, foi
cancelado) → **409**: descartar o pedido.

### `PATCH /sipagPayment/:id/result` → 200

```json
{"status":"approved","authorizationCode":"644098","nsu":"734354","rrn":"883600000021",
 "brand":"MASTERCARD","panMasked":"5000","installmentCount":3,"terminalModel":"X990"}
```

Pix: `{"status":"approved","pixId":"QACL...","pixEndToEndId":"E0203...","nsu":"","terminalModel":"P2"}`

- `status`: `approved` \| `declined` \| `canceled` \| `error`.
- Campos do desfecho (todos opcionais, salvo abaixo): `authorizationCode`,
  `nsu`, `rrn`, `brand`, `panMasked`, `cardholderName`, `entryMode`,
  `installmentCount`, `pixId`, `pixEndToEndId`, `merchantId`, `responseCode`,
  `displayMessage`, `terminalModel`.
- **Obrigatório em `approved` de pagamento** (é o `cAut` da NFC-e):
  `authorizationCode` no cartão, `pixEndToEndId` no Pix. Sem ele → 422 e nada
  é gravado; corrigir e reenviar. Estorno aprovado não tem essa exigência.
- Campo enviado vazio (`""`) conta como não informado.
- Nenhum desses campos tem validação de formato (só o teto de 255
  caracteres). `nsu` é o NSU do comprovante (6 dígitos, ex.: `717844`;
  versões antigas do app mandavam ali o TID alfanumérico), `rrn` tem 12
  dígitos. `responseCode` aceita negativo em texto — o cancelamento pelo
  operador na maquineta chega como `status: "canceled"` +
  `responseCode: "-2101"`. Número JSON também é aceito e gravado como texto
  (zeros à esquerda só se preservam em string).
- `panMasked`: a API guarda só os 4 últimos dígitos, venha como vier.
- Campos fora da lista não derrubam a requisição (ficam guardados para
  diagnóstico).
- Aceito a partir de `sent_to_terminal`, ou de `pending` (app perdeu a
  resposta do `/sent`).
- **Idempotente**: o mesmo desfecho reenviado → 200 sem alterar nada. Desfecho
  diferente sobre status final → 409. O app deve reenviar até receber 200 ou
  409.
- Estorno `approved`: na mesma transação, o pagamento alvo recebe
  `refundedByOrderId = <id do estorno>`.

## Expiração

Um job (a cada 30 s) marca `expired` tudo que está `pending` ou
`sent_to_terminal` com `expiresAt` vencido. De reforço, `GET /:id` e
`PATCH /:id/sent` expiram na hora um pedido vencido que o job ainda não
varreu.

Depois de expirado:

- `/result` com `status: "approved"` é **aceito** — o cliente pagou. O pedido
  passa a `approved`, `finishedAt` é atualizado e o caso é logado; o PDV o
  mostra como órfão e o operador resolve.
- qualquer outro desfecho → 409.

## Auditoria

Cada transição grava uma linha em `sipag_payment_events` (`paymentId`,
`customerId`, `terminalId`, `fromStatus`, `toStatus`, `source` = `pdv` \| `app`
\| `job`, `detail`, `createdAt`) e uma linha de log `[sipagPayment] ...`.

## Código

```
src/modules/sipagPayment/
  sipagPaymentConstants.ts          vocabulário (status, tipos, limites)
  sipagPaymentPresenter.ts          formato de resposta
  infra/http/routes|controllers     rotas e validação (celebrate)
  services/                         uma regra por arquivo
  repositories/ + infra/prisma/     acesso a dados (transições com compare-and-set)
  jobs/sipagPaymentExpirationJob.ts job de expiração (iniciado no server.ts)
  __tests__/                        testes
```

Testes (sem banco — router real sobre repositório em memória):

```
pnpm test:sipag
```

Deploy: a migration `20261111120000_add_sipag_payment` só cria as duas tabelas
novas (`npx prisma migrate deploy`, já executado pelo CI).

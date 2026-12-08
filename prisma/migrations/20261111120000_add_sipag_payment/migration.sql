-- Fila de pedidos de pagamento/estorno na SmartPOS Sipag (Sicoob).
--
-- Tabelas novas e isoladas: nada existente é alterado (nem stonePaymentOrder),
-- então a migração é reversível na prática (basta dropar as duas tabelas).

CREATE TABLE "sipag_payments" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "terminalId" TEXT NOT NULL,
    "externalRef" TEXT NOT NULL,
    "operation" TEXT NOT NULL DEFAULT 'payment',
    "targetPaymentId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "transactionType" TEXT NOT NULL,
    "installmentType" TEXT NOT NULL DEFAULT 'NONE',
    "installmentCount" INTEGER,
    "expiresInMinutes" INTEGER NOT NULL DEFAULT 7,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "provider" TEXT NOT NULL DEFAULT 'SIPAG',
    "terminalModel" TEXT,
    "authorizationCode" TEXT,
    "nsu" TEXT,
    "rrn" TEXT,
    "brand" TEXT,
    "panMasked" TEXT,
    "cardholderName" TEXT,
    "entryMode" TEXT,
    "pixId" TEXT,
    "pixEndToEndId" TEXT,
    "merchantId" TEXT,
    "responseCode" TEXT,
    "displayMessage" TEXT,
    "rawResult" JSONB,
    "refundedByOrderId" TEXT,
    "consumed" BOOLEAN NOT NULL DEFAULT false,
    "consumedBySale" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "sipag_payments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sipag_payments_customerId_terminalId_status_expiresAt_idx" ON "sipag_payments"("customerId", "terminalId", "status", "expiresAt");

CREATE INDEX "sipag_payments_status_expiresAt_idx" ON "sipag_payments"("status", "expiresAt");

CREATE INDEX "sipag_payments_targetPaymentId_idx" ON "sipag_payments"("targetPaymentId");

CREATE TABLE "sipag_payment_events" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "terminalId" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sipag_payment_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sipag_payment_events_paymentId_createdAt_idx" ON "sipag_payment_events"("paymentId", "createdAt");

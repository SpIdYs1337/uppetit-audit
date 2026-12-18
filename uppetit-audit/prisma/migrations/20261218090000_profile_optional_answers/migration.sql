ALTER TABLE "User" ADD COLUMN "emailVerifiedAt" TIMESTAMP(3);
ALTER TABLE "ChecklistItem" ADD COLUMN "canSkip" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Answer" ADD COLUMN "isSkipped" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "EmailVerification" (
 "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "email" TEXT NOT NULL, "tokenHash" TEXT NOT NULL,
 "authVersion" INTEGER NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "EmailVerification_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "EmailVerification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EmailVerification_userId_key" ON "EmailVerification"("userId");
CREATE UNIQUE INDEX "EmailVerification_tokenHash_key" ON "EmailVerification"("tokenHash");
CREATE INDEX "EmailVerification_expiresAt_idx" ON "EmailVerification"("expiresAt");

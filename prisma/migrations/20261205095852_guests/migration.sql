-- AlterTable
ALTER TABLE "user" ADD COLUMN     "isAnonymous" BOOLEAN DEFAULT false;

-- CreateIndex
CREATE INDEX "user_isAnonymous_createdAt_idx" ON "user"("isAnonymous", "createdAt");

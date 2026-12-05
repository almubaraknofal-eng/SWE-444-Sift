-- AlterTable
ALTER TABLE "user" ADD COLUMN     "email_bounced_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "digest_send" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "digest_date" DATE NOT NULL,
    "change_ids" TEXT[],
    "provider_message_id" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "digest_send_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "digest_send_user_id_digest_date_key" ON "digest_send"("user_id", "digest_date");

-- AddForeignKey
ALTER TABLE "digest_send" ADD CONSTRAINT "digest_send_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;


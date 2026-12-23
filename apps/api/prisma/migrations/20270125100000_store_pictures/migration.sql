-- A branch's logo and cover photo (T-MERCHANT-008). Both optional; nothing to fill in.

-- AlterEnum
ALTER TYPE "FilePurpose" ADD VALUE 'STORE_IMAGE';

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "cover_file_id" UUID,
ADD COLUMN     "logo_file_id" UUID;

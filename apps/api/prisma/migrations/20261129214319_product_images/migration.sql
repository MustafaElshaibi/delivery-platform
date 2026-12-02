-- AlterEnum
ALTER TYPE "FilePurpose" ADD VALUE 'PRODUCT_IMAGE';

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "image_file_id" UUID;
